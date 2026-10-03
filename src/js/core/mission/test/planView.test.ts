import { fn_planItemsToWayPoints } from '../planView';

// jest globals (no @types/jest in this project)
/* eslint-disable no-unused-vars -- declaration signatures only */
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;
declare const expect: any;
/* eslint-enable no-unused-vars */

describe('fn_planItemsToWayPoints', () => {
    it('maps nav items, keeps holds as circles, skips the safety tail and DO items', () => {
        const wps = fn_planItemsToWayPoints([
            { s: 1, c: 22, ft: 3, mv: [0, 0, 0, 0, 0, 0, 30], k: 'nav.takeoff', st: 't' },
            { s: 2, c: 16, ft: 3, mv: [0, 5, 0, 0, -35.1, 149.1, 30], k: 'nav.wp', st: 'w1' },
            { s: 3, c: 178, ft: 2, mv: [1, 8, -1, 0, 0, 0, 0], k: 'set.speed', st: 's' },
            { s: 4, c: 19, ft: 3, mv: [60, 0, 0, 0, -35.2, 149.2, 30], k: 'gate.hold', st: 'g' },
            { s: 5, c: 20, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0], k: 'gate.contingency', st: 'g' },
            { s: 6, c: 18, ft: 3, mv: [2, 0, 30, 0, -35.3, 149.3, 30], k: 'nav.loiter', st: 'o' },
            { s: 7, c: 19, ft: 3, mv: [300, 0, 0, 0, -35.3, 149.3, 30], k: 'end.hold', st: 'end' },
            { s: 8, c: 20, ft: 2, mv: [0, 0, 0, 0, 0, 0, 0], k: 'end.contingency', st: 'end' },
            { s: 9, c: 17, ft: 3, mv: [0, 0, 0, 0, -35.3, 149.3, 30], k: 'end.guard', st: 'end' },
        ]);
        expect(wps.map((w: any) => w.m_Sequence)).toEqual([1, 2, 4, 6]);
        expect(wps[0].waypointType).toBe(22);
        expect(wps[1]).toMatchObject({ waypointType: 16, Latitude: -35.1, Longitude: 149.1, Altitude: 30 });
        expect(wps[2]).toMatchObject({ waypointType: 18, m_Radius: 5, m_step: 'g' });   // hold, default radius
        expect(wps[3]).toMatchObject({ waypointType: 18, m_Radius: 30, m_Turns: 2 });
    });

    it('tolerates bad input', () => {
        expect(fn_planItemsToWayPoints(null as any)).toEqual([]);
        expect(fn_planItemsToWayPoints([{ s: 1, c: 16 } as any])).toEqual([]);
    });
});
