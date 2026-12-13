/**
 * P4A-09 — binding.test.ts
 *
 * The fit rules: vehicle class vs role.vehicle (incl. static), the sensor-
 * mission rule for static units, requires namespaces (+ payload owner),
 * counts, duplicate/mixed-class binding errors, greedy Suggest and the
 * arming exemption (S12).
 */
import {
    fn_roleCountRange, fn_vehicleFitsRole, fn_validateBinding,
    fn_suggestBinding, fn_roleVehicleClass, fn_roleMissions,
    fn_roleAllSensor, fn_roleNeedsArm, fn_bindingReplace,
} from '../binding';
import type { Operation } from '../../types';
import type { DeployVehicle } from '../deployTypes';

// jest injects describe/it/expect at runtime; no @types/jest is installed
// and @jest/globals drags in the broken @types/node (see tsconfig "types": []).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: unknown) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toContain(expected: unknown): void;
    not: { toBe(expected: unknown): void; toBeUndefined(): void; toContain(e: unknown): void };
};
/* eslint-enable no-unused-vars */

/* eslint-disable @typescript-eslint/no-explicit-any */

const NAV_MISSION = { trigger: 'op.start', steps: [{ nav: { takeoff: { alt: 10 } } }], end: 'hold' };
const SENSOR_MISSION = { trigger: 'op.start', steps: [{ do: 'camera.snap' }], end: 'hold' };
const SENSOR_MISSION2 = { trigger: 'manual', steps: [{ do: 'camera.snap' }], end: 'hold' };

function mkOp(roles: Record<string, unknown>, missions: Record<string, unknown>): any {
    return {
        fileType: 'de_operation', schema: 'de.operation/2', op: 'rescue',
        roles, events: {}, missions,
    };
}

function mkV(party: string, over: Partial<DeployVehicle> = {}): DeployVehicle {
    return {
        party, name: party, online: true, isStatic: false,
        vehicleClass: 'copter', caps: {}, armed: false,
        ...over,
    };
}

const capEntry = (module: string): any => ({ ch: 'x', module, ver: '1', advert: { schema: 'de.cap/1', ns: 'x', module, ver: '1' } });

describe('fn_roleCountRange', () => {
    it('int count means exactly n; {min,max} passes through', () => {
        expect(fn_roleCountRange(2)).toEqual({ min: 2, max: 2 });
        expect(fn_roleCountRange({ min: 1, max: 3 })).toEqual({ min: 1, max: 3 });
        expect(fn_roleCountRange(undefined)).toEqual({ min: 1, max: 1 });
    });
});

describe('fn_vehicleFitsRole - vehicle type', () => {
    const op = mkOp(
        { cop: { count: 1, vehicle: 'copter' }, anyR: { count: 1, vehicle: 'any' },
          stat: { count: 1, vehicle: 'static' } },
        { cop: { m: NAV_MISSION }, anyR: { m: NAV_MISSION }, stat: { m: SENSOR_MISSION } },
    ) as Operation;

    it('a copter fits a copter role and an any role but not static', () => {
        const v = mkV('U1');
        expect(fn_vehicleFitsRole(op, 'cop', v, {}).fit).toBe(true);
        expect(fn_vehicleFitsRole(op, 'anyR', v, {}).fit).toBe(true);
        const f = fn_vehicleFitsRole(op, 'stat', v, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'type' && !r.ok)).toBe(true);
    });

    it('a static unit fits only static/any roles', () => {
        const v = mkV('S1', { isStatic: true, vehicleClass: 'static' });
        expect(fn_vehicleFitsRole(op, 'stat', v, {}).fit).toBe(true);
        expect(fn_vehicleFitsRole(op, 'cop', v, {}).fit).toBe(false);
    });

    it('a static unit needs an all-sensor role even when the role is any/static', () => {
        const bad = mkOp({ stat: { count: 1, vehicle: 'static' } },
                         { stat: { m: NAV_MISSION } }) as Operation;
        const v = mkV('S1', { isStatic: true, vehicleClass: 'static' });
        const f = fn_vehicleFitsRole(bad, 'stat', v, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'sensor' && !r.ok)).toBe(true);
    });

    it('unknown vehicle type does not fit', () => {
        const v = mkV('U2', { vehicleClass: undefined });
        expect(fn_vehicleFitsRole(op, 'anyR', v, {}).fit).toBe(false);
    });

    it('an offline unit does not fit', () => {
        const v = mkV('U3', { online: false });
        const f = fn_vehicleFitsRole(op, 'cop', v, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'offline' && !r.ok)).toBe(true);
    });
});

