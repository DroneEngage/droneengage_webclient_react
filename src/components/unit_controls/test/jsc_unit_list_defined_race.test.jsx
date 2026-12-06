/* eslint-disable testing-library/no-unnecessary-act */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import '../../../js/i18n.js';
import ClssAndruavUnitList, { ClssAndruavUnitList as ClssAndruavUnitListClass } from '../jsc_unitControlMainList.jsx';
import ClssAndruavUnitListArray from '../jsc_unitControlArrayView.jsx';
import { CAndruavUnitObject, AndruavUnitList } from '../../../js/model/js_andruavUnit.js';
import * as js_session from '../../../js/state/session.js';
import { notifyUnitFieldChanged } from '../../../js/store/unitStore.js';

window.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../gadgets/jsc_ctrl_hudControl.jsx', () => ({ ClssCtrlHUD: () => null }));

jest.mock('../../../js/state/session.js', () => ({
    ...jest.requireActual('../../../js/state/session.js'),
    fn_getAndruavFacade: () => ({
        API_udpProxyPeerRequest: () => {},
        API_requestCameraList: () => {},
        API_requestSoundList: () => {},
    }),
}));

function makeUnit(partyId) {
    const unit = new CAndruavUnitObject();
    unit.setPartyID(partyId);
    unit.m_unitName = 'race-drone';
    unit.m_IsGCS = false;
    unit.m_defined = false;
    return unit;
}

describe('WC-0085 unit list defined race', () => {
    let container;
    let root;
    const partyId = 'party-defined-race';

    beforeEach(() => {
        js_session.fn_setAndruavUnitList(AndruavUnitList);
        AndruavUnitList.fn_resetList();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        document.body.removeChild(container);
        AndruavUnitList.fn_resetList();
    });

    test('a unit created before its ID becomes visible when m_defined is set', () => {
        const unit = makeUnit(partyId);
        AndruavUnitList.Add(partyId, unit);

        act(() => {
            root.render(<ClssAndruavUnitList tab_planning={false} tab_main={true} tab_log={false} tab_details={false} tab_module={false} />);
        });

        expect(container.textContent).toContain('No Online Units');
        expect(container.textContent).not.toContain('race-drone');

        act(() => {
            unit.m_defined = true;
            notifyUnitFieldChanged(partyId, 'm_defined');
        });

        expect(container.textContent).toContain('Online Units - 1');
        expect(container.textContent).toContain('race-drone');
        expect(container.querySelector('i[class*="bi-camera"]')).not.toBeNull();
    });

    test('the array list leaves the empty state when m_defined is set', () => {
        const unit = makeUnit(partyId);
        AndruavUnitList.Add(partyId, unit);

        act(() => {
            root.render(<ClssAndruavUnitListArray prop_speed={true} prop_battery={true} prob_wp={true} prob_ekf={true} prob_alt={true} prob_ws={true} />);
        });

        expect(container.textContent).toContain('No Online Units');

        act(() => {
            unit.m_defined = true;
            notifyUnitFieldChanged(partyId, 'm_defined');
        });

        expect(container.textContent).not.toContain('No Online Units');
        expect(container.textContent).toContain('race-drone');
    });

    test('a telemetry field notification does not re-render the main unit list', () => {
        const unit = makeUnit(partyId);
        unit.m_defined = true;
        AndruavUnitList.Add(partyId, unit);
        const renderSpy = jest.spyOn(ClssAndruavUnitListClass.prototype, 'render');

        act(() => {
            root.render(<ClssAndruavUnitList tab_planning={false} tab_main={true} tab_log={false} tab_details={false} tab_module={false} />);
        });
        renderSpy.mockClear();

        act(() => {
            unit.m_Nav_Info.p_Location.alt_relative = 42;
            notifyUnitFieldChanged(partyId, 'm_Nav_Info.p_Location.alt_relative');
        });

        expect(renderSpy).not.toHaveBeenCalled();
        renderSpy.mockRestore();
    });
});
