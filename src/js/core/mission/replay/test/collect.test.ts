/**
 * TASK-P6-08 — collect.ts tests: the de_journal / de_package wire shapes
 * (upload name + meta + doc), listing filters (kind + meta.run), the
 * package-row -> unit roster, and loaded-row -> journal doc extraction.
 */
import {
    REPLAY_JOURNAL_KIND, REPLAY_PACKAGE_KIND, REPLAY_OPGRAPH_KIND,
    fn_journalName, fn_journalMeta, fn_journalDoc,
    fn_journalExtent, fn_journalTq,
    fn_rowRun, fn_rowsForRun, fn_runsInRows,
    fn_unitsFromPackageRows, fn_journalRowUnit, fn_journalDocFromRow,
    fn_opgraphForHash, fn_opsnapMissionId, fn_opgraphMissionId, fn_shortHash,
} from '../collect';

// jest injects describe/test/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toHaveLength(expected: number): void;
    toContain(expected: unknown): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toBeNull(): void };
};
/* eslint-enable no-unused-vars */

const LINES = [
    '5000000 READY - - RUN boot',
    '5000500 RUNNING search - CLOCK tq=2 err_ms=50 fleet_minus_unix_ms=100',
    '5001000 RUNNING search 1 EMIT emit e1',
];

describe('journal upload shaping', () => {
    test('name is "<op> <run short> <unit>"', () => {
        expect(fn_journalName('sar', 'abcdef01-2345-6789', 'uav1'))
            .toBe('sar abcdef01 uav1');
        expect(fn_journalName('op', 'run1', 'gcs')).toBe('op run1 gcs');
    });

    test('meta carries op/run/unit/role/t0/t1/lines/clock', () => {
        const meta = fn_journalMeta({
            op: 'sar', run: 'r1', unit: 'u1', role: 'scout', lines: LINES,
        });
        expect(meta).toEqual({
            op: 'sar', run: 'r1', unit: 'u1', role: 'scout',
            t0: 5000000, t1: 5001000, lines: 3, clock: 2,
        });
    });

    test('an unsynced journal reports clock 0; empty fields drop out', () => {
        const meta = fn_journalMeta({ op: 'o', run: 'r', unit: 'u', lines: [] });
        expect(meta.clock).toBe(0);
        expect(meta.t0).toBeUndefined();
        expect(meta.lines).toBe(0);
    });

    test('doc carries lines/run/unit plus optional hashes and thumbs', () => {
        const d = fn_journalDoc({
            lines: LINES, run: 'r1', unit: 'u1',
            op_hash: 'sha256:x', pkg_hash: 'sha256:y',
        });
        expect(d.lines).toEqual(LINES);
        expect(d.op_hash).toBe('sha256:x');
        expect(d.pkg_hash).toBe('sha256:y');
        const g = fn_journalDoc({
            lines: LINES, run: 'r1', unit: 'gcs',
            thumbs: [{ party: 'u1', ts: 1, lat: 1, lng: 2, desc: 'photo' }],
        });
        expect(g.thumbs).toHaveLength(1);
        // empty/absent optionals never serialise
        const bare = fn_journalDoc({ lines: LINES, run: 'r', unit: 'u' });
        expect(bare.op_hash).toBeUndefined();
        expect(bare.thumbs).toBeUndefined();
    });

    test('extent + tq ignore unparseable lines', () => {
        expect(fn_journalExtent(['junk', '5000000 X - - RUN b'])).toEqual({ t0: 5000000, t1: 5000000 });
        expect(fn_journalExtent([])).toBeNull();
        expect(fn_journalTq([
            '1 - - - CLOCK tq=1 fleet_minus_unix_ms=0',
            '2 - - - CLOCK tq=2 fleet_minus_unix_ms=9',
        ])).toBe(2);
    });
});

