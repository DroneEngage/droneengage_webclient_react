/**
 * TASK-P4A-12 — operation fences: shape -> OpFence conversion, the
 * roles filter, js_operation's fence edit path and js_opDeploy's
 * per-vehicle fence count.
 */

import {
    fn_sanitizeOpFenceId, fn_opFenceFromShape, fn_opFenceAppliesToRole,
    fn_opFencePathStyle,
} from '../js_op_fence.js';
import { js_operation } from '../js_operation.js';
import { js_opDeploy } from '../js_opDeploy.js';
import minimalOp from '../../core/mission/test/__golden__/minimal.op.json';

jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(),
    fn_getAndruavFacade: jest.fn(),
}));
jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {},
}));

beforeEach(() => js_operation.fn_clear());

const fn_info = (p_over = {}) => ({
    m_geoFenceName: 'Alpha Fence', m_shouldKeepOutside: false,
    isHardFence: 0, m_maximumDistance: '0', ...p_over,
});

describe('fn_sanitizeOpFenceId', () => {
    it('lowercases and maps every non [a-z0-9_] char to _', () => {
        expect(fn_sanitizeOpFenceId('Home Area-1')).toBe('home_area_1');
        expect(fn_sanitizeOpFenceId('keep.out')).toBe('keep_out');
    });

    it('falls back to a valid stepId for empty or bad-start names', () => {
        expect(fn_sanitizeOpFenceId('')).toBe('fence');
        expect(fn_sanitizeOpFenceId(null)).toBe('fence');
        expect(fn_sanitizeOpFenceId('1st zone')).toBe('fence_1st_zone');
    });
});

describe('fn_opFenceFromShape', () => {
    it('rejects a shape without fence info or a deleted fence', () => {
        expect(fn_opFenceFromShape(null)).toBe(null);
        expect(fn_opFenceFromShape({ pm: { m_shape_type: 'Polygon' } })).toBe(null);
        const deleted = {
            pm: { m_shape_type: 'Polygon' },
            m_geofenceInfo: fn_info({ m_deleted: true }),
            getLatLngs: () => [[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]],
        };
        expect(fn_opFenceFromShape(deleted)).toBe(null);
    });

    it('rejects a shape type that cannot be a fence', () => {
        expect(fn_opFenceFromShape({ pm: { m_shape_type: 'Marker' }, m_geofenceInfo: fn_info() })).toBe(null);
    });

    it('converts a polygon: outer ring -> points, keep/hard/max_dist carried', () => {
        const shape = {
            pm: { m_shape_type: 'Polygon' },
            m_geofenceInfo: fn_info({ m_shouldKeepOutside: true, isHardFence: 1, m_maximumDistance: '25' }),
            getLatLngs: () => [[{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]],
        };
        expect(fn_opFenceFromShape(shape)).toEqual({
            id: 'alpha_fence', shape: 'polygon', keep: 'outside', hard: true,
            points: [[1, 2], [3, 4], [5, 6]], max_dist_m: 25,
        });
    });

    it('converts a rectangle to a 4-point polygon in the v1 corner order', () => {
        const shape = {
            pm: { m_shape_type: 'Rectangle' },
            m_geofenceInfo: fn_info(),
            getBounds: () => ({ _northEast: { lat: 5, lng: 9 }, _southWest: { lat: 1, lng: 3 } }),
        };
        expect(fn_opFenceFromShape(shape)).toMatchObject({
            shape: 'polygon',
            points: [[5, 9], [1, 9], [1, 3], [5, 3]],
        });
    });

    it('converts a circle to center + radius_m; its distance field is the radius', () => {
        const shape = {
            pm: { m_shape_type: 'Circle' },
            m_geofenceInfo: fn_info({ m_maximumDistance: '100', isHardFence: 1 }),
            getLatLng: () => ({ lat: 10, lng: 20 }),
            getRadius: () => 100.4,
        };
        const f = fn_opFenceFromShape(shape);
        expect(f).toMatchObject({ shape: 'circle', center: [10, 20], radius_m: 100, hard: true });
        expect(f.max_dist_m).toBeUndefined();
        expect(f.points).toBeUndefined();
    });

    it('converts a line to points and carries max_dist_m', () => {
        const shape = {
            pm: { m_shape_type: 'Line' },
            m_geofenceInfo: fn_info({ m_maximumDistance: '30' }),
            getLatLngs: () => [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }],
        };
        expect(fn_opFenceFromShape(shape)).toEqual({
            id: 'alpha_fence', shape: 'line', keep: 'inside', hard: false,
            points: [[1, 1], [2, 2]], max_dist_m: 30,
        });
    });

    it('leaves roles unset (every flying role)', () => {
        const shape = {
            pm: { m_shape_type: 'Line' },
            m_geofenceInfo: fn_info(),
            getLatLngs: () => [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }],
        };
        expect(fn_opFenceFromShape(shape).roles).toBeUndefined();
    });
});

