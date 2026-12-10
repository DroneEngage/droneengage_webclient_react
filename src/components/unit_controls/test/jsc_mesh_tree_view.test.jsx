/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import ClssMeshTreeView, { fn_flattenMeshTree, fn_formatMeshBackAt } from '../jsc_mesh_tree_view.jsx';
import { EVENTS as js_event } from '../../../js/events/js_eventList.js';
import { js_eventEmitter } from '../../../js/events/js_eventEmitter.js';
import * as js_andruavMessages from '../../../js/protocol/messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../../../js/protocol/server_comm/js_andruav_facade.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../../js/protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: { API_queryMeshTree: jest.fn() },
}));

const c_back_at = Date.UTC(2026, 0, 2, 3, 4, 5);
const c_tree = {
    server_id: 'RootSrv',
    level: 0,
    children: [
        {
            server_id: 'MotherSrv',
            level: 10,
            link_state: 'connected',
            children: [
                {
                    server_id: 'OnboardSrv',
                    level: 100,
                    link_state: 'down',
                    parent_left: {
                        server_id: 'MotherSrv',
                        reason: 'shutdown',
                        back_at: c_back_at,
                    },
                    children: [],
                },
            ],
        },
    ],
};

describe('WC-0086 mesh tree view', () => {
    let container;
    let root;

    beforeEach(() => {
        AndruavClientFacade.API_queryMeshTree.mockClear();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        document.body.removeChild(container);
    });

    test('flattens a three-tier tree with the parent of every server', () => {
        const v_rows = fn_flattenMeshTree(c_tree);

        expect(v_rows).toHaveLength(3);
        expect(v_rows.map((v_row) => v_row.server_id)).toEqual(['RootSrv', 'MotherSrv', 'OnboardSrv']);
        expect(v_rows.map((v_row) => v_row.level)).toEqual([0, 10, 100]);
        expect(v_rows.map((v_row) => v_row.parent_id)).toEqual([null, 'RootSrv', 'MotherSrv']);
        expect(v_rows[2].link_state).toBe('down');
        expect(v_rows[2].parent_left.reason).toBe('shutdown');
        expect(v_rows[2].parent_left.back_at).toBe(c_back_at);
    });

    test('formats back_at as a UTC time', () => {
        expect(fn_formatMeshBackAt(c_back_at)).toBe('2026-01-02 03:04:05 UTC');
        expect(fn_formatMeshBackAt(null)).toBe('not known');
        expect(fn_formatMeshBackAt(Number.MAX_VALUE)).toBe('not known');
    });

    test('renders every server, its level and parent, and the parent-left state', () => {
        act(() => {
            root.render(<ClssMeshTreeView />);
        });

        expect(AndruavClientFacade.API_queryMeshTree).toHaveBeenCalledTimes(1);
        expect(container.textContent).toContain('No server mesh report yet');

        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_MeshTreeState, {
                sc: js_andruavMessages.CONST_TYPE_AndruavSystem_QueryServer_SubCmd_Mesh_Tree,
                v: true,
                st: 'ok',
                tree: c_tree,
            });
        });

        expect(container.textContent).toContain('RootSrv');
        expect(container.textContent).toContain('MotherSrv');
        expect(container.textContent).toContain('OnboardSrv');
        expect(container.textContent).toContain('level 0 · parent —');
        expect(container.textContent).toContain('level 10 · parent RootSrv');
        expect(container.textContent).toContain('level 100 · parent MotherSrv');
        expect(container.textContent).toContain('connected');
        expect(container.textContent).toContain('down');
        expect(container.textContent).toContain('parent left: shutdown · back: 2026-01-02 03:04:05 UTC');
    });

    test('asks for a fresh tree when the socket becomes registered', () => {
        act(() => {
            root.render(<ClssMeshTreeView />);
        });
        AndruavClientFacade.API_queryMeshTree.mockClear();

        act(() => {
            js_eventEmitter.fn_dispatch(js_event.EE_onSocketStatus, { status: js_andruavMessages.CONST_SOCKET_STATUS_REGISTERED });
        });

        expect(AndruavClientFacade.API_queryMeshTree).toHaveBeenCalledTimes(1);
    });
});
