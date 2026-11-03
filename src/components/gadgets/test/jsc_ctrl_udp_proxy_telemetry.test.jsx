/**
 * GL-0111 — the udp proxy control shows a stranger's waiting GCS request
 * as a flickering badge (source IP, '+N more'), asks the relay with 9021
 * act:'query' on mount, and clears when the request is answered or
 * expires. No modal may open, and the badge is control-permission only.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCtrlUDPPoxyTelemetry from '../jsc_ctrl_udp_proxy_telemetry.jsx';

// the control reads unit fields through useUnitField — feed it from the
// test fixture instead of the session store
let mock_fields = {};
jest.mock('../../../js/hooks/useUnitField.js', () => ({
    useUnitField: (partyId, fieldPath) => mock_fields[fieldPath],
}));
jest.mock('../../../js/hooks/useEventSubscription.js', () => ({
    useEventSubscription: () => {},
}));

// the 9021 send would reach js_andruav_ws — capture it at the facade
const mock_sent = [];
jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => ({
        API_udpProxyPeerRequest: (unit, act, extra) => mock_sent.push({ unit, act, extra }),
        API_requestUdpProxyStatus: () => {},
        API_adjustTelemetryDataRate: () => {},
        API_pauseTelemetry: () => {},
        API_resumeTelemetry: () => {},
    }),
}));

let mock_can_control = true;
jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canControl: () => mock_can_control },
}));

const UNIT = {
    getPartyID: () => 'unit1',
    m_Telemetry: {
        m_udpProxy_active: true,
        m_udpProxy_ip: '1.2.3.4',
        m_udpProxy_port: 50051,
        m_udpProxy_paused: false,
        m_telemetry_level: 0,
        m_telemetry_auto_level: null,
    },
};

function fn_render() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={UNIT} />);
    });
    return { container, root };
}

beforeEach(() => {
    mock_fields = {};
    mock_sent.length = 0;
    mock_can_control = true;
    document.body.innerHTML = '';
});

test('a waiting attempt shows a flickering badge with the source IP', () => {
    mock_fields['m_Telemetry.m_udpProxy_gcs_attempt'] = {
        ip: '10.0.0.9', port: 50000, others: 0, until_ms: Date.now() + 15000,
    };
    const { container } = fn_render();
    const badge = container.querySelector('#udpproxy_gcs_attempt');
    expect(badge).not.toBeNull();
    expect(badge.className).toContain('blink_alert');
    expect(badge.textContent).toContain('10.0.0.9');
    expect(container.querySelector('.modal')).toBeNull();
});

test("'+N more' shows when others is above 0", () => {
    mock_fields['m_Telemetry.m_udpProxy_gcs_attempt'] = {
        ip: '10.0.0.9', port: 50000, others: 3, until_ms: Date.now() + 15000,
    };
    const { container } = fn_render();
    const badge = container.querySelector('#udpproxy_gcs_attempt');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('+3');
});

test('no badge when the request was answered elsewhere or expired', () => {
    mock_fields['m_Telemetry.m_udpProxy_gcs_attempt'] = null;
    let r = fn_render();
    expect(r.container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    r.root.unmount();

    mock_fields['m_Telemetry.m_udpProxy_gcs_attempt'] = {
        ip: '10.0.0.9', port: 50000, others: 0, until_ms: Date.now() - 1000,
    };
    r = fn_render();
    expect(r.container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    r.root.unmount();
});

test('the control asks the relay with 9021 act query on mount', () => {
    fn_render();
    expect(mock_sent.some((s) => s.act === 'query')).toBe(true);
});

test('a user without control permission sees no badge', () => {
    mock_can_control = false;
    mock_fields['m_Telemetry.m_udpProxy_gcs_attempt'] = {
        ip: '10.0.0.9', port: 50000, others: 0, until_ms: Date.now() + 15000,
    };
    const { container } = fn_render();
    expect(container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
});
