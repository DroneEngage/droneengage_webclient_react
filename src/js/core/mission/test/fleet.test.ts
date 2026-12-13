/**
 * MP-0336 (MR-C1) — de.fleet/1: the fleet description file.
 *
 * A mocked live unit list (the DeployVehicle shape js_opDeploy hands
 * the binding core) snapshots into a fleet doc; parse normalizes and
 * round-trips; malformed files error instead of silently fitting.
 */

import {
    fn_fleetFromVehicles, fn_fleetToVehicles, fn_parseFleet,
    fn_airframeUsable, fn_fleetAirframe,
} from '../fleet/fleet';
import type { DeployVehicle } from '../deploy/deployTypes';
import type { CapCapsMap } from '../capTypes';

// jest injects describe/it/expect at runtime; no @types/jest (tsconfig
// "types": [] — see validate.test.ts).
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: (actual: any) => {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeUndefined(): void;
    toContain(needle: unknown): void;
    toHaveLength(n: number): void;
    toMatchSnapshot(): void;
    not: { toContain(needle: unknown): void; toBe(expected: unknown): void };
};
/* eslint-enable no-unused-vars */

const CAPS_ROVER: CapCapsMap = {
    camera: {
        ch: 'h1', module: 'droneengage_camera', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'camera', module: 'droneengage_camera', ver: '1.0',
            actions: { capture: {}, record: {} },
            events: { captured: {} },
        },
    },
    perceive: {
        ch: 'h2', module: 'droneengage_perceive', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'perceive', module: 'droneengage_perceive', ver: '1.0',
            actions: { configure: {}, restore: {} },
        },
    },
};

const CAPS_GUARD: CapCapsMap = {
    camera: {
        ch: 'h3', module: 'droneengage_camera', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'camera', module: 'droneengage_camera', ver: '1.0',
            actions: { capture: {} },
        },
    },
    gpio: {
        ch: 'h4', module: 'droneengage_rpi_gpio', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'gpio', module: 'droneengage_rpi_gpio', ver: '1.0',
            actions: { write: {}, read: {} },
            event_patterns: { '*.went_on': {} },
            resources: { strobe_light: 'output', button_a: 'input' },
        },
    },
    sound: {
        ch: 'h5', module: 'droneengage_sound', ver: '1.0',
        advert: {
            schema: 'de.cap/1', ns: 'sound', module: 'droneengage_sound', ver: '1.0',
            actions: { say: {}, play: {} },
            resources: { warn_clip: 'clip' },
        },
    },
    comm: { src: 'bridge', actions: ['pkg_schemas'] },
};

function fn_vehicle(p: Partial<DeployVehicle> & { party: string }): DeployVehicle {
    return {
        name: p.party, online: true, isStatic: false,
        caps: {}, armed: false, ...p,
    };
}

/** the mocked online list — a rover, a guard copter, a static mast. */
const LIVE: DeployVehicle[] = [
    fn_vehicle({
        party: 'p-rover', name: 'yard_rover', vehicleClass: 'rover',
        caps: CAPS_ROVER, pkgSchemas: ['de.package/2.2'],
    }),
    fn_vehicle({
        party: 'p-guard', name: 'guard_drone', vehicleClass: 'copter',
        caps: CAPS_GUARD, pkgSchemas: ['de.package/2.2'],
    }),
    fn_vehicle({
        party: 'p-mast', name: 'mast_cam', isStatic: true,
        caps: { camera: CAPS_ROVER.camera },
    }),
];

describe('de.fleet/1 — snapshot from live units', () => {
    const fleet = fn_fleetFromVehicles(LIVE, { name: 'yard fleet', captured: '2026-01-01T00:00:00Z' });

    it('produces the de.fleet/1 envelope', () => {
        expect(fleet.fileType).toBe('de_fleet');
        expect(fleet.schema).toBe('de.fleet/1');
        expect(Object.keys(fleet.units).sort()).toEqual(
            ['guard_drone', 'mast_cam', 'yard_rover']);
    });

    it('carries class, caps surface and provenance per unit', () => {
        const guard = fleet.units['guard_drone'];
        expect(guard.vehicle).toBe('copter');
        expect(guard.party).toBe('p-guard');
        expect(guard.caps['gpio'].resources).toEqual(
            { strobe_light: 'output', button_a: 'input' });
        expect(guard.caps['gpio'].actions).toEqual(['write', 'read']);
        expect(guard.caps['sound'].resources).toEqual({ warn_clip: 'clip' });
        expect(guard.pkg_schemas).toEqual(['de.package/2.2']);
        // bridge entries keep their action names only
        expect(guard.caps['comm'].actions).toEqual(['pkg_schemas']);
        // a static unit records 'static', not an undefined class
        expect(fleet.units['mast_cam'].vehicle).toBe('static');
        // live snapshots cannot know airframes — absent, not guessed
        expect(guard.airframe).toBeUndefined();
    });

    it('snapshot', () => {
        expect(fleet).toMatchSnapshot();
    });
});

