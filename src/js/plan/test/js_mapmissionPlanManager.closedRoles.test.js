/**
 * Closed role marks belong to one operation: fn_syncClosedRoles forgets
 * them when another operation opens or their role leaves the document.
 */
import { js_mapmission_planmanager as c_mgr } from '../js_mapmissionPlanManager.js';

describe('fn_syncClosedRoles', () => {
    beforeEach(() => {
        c_mgr.fn_closedRoles().clear();
        c_mgr.fn_syncClosedRoles('op_a', ['solo', 'scout']);
    });

    test('keeps a mark while the same operation stays open', () => {
        c_mgr.fn_closeRole('solo');
        c_mgr.fn_syncClosedRoles('op_a', ['solo', 'scout']);
        expect(c_mgr.fn_closedRoles().has('solo')).toBe(true);
    });

    test('forgets marks when another operation opens', () => {
        c_mgr.fn_closeRole('solo');
        c_mgr.fn_syncClosedRoles('op_b', ['solo']);
        expect(c_mgr.fn_closedRoles().size).toBe(0);
    });

    test('forgets a mark whose role left the document', () => {
        c_mgr.fn_closeRole('scout');
        c_mgr.fn_syncClosedRoles('op_a', ['solo']);
        expect(c_mgr.fn_closedRoles().size).toBe(0);
    });
});
