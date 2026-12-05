import * as js_andruavMessages from '../../messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../js_andruav_facade.js';
import { AndruavClientWS } from '../js_andruav_ws.js';

jest.mock('../js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const C_PARTY = 'party-tracking-aim';
const c_unit = { getPartyID: () => C_PARTY };

describe('API_sendTrackingAim (WC-0074)', () => {
    beforeEach(() => {
        AndruavClientWS.API_sendCMD.mockClear();
    });

    test.each([
        ['KEEP', js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_KEEP, null, { am: 0 }],
        ['nearer', null, -1, { sd: -1 }],
        ['farther', null, 1, { sd: 1 }],
        ['FLY_TO', js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_TO, null, { am: 1 }],
        ['FLY_AWAY', js_andruavMessages.CONST_DEPILOT_TRACKING_AIM_FLY_AWAY, null, { am: 2 }],
    ])('%s sends the correct DEPilot_Control payload', (name, aim, steps, expected_ms) => {
        AndruavClientFacade.API_sendTrackingAim(c_unit, aim, steps);

        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledTimes(1);
        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_DEPilot_Control,
            expected_ms
        );
    });

    test('an empty aim command sends nothing', () => {
        AndruavClientFacade.API_sendTrackingAim(c_unit, null, null);
        AndruavClientFacade.API_sendTrackingAim(c_unit, null, 0);

        expect(AndruavClientWS.API_sendCMD).not.toHaveBeenCalled();
    });
});
