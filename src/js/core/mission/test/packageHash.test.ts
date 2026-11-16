/**
 * TASK-02 — packageHash.test.ts
 *
 * SHA-256 known vectors, the hand-written UTF-8 encoder, canonical-JSON
 * hash stability (insertion order must not matter), and one golden package
 * whose hash was reproduced with:
 *
 *   printf '%s' '<canonical string>' | openssl dgst -sha256
 *
 * (see OPERATION_V2.md appendix "Canonical JSON and hashing").
 */
import { fn_utf8Bytes, fn_sha256Hex } from '../sha256';
import { fn_packageHash, fn_packageWire, fn_opHash } from '../packageHash';
import { fn_canonicalJson } from '../canonicalJson';
import type { Package } from '../types';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

/* ------------------------------------------------------------------ *
 *  fn_utf8Bytes                                                        *
 * ------------------------------------------------------------------ */

describe('fn_utf8Bytes', () => {
    it('encodes ASCII, 2-byte, 3-byte and 4-byte sequences', () => {
        expect([...fn_utf8Bytes('a')]).toEqual([0x61]);
        expect([...fn_utf8Bytes('أ')]).toEqual([0xd8, 0xa3]);            // U+0623
        expect([...fn_utf8Bytes('搜索')]).toEqual([0xe6, 0x90, 0x9c, 0xe7, 0xb4, 0xa2]);
        expect([...fn_utf8Bytes('🔍')]).toEqual([0xf0, 0x9f, 0x94, 0x8d]); // surrogate pair
    });

    it('encodes a lone surrogate as U+FFFD', () => {
        expect([...fn_utf8Bytes('\ud800')]).toEqual([0xef, 0xbf, 0xbd]);
        expect([...fn_utf8Bytes('\udc00')]).toEqual([0xef, 0xbf, 0xbd]);
        expect([...fn_utf8Bytes('a\ud83db')]).toEqual([0x61, 0xef, 0xbf, 0xbd, 0x62]);
    });
});

/* ------------------------------------------------------------------ *
 *  fn_sha256Hex — known vectors                                        *
 * ------------------------------------------------------------------ */