describe('de.fleet/1 — parse + round-trip', () => {
    it('parse(serialize) is the identity', () => {
        const fleet = fn_fleetFromVehicles(LIVE, { name: 'yard fleet' });
        const r = fn_parseFleet(JSON.parse(JSON.stringify(fleet)));
        expect(r.ok).toBe(true);
        expect(r.errors).toEqual([]);
        expect(r.fleet).toEqual(fleet);
    });

    it('a hand-written file parses and tolerates unknown keys', () => {
        const r = fn_parseFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1', name: 'handy',
            future_field: { whatever: true },
            units: {
                old_drone: {
                    vehicle: 'copter',
                    caps: { camera: { module: 'droneengage_camera' } },
                    airframe: {
                        cls: 'copter', cruise_mps: 12, climb_mps: 3,
                        sink_mps: 2, max_mps: 18, endurance_s: 1500,
                        reserve_pct: 0.2, hover_factor: 1.1,
                    },
                    unknown_extra: 42,
                },
            },
        });
        expect(r.ok).toBe(true);
        expect(r.fleet?.units['old_drone'].vehicle).toBe('copter');
        expect(r.fleet?.units['old_drone'].airframe?.endurance_s).toBe(1500);
    });

    it('malformed docs error', () => {
        expect(fn_parseFleet(null).ok).toBe(false);
        expect(fn_parseFleet({ schema: 'de.fleet/1' }).ok).toBe(false);
        const bad = fn_parseFleet({
            schema: 'de.fleet/1',
            units: { u: { vehicle: 'zeppelin', caps: {} } },
        });
        expect(bad.ok).toBe(false);
        expect(bad.errors[0]).toContain('zeppelin');
    });
});

describe('de.fleet/1 — airframe lookup for a bound party (MP-0506)', () => {
    const AF = {
        cls: 'copter' as const, cruise_mps: 5, climb_mps: 2.5, sink_mps: 1.5,
        max_mps: 12, endurance_s: 600, reserve_pct: 0.25, hover_factor: 1.1,
    };
    const FLEET = fn_parseFleet({
        fileType: 'de_fleet', schema: 'de.fleet/1',
        units: {
            sky_one: { vehicle: 'copter', caps: {}, party: 'UAV_1', airframe: AF },
            yard_bot: { vehicle: 'rover', caps: {}, airframe: { ...AF, cls: 'rover' as const } },
        },
    }).fleet;

    it('matches by the recorded party id first', () => {
        expect(fn_fleetAirframe(FLEET, 'UAV_1')).toBe(AF);
        // the party match wins over a same-named different unit
        expect(fn_fleetAirframe(FLEET, 'UAV_1', 'yard_bot')).toBe(AF);
    });

    it('falls back to a unit key equal to the party id, then to the unit name', () => {
        const keyed = fn_parseFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: { UAV_2: { vehicle: 'copter', caps: {}, airframe: AF } },
        }).fleet;
        expect(fn_fleetAirframe(keyed, 'UAV_2')).toBe(AF);
        expect(fn_fleetAirframe(FLEET, 'UNKNOWN', 'sky_one')).toBe(AF);
        expect(fn_fleetAirframe(FLEET, 'UNKNOWN')).toBeUndefined();
        expect(fn_fleetAirframe(null, 'UAV_1')).toBeUndefined();
    });

    it('a profile with non-finite endurance_s or reserve_pct counts as absent', () => {
        const bad = fn_parseFleet({
            fileType: 'de_fleet', schema: 'de.fleet/1',
            units: {
                no_end: { vehicle: 'copter', caps: {}, party: 'U1',
                    airframe: { ...AF, endurance_s: undefined } },
                bad_end: { vehicle: 'copter', caps: {}, party: 'U2',
                    airframe: { ...AF, endurance_s: 'lots' } },
                bad_res: { vehicle: 'copter', caps: {}, party: 'U3',
                    airframe: { ...AF, reserve_pct: NaN } },
            },
        }).fleet;
        expect(fn_fleetAirframe(bad, 'U1')).toBeUndefined();
        expect(fn_fleetAirframe(bad, 'U2')).toBeUndefined();
        expect(fn_fleetAirframe(bad, 'U3')).toBeUndefined();
        expect(fn_airframeUsable(AF)).toBe(true);
        expect(fn_airframeUsable(undefined)).toBe(false);
    });
});

describe('de.fleet/1 -> DeployVehicle (the MR-C2 fit view)', () => {
    it('rebuilds the caps map so fn_capPresent sees the same shape', () => {
        const fleet = fn_fleetFromVehicles(LIVE);
        const vehicles = fn_fleetToVehicles(fleet);
        expect(vehicles).toHaveLength(3);
        const guard = vehicles.find((v) => v.name === 'guard_drone');
        expect(guard?.vehicleClass).toBe('copter');
        expect(guard?.caps['gpio']).toBeTruthy();
        expect((guard?.caps['gpio'] as { advert?: { resources?: Record<string, string> } })
            ?.advert?.resources?.['strobe_light']).toBe('output');
        const mast = vehicles.find((v) => v.name === 'mast_cam');
        expect(mast?.isStatic).toBe(true);
        expect(mast?.vehicleClass).toBeUndefined();
    });
});