describe('fn_vehicleFitsRole - capabilities', () => {
    const op = mkOp(
        { cam: { count: 1, vehicle: 'any', requires: ['camera', 'payload'] } },
        { cam: { m: SENSOR_MISSION } },
    ) as Operation;

    it('missing namespaces fail with the ns name', () => {
        const v = mkV('U1', { caps: {} });
        const f = fn_vehicleFitsRole(op, 'cam', v, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.filter((r) => r.code === 'caps' && !r.ok).length).toBe(2);
    });

    it('present namespaces fit; payload shows the owner module', () => {
        const v = mkV('U1', { caps: { camera: capEntry('cam_mod'), payload: capEntry('gpio') } });
        const f = fn_vehicleFitsRole(op, 'cam', v, {});
        expect(f.fit).toBe(true);
        expect(f.reasons.some((r) => r.code === 'caps' && r.ok && r.text === 'payload owner: gpio')).toBe(true);
    });

    it('a cam-scoped member satisfies a bare requires (MP-0215 family)', () => {
        const scoped = mkOp(
            { scout: { count: 1, vehicle: 'any', requires: ['camera', 'visual_tracker'] } },
            { scout: { m: SENSOR_MISSION } },
        ) as Operation;
        const v = mkV('U1', { caps: { camera: capEntry('cam'), visual_tracker_cam1: capEntry('ai') } });
        const f = fn_vehicleFitsRole(scoped, 'scout', v, {});
        expect(f.fit).toBe(true);
        const check = fn_validateBinding(scoped, { scout: ['U1'] }, [v]);
        expect(check.errors.filter((e) => e.message.includes('visual_tracker')).length).toBe(0);
    });

    it('a prefix-similar but different namespace does not satisfy requires', () => {
        const scoped = mkOp(
            { scout: { count: 1, vehicle: 'any', requires: ['visual_tracker'] } },
            { scout: { m: SENSOR_MISSION } },
        ) as Operation;
        const noMatch = mkV('U1', { caps: { visual_track: capEntry('m'), other: capEntry('m') } });
        const f = fn_vehicleFitsRole(scoped, 'scout', noMatch, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'caps' && !r.ok && r.text === "missing 'visual_tracker'")).toBe(true);
        const dropped = mkV('U1', { caps: { visual_tracker_cam1: null as any } });
        expect(fn_vehicleFitsRole(scoped, 'scout', dropped, {}).fit).toBe(false);
    });

    it("AN-0122 — a role requiring 'phone' fails a unit with no phone advert", () => {
        const op = mkOp(
            { ph: { count: 1, vehicle: 'static', requires: ['phone'] } },
            { ph: { m: { trigger: 'op.start', steps: [{ do: 'phone.screen' }], end: 'hold' } } },
        ) as Operation;
        const noPhone = mkV('U1', { isStatic: true, vehicleClass: 'static', caps: {} });
        const f = fn_vehicleFitsRole(op, 'ph', noPhone, {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'caps' && !r.ok
            && r.text === "missing 'phone'")).toBe(true);
        const check = fn_validateBinding(op, { ph: ['U1'] }, [noPhone]);
        expect(check.ok).toBe(false);
        expect(check.errors.some((e) => e.message.includes("missing 'phone'"))).toBe(true);
        // the same role fits a unit that advertises 'phone'
        const phone = mkV('P1', { isStatic: true, vehicleClass: 'static',
            caps: { phone: capEntry('andruav_phone') } });
        expect(fn_validateBinding(op, { ph: ['P1'] }, [phone]).ok).toBe(true);
    });

    it('a busy unit (running another op) does not fit; same op is rebindable', () => {
        const v = mkV('U1', { caps: { camera: capEntry('m'), payload: capEntry('g') },
                              busyOp: 'other-op', busyState: 'RUNNING' });
        expect(fn_vehicleFitsRole(op, 'cam', v, {}).fit).toBe(false);
        const same = mkV('U1', { caps: { camera: capEntry('m'), payload: capEntry('g') },
                                 busyOp: 'rescue', busyState: 'READY' });
        expect(fn_vehicleFitsRole(op, 'cam', same, {}).fit).toBe(true);
    });

    it('P6-05 — a unit that lists package schemas without the role schema fails fit', () => {
        const c_caps = { camera: capEntry('m'), payload: capEntry('g') };
        const old = mkV('U1', { caps: c_caps, pkgSchemas: ['de.package/2', 'de.package/2.1'] });
        const f = fn_vehicleFitsRole(op, 'cam', old, {}, 'de.package/2.2');
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'schema' && !r.ok)).toBe(true);
        const ok = mkV('U1', { caps: c_caps, pkgSchemas: ['de.package/2.1', 'de.package/2.2'] });
        expect(fn_vehicleFitsRole(op, 'cam', ok, {}, 'de.package/2.2').fit).toBe(true);
        // an unreported list shows 'unknown' and never blocks
        const silent = mkV('U1', { caps: c_caps });
        const g = fn_vehicleFitsRole(op, 'cam', silent, {}, 'de.package/2.2');
        expect(g.fit).toBe(true);
        expect(g.reasons.some((r) => r.code === 'schema' && r.ok)).toBe(true);
    });

    it('MP-0509 — the schema check reads the role package schema, not a fixed 2.2', () => {
        const c_caps = { camera: capEntry('m'), payload: capEntry('g') };
        // a role compiling to de.package/2.6 does not fit a unit that
        // stops at 2.5 — and the reason names 2.6
        const old = mkV('U1', { caps: c_caps,
            pkgSchemas: ['de.package/2', 'de.package/2.5'] });
        const f = fn_vehicleFitsRole(op, 'cam', old, {}, 'de.package/2.6');
        expect(f.fit).toBe(false);
        const c_schema = f.reasons.find((r) => r.code === 'schema');
        expect(c_schema?.ok).toBe(false);
        expect(c_schema?.text).toContain('de.package/2.6');
        // a unit with no pkgSchemas fits; the text says the schema is
        // unknown and the unit can have an older supervisor
        const silent = mkV('U1', { caps: c_caps });
        const g = fn_vehicleFitsRole(op, 'cam', silent, {}, 'de.package/2.6');
        expect(g.fit).toBe(true);
        const c_unknown = g.reasons.find((r) => r.code === 'schema');
        expect(c_unknown?.ok).toBe(true);
        expect(c_unknown?.text).toContain('unknown');
        expect(c_unknown?.text).toContain('older supervisor');
    });
});