describe('fn_opFencePathStyle', () => {
    it('keep-out renders red — solid when hard, dashed when soft', () => {
        const c_hard = fn_opFencePathStyle({ keep: 'outside', hard: true });
        expect(c_hard.color).toBe('#d32f2f');
        expect(c_hard.dashArray).toBeNull();
        const c_soft = fn_opFencePathStyle({ keep: 'outside', hard: false });
        expect(c_soft.color).toBe('#d32f2f');
        expect(c_soft.dashArray).not.toBeNull();
    });

    it('keep-in renders green — solid when hard, dashed when soft', () => {
        const c_hard = fn_opFencePathStyle({ keep: 'inside', hard: true });
        expect(c_hard.color).toBe('#32CD32');
        expect(c_hard.dashArray).toBeNull();
        const c_soft = fn_opFencePathStyle({ keep: 'inside', hard: false });
        expect(c_soft.color).toBe('#32CD32');
        expect(c_soft.dashArray).not.toBeNull();
    });

    it('missing or invalid keep/hard renders solid yellow', () => {
        for (const c_f of [
            {}, { keep: 'outside' }, { hard: true },
            { keep: 'sideways', hard: true }, { keep: 'inside', hard: 'yes' },
            null, undefined,
        ]) {
            const c_style = fn_opFencePathStyle(c_f);
            expect(c_style.color).toBe('#fbc02d');
            expect(c_style.dashArray).toBeNull();
        }
    });
});

describe('fn_opFenceAppliesToRole', () => {
    it('roles absent or empty applies to every role', () => {
        expect(fn_opFenceAppliesToRole({ id: 'f' }, 'solo')).toBe(true);
        expect(fn_opFenceAppliesToRole({ id: 'f', roles: [] }, 'solo')).toBe(true);
    });

    it('a listed role applies, an unlisted one does not', () => {
        const f = { id: 'f', roles: ['scout'] };
        expect(fn_opFenceAppliesToRole(f, 'scout')).toBe(true);
        expect(fn_opFenceAppliesToRole(f, 'striker')).toBe(false);
    });
});

