/**
 * TASK-06 — compileSegments.test.ts
 *
 * Golden assertions for the segmented multi-mission layout: concatenated
 * segments each terminated by the TASK-03 end block, branch compilation
 * (gate-with-two-exits encoding + pass-2 target resolution), the
 * dead-companion sequential walk, and the >600-item storage warning.
 */
import { compileOperation, CompileResult } from '../compile';
import * as M from '../mavConst';
import type { ManifestRow, MissionSegment } from '../types';

/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeGreaterThan(expected: number): void;
    not: { toBe(expected: unknown): void; toEqual(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

const WP = (id: string, lat: number, lng: number, alt: number) =>
    ({ id, nav: 'wp', pos: [lat, lng, alt] });

/**
 * Three-mission library, SAR-shaped:
 *   a (op.start): two wps then branch on person.candidate -> b | standby
 *   b (event):    guided goto + unlimited loiter
 *   c (manual):   wp then rtl, short land backstop
 * Layout: a=1..6, b=7..12, c=13..17.
 */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function opSeg(): any {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 't',
        roles: { r: { count: 1 } },
        events: { 'person.candidate': {}, 'search.done': {} },
        missions: {
            r: {
                a: {
                    trigger: 'op.start', end: 'hold',
                    steps: [
                        WP('w1', 30, 31, 50),
                        WP('w2', 30.01, 31.01, 50),
                        {
                            id: 'b1',
                            branch: { if_event: 'person.candidate', then: 'b', else: 'standby' },
                            timeout: 60, on_timeout: 'else',
                        },
                    ],
                },
                b: {
                    trigger: { event: 'person.candidate' }, end: 'hold',
                    steps: [
                        { id: 'g', nav: 'guided', pos: [30.02, 31.02, 60] },
                        { id: 'l', nav: 'loiter', pos: [30.02, 31.02, 60], unlim: true },
                    ],
                },
                c: {
                    trigger: 'manual', end: 'rtl',
                    end_backstop: { timeout: 60, then: 'land' },
                    steps: [WP('w', 30.03, 31.03, 40), { id: 'r', nav: 'rtl' }],
                },
            },
        },
    };
}

function compile(op: unknown, vehicle: 'copter' | 'plane' | 'rover' = 'copter'): CompileResult {
    return compileOperation(op, { role: 'r', vehicle });
}

function row(res: CompileResult, kind: string, mission?: string): ManifestRow | undefined {
    return res.package?.manifest.find(
        (r) => r.kind === kind && (mission === undefined || r.mission === mission));
}

/**
 * Dead-companion walk: follow fc_items sequentially from segment.start
 * with no supervisor jumps. NAV/DO items complete or time out and advance
 * seq; RTL/LAND or an unbounded hold (guard) terminate the walk. The walk
 * must terminate and must never step past segment.end.
 */
function deadWalk(res: CompileResult, mid: string): string {
    const pkg = res.package;
    if (pkg === undefined) return 'no package';
    const seg = (pkg.missions[mid] as MissionSegment).segment;
    let seq = seg.start;
    for (let i = 0; i < 10000; ++i) {
        if (seq > seg.end) return `escaped segment at seq ${seq}`;
        const item = pkg.fc_items[seq - 1];
        if (item === undefined) return `fell off the end at seq ${seq}`;
        if (item.c === M.MAV_CMD_NAV_RETURN_TO_LAUNCH || item.c === M.MAV_CMD_NAV_LAND) return 'terminal';
        if (item.c === M.MAV_CMD_NAV_LOITER_UNLIM) return 'terminal';
        if (item.c === M.MAV_CMD_NAV_DELAY && item.mv[0] >= 86400) return 'terminal';
        seq += 1;
    }
    return 'walk did not terminate';
}

/* ------------------------------------------------------------------ *
 *  Segment layout                                                      *
 * ------------------------------------------------------------------ */

describe('segment layout', () => {
    it('segments are contiguous, non-overlapping, each ends at end.guard', () => {
        const res = compile(opSeg());
        expect(res.ok).toBe(true);
        const pkg = res.package;
        const segs = Object.keys(pkg?.missions ?? {}).map((id) => ({
            id,
            start: (pkg?.missions[id] as MissionSegment).segment.start ?? -1,
            end: (pkg?.missions[id] as MissionSegment).segment.end ?? -1,
        }));
        expect(segs.map((s) => [s.id, s.start, s.end])).toEqual([
            ['a', 1, 6], ['b', 7, 12], ['c', 13, 17],
        ]);
        for (const s of segs) {
            // each segment ends in its unbounded guard; starts on a NAV item
            expect(pkg?.manifest.find((r) => r.seq === s.end)?.kind).toBe('end.guard');
            expect((pkg?.fc_items[s.start - 1].c ?? 0) < M.MAV_CMD_NAV_LAST).toBe(true);
        }
        // end.guard is an unbounded hold (copter LOITER_UNLIM)
        for (const s of segs) {
            expect(pkg?.fc_items[s.end - 1].c).toBe(M.MAV_CMD_NAV_LOITER_UNLIM);
        }
    });

    it('end_state and end_backstop propagate per mission', () => {
        const res = compile(opSeg());
        const pkg = res.package;
        expect(pkg?.missions.a.end_state).toBe('hold');
        expect((pkg?.missions.a as MissionSegment).end_backstop).toEqual({ timeout: 300, then: 'rtl' });
        expect(pkg?.missions.c.end_state).toBe('rtl');
        expect((pkg?.missions.c as MissionSegment).end_backstop).toEqual({ timeout: 60, then: 'land' });
        // c's end.contingency is a LAND (its backstop.then), a's is RTL
        expect(pkg?.fc_items[(pkg.missions.c as MissionSegment).segment.end - 2].c).toBe(M.MAV_CMD_NAV_LAND);
        expect(pkg?.fc_items[(pkg.missions.a as MissionSegment).segment.end - 2].c).toBe(M.MAV_CMD_NAV_RETURN_TO_LAUNCH);
    });

    it('emit as a later mission\'s first step anchors inside its own segment', () => {
        const op = opSeg();
        op.missions.r.d = {
            trigger: 'manual', end: 'hold',
            steps: [{ id: 'e', emit: 'search.done' }, WP('w', 30.04, 31.04, 50)],
        };
        const res = compile(op);
        expect(res.ok).toBe(true);
        const emit = row(res, 'emit', 'd');
        expect(emit?.at_seq).toBe((res.package?.missions.d as MissionSegment).segment.start);
        expect(emit?.on).toBe('start');
    });
});

/* ------------------------------------------------------------------ *
 *  Branch encoding                                                     *
 * ------------------------------------------------------------------ */

describe('branch compilation', () => {
    it('hold row carries if_event, timeout, on_timeout and resolved exits', () => {
        const res = compile(opSeg());
        expect(res.ok).toBe(true);
        // a: wp=1, wp=2, branch.hold=3 (no approach — inherits w2 pos, 'else'
        // has no contingency), end block=4..6
        expect(row(res, 'branch.hold')).toEqual({
            seq: 3, mission: 'a', step: 'b1', kind: 'branch.hold',
            if_event: 'person.candidate', timeout: 60, on_timeout: 'else',
            then: 'b', then_seq: 7, else: 'standby', else_seq: 4,
        });
    });

    it('then_seq / else_seq always point at NAV items', () => {
        const res = compile(opSeg());
        const pkg = res.package;
        const seqs = (pkg?.manifest ?? [])
            .filter((r) => r.kind === 'branch.hold')
            .flatMap((r) => [r.then_seq, r.else_seq])
            .filter((s): s is number => typeof s === 'number');
        expect(seqs.length).toBe(2);
        const bad = seqs.filter((seq) => (pkg?.fc_items[seq - 1].c ?? 0) >= M.MAV_CMD_NAV_LAST);
        expect(bad).toEqual([]);
    });

    it('on_timeout:"else" — no contingency item; hold falls through to end.hold', () => {
        const res = compile(opSeg());
        expect(row(res, 'branch.contingency')).toBe(undefined);
        const hold = row(res, 'branch.hold');
        // the item right after the hold is mission a's end.hold
        expect(res.package?.manifest.find((r) => r.seq === (hold?.seq ?? 0) + 1)?.kind).toBe('end.hold');
        expect(res.package?.fc_items[(hold?.seq ?? 1)].c).toBe(M.MAV_CMD_NAV_LOITER_TIME);
    });

    it('on_timeout rtl/land — branch.contingency item after the hold', () => {
        const op = opSeg();
        op.missions.r.a.steps[2].on_timeout = 'land';
        const res = compile(op);
        const cont = row(res, 'branch.contingency');
        expect(cont?.seq).toBe((row(res, 'branch.hold')?.seq ?? 0) + 1);
        expect(res.package?.fc_items[(cont?.seq ?? 1) - 1].c).toBe(M.MAV_CMD_NAV_LAND);
    });

    it('explicit different pos emits a branch.approach waypoint first', () => {
        const op = opSeg();
        op.missions.r.a.steps[2].pos = [30.05, 31.05, 70];
        const res = compile(op);
        const app = row(res, 'branch.approach');
        expect(app?.seq).toBe((row(res, 'branch.hold')?.seq ?? 0) - 1);
        expect(res.package?.fc_items[(app?.seq ?? 1) - 1].mv.slice(4)).toEqual([30.05, 31.05, 70]);
    });

    it('then:"standby" resolves to the owning mission\'s end.hold', () => {
        const op = opSeg();
        op.missions.r.a.steps[2].branch = { if_event: 'person.candidate', then: 'standby', else: 'b' };
        const res = compile(op);
        const hold = row(res, 'branch.hold');
        expect(hold?.then_seq).toBe(4);
        expect(hold?.else_seq).toBe(7);
    });

    it('backward reference: branch to an already-compiled mission', () => {
        const op = opSeg();
        op.missions.r.b.steps.push({
            id: 'b2', branch: { if_event: 'search.done', then: 'a', else: 'standby' },
            timeout: 30, on_timeout: 'else',
        });
        const res = compile(op);
        expect(res.ok).toBe(true);
        const bHold = res.package?.manifest.find((r) => r.kind === 'branch.hold' && r.mission === 'b');
        expect(bHold?.then_seq).toBe(1);           // a's segment.start
        expect(bHold?.else_seq).toBe(11);          // b's end.hold (7,8,9, hold 10, end 11)
    });

    it('gate release never escapes its segment — last-step gate releases to end.hold', () => {
        const op = opSeg();
        op.missions.r.c.steps = [
            WP('w', 30.03, 31.03, 40),
            { id: 'g', gate: { event: 'person.candidate' }, timeout: 30, on_timeout: 'rtl' },
        ];
        const res = compile(op);
        const segC = (res.package?.missions.c as MissionSegment).segment;
        const hold = res.package?.manifest.find((r) => r.kind === 'gate.hold' && r.mission === 'c');
        const rv = hold?.release;
        const release = typeof rv === 'number' ? rv : -1;
        expect(release >= (segC?.start ?? 0) && release <= (segC?.end ?? -1)).toBe(true);
        expect(row(res, 'end.hold', 'c')?.seq).toBe(release);
    });
});

/* ------------------------------------------------------------------ *
 *  Dead-companion walk                                                 *
 * ------------------------------------------------------------------ */

describe('dead-companion walk-through', () => {
    it('every segment terminates at RTL/LAND or a guard hold — never escapes', () => {
        const res = compile(opSeg());
        expect(res.ok).toBe(true);
        for (const mid of ['a', 'b', 'c']) {
            expect(deadWalk(res, mid)).toBe('terminal');
        }
    });

    it('also holds for a branch with rtl contingency', () => {
        const op = opSeg();
        op.missions.r.a.steps[2].on_timeout = 'rtl';
        const res = compile(op);
        for (const mid of ['a', 'b', 'c']) {
            expect(deadWalk(res, mid)).toBe('terminal');
        }
    });
});

/* ------------------------------------------------------------------ *
 *  Size check                                                          *
 * ------------------------------------------------------------------ */

describe('fc_items size check', () => {
    it('>600 items warns, does not error', () => {
        const steps = Array.from({ length: 601 }, (_, i) => WP(`w${i}`, 30 + i * 0.0001, 31, 50));
        const res = compile({
            fileType: 'de_operation', schema: 'de.operation/2', op: 't',
            roles: { r: { count: 1 } },
            missions: { r: { m1: { trigger: 'manual', steps, end: 'hold' } } },
        });
        expect(res.ok).toBe(true);
        expect(res.package?.fc_items.length).toBeGreaterThan(600);
        expect(res.warnings.some((w) => w.path === 'fc_items' && w.message.includes('storage limits'))).toBe(true);
    });

    it('<=600 items stays quiet', () => {
        const res = compile(opSeg());
        expect(res.warnings.some((w) => w.message.includes('storage limits'))).toBe(false);
    });
});
