/**
 * TASK-P1F-02 — shared cloud mission dialog render test.
 *
 * Renders <ClssCloudMissionDialog> and drives it with EE_Mission_Loaded
 * replies: metadata listing, kind filter, empty state, server error text,
 * rq correlation, and the select→load round trip.
 */
/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import '../../../../js/i18n.js';
import * as js_session from '../../../../js/state/session.js';
import { js_eventEmitter } from '../../../../js/events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../../../js/events/js_eventList.js';
import ClssCloudMissionDialog from '../jsc_cloud_mission_dialog.jsx';

const LIST_ROWS = [
    { missionId: 'm1', name: 'Plan One', kind: 'de_plan', unitId: '_general_', version: 2, size: 512, updated_at: 1727431200 },
    { missionId: 'o1', name: 'Op Alpha', kind: 'de_operation', unitId: '_general_', version: 1, size: 2048, meta: { roles: ['solo'] }, updated_at: 1727431300 },
];

describe('TASK-P1F-02 ClssCloudMissionDialog', () => {
    let container;
    let root;
    let facade;
    let spyFacade;
    let onLoad;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        facade = {
            API_listMissions: jest.fn(),
            API_loadMission: jest.fn(),
            API_deleteMission: jest.fn(),
        };
        spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade').mockReturnValue(facade);
        onLoad = jest.fn();
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        document.body.removeChild(container);
        spyFacade.mockRestore();
    });

    function renderDialog(props = {}) {
        act(() => {
            root.render(<ClssCloudMissionDialog dialogProps={{ p_callback: onLoad, ...props }} />);
        });
    }

    function reply(payload) {
        act(() => { js_eventEmitter.fn_dispatch(js_event.EE_Mission_Loaded, payload); });
    }

    function listRq() {
        return facade.API_listMissions.mock.calls[0][0].rq;
    }

    test('requests the metadata listing on open', () => {
        renderDialog();
        expect(facade.API_listMissions).toHaveBeenCalledTimes(1);
        const arg = facade.API_listMissions.mock.calls[0][0];
        expect(arg.unitId).toBe('_general_');
        expect(typeof arg.rq).toBe('string');
    });

    test('renders rows with kind badges, version, size and unit', () => {
        renderDialog();
        reply({ s: 'OK', list: true, missions: LIST_ROWS, rq: listRq() });
        expect(document.body.textContent).toContain('Plan One');
        expect(document.body.textContent).toContain('Op Alpha');
        expect(document.body.textContent).toContain('de_plan');
        expect(document.body.textContent).toContain('de_operation');
        expect(document.body.textContent).toContain('2.0 KB');
    });

    test('kind filter hides other kinds', () => {
        renderDialog({ p_kind: 'de_operation' });
        reply({ s: 'OK', list: true, missions: LIST_ROWS, rq: listRq() });
        expect(document.body.textContent).toContain('Op Alpha');
        expect(document.body.textContent).not.toContain('Plan One');
    });

    test('empty listing shows the empty state', () => {
        renderDialog();
        reply({ s: 'OK', list: true, missions: [], rq: listRq() });
        expect(document.body.textContent).toContain('No saved missions found.');
    });

    test('server error text is shown', () => {
        renderDialog();
        reply({ s: 'ERROR:storage offline', rq: listRq() });
        expect(document.body.textContent).toContain('storage offline');
    });

    test('replies with a foreign rq are ignored', () => {
        renderDialog();
        reply({ s: 'OK', list: true, missions: LIST_ROWS, rq: 'someone-else' });
        expect(document.body.textContent).not.toContain('Plan One');
        // still in loading state
        expect(document.body.textContent).toContain('Loading');
    });

    test('select → Load fetches the row and returns {kind, data} to the caller', () => {
        renderDialog({ p_kind: 'de_plan' });
        reply({ s: 'OK', list: true, missions: LIST_ROWS, rq: listRq() });

        const row = [...document.body.querySelectorAll('.list-group-item')]
            .find((el) => el.textContent.includes('Plan One'));
        act(() => { row.click(); });

        const loadBtn = document.body.querySelector('#btnCloudMissionLoad');
        act(() => { loadBtn.click(); });

        expect(facade.API_loadMission).toHaveBeenCalledTimes(1);
        const loadArgs = facade.API_loadMission.mock.calls[0];
        expect(loadArgs[0]).toBe('_general_');
        expect(loadArgs[1]).toBe('m1');
        const loadRq = loadArgs[2].rq;

        const planData = { fileType: 'de_plan', de_mission: {} };
        reply({ s: 'OK', mission: { id: 'm1', name: 'Plan One', kind: 'de_plan', data: planData }, rq: loadRq });

        expect(onLoad).toHaveBeenCalledWith({ kind: 'de_plan', data: planData, missionId: 'm1', name: 'Plan One' });
    });

    test('legacy rows with inline data deliver without a second request', () => {
        renderDialog();
        const legacy = [{ id: 'm9', name: 'Legacy', unit_id: '_general_', version: 3, data: { fileType: 'de_plan' } }];
        reply({ s: 'OK', mission: legacy });   // old server: no rq, mission is an array

        const row = [...document.body.querySelectorAll('.list-group-item')]
            .find((el) => el.textContent.includes('Legacy'));
        act(() => { row.click(); });
        const loadBtn = document.body.querySelector('#btnCloudMissionLoad');
        act(() => { loadBtn.click(); });

        expect(facade.API_loadMission).not.toHaveBeenCalled();
        expect(onLoad).toHaveBeenCalledWith({ kind: 'de_plan', data: { fileType: 'de_plan' }, missionId: 'm9', name: 'Legacy' });
    });
});
