/**
 * MP-0337 (MR-C2) — fn_fitFleet: offline fleet fit.
 *
 * home_guard's derived sheet against de.fleet/1 docs: a matching
 * fleet fits; dropping 'sound' reports 'missing sound (warn.say)';
 * a fleet short on rovers reports 'not enough units'; a stale
 * declared-but-unused 'camera' must NOT gate fit (MP-0329 decision —
 * fit on the used set only).
 */

import { fn_deriveRequirements } from '../requirements/requirements';
import { fn_fitFleet } from '../fleet/fit';
import type { FleetFile } from '../fleet/fleet';
import type { Airframe } from '../verify/types';
import type { Operation } from '../types';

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
    toContain(needle: unknown): void;
    toHaveLength(n: number): void;
};
declare function require(id: string): any;
declare const __dirname: string;
/* eslint-enable no-unused-vars */

const FS = require('fs');
const PATH = require('path');

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
const HOME_GUARD: any = JSON.parse(FS.readFileSync(PATH.join(
    __dirname, '..', 'llm_guide', 'scenarios', 'home_guard', 'operation.json'), 'utf8'));

function fn_fleet(units: FleetFile['units']): FleetFile {
    return { fileType: 'de_fleet', schema: 'de.fleet/1', units };
}

/** the acceptance fleet — rover {camera,perceive} + copter {camera,gpio,sound}. */
const FLEET_FITS = fn_fleet({
    yard_rover: {
        vehicle: 'rover',
        caps: {
            camera: { module: 'droneengage_camera' },
            perceive: { module: 'droneengage_perceive' },
        },
    },
    guard_drone: {
        vehicle: 'copter',
        caps: {
            camera: { module: 'droneengage_camera' },
            gpio: { module: 'droneengage_rpi_gpio',
                resources: { strobe_light: 'output' } },
            sound: { module: 'droneengage_sound' },
        },
    },
});

