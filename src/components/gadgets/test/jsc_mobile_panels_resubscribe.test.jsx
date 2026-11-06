/**
 * WC-0042 — the mobile panels stay mounted while the selected unit
 * changes. They must drop the old unit subscriptions and subscribe to
 * the new unit (also from no unit to a unit).
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssMobileModuleDetailsPanel from '../mobile/jsc_mobile_module_details_panel.jsx';
import ClssMobileTelemetryPanel from '../mobile/jsc_mobile_telemetry_panel.jsx';

const mock_active = new Set();
jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: (partyId, field) => {
        const key = `${partyId}|${field}`;
        mock_active.add(key);
        return () => mock_active.delete(key);
    },
}));
jest.mock('../../../js/hooks/EventBridge.jsx', () => ({ EventBridge: () => null }));
jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => ({ API_requestUdpProxyStatus: () => {} }),
}));
jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canControl: () => true },
}));

function fn_unit(id) {
    return {
        getPartyID: () => id,
        m_modules: { m_list: [], getModuleByKey: () => null, compareVersions: () => 0 },
        m_Telemetry: {
            m_udpProxy_active: false, m_udpProxy_ip: '', m_udpProxy_port: 0,
            m_udpProxy_paused: false, m_telemetry_level: 0, m_telemetry_auto_level: null,
        },
        fn_getVersion: () => '1',
        fn_getIsDE: () => false,
    };
}

const ids = () => Array.from(mock_active).map((k) => k.split('|')[0]);

describe.each([
    ['module details', ClssMobileModuleDetailsPanel],
    ['telemetry', ClssMobileTelemetryPanel],
])('%s panel', (name, Panel) => {
    let root, el;
    beforeEach(() => {
        mock_active.clear();
        el = document.createElement('div');
        document.body.appendChild(el);
        root = createRoot(el);
    });
    afterEach(() => {
        act(() => root.unmount());
        el.remove();
    });
    const render = (unit) => act(() => root.render(<Panel p_unit={unit} p_isOpen={true} p_onClose={() => {}} />));

    it('moves subscriptions to the new unit', () => {
        render(fn_unit('a'));
        expect(ids().length).toBeGreaterThan(0);
        expect(ids().every((i) => i === 'a')).toBe(true);
        render(fn_unit('b'));
        expect(ids().length).toBeGreaterThan(0);
        expect(ids().every((i) => i === 'b')).toBe(true);
    });

    it('subscribes when a unit appears after mount', () => {
        render(null);
        expect(ids()).toEqual([]);
        render(fn_unit('c'));
        expect(ids().every((i) => i === 'c')).toBe(true);
        expect(ids().length).toBeGreaterThan(0);
    });
});