describe('js_operation — fences', () => {
    const c_poly = {
        id: 'home_area', shape: 'polygon', keep: 'inside', hard: false,
        points: [[1, 2], [3, 4], [5, 6]],
    };

    it('fn_addFence creates a fence-only op when none is loaded', () => {
        const res = js_operation.fn_addFence(c_poly);
        expect(res.ok).toBe(true);
        expect(res.fence).toMatchObject(c_poly);
        expect(js_operation.m_operation.fences).toEqual([c_poly]);
        expect(js_operation.fn_fenceList()).toEqual([c_poly]);
    });

    it('a colliding id is suffixed, both fences kept', () => {
        js_operation.fn_addFence(c_poly);
        const res = js_operation.fn_addFence({ ...c_poly });
        expect(res.ok).toBe(true);
        expect(js_operation.fn_fenceList().map((f) => f.id)).toEqual(['home_area', 'home_area_2']);
        expect(res.fence.id).toBe('home_area_2');
    });

    it('fn_removeFence drops the fence; the key goes when the last one does', () => {
        js_operation.fn_addFence(c_poly);
        js_operation.fn_addFence({ ...c_poly, id: 'second' });
        expect(js_operation.fn_removeFence('home_area').ok).toBe(true);
        expect(js_operation.fn_fenceList().map((f) => f.id)).toEqual(['second']);
        expect(js_operation.fn_removeFence('second').ok).toBe(true);
        expect(js_operation.m_operation.fences).toBeUndefined();
        expect(js_operation.fn_removeFence('nope').ok).toBe(false);
    });

    it('fn_upsertFence replaces a same-id fence in place instead of duplicating', () => {
        js_operation.fn_addFence(c_poly);
        js_operation.fn_addFence({ ...c_poly, id: 'second' });
        const res = js_operation.fn_upsertFence({ ...c_poly, keep: 'outside' });
        expect(res.ok).toBe(true);
        expect(res.updated).toBe(true);
        expect(res.fence.keep).toBe('outside');
        const c_list = js_operation.fn_fenceList();
        expect(c_list.map((f) => f.id)).toEqual(['home_area', 'second']);
        expect(c_list[0].keep).toBe('outside');
    });

    it('fn_upsertFence drops p_previousId on a rename and appends a new id', () => {
        js_operation.fn_addFence(c_poly);
        js_operation.fn_addFence({ ...c_poly, id: 'second' });
        const res = js_operation.fn_upsertFence({ ...c_poly, id: 'renamed' }, 'home_area');
        expect(res.ok).toBe(true);
        expect(res.updated).toBe(false);
        expect(js_operation.fn_fenceList().map((f) => f.id)).toEqual(['second', 'renamed']);
    });

    it('fn_upsertFence creates a fence-only op when none is loaded', () => {
        const res = js_operation.fn_upsertFence(c_poly);
        expect(res.ok).toBe(true);
        expect(res.updated).toBe(false);
        expect(js_operation.fn_fenceList()).toEqual([c_poly]);
    });

    it('an invalid fence fails validation and leaves the op untouched', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        const before = js_operation.fn_exportText();
        const res = js_operation.fn_addFence({ id: 'bad', shape: 'polygon', keep: 'inside', hard: false, points: [[1, 2]] });
        expect(res.ok).toBe(false);
        expect(js_operation.fn_exportText()).toBe(before);
    });

    it('merging an op appends its fences, suffixing a colliding id', () => {
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        js_operation.fn_addFence(c_poly);
        const c_other = JSON.parse(JSON.stringify(minimalOp));
        c_other.fences = [{ ...c_poly }, { ...c_poly, id: 'perimeter' }];
        const res = js_operation.fn_mergeFromText(JSON.stringify(c_other), 'file');
        expect(res.ok).toBe(true);
        expect(js_operation.fn_fenceList().map((f) => f.id))
            .toEqual(['home_area', 'home_area_2', 'perimeter']);
    });
});

describe('js_opDeploy — fn_fenceCount', () => {
    const fn_opWithFences = () => {
        const doc = JSON.parse(JSON.stringify(minimalOp));
        doc.fences = [
            { id: 'all', shape: 'line', keep: 'inside', hard: false, points: [[0, 0], [1, 1]] },
            { id: 'scoped', shape: 'line', keep: 'inside', hard: false, points: [[0, 0], [1, 1]], roles: ['solo'] },
        ];
        return doc;
    };

    it('counts the fences applying to a role; a static role gets none', () => {
        js_operation.fn_loadFromText(JSON.stringify(fn_opWithFences()));
        expect(js_opDeploy.fn_fenceCount('solo', null)).toBe(2);
        expect(js_opDeploy.fn_fenceCount('other_role', null)).toBe(1);

        const doc = fn_opWithFences();
        doc.roles.watcher = { vehicle: 'static' };
        js_operation.fn_loadFromText(JSON.stringify(doc));
        expect(js_opDeploy.fn_fenceCount('watcher', null)).toBe(0);
    });

    it('zero with no operation or no fences', () => {
        expect(js_opDeploy.fn_fenceCount('solo', null)).toBe(0);
        js_operation.fn_loadFromText(JSON.stringify(minimalOp));
        expect(js_opDeploy.fn_fenceCount('solo', null)).toBe(0);
    });
});