describe('fn_fitFleet — home_guard', () => {
    const sheet = fn_deriveRequirements(HOME_GUARD as Operation);

    it('fits the acceptance fleet', () => {
        const r = fn_fitFleet(sheet, FLEET_FITS);
        expect(r.fits).toBe(true);
        expect(r.roles['rover_scout'].units).toEqual(['yard_rover']);
        expect(r.roles['drone_guard'].units).toEqual(['guard_drone']);
        for (const role of Object.values(r.roles)) {
            expect(role.reasons.filter((x) => !x.ok)).toEqual([]);
        }
    });

    it('a missing capability names the step that needs it', () => {
        const noSound = fn_fleet({
            ...FLEET_FITS.units,
            guard_drone: {
                vehicle: 'copter',
                caps: {
                    camera: { module: 'droneengage_camera' },
                    gpio: { module: 'droneengage_rpi_gpio' },
                },
            },
        });
        const r = fn_fitFleet(sheet, noSound);
        expect(r.fits).toBe(false);
        const miss = r.roles['drone_guard'].reasons
            .filter((x) => !x.ok).map((x) => x.text);
        expect(miss).toContain("missing 'sound' (warn.say)");
    });

    it('a fleet with no rover reports not enough units', () => {
        const noRover = fn_fleet({ guard_drone: FLEET_FITS.units['guard_drone'] });
        const r = fn_fitFleet(sheet, noRover);
        expect(r.roles['rover_scout'].fit).toBe(false);
        expect(r.roles['rover_scout'].reasons.some(
            (x) => x.code === 'count' && !x.ok)).toBe(true);
    });

    it('a rover without camera still fits — fit gates on the used set', () => {
        // 'camera' is declared-but-unused on rover_scout (REQ-002);
        // the MP-0329 decision says a stale declaration never blocks
        const bareRover = fn_fleet({
            yard_rover: {
                vehicle: 'rover',
                caps: { perceive: { module: 'droneengage_perceive' } },
            },
            guard_drone: FLEET_FITS.units['guard_drone'],
        });
        const r = fn_fitFleet(sheet, bareRover);
        expect(r.roles['rover_scout'].fit).toBe(true);
        expect(r.fits).toBe(true);
    });

    it('a static unit cannot serve a flying role', () => {
        const staticFleet = fn_fleet({
            mast: {
                vehicle: 'static',
                caps: { perceive: { module: 'x' }, camera: { module: 'y' } },
            },
            guard_drone: FLEET_FITS.units['guard_drone'],
        });
        const r = fn_fitFleet(sheet, staticFleet);
        expect(r.roles['rover_scout'].fit).toBe(false);
    });

    it('an airframe short of the endurance need reports limits', () => {
        const weakGuard = fn_fleet({
            yard_rover: FLEET_FITS.units['yard_rover'],
            guard_drone: {
                ...FLEET_FITS.units['guard_drone'],
                airframe: {
                    cls: 'copter', cruise_mps: 12, climb_mps: 3,
                    sink_mps: 2, max_mps: 18, endurance_s: 10,
                    reserve_pct: 0.2, hover_factor: 1.1,
                },
            },
        });
        // the sheet's limits are null while home_guard's places are
        // unbound — fake a needed endurance to exercise the check
        const c_sheet = JSON.parse(JSON.stringify(sheet));
        c_sheet.roles.drone_guard.limits.endurance_s = 600;
        const r = fn_fitFleet(c_sheet, weakGuard);
        const c_failing = r.roles['drone_guard'].reasons
            .filter((x) => x.code === 'limits' && !x.ok);
        expect(c_failing).toHaveLength(1);
        expect(c_failing[0].text).toContain('limits exceeded');
        expect(c_failing[0].text.includes('NaN')).toBe(false);
    });

    it('MP-0509 — pkg_schemas in de.fleet/1 give the same schema verdict', () => {
        // the role packages compile to 2.6; a unit stopping at 2.5 fails
        const c_fleet = fn_fleet({
            yard_rover: {
                ...FLEET_FITS.units['yard_rover'],
                pkg_schemas: ['de.package/2', 'de.package/2.5'],
            },
            guard_drone: {
                ...FLEET_FITS.units['guard_drone'],
                pkg_schemas: ['de.package/2.5', 'de.package/2.6'],
            },
        });
        const c_schemas = { rover_scout: 'de.package/2.6', drone_guard: 'de.package/2.6' };
        const r = fn_fitFleet(sheet, c_fleet, c_schemas);
        expect(r.roles['rover_scout'].fit).toBe(false);
        const c_schema = r.roles['rover_scout'].reasons
            .find((x) => x.code === 'schema');
        expect(c_schema?.ok).toBe(false);
        expect(c_schema?.text).toContain('de.package/2.6');
        expect(r.roles['drone_guard'].fit).toBe(true);
        // without the schema map the same file stays 'unknown', never a verdict
        const r_unknown = fn_fitFleet(sheet, c_fleet);
        expect(r_unknown.fits).toBe(true);
    });

    it('MP-0509 — autopilot in de.fleet/1 flags a non-ArduPilot flyer', () => {
        const c_fleet = fn_fleet({
            yard_rover: FLEET_FITS.units['yard_rover'],
            guard_drone: { ...FLEET_FITS.units['guard_drone'], autopilot: 12 },
        });
        const r = fn_fitFleet(sheet, c_fleet);
        expect(r.roles['drone_guard'].fit).toBe(false);
        const c_ap = r.roles['drone_guard'].reasons
            .find((x) => x.code === 'autopilot');
        expect(c_ap?.ok).toBe(false);
        expect(c_ap?.text).toBe('PX4 is not supported by mission v2');
        expect(r.roles['rover_scout'].fit).toBe(true);
    });

    it('an incomplete airframe reads as unknown — never a verdict', () => {
        // hand-edited de.fleet/1: airframe present but its numbers are
        // not (or are not numbers) — MP-0344
        const c_fleetWith = (airframe: Airframe) => fn_fleet({
            yard_rover: FLEET_FITS.units['yard_rover'],
            guard_drone: { ...FLEET_FITS.units['guard_drone'], airframe },
        });
        const c_sheet = JSON.parse(JSON.stringify(sheet));
        c_sheet.roles.drone_guard.limits.endurance_s = 600;
        for (const c_airframe of [
            {} as Airframe,
            { endurance_s: 10 } as Airframe,
            { endurance_s: 10, reserve_pct: 'a lot' } as unknown as Airframe,
        ]) {
            const r = fn_fitFleet(c_sheet, c_fleetWith(c_airframe));
            expect(r.roles['drone_guard'].reasons.some(
                (x) => x.code === 'limits')).toBe(false);
            expect(r.roles['drone_guard'].fit).toBe(true);
            expect(r.fits).toBe(true);
        }
    });
});
