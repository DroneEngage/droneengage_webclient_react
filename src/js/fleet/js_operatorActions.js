/**
 * TASK-P6-07 — js_operatorActions: the Run view's operator sends.
 *
 * One entry point per operator action so the transport and the
 * OPERATOR journal line (P6-08/U5) stay together — the GCS journal is
 * written here for every action, and the vehicle journals its own
 * `OPERATOR <a> by <party>` on receipt (de_comm side).
 *
 * Transports (the spec's action matrix):
 *   vehicle actions      - 1086 DE_Supervisor_Action {a:...}
 *   fire a declared event - fleet: 1090 via js_factLog.fn_fire;
 *                           single vehicle: 1086 {a:"fire"}
 *   abort the operation   - 1094 {a:"abort", run, why} to every run unit
 *   release a sector      - 1094 {a:"release", run, aid, index} to the
 *                           sector's owner (P4B-06 takeover path)
 *   rebind a unit         - 1094 {a:"rebind", run, role, from, to} to
 *                           every still-bound unit (MP-0496/MP-0497)
 *   target decisions      - 1093 via js_worldModel.fn_decide (journals
 *                           itself)
 *
 * Impure singleton — unit registry, the Andruav facade, the journals.
 */
import * as js_session from '../state/session.js';
import { AndruavClientFacade } from '../protocol/server_comm/js_andruav_facade.js';
import { js_factLog } from './js_factLog.js';
import { js_gcsJournal } from './js_gcsJournal.js';
import { js_worldModel } from './js_worldModel.js';
import { fn_abortMsg, fn_rebindMsg } from '../core/mission/deploy/deploySession';

class COperatorActions {

    fn_unit(p_party) {
        const list = js_session.fn_getAndruavUnitList();
        if (list === null || list === undefined ||
            typeof list.fn_getUnit !== 'function') return null;
        const u = list.fn_getUnit(p_party);
        return (u !== undefined) ? u : null;
    }

    /**
     * A 1086 supervisor action {a:<action>, ...extra} to one unit plus
     * the OPERATOR journal line. Returns false when the unit is unknown.
     */
    fn_svAction(p_party, p_run, p_action, p_extra, p_note) {
        const unit = this.fn_unit(p_party);
        if (unit === null || unit === undefined) return false;
        AndruavClientFacade.API_supervisorAction(unit, p_action,
            (p_extra !== null && typeof p_extra === 'object') ? p_extra : {});
        js_gcsJournal.fn_noteOperator(p_run,
            (typeof p_note === 'string' && p_note !== '') ? p_note : p_action);
        return true;
    }

    /* ---------------------------------------------------- vehicle lane */

    fn_pause(p_party, p_run) {
        return this.fn_svAction(p_party, p_run, 'pause', {}, 'pause');
    }

    /** {a:"pause", hold:true} — pauses the plan AND commands the vehicle
     *  hold (copter GUIDED, plane LOITER, rover HOLD); the only pause that
     *  touches the FC. */
    fn_hold(p_party, p_run) {
        return this.fn_svAction(p_party, p_run, 'pause', { hold: true },
            'hold');
    }

    fn_resume(p_party, p_run) {
        return this.fn_svAction(p_party, p_run, 'resume', {}, 'resume');
    }

    fn_stop(p_party, p_run) {
        return this.fn_svAction(p_party, p_run, 'stop', {}, 'stop');
    }

    /** {a:"end_mission"} — the nav lane's active mission completes
     *  through its end_state (the preemption stack resumes). */
    fn_endMission(p_party, p_run) {
        return this.fn_svAction(p_party, p_run, 'end_mission', {},
            'end_mission');
    }

    /** {a:"end_mission", lane:"sensor", mission} — the sensor slot's
     *  on_exit runs once and the slot frees. */
    fn_endSensorSlot(p_party, p_run, p_mission) {
        if (typeof p_mission !== 'string' || p_mission === '') return false;
        return this.fn_svAction(p_party, p_run, 'end_mission',
            { lane: 'sensor', mission: p_mission },
            `end_mission ${p_mission} (sensor)`);
    }

