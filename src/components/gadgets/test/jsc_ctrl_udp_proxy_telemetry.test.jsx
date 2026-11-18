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
import { AndruavClientFacade } from '../../../js/protocol/server_comm/js_andruav_facade.js';

// the control reads unit fields off the unit object and re-renders via
// subscribeUnitField — the store is stubbed, fixtures set the fields on
// the unit directly
jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
    notifyUnitFieldChanged: () => {},
}));
jest.mock('../../../js/hooks/useEventSubscription.js', () => ({
    useEventSubscription: () => {},
}));

// DE-0062: the real facade is under test - js_andruav_ws spins up its
// singleton at module load, so stub the two send entry points
jest.mock('../../../js/protocol/server_comm/js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn(), _API_sendSYSCMD: jest.fn() },
}));

// the 9021 send would reach js_andruav_ws — capture it at the facade.
// fn_getAndruavUnitList feeds the REAL facade's fn_onUdpProxyPeer (DE-0062)
const mock_sent = [];
const mock_units = {};
jest.mock('../../../js/state/session.js', () => ({
    fn_getAndruavFacade: () => ({
        API_udpProxyPeerRequest: (unit, act, extra) => mock_sent.push({ unit, act, extra }),
        API_requestUdpProxyStatus: () => {},
        API_adjustTelemetryDataRate: () => {},
        API_pauseTelemetry: () => {},
        API_resumeTelemetry: () => {},
    }),
    fn_getAndruavUnitList: () => ({
        fn_getUnit: (pid) => mock_units[pid],
    }),
}));

let mock_can_control = true;
jest.mock('../../../js/protocol/auth/js_andruav_auth.js', () => ({
    js_andruavAuth: { fn_do_canControl: () => mock_can_control },
}));

// the 'reject longer' duration comes from the global config — a getter
// lets each test set its own value
let mock_reject_longer = 600;
jest.mock('../../../js/config/js_siteConfig.js', () => ({
    get CONST_UDP_REJECT_LONGER_S() {
        return mock_reject_longer;
    },
}));

function fn_unit() {
    return {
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
}

function fn_render(p_unit) {
    const unit = p_unit || fn_unit();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={unit} />);
    });
    return { container, root, unit };
}

beforeEach(() => {
    mock_sent.length = 0;
    for (const k of Object.keys(mock_units)) delete mock_units[k];
    mock_can_control = true;
    mock_reject_longer = 600;
    document.body.innerHTML = '';
});

const ATTEMPT = { ip: '10.0.0.9', port: 50000, others: 0, until_ms: Date.now() + 15000 };

function fn_with_attempt(p_fields) {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_attempt = Object.assign({}, ATTEMPT, p_fields);
    return fn_render(unit);
}