describe('fn_sha256Hex', () => {
    it('matches published SHA-256 vectors', () => {
        expect(fn_sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(fn_sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(fn_sha256Hex('a'.repeat(1000000))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
    });

    it('hashes UTF-8 bytes, not UTF-16 units', () => {
        // emoji + Arabic — digest cross-checked with python hashlib.sha256
        expect(fn_sha256Hex('search 🔍 بحث')).toBe('a623f5816d15c53a3637d8a42b5ee30015c32097024532628cf8d7a42e9ef666');
    });
});

/* ------------------------------------------------------------------ *
 *  fn_packageHash                                                      *
 * ------------------------------------------------------------------ */

const GOLDEN_PKG: Package = {
    schema: 'de.package/2',
    op: 'sar_forest',
    // P4A-02 — the op's content hash (of {fileType,schema,op:"sar_forest"})
    op_hash: 'sha256:cb1c7b97cef02ee14ad76f3418b64ac191685fa126b2d825eac03e24f9302a27',
    role: 'cam_scout',
    vehicle: { type: 'copter' },
    requires: ['camera'],
    fc_items: [
        { c: 22, ft: 3, mv: [0, 0, 0, 0, 30.1, 31.2, 40] },
        { c: 16, ft: 3, mv: [0, 0, 0, 0, 30.11, 31.21, 60] },
        { c: 20, ft: 3, mv: [0, 0, 0, 0, 30.12, 31.22, 0] },
    ],
    missions: {
        wide_search: {
            trigger: { type: 'op.start' },
            priority: 10,
            segment: { start: 1, end: 3 },
            end_state: 'hold',
            end_backstop: { timeout: 300, then: 'rtl' },
        },
    },
    manifest: [
        { seq: 1, mission: 'wide_search', step: 't', kind: 'nav.takeoff' },
        { seq: 2, mission: 'wide_search', step: 'w1', kind: 'nav.wp' },
        { at_seq: 2, on: 'reached', mission: 'wide_search', step: 'e1', kind: 'emit', event: 'search.done' },
        { seq: 3, mission: 'wide_search', step: 'r', kind: 'nav.rtl' },
    ],
    events: { 'search.done': {} },
    handlers: { comm_lost: 'continue' },
};

describe('fn_packageHash', () => {
    it('matches the golden vector reproduced by openssl', () => {
        // canonical string reproduced and hashed with:
        //   printf '%s' '<pkg>' | openssl dgst -sha256
        expect(fn_packageHash(GOLDEN_PKG)).toBe(
            'sha256:34133fa0c6ebd54e19863b8dc4ab2da2e5b494f5b27b05b415eef6c31febc0a8');
    });

    it('is independent of key insertion order', () => {
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const reordered: any = {
            hash: undefined,
            vehicle: GOLDEN_PKG.vehicle,
            requires: GOLDEN_PKG.requires,
            op: GOLDEN_PKG.op,
            op_hash: GOLDEN_PKG.op_hash,
            schema: GOLDEN_PKG.schema,
            role: GOLDEN_PKG.role,
            handlers: GOLDEN_PKG.handlers,
            events: GOLDEN_PKG.events,
            manifest: GOLDEN_PKG.manifest.map((r) => {
                const keys = Object.keys(r).reverse();
                /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
                const nr: any = {};
                for (const k of keys) nr[k] = (r as Record<string, unknown>)[k];
                return nr;
            }),
            missions: GOLDEN_PKG.missions,
            fc_items: GOLDEN_PKG.fc_items.map((it) => ({ mv: it.mv, ft: it.ft, c: it.c })),
        };
        delete reordered.hash;
        expect(fn_packageHash(reordered)).toBe(fn_packageHash(GOLDEN_PKG));
    });

    it('changes when one mv param changes', () => {
        const other: Package = JSON.parse(JSON.stringify(GOLDEN_PKG));
        other.fc_items[1].mv[4] = 30.2;
        expect(fn_packageHash(other)).not.toBe(fn_packageHash(GOLDEN_PKG));
    });

    it('ignores an existing hash field (shallow copy minus hash)', () => {
        const stamped = { ...GOLDEN_PKG, hash: 'sha256:stale' };
        expect(fn_packageHash(stamped)).toBe(fn_packageHash(GOLDEN_PKG));
    });

    it('canonical string is the exact bytes the vehicle hashes (transport rule)', () => {
        // the vehicle receives this string and EVP_sha256's its bytes:
        const rest = Object.assign({}, GOLDEN_PKG);
        delete rest.hash;
        const wire = fn_canonicalJson(rest);
        expect('sha256:' + fn_sha256Hex(wire)).toBe(fn_packageHash(GOLDEN_PKG));
    });

    it('fn_packageWire: hash is computed over exactly the sent string', () => {
        const w = fn_packageWire({ ...GOLDEN_PKG, hash: 'sha256:stale' });
        expect(w.hash).toBe('sha256:' + fn_sha256Hex(w.pkg));
        expect(w.hash).toBe(fn_packageHash(GOLDEN_PKG));
        expect(w.pkg.includes('"hash"')).toBe(false);
    });
});


/* ------------------------------------------------------------------ *
 *  fn_opHash — MP-0429 (D2): display-only fields stay out of the hash  *
 * ------------------------------------------------------------------ */

const GOLDEN_OP = {
    fileType: 'de_operation',
    schema: 'de.operation/2',
    op: 'd2 test',
    roles: { solo: { count: 1, vehicle: 'copter' } },
    missions: {
        solo: {
            main: {
                trigger: 'op.start',
                end: 'hold',
                steps: [{ id: 't', nav: 'takeoff', alt: 30 }],
            },
        },
    },
};

describe('fn_opHash', () => {
    it('ignores mission color (MP-0429 D2): a pinned colour cannot abort a live run', () => {
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const pinned: any = JSON.parse(JSON.stringify(GOLDEN_OP));
        pinned.missions.solo.main.color = '#3366ff';
        // the op the session was bound to has no colour; the saved doc
        // has one - both must hash the same
        expect(fn_opHash(pinned)).toBe(fn_opHash(GOLDEN_OP));
    });

    it('ignores colours on some missions only', () => {
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const two: any = JSON.parse(JSON.stringify(GOLDEN_OP));
        two.missions.solo.second = { ...two.missions.solo.main, color: '#ff0000' };
        two.missions.solo.main.color = '#00ff00';
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const bare: any = JSON.parse(JSON.stringify(two));
        delete bare.missions.solo.main.color;
        delete bare.missions.solo.second.color;
        expect(fn_opHash(two)).toBe(fn_opHash(bare));
    });

    it('still changes when a hashed field changes', () => {
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
        const other: any = JSON.parse(JSON.stringify(GOLDEN_OP));
        other.missions.solo.main.steps[0].alt = 35;
        expect(fn_opHash(other)).not.toBe(fn_opHash(GOLDEN_OP));
    });
});
