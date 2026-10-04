/**
 * TASK-P4A-09 — js_opDeploy: the impure deploy store.
 *
 * Owns everything the pure deploy core (core/mission/deploy/*) must not
 * touch: the unit list, the 1094 socket sends, the PREPARE timeout tick,
 * the fleet clock read for t_start, localStorage persistence (so a GCS
 * restart can restore the matrix via {a:"status"} replies) and the
 * de_package cloud archive. The dialog renders this store; all decisions
 * live in the pure core.
 *
 * Flow: the dialog edits m_binding (fn_toggleBound/fn_suggest) ->
 * fn_prepare() validates + compiles one package per role ({fleet:true} ->
 * de.package/2.2) -> a fresh run UUID -> PREPARE to every bound party.
 * Replies arrive as __opControl pseudo-events via runtime.js ->
 * fn_noteReply(). START/ABORT/STATUS go out per party.
 */
import * as js_session from '../state/session.js';
import { js_eventEmitter } from '../events/js_eventEmitter.js';
import { EVENTS as js_event } from '../events/js_eventList.js';
import { js_operation } from './js_operation.js';
import { js_opVerify } from './js_opVerify.js';
import { AndruavClientFacade } from '../protocol/server_comm/js_andruav_facade.js';
import { js_fleetClock } from '../fleet/js_fleetClock.js';
import { compileOperation } from '../core/mission/compile';
import { fn_packageWire } from '../core/mission/packageHash';
import { fn_registryFromUnitCaps, fn_registryFromStub } from '../core/mission/capRegistry';
import { fn_classFromAndruav, fn_isStaticUnit } from '../core/mission/vehicleClass';
import {
    fn_vehicleFitsRole, fn_validateBinding, fn_suggestBinding,
    fn_roleVehicleClass, fn_roleMissions, fn_roleNeedsArm,
} from '../core/mission/deploy/binding';
import { fn_opFenceAppliesToRole } from './js_op_fence.js';
import {
    CDeploySession, fn_prepareMsg, fn_startMsg, fn_abortMsg, fn_statusMsg,
    DEPLOY_START_IN_MS,
} from '../core/mission/deploy/deploySession';

const C_PERSIST_KEY = 'de_op_deploy_v1';
const C_TICK_MS = 1000;

