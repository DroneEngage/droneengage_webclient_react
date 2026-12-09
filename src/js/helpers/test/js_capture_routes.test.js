/**
 * WC-0069 — js_capture_routes tests.
 *
 * Pure-function tests over a fake unit's m_Capabilities: capture
 * namespace discovery, the channel route table, tracker-channel pick,
 * track -> camera name resolution, and the human display name.
 */
import {
    CONST_CAPTURE_MODULE_NAME,
    CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM,
    fn_captureSlug,
    fn_findCaptureNs,
    fn_captureRoutes,
    fn_trackerChannel,
    fn_trackedCamera,
    fn_trackCameraName,
    fn_trackerStreamState,
    fn_captureHumanName
} from '../js_capture_routes.js';


function fn_makeUnit(routes) {
    return {
        m_unitName: 'QuadA',
        m_Capabilities: {
            caps: {
                capture: { module: CONST_CAPTURE_MODULE_NAME, advert: { module: CONST_CAPTURE_MODULE_NAME } },
            },
            state: {
                capture: { routes },
            },
        },
    };
}

const c_routes = {
    stream: { cam: 'capture.front', pol: 0 },
    trk: { cam: 'capture.front', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM },
    land: { cam: '', pol: 0 },
};


describe('fn_captureSlug', () => {
    test('lowercases alnum, maps other chars to _, trims edge _', () => {
        expect(fn_captureSlug('Front Cam')).toBe('front_cam');
        expect(fn_captureSlug('IMX500-0')).toBe('imx500_0');
        expect(fn_captureSlug('_lead')).toBe('lead');
        expect(fn_captureSlug('trail!')).toBe('trail');
    });

    test('empty and non-string input gives empty', () => {
        expect(fn_captureSlug('')).toBe('');
        expect(fn_captureSlug(null)).toBe('');
        expect(fn_captureSlug(undefined)).toBe('');
    });
});


describe('fn_findCaptureNs', () => {
    test('finds the namespace by module id', () => {
        const unit = fn_makeUnit(c_routes);
        expect(fn_findCaptureNs(unit)).toBe('capture');
    });

    test('finds a custom cap_ns via advert.module', () => {
        const unit = {
            m_Capabilities: {
                caps: { grabber: { advert: { module: CONST_CAPTURE_MODULE_NAME } } },
            },
        };
        expect(fn_findCaptureNs(unit)).toBe('grabber');
    });

    test('null when the unit has no capture advert', () => {
        expect(fn_findCaptureNs({})).toBe(null);
        expect(fn_findCaptureNs({ m_Capabilities: { caps: { visual_tracker: {} } } })).toBe(null);
    });
});


describe('fn_captureRoutes', () => {
    test('returns the route table', () => {
        expect(fn_captureRoutes(fn_makeUnit(c_routes), 'capture')).toEqual(c_routes);
    });

    test('empty object when state or namespace missing', () => {
        expect(fn_captureRoutes({}, 'capture')).toEqual({});
        expect(fn_captureRoutes(fn_makeUnit(c_routes), 'nosuch')).toEqual({});
    });
});


describe('fn_trackerChannel', () => {
    test('trk wins among follow_stream channels', () => {
        const routes = {
            aaa: { cam: 'x', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM },
            trk: { cam: 'y', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM },
        };
        expect(fn_trackerChannel(routes)).toBe('trk');
    });

    test('first sorted follower when trk is not follow_stream', () => {
        const routes = {
            zzz: { cam: 'x', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM },
            aaa: { cam: 'y', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM },
            trk: { cam: '', pol: 0 },
        };
        expect(fn_trackerChannel(routes)).toBe('aaa');
    });

    test('fixed trk is the fallback', () => {
        expect(fn_trackerChannel({ trk: { cam: '', pol: 0 }, stream: { cam: 'a', pol: 0 } })).toBe('trk');
    });

    test('null when no usable channel', () => {
        expect(fn_trackerChannel({ stream: { cam: 'a', pol: 0 } })).toBe(null);
        expect(fn_trackerChannel({})).toBe(null);
        expect(fn_trackerChannel(undefined)).toBe(null);
    });
});


describe('fn_trackedCamera', () => {
    test('returns the tracker channel camera', () => {
        expect(fn_trackedCamera(fn_makeUnit(c_routes), 'capture')).toBe('capture.front');
    });

    test('empty string when the channel is unrouted', () => {
        const unit = fn_makeUnit({ trk: { cam: '', pol: CONST_CAPTURE_ROUTE_POLICY_FOLLOW_STREAM } });
        expect(fn_trackedCamera(unit, 'capture')).toBe('');
    });

    test('null when no tracker channel', () => {
        const unit = fn_makeUnit({ stream: { cam: 'capture.front', pol: 0 } });
        expect(fn_trackedCamera(unit, 'capture')).toBe(null);
    });
});


describe('fn_trackCameraName', () => {
    const unit = fn_makeUnit(c_routes);

    test('channel-named track resolves to the routed camera', () => {
        expect(fn_trackCameraName(unit, 'capture', { ln: 'trk' })).toBe('capture.front');
    });

    test('camera-named track gives <ns>.<slug>', () => {
        expect(fn_trackCameraName(unit, 'capture', { ln: 'Rear Cam' })).toBe('capture.rear_cam');
    });

    test('null when the track has no usable name', () => {
        expect(fn_trackCameraName(unit, 'capture', {})).toBe(null);
        expect(fn_trackCameraName(unit, 'capture', { ln: '!!!' })).toBe(null);
    });
});


describe('fn_trackerStreamState', () => {
    test('follow_stream stream on another camera needs one route', () => {
        const state = fn_trackerStreamState(fn_makeUnit(c_routes), 'capture', { ln: 'Rear Cam' });
        expect(state.channel).toBe('trk');
        expect(state.cam_name).toBe('capture.rear_cam');
        expect(state.tracked_cam).toBe('capture.front');
        expect(state.follow_stream).toBe(true);
        expect(state.fixed).toBe(false);
        expect(state.is_routed).toBe(false);
        expect(state.needs_route).toBe(true);
    });

    test('follow_stream stream on the routed camera needs no route', () => {
        const state = fn_trackerStreamState(fn_makeUnit(c_routes), 'capture', { ln: 'front' });
        expect(state.is_routed).toBe(true);
        expect(state.needs_route).toBe(false);
    });

    test('fixed trk marks only the routed stream as usable', () => {
        const routes = { trk: { cam: 'capture.rear_cam', pol: 0 } };
        const unit = fn_makeUnit(routes);
        const routed = fn_trackerStreamState(unit, 'capture', { ln: 'Rear Cam' });
        const other = fn_trackerStreamState(unit, 'capture', { ln: 'front' });
        expect(routed.fixed).toBe(true);
        expect(routed.is_routed).toBe(true);
        expect(routed.needs_route).toBe(false);
        expect(other.fixed).toBe(true);
        expect(other.is_routed).toBe(false);
        expect(other.needs_route).toBe(false);
    });

    test('null when the tracker channel or track camera cannot resolve', () => {
        expect(fn_trackerStreamState(fn_makeUnit({ stream: { cam: 'capture.front', pol: 0 } }), 'capture', { ln: 'front' })).toBe(null);
        expect(fn_trackerStreamState(fn_makeUnit(c_routes), 'capture', { ln: '!!!' })).toBe(null);
    });
});


describe('fn_captureHumanName', () => {
    test('DroneName.CameraModuleName.CameraName', () => {
        const unit = fn_makeUnit(c_routes);
        expect(fn_captureHumanName(unit, 'capture.front')).toBe('QuadA.capture.front');
    });
});
