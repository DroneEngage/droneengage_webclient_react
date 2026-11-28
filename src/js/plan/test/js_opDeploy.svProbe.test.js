/**
 * AN-0229 — the deploy wizard asks units with no 1087 for their status.
 *
 * An idle unit (no package loaded) pushed no supervisor status by itself,
 * so the bind grid showed 'no supervisor' and refused it. fn_probeSupervisors
 * sends {a:"status"} (1086) to every online, non-GCS unit with no
 * m_Supervisor yet, at most once per 10 s per unit.
 */
import { js_opDeploy } from '../js_opDeploy.js';
import * as js_session from '../../state/session.js';
import { AndruavClientFacade } from '../../protocol/server_comm/js_andruav_facade.js';

jest.mock('../../state/session.js', () => ({
    fn_getAndruavUnitList: jest.fn(() => null),
}));
jest.mock('../../protocol/server_comm/js_andruav_facade.js', () => ({
    AndruavClientFacade: {
        API_sendOpControl: jest.fn(),
        API_saveMission: jest.fn(),
        API_supervisorAction: jest.fn(),
    },
}));

const fn_unit = (p_party, p_extra) => Object.assign({
    getPartyID: () => p_party,
    m_unitName: p_party,
    m_IsGCS: false,
    m_IsShutdown: false,
    m_VehicleType: 2,
    m_Supervisor: null,
}, p_extra);

let UNITS;

beforeEach(() => {
    UNITS = {
        phone1: fn_unit('phone1'),
        busy: fn_unit('busy', { m_Supervisor: { eng: 'v2', st: 'READY' } }),
        gcs: fn_unit('gcs', { m_IsGCS: true }),
        off: fn_unit('off', { m_IsShutdown: true }),
    };
    js_session.fn_getAndruavUnitList.mockReturnValue({
        fn_getUnit: (p) => UNITS[p],
        fn_getUnitsSorted: () => Object.values(UNITS),
    });
    js_opDeploy.m_svProbeAt.clear();
    AndruavClientFacade.API_supervisorAction.mockClear();
});

test('asks only online units with no supervisor yet', () => {
    const asked = js_opDeploy.fn_probeSupervisors(1000);
    expect(asked).toEqual(['phone1']);
    expect(AndruavClientFacade.API_supervisorAction).toHaveBeenCalledTimes(1);
    expect(AndruavClientFacade.API_supervisorAction)
        .toHaveBeenCalledWith(UNITS.phone1, 'status');
});

test('re-asks a silent unit at most once per 10 s', () => {
    js_opDeploy.fn_probeSupervisors(1000);
    expect(js_opDeploy.fn_probeSupervisors(5000)).toEqual([]);
    expect(js_opDeploy.fn_probeSupervisors(10999)).toEqual([]);
    expect(js_opDeploy.fn_probeSupervisors(11000)).toEqual(['phone1']);
    expect(AndruavClientFacade.API_supervisorAction).toHaveBeenCalledTimes(2);
});

test('stops asking once the unit reported its supervisor', () => {
    js_opDeploy.fn_probeSupervisors(1000);
    UNITS.phone1.m_Supervisor = { eng: 'none', st: 'IDLE' };
    expect(js_opDeploy.fn_probeSupervisors(20000)).toEqual([]);
    expect(js_opDeploy.fn_vehicleByParty('phone1').hasSupervisor).toBe(true);
});

test('no unit list -> nothing sent', () => {
    js_session.fn_getAndruavUnitList.mockReturnValue(null);
    expect(js_opDeploy.fn_probeSupervisors(1000)).toEqual([]);
    expect(AndruavClientFacade.API_supervisorAction).not.toHaveBeenCalled();
});