describe('listing filters', () => {
    const ROWS = [
        { missionId: 'm1', kind: REPLAY_JOURNAL_KIND, unitId: 'u1', meta: { run: 'r1', unit: 'u1' } },
        { missionId: 'm2', kind: REPLAY_JOURNAL_KIND, unitId: 'u2', meta: { run: 'r1', unit: 'u2' } },
        { missionId: 'm3', kind: REPLAY_JOURNAL_KIND, unitId: 'u1', meta: { run: 'r2', unit: 'u1' } },
        { missionId: 'm4', kind: REPLAY_PACKAGE_KIND, unitId: 'u1', meta: { run: 'r1', role: 'scout', hash: 'h1', op: 'sar', op_hash: 'oh' } },
        { missionId: 'm5', kind: REPLAY_PACKAGE_KIND, unitId: 'u2', meta: { run: 'r1', role: 'sdr', hash: 'h2', op: 'sar', op_hash: 'oh' } },
        { missionId: 'm6', kind: 'de_plan', unitId: 'u1', meta: {} },
        { missionId: 'm7', kind: REPLAY_JOURNAL_KIND, unitId: 'u3' },   // no meta
    ];

    test('fn_rowsForRun filters kind + meta.run', () => {
        const j = fn_rowsForRun(ROWS, REPLAY_JOURNAL_KIND, 'r1');
        expect(j.map((r) => r.missionId)).toEqual(['m1', 'm2']);
        const p = fn_rowsForRun(ROWS, REPLAY_PACKAGE_KIND, 'r1');
        expect(p.map((r) => r.missionId)).toEqual(['m4', 'm5']);
    });

    test('fn_runsInRows lists each run once, in row order', () => {
        expect(fn_runsInRows(ROWS, REPLAY_JOURNAL_KIND)).toEqual(['r1', 'r2']);
    });

    test('fn_unitsFromPackageRows rebuilds the roster (later row wins)', () => {
        const units = fn_unitsFromPackageRows(ROWS, 'r1');
        expect(units.map((u) => `${u.unit}:${u.role}`))
            .toEqual(['u1:scout', 'u2:sdr']);
        expect(units[0].pkg_hash).toBe('h1');
        expect(units[0].op).toBe('sar');
        expect(units[0].op_hash).toBe('oh');
        // a dup row for the same unit replaces the earlier one
        const dup = fn_unitsFromPackageRows([...ROWS,
            { missionId: 'm8', kind: REPLAY_PACKAGE_KIND, unitId: 'u1',
              meta: { run: 'r1', role: 'recon', hash: 'h9' } }], 'r1');
        expect(dup.find((u) => u.unit === 'u1')!.role).toBe('recon');
    });

    test('journal row unit prefers meta.unit, falls back to unitId', () => {
        expect(fn_journalRowUnit(ROWS[0])).toBe('u1');
        expect(fn_journalRowUnit(ROWS[6])).toBe('u3');
        expect(fn_rowRun(ROWS[6])).toBeNull();
    });

    test('fn_journalDocFromRow validates the loaded doc', () => {
        expect(fn_journalDocFromRow({ data: { lines: ['x'], unit: 'u1', run: 'r1' } })!.lines)
            .toEqual(['x']);
        expect(fn_journalDocFromRow({ data: { unit: 'u1' } })).toBeNull();
        expect(fn_journalDocFromRow(null)).toBeNull();
        expect(fn_journalDocFromRow({ data: 'string' })).toBeNull();
    });
});

describe('TASK-SG-02 — fn_opgraphForHash', () => {
    const ROWS = [
        // a de_operation snapshot row shares the hash but is a different kind
        { missionId: 's1', kind: 'de_operation', unitId: '_general_',
          meta: { op: 'sar', op_hash: 'sha256:g1', run: 'r1' } },
        { missionId: 'g1', kind: REPLAY_OPGRAPH_KIND, unitId: '_general_',
          meta: { op: 'sar', op_hash: 'sha256:g1', schema: 'de.opgraph/1' } },
        { missionId: 'g2', kind: REPLAY_OPGRAPH_KIND, unitId: '_general_',
          meta: { op: 'sar', op_hash: 'sha256:g2', schema: 'de.opgraph/1', pkgs: true } },
        { missionId: 'g3', kind: REPLAY_OPGRAPH_KIND, unitId: '_general_' },  // no meta
        { missionId: 'm6', kind: 'de_plan', unitId: 'u1', meta: { op_hash: 'sha256:g1' } },
    ];

    test('finds the de_opgraph row whose meta.op_hash matches', () => {
        expect(fn_opgraphForHash(ROWS, 'sha256:g1')!.missionId).toBe('g1');
        expect(fn_opgraphForHash(ROWS, 'sha256:g2')!.meta!.pkgs).toBe(true);
    });

    test('returns null for an unknown hash, ignores other kinds and meta-less rows', () => {
        expect(fn_opgraphForHash(ROWS, 'sha256:none')).toBeNull();
        expect(fn_opgraphForHash([], 'sha256:g1')).toBeNull();
    });
});

describe('TASK-SG-02/03 — deterministic artifact ids + the hash short form', () => {
    test('the snapshot/graph ids derive from op_hash — one row per op version', () => {
        expect(fn_opsnapMissionId('sha256:abc123def456')).toBe('sg-op-abc123def456');
        expect(fn_opgraphMissionId('sha256:abc123def456')).toBe('sg-graph-abc123def456');
        // a bare hash (no prefix) also works
        expect(fn_opsnapMissionId('abc123')).toBe('sg-op-abc123');
    });

    test('fn_shortHash strips the prefix and keeps 8 chars', () => {
        expect(fn_shortHash('sha256:abcdef0123456789')).toBe('abcdef01');
        expect(fn_shortHash('xyz')).toBe('xyz');
    });
});
