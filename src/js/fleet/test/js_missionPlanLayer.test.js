/**
 * js_missionPlanLayer tests — the shared "mission plan on the map"
 * request/draw bookkeeping: per-unit pending requests are matched to
 * 1088 replies by plan.mission so concurrent asks for different missions
 * of the same unit each resolve their own request.
 */
import { js_missionPlanLayer } from '../js_missionPlanLayer.js';
import { js_eventEmitter } from '../../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../../events/js_eventList.js';
import * as js_session from '../../state/session.js';

function fakeUnit(partyId) {
    return { getPartyID: () => partyId };
}

const UNIT = fakeUnit('uav-1');

let sent;
let drawn;
let sub;
let spyFacade;
let spyUnits;

beforeEach(() => {
    js_missionPlanLayer.fn_reset();
    sent = [];
    drawn = [];
    sub = { __test: true };
    js_eventEmitter.fn_subscribe(js_event.EE_msgFromUnit_WayPoints, sub,
        (_me, d) => drawn.push(d));
    spyFacade = jest.spyOn(js_session, 'fn_getAndruavFacade')
        .mockReturnValue({ API_supervisorAction: (u, a, x) => sent.push({ u, a, x }) });
    spyUnits = jest.spyOn(js_session, 'fn_getAndruavUnitList')
        .mockReturnValue({ fn_getUnit: (p) => (p === 'uav-1' ? UNIT : null) });
});

afterEach(() => {
    js_eventEmitter.fn_unsubscribe(js_event.EE_msgFromUnit_WayPoints, sub);
    spyFacade.mockRestore();
    spyUnits.mockRestore();
    js_missionPlanLayer.fn_reset();
});

function reply(unit, plan) {
    js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorPlan, { unit, plan });
}

test('two missions of the same unit are answered independently (match by plan.mission)', () => {
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm2');
    expect(sent.filter((c) => c.a === 'plan').map((c) => c.x.mission)).toEqual(['m1', 'm2']);

    // replies in ask order: each resolves its own request, last wins the layer
    reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
    reply(UNIT, { mission: 'm2', trigger: 't', items: [] });
    expect(drawn).toHaveLength(2);
    expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBe('m2');
});

test('a re-asked same mission refreshes the entry; the duplicate reply is ignored', () => {
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
    expect(sent.filter((c) => c.a === 'plan')).toHaveLength(2);

    reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
    // the second (duplicate) reply answers nothing still pending
    reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
    expect(drawn).toHaveLength(1);
    expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBe('m1');
});

test('a reply for a mission nobody asked is ignored, pending stays', () => {
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
    reply(UNIT, { mission: 'ghost_mission', trigger: 't', items: [] });
    expect(drawn).toHaveLength(0);
    // the real reply still resolves the outstanding ask afterwards
    reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
    expect(drawn).toHaveLength(1);
    expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBe('m1');
});

test('hide drops the in-flight request for that party (late reply ignored)', () => {
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
    reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
    js_missionPlanLayer.fn_toggleMission('uav-1', 'm2');   // ask m2
    js_missionPlanLayer.fn_hideMission('uav-1');           // hide before the reply
    expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBeUndefined();
    reply(UNIT, { mission: 'm2', trigger: 't', items: [] });
    expect(drawn).toHaveLength(2);   // draw + clear only
    expect(drawn[1].wps).toEqual([]);
    expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBeUndefined();
});

// MP-0357 — a new package's nav load replaces the FC store; the drawn
// plan of the old package must not stay on the map
describe('package change (1087 pkg_hash)', () => {
    function status(unit, sv) {
        unit.m_Supervisor = sv;
        js_eventEmitter.fn_dispatch(js_event.EE_unitSupervisorUpdated, unit);
    }

    afterEach(() => { delete UNIT.m_Supervisor; });

    function drawM1() {
        status(UNIT, { pkg_hash: 'h1', missions: ['m1'] });
        js_missionPlanLayer.fn_toggleMission('uav-1', 'm1');
        reply(UNIT, { mission: 'm1', trigger: 't', items: [] });
        sent.length = 0;
        drawn.length = 0;
    }

    test('a new hash re-asks the drawn mission and redraws it', () => {
        drawM1();
        status(UNIT, { pkg_hash: 'h2', missions: ['m1', 'm2'] });
        expect(sent.filter((c) => c.a === 'plan').map((c) => c.x.mission)).toEqual(['m1']);
        reply(UNIT, { mission: 'm1', trigger: 't2', items: [] });
        expect(drawn).toHaveLength(1);
        expect(js_missionPlanLayer.fn_shownInfo('uav-1').trigger).toBe('t2');
    });

    test('a drawn mission the new package lacks re-asks the active one', () => {
        drawM1();
        status(UNIT, { pkg_hash: 'h2', missions: ['other'] });
        const c_asks = sent.filter((c) => c.a === 'plan');
        expect(c_asks).toHaveLength(1);
        expect(c_asks[0].x).toBeUndefined();
        reply(UNIT, { mission: 'other', trigger: 't', items: [] });
        expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBe('other');
    });

    test('an unloaded package (hash gone) drops the drawing', () => {
        drawM1();
        status(UNIT, { pkg_hash: null, missions: [] });
        expect(sent).toHaveLength(0);
        expect(drawn).toHaveLength(1);
        expect(drawn[0].wps).toEqual([]);
        expect(js_missionPlanLayer.fn_shownMission('uav-1')).toBeUndefined();
    });

    test('an unchanged hash or nothing drawn asks nothing', () => {
        drawM1();
        status(UNIT, { pkg_hash: 'h1', missions: ['m1'] });
        expect(sent).toHaveLength(0);
        js_missionPlanLayer.fn_hideMission('uav-1');
        drawn.length = 0;
        status(UNIT, { pkg_hash: 'h3', missions: ['m1'] });
        expect(sent).toHaveLength(0);
        expect(drawn).toHaveLength(0);
    });
});