function fn_click(p_el) {
    act(() => {
        p_el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

test('a waiting attempt shows a flickering badge with the source IP', () => {
    const { container } = fn_with_attempt();
    const badge = container.querySelector('#udpproxy_gcs_attempt');
    expect(badge).not.toBeNull();
    expect(badge.className).toContain('blink_alert');
    expect(badge.textContent).toContain('10.0.0.9');
    expect(container.querySelector('.modal')).toBeNull();
});

test("'+N more' shows when others is above 0", () => {
    const { container } = fn_with_attempt({ others: 3 });
    const badge = container.querySelector('#udpproxy_gcs_attempt');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('+3');
});

test('no badge when the request was answered elsewhere or expired', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_attempt = null;
    let r = fn_render(unit);
    expect(r.container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    r.root.unmount();

    r = fn_with_attempt({ until_ms: Date.now() - 1000 });
    expect(r.container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    r.root.unmount();
});

test('the control asks the relay with 9021 act query on mount', () => {
    fn_render();
    expect(mock_sent.some((s) => s.act === 'query')).toBe(true);
});

test('a user without control permission sees no badge', () => {
    mock_can_control = false;
    const { container } = fn_with_attempt();
    expect(container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
});

// --- GL-0112: Approve / Reject / 'reject longer' ----------------------

test('Approve sends 9021 switch with the waiting ip and port', () => {
    const { container } = fn_with_attempt();
    fn_click(container.querySelector('#udpproxy_gcs_approve'));
    const sw = mock_sent.find((s) => s.act === 'switch');
    expect(sw).toBeTruthy();
    expect(sw.extra).toEqual({ ip: '10.0.0.9', port: 50000 });
});

test('the Approve text says the current GCS will be disconnected', () => {
    const { container } = fn_with_attempt();
    expect(container.querySelector('#udpproxy_gcs_approve').textContent).toContain('disconnect');
});

test('Reject sends secs 10, and the configured value with reject longer ticked', () => {
    const { container } = fn_with_attempt();
    fn_click(container.querySelector('#udpproxy_gcs_reject'));
    expect(mock_sent.find((s) => s.act === 'reject').extra).toEqual({ ip: '10.0.0.9', secs: 10 });

    fn_click(container.querySelector('#udpproxy_gcs_reject_longer'));
    fn_click(container.querySelector('#udpproxy_gcs_reject'));
    expect(mock_sent.filter((s) => s.act === 'reject')[1].extra.secs).toBe(600);
});

test('changing the config value changes the seconds sent', () => {
    mock_reject_longer = 300;
    const { container } = fn_with_attempt();
    fn_click(container.querySelector('#udpproxy_gcs_reject_longer'));
    fn_click(container.querySelector('#udpproxy_gcs_reject'));
    expect(mock_sent.find((s) => s.act === 'reject').extra.secs).toBe(300);
});

test('the countdown shows while a request waits, and no seconds next to the checkbox', () => {
    const { container } = fn_with_attempt();
    expect(container.querySelector('#udpproxy_gcs_countdown').textContent).toContain('15');
    expect(container.querySelector('#udpproxy_gcs_reject_longer').parentElement.textContent).not.toMatch(/\d/);
});

test('a refused reply shows a visible message', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_peer_error = 'relay_unavailable';
    const { container } = fn_render(unit);
    const err = container.querySelector('#udpproxy_gcs_error');
    expect(err).not.toBeNull();
    expect(err.textContent).toContain('relay_unavailable');
});

// --- DE-0062: the real facade clears the badge ------------------------
// These feed the real fn_onUdpProxyPeer (js_andruav_facade.js:927): a
// switched push clears the waiting attempt, and a reply carrying the
// pinned row resets it - the badge must be gone in both cases.

test('a switched push through fn_onUdpProxyPeer clears the waiting badge', () => {
    const { container, root, unit } = fn_with_attempt();
    expect(container.querySelector('#udpproxy_gcs_attempt')).not.toBeNull();
    mock_units['unit1'] = unit;
    act(() => {
        AndruavClientFacade.fn_onUdpProxyPeer({
            tg_unit: 'unit1', act: 'switched',
            from_ip: '10.5.5.5', from_port: 14550, reason: 'approved',
        });
    });
    expect(unit.m_Telemetry.m_udpProxy_gcs_attempt).toBeNull();
    act(() => {
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={unit} />);
    });
    expect(container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    // the new holder became the visible pin
    expect(container.querySelector('#udpproxy_gcs_pinned').textContent).toContain('10.5.5.5');
});

test('a reply with pinned data through fn_onUdpProxyPeer resets the waiting badge', () => {
    const { container, root, unit } = fn_with_attempt();
    expect(container.querySelector('#udpproxy_gcs_attempt')).not.toBeNull();
    mock_units['unit1'] = unit;
    act(() => {
        AndruavClientFacade.fn_onUdpProxyPeer({
            tg_unit: 'unit1',
            pinned: { gcs: { ip: '10.6.6.6', port: 14550 } },
        });
    });
    expect(unit.m_Telemetry.m_udpProxy_gcs_attempt).toBeNull();
    act(() => {
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={unit} />);
    });
    expect(container.querySelector('#udpproxy_gcs_attempt')).toBeNull();
    expect(container.querySelector('#udpproxy_gcs_pinned').textContent).toContain('10.6.6.6');
});

// --- GL-0113: auto-switch notice, Kick, Change port -------------------

test('an idle takeover shows a badge naming the new source and a Kick button', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_switched = { ip: '10.5.5.5', port: 14550, reason: 'idle' };
    const { container } = fn_render(unit);
    const badge = container.querySelector('#udpproxy_gcs_idle_badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('10.5.5.5');
    expect(badge.textContent).toContain('14550');
    expect(container.querySelector('#udpproxy_gcs_kick')).not.toBeNull();
});

test('a same_ip switch shows only in the details, without a flicker', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_switched = { ip: '10.5.5.5', port: 14551, reason: 'same_ip' };
    const { container } = fn_render(unit);
    const detail = container.querySelector('#udpproxy_gcs_sameip');
    expect(detail).not.toBeNull();
    expect(detail.className).not.toContain('blink');
    expect(container.querySelector('#udpproxy_gcs_idle_badge')).toBeNull();
});

test('Kick sends 9021 kick, and a following gcs_switched updates the control', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_switched = { ip: '10.5.5.5', port: 14550, reason: 'idle' };
    const { container, root } = fn_render(unit);
    fn_click(container.querySelector('#udpproxy_gcs_kick'));
    const kick = mock_sent.find((s) => s.act === 'kick');
    expect(kick).toBeTruthy();
    expect(kick.extra).toEqual({ secs: 10 });

    // the relay answers with gcs_switched 'kicked': the loud badge is
    // replaced by the details line
    act(() => {
        unit.m_Telemetry.m_udpProxy_gcs_switched = { ip: '10.5.5.5', port: 14550, reason: 'kicked' };
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={unit} />);
    });
    expect(container.querySelector('#udpproxy_gcs_idle_badge')).toBeNull();
});

