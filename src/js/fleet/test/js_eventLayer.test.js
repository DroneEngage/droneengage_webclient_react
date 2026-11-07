/**
 * js_eventLayer tests: the 2D-map event chips.
 *
 * Mocks cut every map/session import: js_leafletmap.m_Map is a stub the
 * chips "addTo" without a real Leaflet map, the unit list answers only
 * 'u1' (30.5, 31.5), the popup service is a no-op.
 */
// jest.mock calls are hoisted above these imports by babel-jest.
import { js_eventLayer } from '../js_eventLayer.js';

jest.mock('../../maps/js_leafletmap.js', () => ({
    js_leafletmap: { m_Map: { addLayer: () => {} } },
}));
jest.mock('../../events/js_eventEmitter.js', () => ({
    js_eventEmitter: { fn_subscribe: () => {}, fn_dispatch: () => {} },
}));
jest.mock('../../events/js_eventList.js', () => ({
    EVENTS: { EE_mapViewChanged: 'EE_mapViewChanged' },
}));
jest.mock('../../services/map/mapPopupService.js', () => ({
    mapPopupService: {
        fn_openPopup: () => {},
        fn_closeIfNotPinned: () => {},
        fn_isOpen: () => false,
    },
}));
jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: () => ({
        fn_getUnit: (party) => (party === 'u1'
            ? { m_Nav_Info: { p_Location: { lat: 30.5, lng: 31.5 } } }
            : null),
    }),
}));

function fn_env(p_over) {
    return {
        v: 1, src: 'u1', n: 'gate.open', run: 'run-1',
        id: 'e-' + Math.floor(Math.random() * 1e9), t: 1000,
        ...p_over,
    };
}

function fn_data(p_env, p_unit) {
    return { entry: p_env, senderID: p_env.src, receivedAt: 1000, unit: p_unit };
}

beforeEach(() => js_eventLayer.fn_clear());


test('a plain event chips at the firing unit\'s position', () => {
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ id: 'e1' })));
    expect(js_eventLayer.m_chips.size).toBe(1);
    const chip = [...js_eventLayer.m_chips.values()][0];
    expect(chip.rec.pos).toEqual([30.5, 31.5]);
    expect(chip.rec.name).toBe('gate.open');
    expect(chip.marker).not.toBeNull();
});

test('a payload pos wins over the unit position', () => {
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ id: 'e2', p: { pos: [40, 41] } })));
    const chip = [...js_eventLayer.m_chips.values()][0];
    expect(chip.rec.pos).toEqual([40, 41]);
});

test('a payload lat/lng pair also positions the chip', () => {
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ id: 'e3', p: { lat: 50, lng: 51 } })));
    const chip = [...js_eventLayer.m_chips.values()][0];
    expect(chip.rec.pos).toEqual([50, 51]);
});

test('sys.*, non-v1 and empty envelopes get no chip', () => {
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ n: 'sys.facts.req' })));
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ v: 2 })));
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ n: '' })));
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ src: '' })));
    js_eventLayer.fn_noteEvent(null);
    expect(js_eventLayer.m_chips.size).toBe(0);
});

test('a resend (same envelope id) never double-chips', () => {
    const env = fn_env({ id: 'e-dup', p: { pos: [10, 11] } });
    js_eventLayer.fn_noteEvent(fn_data(env));
    js_eventLayer.fn_noteEvent(fn_data({ ...env, p: { pos: [20, 21] } }));
    expect(js_eventLayer.m_chips.size).toBe(1);
    expect([...js_eventLayer.m_chips.values()][0].rec.pos).toEqual([10, 11]);
});

test('a resend without an id dedupes on source+seq', () => {
    const env = fn_env({ id: undefined, seq: 7 });
    js_eventLayer.fn_noteEvent(fn_data(env));
    js_eventLayer.fn_noteEvent(fn_data(env));
    expect(js_eventLayer.m_chips.size).toBe(1);
});

test('each source keeps only its newest chips', () => {
    for (let i = 0; i < 7; ++i) {
        js_eventLayer.fn_noteEvent(fn_data(fn_env({ id: 'keep-' + i, n: 'ev' + i })));
    }
    expect(js_eventLayer.m_chips.size).toBe(5);
    const names = [...js_eventLayer.m_chips.values()].map((c) => c.rec.name);
    expect(names).toEqual(['ev2', 'ev3', 'ev4', 'ev5', 'ev6']);
    expect(js_eventLayer.m_by_src.get('u1')).toHaveLength(5);
});

test('an event from a unit with no position and no payload geo gets no chip', () => {
    js_eventLayer.fn_noteEvent(fn_data(fn_env({ id: 'e9', src: 'u2' }), null));
    expect(js_eventLayer.m_chips.size).toBe(0);
});
