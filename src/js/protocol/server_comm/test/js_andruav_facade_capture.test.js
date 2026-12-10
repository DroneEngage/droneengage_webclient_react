/**
 * WC-0080 — the de_capture facade sends: channel profiles go out as a
 * CAPTURE_ACTION (6550) with a=SET_CHANNEL_PROFILE (5) on the named
 * channel, and a native camera mode restart goes out with
 * a=SET_CAMERA_MODE (6).
 */
import * as js_andruavMessages from '../../messages/js_andruavMessages.js';
import { AndruavClientFacade } from '../js_andruav_facade.js';
import { AndruavClientWS } from '../js_andruav_ws.js';

jest.mock('../js_andruav_ws.js', () => ({
    AndruavClientWS: { API_sendCMD: jest.fn() },
}));

const C_PARTY = 'party-capture';
const c_unit = { getPartyID: () => C_PARTY };

describe('API_CAPTURE_* wire payloads (WC-0080)', () => {
    beforeEach(() => {
        AndruavClientWS.API_sendCMD.mockClear();
    });

    test.each([
        ['Low', 320, 240, 10],
        ['Medium', 640, 480, 15],
        ['High / native', 0, 0, 0],
    ])('%s sends a=5 on ch=stream with the preset values', (name, w, h, r) => {
        AndruavClientFacade.API_CAPTURE_setChannelProfile(c_unit, 'stream', w, h, r, 0);

        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledTimes(1);
        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION,
            {
                a: js_andruavMessages.CONST_CAPTURE_ACTION_SET_CHANNEL_PROFILE,
                ch: 'stream',
                w, h, r,
                fmt: 0,
            }
        );
    });

    test('a trk rate send carries the chosen fps on the trk channel', () => {
        AndruavClientFacade.API_CAPTURE_setChannelProfile(c_unit, 'trk', 0, 0, 20, 0);

        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION,
            {
                a: js_andruavMessages.CONST_CAPTURE_ACTION_SET_CHANNEL_PROFILE,
                ch: 'trk',
                w: 0, h: 0, r: 20,
                fmt: 0,
            }
        );
    });

    test('a native mode request sends a=6 with the camera and mode', () => {
        AndruavClientFacade.API_CAPTURE_setCameraMode(c_unit, 'capture.cam0', 1920, 1080, 30);

        expect(AndruavClientWS.API_sendCMD).toHaveBeenCalledWith(
            C_PARTY,
            js_andruavMessages.CONST_TYPE_AndruavMessage_CAPTURE_ACTION,
            {
                a: js_andruavMessages.CONST_CAPTURE_ACTION_SET_CAMERA_MODE,
                cam: 'capture.cam0',
                w: 1920, h: 1080, r: 30,
            }
        );
    });
});
