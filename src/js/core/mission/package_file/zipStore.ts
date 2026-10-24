/**
 * MP-0338 (MR-D1) — the store-only zip codec.
 *
 * The writer moved here verbatim from jsc_ai_bundle.js (DE-0013): an
 * uncompressed zip is enough for the small text bundles the webclient
 * ships (.demission packages, the AI instructions zip) and keeps the
 * core dependency-free. The reader is its mirror: local headers +
 * central directory, method-0 (stored) entries only — a deflated entry
 * reports an honest error rather than a wrong read.
 *
 * Pure module — no DOM, no network, no clock.
 */

export interface ZipEntry {
    name: string;
    text?: string;
    bytes?: Uint8Array;
}

export interface ZipReadResult {
    ok: boolean;
    entries: { name: string; bytes: Uint8Array }[];
    errors: string[];
}

const C_CRC_TABLE: Uint32Array = (() => {
    const c_table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        c_table[n] = c >>> 0;
    }
    return c_table;
})();

export function fn_crc32(p_bytes: Uint8Array): number {
    let c_crc = 0xFFFFFFFF;
    for (let i = 0; i < p_bytes.length; i++) {
        c_crc = C_CRC_TABLE[(c_crc ^ p_bytes[i]) & 0xFF] ^ (c_crc >>> 8);
    }
    return (c_crc ^ 0xFFFFFFFF) >>> 0;
}

function fn_u16(p_v: number): number[] { return [p_v & 0xFF, (p_v >>> 8) & 0xFF]; }
function fn_u32(p_v: number): number[] {
    return [p_v & 0xFF, (p_v >>> 8) & 0xFF, (p_v >>> 16) & 0xFF, (p_v >>> 24) & 0xFF];
}

/**
 * Build an uncompressed zip from [{name, text|bytes}] entries.
 * ASCII/UTF-8 names only (the flag bit marks UTF-8). Fixed DOS
 * timestamp 2024-01-01 keeps the bytes deterministic.
 */
export function fn_zipStore(p_entries: ZipEntry[]): Uint8Array {
    const c_enc = new TextEncoder();
    const c_chunks: Uint8Array[] = [];
    const c_central: [number[], Uint8Array][] = [];
    let c_offset = 0;
    const c_dosTime = 0;
    const c_dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1;

    for (const c_e of p_entries) {
        const c_name = c_enc.encode(c_e.name);
        const c_data = c_e.bytes !== undefined ? c_e.bytes : c_enc.encode(c_e.text ?? '');
        const c_crc = fn_crc32(c_data);
        const c_head = [
            ...fn_u32(0x04034b50), ...fn_u16(20), ...fn_u16(0x0800), ...fn_u16(0),
            ...fn_u16(c_dosTime), ...fn_u16(c_dosDate),
            ...fn_u32(c_crc), ...fn_u32(c_data.length), ...fn_u32(c_data.length),
            ...fn_u16(c_name.length), ...fn_u16(0),
        ];
        c_chunks.push(new Uint8Array(c_head), c_name, c_data);
        c_central.push([[
            ...fn_u32(0x02014b50), ...fn_u16(20), ...fn_u16(20), ...fn_u16(0x0800), ...fn_u16(0),
            ...fn_u16(c_dosTime), ...fn_u16(c_dosDate),
            ...fn_u32(c_crc), ...fn_u32(c_data.length), ...fn_u32(c_data.length),
            ...fn_u16(c_name.length), ...fn_u16(0), ...fn_u16(0), ...fn_u16(0), ...fn_u16(0),
            ...fn_u32(0), ...fn_u32(c_offset),
        ], c_name]);
        c_offset += c_head.length + c_name.length + c_data.length;
    }

    const c_cdStart = c_offset;
    let c_cdSize = 0;
    for (const [c_head, c_name] of c_central) {
        c_chunks.push(new Uint8Array(c_head), c_name);
        c_cdSize += c_head.length + c_name.length;
    }
    c_chunks.push(new Uint8Array([
        ...fn_u32(0x06054b50), ...fn_u16(0), ...fn_u16(0),
        ...fn_u16(p_entries.length), ...fn_u16(p_entries.length),
        ...fn_u32(c_cdSize), ...fn_u32(c_cdStart), ...fn_u16(0),
    ]));

    let c_total = 0;
    for (const c_c of c_chunks) c_total += c_c.length;
    const c_out = new Uint8Array(c_total);
    let c_pos = 0;
    for (const c_c of c_chunks) { c_out.set(c_c, c_pos); c_pos += c_c.length; }
    return c_out;
}

