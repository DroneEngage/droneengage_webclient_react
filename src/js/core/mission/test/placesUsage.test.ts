import { fn_placeUsage, fn_renamePlaceRefs } from '../places/usage';
import { fn_parseSite } from '../places/siteFile';
import { ClssOpStore } from '../workspace/opStore';
import { validateOperation } from '../validate';
import type { Operation } from '../types';

declare function describe(name: string, fn: () => void): void;
declare function test(name: string, fn: () => void): void;
declare const expect: any;

const C_ZONE = { type: 'polygon', points: [[30, 31], [30, 31.01], [30.01, 31.01]] };
const C_OP = {
    fileType: 'de_operation', schema: 'de.operation/2', op: 't',
    places: { zone: C_ZONE, other: C_ZONE },
    roles: { a: { count: 1, vehicle: 'copter' } },
    area: '@zone',
    fences: [{ id: 'f1', place: '@zone', keep: 'inside', hard: false }],
    missions: { a: { m: {
        trigger: 'op.start', end: 'rtl',
        steps: [{ id: 's', pattern: 'survey', area: '@zone', alt: 50, spacing: 30 }],
    } } },
} as unknown as Operation;

describe('place links', () => {
    test('one place has a fence, a survey and the op area; a draft counts too', () => {
        const c_use = fn_placeUsage(C_OP, { d: { steps: [{ id: 'w', pos: '@other' }] } });
        expect(c_use.zone).toEqual(expect.arrayContaining([
            { kind: 'fence', id: 'f1', keep: 'inside' },
            { kind: 'area' },
            { kind: 'step', mission: 'm', what: 'survey' },
        ]));
        expect(c_use.other).toEqual([{ kind: 'step', mission: 'd', what: 'w' }]);
    });

    test('a generator or allocate ref counts as a mission link', () => {
        const c_use = fn_placeUsage({ missions: { a: { m: { allocate: { region: '@zone' } } } } } as unknown as Operation);
        expect(c_use.zone).toEqual([{ kind: 'mission', mission: 'm' }]);
    });

    test('rename repoints the op and the drafts and leaves the input alone', () => {
        const c_out = fn_renamePlaceRefs(C_OP, { d: { steps: [{ id: 'w', pos: '@zone' }] } }, 'zone', 'yard');
        expect(Object.keys(c_out.op.places ?? {}).sort()).toEqual(['other', 'yard']);
        expect(c_out.op.area).toBe('@yard');
        expect((c_out.op.fences as any)[0].place).toBe('@yard');
        expect((c_out.op.missions as any).a.m.steps[0].area).toBe('@yard');
        expect((c_out.detached as any).d.steps[0].pos).toBe('@yard');
        expect(C_OP.area).toBe('@zone');
    });

    test('the store renames in one undo and refuses a bad or taken name', () => {
        const c_s = new ClssOpStore();
        c_s.fn_dispatch({ type: 'load', op: C_OP });
        expect(c_s.fn_dispatch({ type: 'renamePlace', name: 'zone', to: 'other' }).ok).toBe(false);
        expect(c_s.fn_dispatch({ type: 'renamePlace', name: 'zone', to: 'a b' }).ok).toBe(false);
        expect(c_s.fn_dispatch({ type: 'renamePlace', name: 'zone', to: 'yard' }).ok).toBe(true);
        expect(c_s.fn_getSnapshot().op?.area).toBe('@yard');
        c_s.fn_dispatch({ type: 'undo' });
        expect(c_s.fn_getSnapshot().op?.area).toBe('@zone');
    });
});

describe('the retired keep_out hint', () => {
    const c_old = { ...C_OP, places: { ...C_OP.places, other: { ...C_ZONE, hint: 'keep_out' } } };

    test('an old file stays valid and the result has no hint; the input keeps it', () => {
        const v = validateOperation(c_old);
        expect(v.ok).toBe(true);
        expect((v.operation?.places as any).other.hint).toBeUndefined();
        expect((c_old.places as any).other.hint).toBe('keep_out');
    });

    test('a site file import drops it too', () => {
        const c_res = fn_parseSite({
            fileType: 'de_site', schema: 'de.site/1',
            places: { z: { ...C_ZONE, hint: 'keep_out' } },
        });
        expect(c_res.ok).toBe(true);
        expect((c_res.site?.places as any).z.hint).toBeUndefined();
    });

    test('a document with no retired hint keeps its identity', () => {
        expect(validateOperation(C_OP).operation).toBe(C_OP);
    });
});