describe('fn_vehicleFitsRole - autopilot (MP-0509)', () => {
    const op = mkOp(
        { cop: { count: 1, vehicle: 'copter' }, stat: { count: 1, vehicle: 'static' } },
        { cop: { m: NAV_MISSION }, stat: { m: SENSOR_MISSION } },
    ) as Operation;

    it('autopilot 12 (PX4) on a flying role fails with the PX4 text', () => {
        const v = mkV('U1', { autopilot: 12 });
        const f = fn_vehicleFitsRole(op, 'cop', v, {});
        expect(f.fit).toBe(false);
        const c_ap = f.reasons.find((r) => r.code === 'autopilot');
        expect(c_ap?.ok).toBe(false);
        expect(c_ap?.text).toBe('PX4 is not supported by mission v2');
    });

    it('autopilot 3 and 0 fit; other ids fail', () => {
        expect(fn_vehicleFitsRole(op, 'cop', mkV('U1', { autopilot: 3 }), {}).fit).toBe(true);
        expect(fn_vehicleFitsRole(op, 'cop', mkV('U1', { autopilot: 0 }), {}).fit).toBe(true);
        const f = fn_vehicleFitsRole(op, 'cop', mkV('U1', { autopilot: 4 }), {});
        expect(f.fit).toBe(false);
        expect(f.reasons.some((r) => r.code === 'autopilot' && !r.ok)).toBe(true);
    });

    it('a static unit gets no autopilot reason', () => {
        const v = mkV('S1', { isStatic: true, vehicleClass: 'static', autopilot: 12 });
        const f = fn_vehicleFitsRole(op, 'stat', v, {});
        expect(f.reasons.some((r) => r.code === 'autopilot')).toBe(false);
        // an unreported autopilot stays silent too
        const g = fn_vehicleFitsRole(op, 'cop', mkV('U2'), {});
        expect(g.reasons.some((r) => r.code === 'autopilot')).toBe(false);
    });
});