/* ------------------------------------------------------------------ *
 *  reader                                                             *
 * ------------------------------------------------------------------ */

function fn_rdU16(p_b: Uint8Array, p_off: number): number {
    return p_b[p_off] | (p_b[p_off + 1] << 8);
}

function fn_rdU32(p_b: Uint8Array, p_off: number): number {
    return (p_b[p_off] | (p_b[p_off + 1] << 8)
        | (p_b[p_off + 2] << 16) | (p_b[p_off + 3] << 24)) >>> 0;
}

/**
 * Read a store-only zip back to [{name, bytes}]. Walks the central
 * directory (the local header is re-read for its own name/extra
 * lengths — they may differ from the central record). CRC-verified.
 * Method != 0 (deflated) entries fail with an error — this codec
 * writes store-only and reads only what it writes.
 */
export function fn_zipRead(p_bytes: Uint8Array): ZipReadResult {
    const c_errors: string[] = [];
    const c_entries: { name: string; bytes: Uint8Array }[] = [];
    const c_dec = new TextDecoder();

    // locate the end-of-central-directory record
    let c_eocd = -1;
    for (let i = p_bytes.length - 22; i >= 0; i--) {
        if (fn_rdU32(p_bytes, i) === 0x06054b50) { c_eocd = i; break; }
    }
    if (c_eocd < 0) {
        return { ok: false, entries: [], errors: ['no zip end-of-central-directory record'] };
    }
    const c_count = fn_rdU16(p_bytes, c_eocd + 10);
    let c_pos = fn_rdU32(p_bytes, c_eocd + 16);

    for (let i = 0; i < c_count; i++) {
        if (c_pos + 46 > p_bytes.length || fn_rdU32(p_bytes, c_pos) !== 0x02014b50) {
            c_errors.push(`central directory entry ${i} is malformed`);
            break;
        }
        const c_method = fn_rdU16(p_bytes, c_pos + 10);
        const c_crc = fn_rdU32(p_bytes, c_pos + 16);
        const c_size = fn_rdU32(p_bytes, c_pos + 20);
        const c_nameLen = fn_rdU16(p_bytes, c_pos + 28);
        const c_extraLen = fn_rdU16(p_bytes, c_pos + 30);
        const c_commentLen = fn_rdU16(p_bytes, c_pos + 32);
        const c_localOff = fn_rdU32(p_bytes, c_pos + 42);
        const c_name = c_dec.decode(p_bytes.subarray(c_pos + 46, c_pos + 46 + c_nameLen));

        if (c_method !== 0) {
            c_errors.push(`'${c_name}' is deflated — this reader accepts stored entries only`);
        } else if (c_localOff + 30 > p_bytes.length
            || fn_rdU32(p_bytes, c_localOff) !== 0x04034b50) {
            c_errors.push(`'${c_name}' has no local header at ${c_localOff}`);
        } else {
            const c_lNameLen = fn_rdU16(p_bytes, c_localOff + 26);
            const c_lExtraLen = fn_rdU16(p_bytes, c_localOff + 28);
            const c_dataOff = c_localOff + 30 + c_lNameLen + c_lExtraLen;
            if (c_dataOff + c_size > p_bytes.length) {
                c_errors.push(`'${c_name}' data overruns the archive`);
            } else {
                const c_data = p_bytes.slice(c_dataOff, c_dataOff + c_size);
                if (fn_crc32(c_data) !== c_crc) {
                    c_errors.push(`'${c_name}' fails its CRC`);
                } else {
                    c_entries.push({ name: c_name, bytes: c_data });
                }
            }
        }
        c_pos += 46 + c_nameLen + c_extraLen + c_commentLen;
    }

    return { ok: c_errors.length === 0, entries: c_entries, errors: c_errors };
}
