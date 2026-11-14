/**
 * WC-0048 — the GNSS inject gadget shows the GPS_INPUT state and rate,
 * the RTCM rate and the NTRIP state, and renders nothing at all while
 * the unit has sent no 6549 status.
 */

/* eslint-disable testing-library/no-unnecessary-act */
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../js/i18n.js';
import ClssCtrlGnssInjectStatus from '../jsc_ctrl_gnss_inject_status.jsx';

// the control reads unit fields off the unit object and re-renders via
// subscribeUnitField — the store is stubbed, fixtures set the fields on
// the unit directly
jest.mock('../../../js/store/unitStore.js', () => ({
    subscribeUnitField: () => () => {},
}));

function fn_unit(with_feedback = true) {
    return {
        getPartyID: () => 'unit1',
        m_gnss_inject: {
            m_valid_unit_feedback: with_feedback,
            m_last_update: Date.now(),
            m_src: 'bus',
            m_fix_type: 4,
            m_sats: 12,
            m_inject_state: 'active',
            m_gps_input_rate_hz: 9.95,
            m_fix_age_ms: 95,
            m_err: null,
            m_rtcm_state: 'active',
            m_rtcm_bps: 360,
            m_rtcm_err: null,
            m_ntrip_state: 'connected',
            m_ntrip_bps: 360,
            m_ntrip_err: null,
        },
    };
}

function fn_render(unit) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(<ClssCtrlGnssInjectStatus p_unit={unit} />);
    });
    return container;
}

beforeEach(() => {
    document.body.innerHTML = '';
});

test('renders GPS_INPUT rate, RTCM rate and NTRIP state', () => {
    const container = fn_render(fn_unit());
    const text = container.textContent;
    expect(text).toContain('GPS active 9.9Hz');
    expect(text).toContain('RTCM 360B/s');
    expect(text).toContain('NTRIP connected 360B/s');
});

test('no 6549 -> no gadget', () => {
    const container = fn_render(fn_unit(false));
    expect(container.textContent).toBe('');
});

test('ntrip off hides the NTRIP line', () => {
    const unit = fn_unit();
    unit.m_gnss_inject.m_ntrip_state = 'off';
    const container = fn_render(unit);
    expect(container.textContent).not.toContain('NTRIP');
});