    fn_activate(p_party, p_run, p_mission) {
        if (typeof p_mission !== 'string' || p_mission === '') return false;
        return this.fn_svAction(p_party, p_run, 'activate',
            { mission: p_mission }, `activate ${p_mission}`);
    }

    /* ------------------------------------------------------- operation */

    /**
     * Fire a declared event. No target = the fleet path: the GCS emits
     * a sticky 1090 itself (js_factLog.fn_fire, journals `emit`). A
     * unit target takes the single-vehicle path: 1086 {a:"fire"}.
     */
    fn_fireEvent(p_run, p_name, p_payload, p_target) {
        if (typeof p_name !== 'string' || p_name === '') return false;
        if (typeof p_target === 'string' && p_target !== '') {
            return this.fn_svAction(p_target, p_run, 'fire',
                { event: p_name,
                  payload: (p_payload !== null && typeof p_payload === 'object')
                      ? p_payload : {} },
                `fire ${p_name}`);
        }
        return js_factLog.fn_fire(p_run, p_name, p_payload) !== null;
    }

    /** {a:"abort", run, why} to every unit of the run. */
    fn_abortRun(p_run, p_parties, p_why) {
        if (typeof p_run !== 'string' || p_run === '' ||
            !Array.isArray(p_parties) || p_parties.length === 0) return false;
        const ms = fn_abortMsg({ run: p_run, why: p_why ?? 'operator' });
        for (const party of p_parties) {
            if (typeof party !== 'string' || party === '') continue;
            AndruavClientFacade.API_sendOpControl(party, ms);
        }
        js_gcsJournal.fn_noteOperator(p_run,
            `abort why=${p_why ?? 'operator'}`);
        return true;
    }

    /**
     * MP-0497 — {a:"rebind", run, role, from, to} to every still-bound
     * unit of the run (the replaced unit itself is excluded — it keeps
     * the old binding until the operator aborts it separately).
     * `p_journal === false` resends without a second OPERATOR line.
     */
    fn_rebindRun(p_run, p_role, p_from, p_to, p_parties, p_journal) {
        if (typeof p_run !== 'string' || p_run === '' ||
            typeof p_role !== 'string' || p_role === '' ||
            typeof p_from !== 'string' || p_from === '' ||
            typeof p_to !== 'string' || p_to === '' ||
            !Array.isArray(p_parties) || p_parties.length === 0) return false;
        const ms = fn_rebindMsg({ run: p_run, role: p_role, from: p_from, to: p_to });
        let sent = 0;
        for (const party of p_parties) {
            if (typeof party !== 'string' || party === '' || party === p_from) continue;
            AndruavClientFacade.API_sendOpControl(party, ms);
            sent += 1;
        }
        if (sent === 0) return false;
        if (p_journal !== false) {
            js_gcsJournal.fn_noteOperator(p_run,
                `rebind ${p_role} ${p_from} -> ${p_to} (${sent} units)`);
        }
        return true;
    }

    /* --------------------------------------------------------- sectors */

    /**
     * {a:"release", run, aid, index} to the sector's owner — P4B-06's
     * release path: the owner emits sys.alloc.release, withdraws its
     * sector mission through end_state, and the fleet's takeover
     * machinery reassigns the remaining lanes.
     */
    fn_releaseSector(p_run, p_aid, p_index, p_owner) {
        if (typeof p_aid !== 'string' || p_aid === '' ||
            typeof p_index !== 'number' || p_index < 0 ||
            typeof p_owner !== 'string' || p_owner === '') return false;
        AndruavClientFacade.API_sendOpControl(p_owner,
            { a: 'release', run: p_run, aid: p_aid, index: p_index });
        js_gcsJournal.fn_noteOperator(p_run,
            `release ${p_aid}:${p_index} -> ${p_owner}`);
        return true;
    }

    /* --------------------------------------------------------- targets */

    /** 1093 world-model decision: 'confirmed' | 'dismissed'. */
    fn_decideTarget(p_run, p_tid, p_state) {
        js_worldModel.fn_decide(p_run, p_tid, p_state);   // journals itself
    }
}

export const js_operatorActions = new COperatorActions();
