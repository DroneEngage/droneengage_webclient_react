/**
 * DE-0013 — 'AI instructions' zip bundle: the store-only zip writer
 * produces a readable zip, and the entry list carries the guide files,
 * README + prompt always, errors.txt + fixup_prompt.txt only when the
 * last import validation produced real errors.
 */
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from 'util';
import { fn_crc32, fn_zipStore, fn_bundleEntries, fn_downloadAiBundle } from '../jsc_ai_bundle.js';

// jsdom lacks the Encoding API the module uses — polyfill like the
// ai-import dialog test does for TextDecoder.
if (global.TextEncoder === undefined) global.TextEncoder = NodeTextEncoder;
if (global.TextDecoder === undefined) global.TextDecoder = NodeTextDecoder;

function fn_findEocd(p_bytes) {
    // EOCD signature PK\x05\x06 — scan backwards (comment could hold it)
    for (let i = p_bytes.length - 22; i >= 0; i--) {
        if (p_bytes[i] === 0x50 && p_bytes[i + 1] === 0x4b
            && p_bytes[i + 2] === 0x05 && p_bytes[i + 3] === 0x06) return i;
    }
    return -1;
}

function fn_names(p_zip) {
    const c_dec = new TextDecoder();
    const c_names = [];
    let c_i = 0;
    while (c_i < p_zip.length - 4) {
        if (p_zip[c_i] === 0x50 && p_zip[c_i + 1] === 0x4b
            && p_zip[c_i + 2] === 0x03 && p_zip[c_i + 3] === 0x04) {
            const c_len = p_zip[c_i + 26] | (p_zip[c_i + 27] << 8);
            c_names.push(c_dec.decode(p_zip.subarray(c_i + 30, c_i + 30 + c_len)));
            const c_data = p_zip[c_i + 18] | (p_zip[c_i + 19] << 8)
                | (p_zip[c_i + 20] << 16) | (p_zip[c_i + 21] << 24);
            c_i += 30 + c_len + c_data;
        } else c_i += 1;
    }
    return c_names;
}

test('crc32 matches the known check value of "123456789"', () => {
    const c_bytes = new TextEncoder().encode('123456789');
    expect(fn_crc32(c_bytes)).toBe(0xCBF43926);
});

test('fn_zipStore emits a structurally valid store zip', () => {
    const c_zip = fn_zipStore([
        { name: 'a.txt', text: 'hello' },
        { name: 'dir/b.json', text: '{"x":1}' },
    ]);
    expect(c_zip[0]).toBe(0x50);
    expect(c_zip[1]).toBe(0x4b);
    expect(c_zip[2]).toBe(0x03);
    expect(c_zip[3]).toBe(0x04);
    const c_names = fn_names(c_zip);
    expect(c_names).toEqual(['a.txt', 'dir/b.json']);
    const c_eocd = fn_findEocd(c_zip);
    expect(c_eocd).toBeGreaterThan(0);
    expect(c_zip[c_eocd + 10] | (c_zip[c_eocd + 11] << 8)).toBe(2);   // entry count
});

test('fn_bundleEntries always packs README + guide + prompt', () => {
    const c_entries = fn_bundleEntries(['GUIDE', 'SCHEMA', 'OP', 'SITE', 'REPORT'], [], false);
    const c_names = c_entries.map((e) => e.name);
    expect(c_names).toContain('README.txt');
    expect(c_names).toContain('how_to_build_a_mission.md');
    expect(c_names).toContain('schema.json');
    expect(c_names).toContain('examples/home_guard.operation.json');
    expect(c_names).toContain('prompt.txt');
    expect(c_names).not.toContain('errors.txt');
    expect(c_names).not.toContain('fixup_prompt.txt');
    expect(c_entries.find((e) => e.name === 'prompt.txt').text).toContain('DroneEngage fleet');
});

test('fn_bundleEntries adds errors.txt + fixup_prompt.txt only on real errors', () => {
    const c_warnOnly = fn_bundleEntries([], [{ path: 'a', message: 'w', level: 'warning' }], false);
    expect(c_warnOnly.map((e) => e.name)).not.toContain('errors.txt');
    const c_errs = fn_bundleEntries([], [{ path: 'roles', message: 'bad', level: 'error' }], true);
    const c_names = c_errs.map((e) => e.name);
    expect(c_names).toContain('errors.txt');
    expect(c_names).toContain('fixup_prompt.txt');
    expect(c_errs.find((e) => e.name === 'errors.txt').text).toContain('roles — bad');
    expect(c_errs.find((e) => e.name === 'fixup_prompt.txt').text).toContain('could not load');
});

test('fn_downloadAiBundle rejects when a guide file cannot be fetched', async () => {
    const c_fetch = jest.spyOn(global, 'fetch').mockImplementation((url) => {
        if (String(url).includes('schema.json')) {
            return Promise.resolve({ ok: false, status: 500, statusText: 'Server Error' });
        }
        return Promise.resolve({ ok: true, text: () => Promise.resolve('mock') });
    });
    await expect(fn_downloadAiBundle()).rejects.toThrow('schema.json');
    c_fetch.mockRestore();
});

test('fn_downloadAiBundle rejects on a network error', async () => {
    const c_fetch = jest.spyOn(global, 'fetch').mockImplementation(() => Promise.reject(new Error('network down')));
    await expect(fn_downloadAiBundle()).rejects.toThrow('network down');
    c_fetch.mockRestore();
});