describe('fn_validateBinding', () => {
    const op = mkOp(
        { cop: { count: { min: 1, max: 2 }, vehicle: 'copter' },
          spot: { count: 1, vehicle: 'any' } },
        { cop: { m: NAV_MISSION }, spot: { m: SENSOR_MISSION } },
    ) as Operation;

    const copters = [mkV('U1'), mkV('U2'), mkV('U3')];

    it('enforces min/max counts', () => {
        const r0 = fn_validateBinding(op, { cop: [], spot: [] }, copters);
        expect(r0.ok).toBe(false);
        const r3 = fn_validateBinding(op, { cop: ['U1', 'U2', 'U3'], spot: ['U1'] }, copters);
        expect(r3.ok).toBe(false);
    });

    it('rejects a party bound to two roles', () => {
        const r = fn_validateBinding(op, { cop: ['U1'], spot: ['U1'] }, copters);
        expect(r.ok).toBe(false);
        expect(r.errors.some((e) => e.message.indexOf('also bound') >= 0)).toBe(true);
    });

    it('rejects mixed classes within a role', () => {
        const mixed = [mkV('U1'), mkV('U2', { vehicleClass: 'plane' }), mkV('U4', { isStatic: true, vehicleClass: 'static' })];
        const r = fn_validateBinding(op, { cop: ['U1', 'U2'], spot: ['U4'] }, mixed);
        expect(r.ok).toBe(false);
        expect(r.errors.some((e) => e.message.indexOf('one class') >= 0)).toBe(true);
    });

    it('a clean binding passes and resolves the role class', () => {
        const r = fn_validateBinding(op, { cop: ['U1', 'U2'], spot: ['U4'] },
            [...copters, mkV('U4', { isStatic: true, vehicleClass: 'static' })]);
        // spot is 'any' with a static unit over a sensor-only role -> fits
        expect(r.ok).toBe(true);
        expect(r.roleClass['cop']).toBe('copter');
        expect(r.partyRole['U1']).toBe('cop');
    });
});