test('Kick sends the configured value with reject longer ticked', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_gcs_switched = { ip: '10.5.5.5', port: 14550, reason: 'idle' };
    const { container } = fn_render(unit);
    fn_click(container.querySelector('#udpproxy_gcs_kick_longer'));
    fn_click(container.querySelector('#udpproxy_gcs_kick'));
    expect(mock_sent.find((s) => s.act === 'kick').extra.secs).toBe(600);
});

test('the control shows the current GCS ip and port', () => {
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_pinned = { ip: '10.6.6.6', port: 14550 };
    const { container } = fn_render(unit);
    expect(container.querySelector('#udpproxy_gcs_pinned').textContent).toContain('10.6.6.6');
    expect(container.querySelector('#udpproxy_gcs_pinned').textContent).toContain('14550');
});

test('Change port asks for confirmation, sends change_port, and shows the new port', () => {
    const confirm_mock = jest.fn(() => true);
    globalThis.confirm = confirm_mock;
    // the control still shows the pre-move port - the new one only
    // arrives with the 'changed' message after the click
    const unit = fn_unit();
    unit.m_Telemetry.m_udpProxy_socket2 = { address: 'relay.test', port: 47000 };
    const { container, root } = fn_render(unit);
    expect(container.querySelector('#udpproxy_socket2_port').textContent).toContain('47000');
    fn_click(container.querySelector('#udpproxy_gcs_change_port'));
    expect(confirm_mock).toHaveBeenCalled();
    expect(mock_sent.some((s) => s.act === 'change_port')).toBe(true);

    // the relay answers with 'changed': socket2 now carries the new port
    act(() => {
        unit.m_Telemetry.m_udpProxy_socket2 = { address: 'relay.test', port: 48001 };
        root.render(<ClssCtrlUDPPoxyTelemetry p_unit={unit} />);
    });
    expect(container.querySelector('#udpproxy_socket2_port').textContent).toContain('48001');
    expect(container.querySelector('#udpproxy_socket2_port').textContent).not.toContain('47000');

    // declining the confirm sends nothing
    mock_sent.length = 0;
    confirm_mock.mockReturnValue(false);
    fn_click(container.querySelector('#udpproxy_gcs_change_port'));
    expect(mock_sent.some((s) => s.act === 'change_port')).toBe(false);
});