function fn_newRunId() {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `run-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

class ClssOpDeploy {

    constructor() {
        /** draft binding being edited before PREPARE: role -> [party] */
        this.m_binding = {};
        /** active deploy session (null until PREPARE went out) */
        this.m_session = null;
        this.m_timer = null;
        this.m_restored = false;
        this.m_compile = null;   // last fn_compileAll() result for the dialog
        this.m_archived = false; // cloud archive already done for this run
    }

    // ------------------------------------------------------------ vehicles

    /** CAndruavUnit -> DeployVehicle (the pure core's view of a unit). */
    fn_vehicleOf(p_unit) {
        if (p_unit === null || p_unit === undefined) return null;
        const cls = fn_classFromAndruav(p_unit.m_VehicleType).vehicle;
        const sv = p_unit.m_Supervisor;
        const busy = (sv !== null && sv !== undefined &&
                      (sv.st === 'RUNNING' || sv.st === 'PAUSED' ||
                       (typeof sv.run === 'string' && sv.run !== '')))
            ? { busyOp: (typeof sv.op === 'string' ? sv.op : '?'), busyState: sv.st }
            : {};
        return {
            party: p_unit.getPartyID(),
            name: p_unit.m_unitName || p_unit.getPartyID(),
            online: p_unit.m_IsShutdown !== true,
            vehicleClass: cls,
            isStatic: fn_isStaticUnit(p_unit),
            caps: p_unit.m_Capabilities?.caps ?? {},
            armed: p_unit.m_isArmed === true,
            ...busy,
        };
    }

    /** online non-GCS units as DeployVehicle[] (the bind candidates). */
    fn_vehicles() {
        const list = js_session.fn_getAndruavUnitList();
        if (list === null || list === undefined) return [];
        const units = list.fn_getUnitsSorted() || [];
        const out = [];
        for (const u of units) {
            if (u === null || u === undefined || u.m_IsGCS === true) continue;
            const v = this.fn_vehicleOf(u);
            if (v !== null && v.online) out.push(v);
        }
        return out;
    }

    fn_vehicleByParty(p_party) {
        const unit = js_session.fn_getAndruavUnitList()?.fn_getUnit(p_party);
        return this.fn_vehicleOf(unit);
    }

    // ------------------------------------------------------------ binding draft

    fn_binding() { return this.m_binding; }

    /** rebuild party->role from the draft (fit checks need it live). */
    fn_partyRole() {
        const m = {};
        for (const [role, parties] of Object.entries(this.m_binding)) {
            for (const p of parties) m[p] = role;
        }
        return m;
    }

    fn_fit(p_role, p_vehicle) {
        const op = js_operation.m_operation;
        if (op === null) return { party: p_vehicle.party, fit: false, reasons: [] };
        return fn_vehicleFitsRole(op, p_role, p_vehicle, this.fn_partyRole());
    }

    fn_toggleBound(p_role, p_party) {
        const cur = this.m_binding[p_role] ?? [];
        if (cur.includes(p_party)) {
            this.m_binding[p_role] = cur.filter((p) => p !== p_party);
        } else {
            this.m_binding[p_role] = [...cur, p_party];
        }
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_setBound(p_role, p_parties) {
        this.m_binding[p_role] = [...p_parties];
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_suggest() {
        const op = js_operation.m_operation;
        if (op === null) return;
        this.m_binding = fn_suggestBinding(op, this.fn_vehicles());
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_validate() {
        const op = js_operation.m_operation;
        if (op === null) return { ok: false, errors: [{ path: 'operation', message: 'no operation loaded' }], partyRole: {}, roleClass: {} };
        return fn_validateBinding(op, this.m_binding, this.fn_vehicles());
    }

    /**
     * TASK-P4A-12 — the op fences a bound vehicle installs at PREPARE:
     * every fence applying to its role (roles absent = all flying roles).
     * A static binding installs none - a static unit has no fence
     * manager. p_party may be null (the role-level count of the bind
     * section, before a vehicle is chosen).
     */
    fn_fenceCount(p_role, p_party) {
        const op = js_operation.m_operation;
        if (op === null || !Array.isArray(op.fences)) return 0;
        if (op.roles?.[p_role]?.vehicle === 'static') return 0;
        if (typeof p_party === 'string' && p_party !== '') {
            const v = this.fn_vehicleByParty(p_party);
            if (v !== null && v.isStatic === true) return 0;
        }
        return op.fences.reduce((n, f) => n + (fn_opFenceAppliesToRole(f, p_role) ? 1 : 0), 0);
    }

    // ------------------------------------------------------------ compile

    /**
     * One package per role ({fleet:true} -> de.package/2.2). The registry is
     * the first bound unit's capability view (P3-04); errors carry
     * {path, message} for verbatim display.
     */
    fn_compileAll() {
        const op = js_operation.m_operation;
        const out = { ok: false, packages: {}, errors: [] };
        if (op === null) {
            out.errors = [{ path: 'operation', message: 'no operation loaded' }];
            this.m_compile = out;
            return out;
        }
        const check = this.fn_validate();
        if (!check.ok) {
            out.errors = check.errors;
            this.m_compile = out;
            return out;
        }
        const byParty = {};
        for (const v of this.fn_vehicles()) byParty[v.party] = v;

        out.ok = true;
        for (const roleName of Object.keys(op.roles ?? {})) {
            const parties = this.m_binding[roleName] ?? [];
            const cls = fn_roleVehicleClass(op.roles[roleName], parties, byParty);
            if (cls.cls === undefined) {
                out.ok = false;
                out.errors.push({ path: `roles.${roleName}`,
                    message: cls.error ?? `role '${roleName}' has no bound vehicle` });
                continue;
            }
            // the role compiles against the first bound unit's capability
            // registry (the fleet package is shared; same-class rule keeps
            // the fleet homogeneous)
            const firstUnit = js_session.fn_getAndruavUnitList()?.fn_getUnit(parties[0]);
            const registry = (firstUnit?.m_Capabilities)
                ? fn_registryFromUnitCaps(firstUnit.m_Capabilities, parties[0])
                : fn_registryFromStub();
            const res = compileOperation(op, { role: roleName, vehicle: cls.cls },
                { fleet: true, registry });
            if (!res.ok || res.package === undefined) {
                out.ok = false;
                out.errors.push(...res.errors);
                continue;
            }
            const wire = fn_packageWire(res.package);
            out.packages[roleName] = {
                role: roleName,
                vehicleClass: cls.cls,
                pkg: wire.pkg,
                hash: wire.hash,
                missions: fn_roleMissions(op, roleName),
                errors: res.errors,
                warnings: res.warnings,
                ok: true,
            };
        }
        this.m_compile = out;
        return out;
    }

    // ------------------------------------------------------------ session

    fn_session() { return this.m_session; }
    fn_runId() { return this.m_session ? this.m_session.fn_run() : null; }

    /**
     * Validate + compile, mint the run id, persist and send PREPARE to every
     * bound vehicle. Returns {ok, errors[]} - errors abort before any send.
     */
    fn_prepare() {
        const op = js_operation.m_operation;
        if (op === null) return { ok: false, errors: [{ path: 'operation', message: 'no operation loaded' }] };

        // TASK-P5-01 — the verifier gate (V3) runs before any PREPARE
        // leaves: errors block outright, warnings block until the
        // operator ticked each one (the dialog's checklist). Re-verified
        // against the DRAFT binding so the verdict is current.
        const c_findings = js_opVerify.fn_verifyNow(this.m_binding);
        const c_verrors = c_findings.filter((f) => f.sev === 'error');
        if (c_verrors.length > 0) {
            return {
                ok: false,
                errors: c_verrors.map((f) => ({ path: f.path, message: `${f.rule}: ${f.msg}` })),
            };
        }
        const c_pending = js_opVerify.fn_pendingWarnings();
        if (c_pending.length > 0) {
            return {
                ok: false,
                errors: c_pending.map((f) => ({
                    path: f.path, message: `${f.rule} needs acknowledgement: ${f.msg}`,
                })),
            };
        }

        const compiled = this.fn_compileAll();
        if (!compiled.ok) return { ok: false, errors: compiled.errors };

        const opHash = compiled.packages[Object.keys(compiled.packages)[0]]
            ? JSON.parse(compiled.packages[Object.keys(compiled.packages)[0]].pkg).op_hash
            : '';
        const run = fn_newRunId();
        const byParty = {};
        for (const v of this.fn_vehicles()) byParty[v.party] = v;

        const units = [];
        for (const [role, parties] of Object.entries(this.m_binding)) {
            const pkg = compiled.packages[role];
            for (const p of parties) {
                const v = byParty[p];
                units.push({
                    party: p, role, phase: 'pending',
                    armed: v ? v.armed : false,
                    needsArm: fn_roleNeedsArm(op, role, pkg?.vehicleClass, pkg?.startMission),
                });
            }
        }

        this.m_session = new CDeploySession({
            op: op.op, opHash, run,
            binding: JSON.parse(JSON.stringify(this.m_binding)),
            packages: compiled.packages,
            units,
        });
        this.m_archived = false;
        this.fn_persist();
        this.fn_armTimer();

        // the whole bind map goes to every unit (a vehicle checks its own
        // party -> role and learns its fleet peers from the rest)
        const bind = {};
        for (const [role, parties] of Object.entries(this.m_binding)) {
            for (const p of parties) bind[p] = role;
        }
        const now = Date.now();
        for (const u of units) {
            const pkg = compiled.packages[u.role];
            AndruavClientFacade.API_sendOpControl(u.party, fn_prepareMsg({
                op: op.op, opHash, run, bind, pkg: pkg.pkg, hash: pkg.hash,
            }));
            this.m_session.fn_markSent(u.party, now);
        }
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        return { ok: true, errors: [] };
    }

    /** resend PREPARE to one vehicle after a timeout/fail. */
    fn_retry(p_party) {
        if (this.m_session === null) return;
        const u = this.m_session.fn_unit(p_party);
        if (u === undefined) return;
        const pkg = this.m_session.fn_data().packages[u.role];
        const bind = {};
        for (const [role, parties] of Object.entries(this.m_session.fn_data().binding)) {
            for (const p of parties) bind[p] = role;
        }
        AndruavClientFacade.API_sendOpControl(p_party, fn_prepareMsg({
            op: this.m_session.fn_data().op,
            opHash: this.m_session.fn_data().opHash,
            run: this.m_session.fn_run(),
            bind, pkg: pkg.pkg, hash: pkg.hash,
        }));
        this.m_session.fn_markSent(p_party, Date.now());
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * Refresh the armed flags the session checks against (m_isArmed /
     * supervisor state move without 1094 traffic).
     */
    fn_syncArmed() {
        if (this.m_session === null) return;
        let changed = false;
        for (const u of this.m_session.fn_units()) {
            const v = this.fn_vehicleByParty(u.party);
            if (v !== null) changed = this.m_session.fn_noteArmed(u.party, v.armed) || changed;
        }
        if (changed) js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_canStart() {
        if (this.m_session === null) return false;
        this.fn_syncArmed();
        return this.m_session.fn_canStart();
    }

    /**
     * START the fleet: t_start = now_fleet + 5 s on the GCS's
     * server-synced clock; units without fleet time fall back to
     * start_in_ms from receipt. p_startMissions = {role: mission} overrides
     * (missing roles use the package's op.start mission).
     */
    fn_sendStart(p_startMissions) {
        if (this.m_session === null) return { ok: false, error: 'no deploy session' };
        const fc = js_fleetClock.fn_nowFleet();
        const t_start = fc.tq >= 1 ? fc.ms + DEPLOY_START_IN_MS : undefined;
        const start = {};
        for (const [role, pkg] of Object.entries(this.m_session.fn_data().packages)) {
            const pick = p_startMissions?.[role] ?? pkg.startMission;
            if (pick !== undefined && pick !== '') start[role] = pick;
        }
        const ms = fn_startMsg({ run: this.m_session.fn_run(), tStart: t_start,
            startInMs: DEPLOY_START_IN_MS, start });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
            this.m_session.fn_markStarting(u.party);
        }
        this.m_session.fn_data().tStart = t_start;
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        return { ok: true, tStart: t_start };
    }

    /** ABORT every bound vehicle. */
    fn_sendAbort(p_why) {
        if (this.m_session === null) return;
        const ms = fn_abortMsg({ run: this.m_session.fn_run(), why: p_why });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
        }
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    /**
     * Restore after a GCS restart: ask every bound unit for its state in
     * this run; {a:"status"} replies rebuild the matrix.
     */
    fn_sendStatus() {
        if (this.m_session === null) return;
        const ms = fn_statusMsg({ run: this.m_session.fn_run() });
        for (const u of this.m_session.fn_units()) {
            AndruavClientFacade.API_sendOpControl(u.party, ms);
        }
    }

    // ------------------------------------------------------------ replies

    /** __opControl pseudo-event from runtime.js: {unit, senderID, entry} */
    fn_noteReply(p_data) {
        if (p_data === null || p_data === undefined) return;
        if (this.m_session === null) return;
        const party = p_data.unit?.getPartyID?.() ?? p_data.senderID;
        if (typeof party !== 'string') return;
        if (this.m_session.fn_noteReply(party, p_data.entry)) {
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        }
    }

    // ------------------------------------------------------------ cloud archive (spec 5a)

    /**
     * Archive each vehicle's package as a de_package row (audit/recovery
     * only - never delivered to a vehicle automatically). Runs once per run
     * after every unit is READY.
     */
    fn_archive() {
        if (this.m_session === null || this.m_archived) return;
        if (!this.m_session.fn_prepareSettled()) return;
        const d = this.m_session.fn_data();
        const runShort = d.run.slice(0, 8);
        for (const u of d.units) {
            const pkg = d.packages[u.role];
            if (pkg === undefined) continue;
            const bind = {};
            for (const [role, parties] of Object.entries(d.binding)) {
                for (const p of parties) bind[p] = role;
            }
            AndruavClientFacade.API_saveMission(u.party, null,
                `${d.op} ${runShort}`,
                { pkg: pkg.pkg, hash: pkg.hash, bind, run: d.run },
                { kind: 'de_package',
                  meta: { op: d.op, op_hash: d.opHash, role: u.role,
                          hash: pkg.hash, run: d.run,
                          // P5-01 — the acknowledged warning keys
                          // (V3 audit trail); absent when none
                          ...(js_opVerify.fn_ackKeys().length > 0
                              ? { ack: js_opVerify.fn_ackKeys() } : {}) } });
        }
        this.m_archived = true;
    }

    // ------------------------------------------------------------ lifecycle

    /** new binding round: drop the session (units get a fresh PREPARE). */
    fn_reset() {
        this.m_session = null;
        this.m_binding = {};
        this.m_compile = null;
        this.m_archived = false;
        this.fn_persist();
        js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
    }

    fn_armTimer() {
        if (this.m_timer !== null) return;
        this.m_timer = setInterval(() => this.fn_tick(), C_TICK_MS);
    }

    fn_tick() {
        if (this.m_session === null) return;
        const flipped = this.m_session.fn_tickTimeouts(Date.now());
        this.fn_syncArmed();
        if (this.m_session.fn_prepareSettled() &&
            this.m_session.fn_units().every((u) => u.phase === 'ready')) {
            this.fn_archive();
        }
        if (flipped.length > 0) {
            this.fn_persist();
            js_eventEmitter.fn_dispatch(js_event.EE_opDeployUpdated, null);
        }
    }

    // ------------------------------------------------------------ persistence

    fn_persist() {
        try {
            const data = {
                binding: this.m_binding,
                session: this.m_session ? this.m_session.fn_data() : null,
            };
            window.localStorage.setItem(C_PERSIST_KEY, JSON.stringify(data));
        } catch (e) { /* storage full/blocked - the deploy still works live */ }
    }

    /**
     * Load the persisted session (GCS restart path). 'sent' units go back
     * to 'pending' - the STATUS replies will re-mark them.
     */
    fn_restore() {
        if (this.m_restored) return;
        this.m_restored = true;
        try {
            const raw = window.localStorage.getItem(C_PERSIST_KEY);
            if (raw === null) return;
            const data = JSON.parse(raw);
            this.m_binding = data.binding ?? {};
            if (data.session !== null && data.session !== undefined) {
                for (const u of data.session.units ?? []) {
                    if (u.phase === 'sent' || u.phase === 'starting') {
                        u.phase = 'pending';
                        u.why = 'restore pending';
                    }
                }
                this.m_session = new CDeploySession(data.session);
                this.fn_armTimer();
                this.fn_sendStatus();
            }
        } catch (e) {
            this.m_session = null;
        }
    }
}

export const js_opDeploy = new ClssOpDeploy();
