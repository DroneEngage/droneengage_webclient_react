/**
 * MP-0534 — FLT-001 / FLT-002: the editor warns on a mission with no
 * takeoff or no landing. MP-0536: a ground-start mission with no takeoff
 * is a warning at deploy too (de_mavlink adds the hidden takeoff on a
 * copter), never a deploy error. Every FLT row uploads once acknowledged.
 */
import { describe, test, expect } from '@jest/globals';
import {
    fn_verifyOperation, fn_mergeDynamic, fn_deployVerdict, fn_ackKey, DEPLOY_ANCHORS,
} from '../verify/index';
import { FLT_TAKEOFF_RULE, FLT_LAND_RULE } from '../verify/flight';
import type { Operation } from '../types';

const WP = { id: 'w', nav: 'wp', pos: [30.1, 31.1, 50] };
const TK = { id: 't', nav: 'takeoff', alt: 30 };

function fn_op(p_missions: Record<string, unknown>, p_role: Record<string, unknown> = {}): Operation {
    return {
        fileType: 'de_operation',
        schema: 'de.operation/2',
        op: 'mp0534',
        events: { 'stage.go': {} },
        roles: { solo: { count: 1, vehicle: 'copter', ...p_role } },
        missions: { solo: p_missions },
    } as unknown as Operation;
}

const fn_editor = (p_op: Operation) =>
    fn_mergeDynamic(fn_verifyOperation(p_op), p_op, 'sig', null, { running: false, minAnchors: 1 });
const fn_deploy = (p_op: Operation) =>
    fn_mergeDynamic(fn_verifyOperation(p_op), p_op, 'sig', null,
        { running: false, minAnchors: DEPLOY_ANCHORS });
const fn_rule = (p_list: any[], p_rule: string) => p_list.filter((f) => f.rule === p_rule);

describe('MP-0534 — FLT-001 no takeoff', () => {
    test('ground-start mission: a warning that the takeoff is automatic, no deploy error', () => {
        const op = fn_op({ main: { trigger: 'op.start', end: 'rtl', steps: [WP] } });
        const c_ed = fn_rule(fn_editor(op), FLT_TAKEOFF_RULE);
        expect(c_ed).toHaveLength(1);
        expect(c_ed[0].sev).toBe('warning');
        expect(c_ed[0].msg).toContain("mission 'main'");
        expect(c_ed[0].msg).toContain('takes off automatically');
        expect(c_ed[0].data.ground_start).toBe(true);
        expect(c_ed[0].data.deploy_error).toBeUndefined();
        const c_dep = fn_rule(fn_deploy(op), FLT_TAKEOFF_RULE);
        expect(c_dep).toHaveLength(1);
        expect(c_dep[0].sev).toBe('warning');
        // acknowledged like any other warning, the deploy goes through
        const c_verdict = fn_deployVerdict(fn_deploy(op), new Set([fn_ackKey(c_ed[0])]));
        expect(c_verdict.errors.some((e) => e.message.startsWith(FLT_TAKEOFF_RULE))).toBe(false);
        const c_acks = new Set(fn_deploy(op).filter((f) => f.sev === 'warning').map(fn_ackKey));
        expect(fn_deployVerdict(fn_deploy(op), c_acks).ok).toBe(true);
    });

    test('event and manual missions with no takeoff upload with a warning only', () => {
        const op = fn_op({
            main: { trigger: 'op.start', end: 'rtl', steps: [TK, WP] },
            m1: { trigger: { event: 'stage.go' }, end: 'rtl', steps: [WP] },
            m2: { trigger: 'manual', end: 'rtl', steps: [WP] },
        });
        const c_dep = fn_rule(fn_deploy(op), FLT_TAKEOFF_RULE);
        expect(c_dep.map((f) => f.where.mission).sort()).toEqual(['m1', 'm2']);
        expect(c_dep.every((f) => f.sev === 'warning')).toBe(true);
        const c_acks = new Set(fn_deploy(op).filter((f) => f.sev === 'warning').map(fn_ackKey));
        expect(fn_deployVerdict(fn_deploy(op), c_acks).ok).toBe(true);
    });

    test('a ground role with auto_launch gets its takeoff from the compiler', () => {
        const op = fn_op({ main: { trigger: 'op.start', end: 'rtl', steps: [WP] } },
            { start: 'ground', auto_launch: true });
        const c_dep = fn_rule(fn_deploy(op), FLT_TAKEOFF_RULE);
        expect(c_dep).toHaveLength(1);
        expect(c_dep[0].sev).toBe('warning');
    });

    test('a plane role is airborne before its first mission: warning only', () => {
        const op = fn_op({ main: { trigger: 'op.start', end: 'rtl', steps: [WP] } },
            { vehicle: 'plane' });
        const c_dep = fn_rule(fn_deploy(op), FLT_TAKEOFF_RULE);
        expect(c_dep).toHaveLength(1);
        expect(c_dep[0].sev).toBe('warning');
    });

    test('a mission that starts with a takeoff, or has no nav step, is silent', () => {
        const op = fn_op({
            main: { trigger: 'op.start', end: 'rtl', steps: [TK, WP] },
            empty: { trigger: 'manual', end: 'rtl', steps: [] },
        });
        expect(fn_rule(fn_editor(op), FLT_TAKEOFF_RULE)).toHaveLength(0);
    });
});

describe('MP-0534 — FLT-002 no landing', () => {
    test('a mission that ends in a hover with no land or rtl warns', () => {
        const op = fn_op({ main: { trigger: 'op.start', end: 'hold', steps: [TK, WP] } });
        const c_ed = fn_rule(fn_editor(op), FLT_LAND_RULE);
        expect(c_ed).toHaveLength(1);
        expect(c_ed[0].sev).toBe('warning');
        expect(fn_rule(fn_deploy(op), FLT_LAND_RULE)[0].sev).toBe('warning');
    });

    test('an rtl or land end, or a land step, is silent', () => {
        const op = fn_op({
            a: { trigger: 'op.start', end: 'rtl', steps: [TK, WP] },
            b: { trigger: 'manual', end: 'hold', steps: [WP, { id: 'l', nav: 'land', pos: [30.1, 31.1] }] },
            c: { trigger: 'manual', end: 'land', steps: [WP] },
        });
        expect(fn_rule(fn_editor(op), FLT_LAND_RULE)).toHaveLength(0);
    });
});