describe('fn_suggestBinding', () => {
    it('P6-05 — fills roles up to MIN only, never sharing a vehicle', () => {
        const op = mkOp(
            { cop: { count: { min: 1, max: 3 }, vehicle: 'copter' },
              spot: { count: 1, vehicle: 'static' } },
            { cop: { m: NAV_MISSION }, spot: { m: SENSOR_MISSION } },
        ) as Operation;
        const vehicles = [
            mkV('S1', { isStatic: true, vehicleClass: 'static' }),
            mkV('U1'), mkV('U2'), mkV('U3'),
        ];
        const b = fn_suggestBinding(op, vehicles);
        expect(b['cop']).toEqual(['U1']);          // min 1 — the operator adds U2/U3 by hand
        expect(b['spot']).toEqual(['S1']);
    });

    it('P6-05 — a vehicle fitting two roles cannot starve the scarcer one', () => {
        // U1 fits both roles and is listed first; the scarcest-first
        // matching must leave it (or move it) so 'cam' still reaches min
        const op = mkOp(
            { fly: { count: 1, vehicle: 'copter' },
              cam: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            { fly: { m: NAV_MISSION }, cam: { m: SENSOR_MISSION } },
        ) as Operation;
        const camEntry = capEntry('cam_mod');
        const vehicles = [
            mkV('U1', { caps: { camera: camEntry } }),   // fits both roles
            mkV('U2'),                                    // fly only
        ];
        const b = fn_suggestBinding(op, vehicles);
        expect(b['cam']).toEqual(['U1']);
        expect(b['fly']).toEqual(['U2']);
    });

    it('P6-05 — relocations let a shared vehicle unblock a stuck role', () => {
        // 'lead' declared first and takes U1 greedily under the old
        // algorithm; matching must hand U1 to 'escort' (only it fits)
        // and give 'lead' U2 instead
        const op = mkOp(
            { lead: { count: 1, vehicle: 'copter' },
              escort: { count: 1, vehicle: 'copter', requires: ['camera'] } },
            { lead: { m: NAV_MISSION }, escort: { m: SENSOR_MISSION } },
        ) as Operation;
        const vehicles = [
            mkV('U1', { caps: { camera: capEntry('cam_mod') } }),
            mkV('U2'),
        ];
        const b = fn_suggestBinding(op, vehicles);
        expect(b['escort']).toEqual(['U1']);
        expect(b['lead']).toEqual(['U2']);
    });

    it('roles that cannot reach min are left short, not cross-classed', () => {
        const op = mkOp(
            { cop: { count: { min: 2, max: 3 }, vehicle: 'copter' },
              anyR: { count: 1, vehicle: 'any' } },
            { cop: { m: NAV_MISSION }, anyR: { m: NAV_MISSION } },
        ) as Operation;
        const vehicles = [mkV('U1'), mkV('P1', { vehicleClass: 'plane' })];
        const b = fn_suggestBinding(op, vehicles);
        // cop needs 2 copters — only U1 exists; anyR takes the plane
        expect(b['cop']).toEqual(['U1']);
        expect(b['anyR']).toEqual(['P1']);
        const check = fn_validateBinding(op, b, vehicles);
        expect(check.ok).toBe(false);
        expect(check.errors.some((e) => e.message.indexOf('at least 2') >= 0)).toBe(true);
    });
});

describe('role helpers', () => {
    it('fn_roleVehicleClass: concrete role wins; otherwise the first bound unit', () => {
        const byParty = { U1: mkV('U1'), S1: mkV('S1', { isStatic: true, vehicleClass: 'static' }) };
        expect(fn_roleVehicleClass({ count: 1, vehicle: 'plane' }, ['U1'], byParty).cls).toBe('plane');
        expect(fn_roleVehicleClass({ count: 1, vehicle: 'any' }, ['S1'], byParty).cls).toBe('static');
        expect(fn_roleVehicleClass({ count: 1, vehicle: 'any' }, [], byParty).cls).toBeUndefined();
    });

    it('fn_roleMissions + fn_roleAllSensor', () => {
        const op = mkOp({ r: { count: 1 } },
            { r: { fly: NAV_MISSION, look: SENSOR_MISSION, look2: SENSOR_MISSION2 } }) as Operation;
        const list = fn_roleMissions(op, 'r');
        expect(list.length).toBe(3);
        expect(list.find((m) => m.id === 'fly')?.isStart).toBe(true);
        expect(list.find((m) => m.id === 'look')?.isSensor).toBe(true);
        expect(fn_roleAllSensor(op, 'r')).toBe(false);
    });

    it('fn_roleNeedsArm: static/sensor-only roles and sensor start missions are exempt', () => {
        const op = mkOp({ r: { count: 1 }, s: { count: 1, vehicle: 'static' } },
            { r: { fly: NAV_MISSION, look: SENSOR_MISSION },
              s: { look: SENSOR_MISSION } }) as Operation;
        expect(fn_roleNeedsArm(op, 'r', 'copter')).toBe(true);
        expect(fn_roleNeedsArm(op, 'r', 'copter', 'look')).toBe(false);   // sensor start mission
        expect(fn_roleNeedsArm(op, 's', 'static')).toBe(false);          // static class
        expect(fn_roleNeedsArm(op, 's', 'copter')).toBe(false);          // all-sensor package
    });

    it('fn_roleNeedsArm: a ground-start role with auto_launch is exempt (P6-05)', () => {
        const op = mkOp(
            { g: { count: 1, start: 'ground', auto_launch: true },
              g2: { count: 1, start: 'ground' } },
            { g: { fly: NAV_MISSION }, g2: { fly: NAV_MISSION } }) as Operation;
        expect(fn_roleNeedsArm(op, 'g', 'copter')).toBe(false);   // auto-launch ground role
        expect(fn_roleNeedsArm(op, 'g2', 'copter')).toBe(true);   // ground without auto_launch still arms
    });
});

describe('fn_bindingReplace (MP-0497)', () => {
    it('swaps from->to inside the role, order preserved, other roles untouched', () => {
        const b = { scout: ['u1', 'u2'], relay: ['u3'] };
        expect(fn_bindingReplace(b, 'scout', 'u2', 'u9'))
            .toEqual({ scout: ['u1', 'u9'], relay: ['u3'] });
    });

    it('returns the same object when from is not bound to the role', () => {
        const b = { scout: ['u1'] };
        expect(fn_bindingReplace(b, 'scout', 'uX', 'u9')).toBe(b);
        expect(fn_bindingReplace(b, 'nope', 'u1', 'u9')).toBe(b);
    });
});
