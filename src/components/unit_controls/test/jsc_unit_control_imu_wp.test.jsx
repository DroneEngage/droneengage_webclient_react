/**
 * MP-0267 — WP tile FC/mission mode toggle test.
 *
 * Renders <ClssCtrlDroneIMU> and asserts the WP tile (#wpd) shows the FC
 * waypoint text by default, toggles to mission nav progress when the
 * unit reports a v2 mwp (MP-0266), and never offers mission mode
 * without it. The choice persists through js_localStorage and a storage
 * failure must not break rendering.
 */
/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import '../../../js/i18n.js';
import { CAndruavUnitObject } from '../../../js/model/js_andruavUnit.js';
import ClssCtrlDroneIMU from '../jsc_unit_control_imu.jsx';
import * as js_preferences from '../../../js/state/preferences.js';
import { js_localStorage } from '../../../js/state/js_localStorage.js';

/* WC-0038 — the udp proxy telemetry gadget (GL-0111) queries the
 * facade from a mount effect; this suite has no live facade, so give
 * it a stub instead of the null the unconnected session returns. */
jest.mock('../../../js/state/session.js', () => ({
    ...jest.requireActual('../../../js/state/session.js'),
    fn_getAndruavFacade: () => ({ API_udpProxyPeerRequest: () => {} }),
}));

function makeUnit(sv) {
    const u = new CAndruavUnitObject();
    u.init();
    u.setPartyID('party-wp-test');
    u.m_unitName = 'wp-test';
    const t = u.m_Nav_Info._Target;
    t.wp_dist = 120;
    t.wp_num = 3;
    t.wp_count = 20;
    t.mission_state = 2;   // MISSION_STATE_ACTIVE -> distance coloured
    u.m_Supervisor = sv;
    return u;
}

const SV = {
    eng: 'v2', st: 'RUNNING', mis: 'wide_search', mst: 'ACTIVE',
    step: 's2', seq: 6, mwp: [4, 9], stack: [], wait: null,
};

describe('MP-0267 WP tile FC/mission toggle', () => {
    let container;
    let root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        js_preferences.fn_setWpTileMissionMode(false);
        js_localStorage.fn_setWpTileMissionMode(false);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        document.body.removeChild(container);
    });

    function renderWith(sv) {
        const unit = makeUnit(sv);
        act(() => { root.render(<ClssCtrlDroneIMU p_unit={unit} />); });
        return unit;
    }

    const clickWpd = () => {
        act(() => {
            container.querySelector('#wpd')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };

    test('FC mode renders the existing waypoint text', () => {
        renderWith(SV);
        const val = container.querySelector('#wpd .t_value');
        expect(val).not.toBeNull();
        expect(val.textContent).toContain('>> 3/20');
        expect(val.textContent).not.toContain('wide_search');
    });

    test('click with mwp switches to mission progress; click again restores FC', () => {
        renderWith(SV);
        clickWpd();
        const val = container.querySelector('#wpd .t_value');
        expect(val.textContent).toContain('4/9');
        expect(val.textContent).toContain('wide_search');
        expect(val.textContent).not.toContain('>> 3/20');
        // the mode name shows the full mission id + step in the tooltip
        expect(container.querySelector('#wpd').title).toContain('wide_search');
        expect(container.querySelector('#wpd').title).toContain('s2');
        // the mission id rides in a bounded span that ellipsizes instead
        // of stretching the rail segment (css_wp_value / t_mission_name)
        const name = container.querySelector('#wpd .t_value.css_wp_value .t_mission_name');
        expect(name).not.toBeNull();
        expect(name.textContent).toContain('wide_search');
        // the choice is persisted
        expect(js_preferences.fn_getWpTileMissionMode()).toBe(true);
        expect(js_localStorage.fn_getWpTileMissionMode()).toBe(true);

        clickWpd();
        expect(val.textContent).toContain('>> 3/20');
        expect(val.textContent).not.toContain('wide_search');
        expect(js_localStorage.fn_getWpTileMissionMode()).toBe(false);
    });

    test('no mwp on a v2 unit -> click stays in FC mode', () => {
        renderWith({ eng: 'v2', st: 'RUNNING', mis: 'wide_search', seq: 6 });
        const val = container.querySelector('#wpd .t_value');
        const before = val.textContent;
        clickWpd();
        expect(val.textContent).toBe(before);
        expect(val.textContent).toContain('>> 3/20');
        expect(js_preferences.fn_getWpTileMissionMode()).toBe(false);
    });

    test('no supervisor at all -> click stays in FC mode', () => {
        renderWith(null);
        const val = container.querySelector('#wpd .t_value');
        const before = val.textContent;
        clickWpd();
        expect(val.textContent).toBe(before);
        expect(js_preferences.fn_getWpTileMissionMode()).toBe(false);
    });

    test('non-v2 engine with an mwp-looking field -> mission mode not offered', () => {
        renderWith({ eng: 'v1', st: 'RUNNING', mis: 'wide_search', mwp: [4, 9] });
        const val = container.querySelector('#wpd .t_value');
        clickWpd();
        expect(val.textContent).toContain('>> 3/20');
        expect(val.textContent).not.toContain('wide_search');
    });

    test('a stored mission-mode choice applies on remount', () => {
        js_preferences.fn_setWpTileMissionMode(true);
        renderWith(SV);
        const val = container.querySelector('#wpd .t_value');
        expect(val.textContent).toContain('4/9');
        expect(val.textContent).toContain('wide_search');
    });

    test('a stored mission-mode choice falls back to FC text without mwp', () => {
        js_preferences.fn_setWpTileMissionMode(true);
        renderWith(null);
        const val = container.querySelector('#wpd .t_value');
        expect(val.textContent).toContain('>> 3/20');
    });

    test('a storage write failure does not break the toggle', () => {
        const spy = jest.spyOn(js_localStorage, 'fn_setWpTileMissionMode')
            .mockImplementation(() => { throw new Error('quota'); });
        renderWith(SV);
        clickWpd();
        const val = container.querySelector('#wpd .t_value');
        expect(val.textContent).toContain('4/9');
        expect(val.textContent).toContain('wide_search');
        expect(js_preferences.fn_getWpTileMissionMode()).toBe(true);
        spy.mockRestore();
    });
});
