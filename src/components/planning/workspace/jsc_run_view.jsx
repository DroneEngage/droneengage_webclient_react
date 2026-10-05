/**
 * TASK-P6-06 — ClssRunView: the workspace Run tab.
 *
 * The live view of a running operation on one screen: the phase banner
 * (phase majority + elapsed + OP_END + counts), the Gantt timeline
 * (mission/sensor lanes, gates, pauses, marks, journal hover) and the
 * attention-sorted vehicle cards — all fed by js_runStore's pure run
 * model (1092 roster + 1087 status + 1090 events + the world model).
 * The run shown is the deploy slice's run when set, else the run with
 * the newest traffic; a picker lists every known run.
 *
 * Observer only — P6-07 owns actions. The map layers activate while the
 * tab is visible (js_runMapLayer) and release on tab switch/unmount.
 */
import React, { useEffect, useMemo, useState } from 'react';

import i18n from '../../../js/i18n.js';
import { useOpStore } from '../../../js/hooks/useOpStore.js';
import { useRunStore } from '../../../js/hooks/useRunStore.js';
import { js_runStore } from '../../../js/fleet/js_runStore.js';
import { js_runMapLayer } from '../../../js/fleet/js_runMapLayer.js';
import { ClssRunBanner } from './jsc_run_banner.jsx';
import { ClssRunTimeline } from './jsc_run_timeline.jsx';
import { ClssRunCards } from './jsc_run_cards.jsx';

function fn_T(p_key, p_default, p_opts) {
    return i18n.t(p_key, { ns: 'opWorkspace', defaultValue: p_default ?? p_key, ...(p_opts ?? {}) });
}

export function ClssRunView(p_props) {
    const c_snap = useRunStore();
    const c_deployRun = useOpStore((s) => s.deploy?.run ?? '');
    // operator override: '' = the deploy/active run
    const [m_pick, setPick] = useState('');
    const [, setTick] = useState(0);   // 1 s age refresh

    useEffect(() => {
        const t = setInterval(() => setTick((v) => v + 1), 1000);
        return () => clearInterval(t);
    }, []);

    const c_runs = js_runStore.fn_runs();
    const c_runId = (m_pick !== '') ? m_pick
        : (c_deployRun !== '' && c_deployRun !== null && c_deployRun !== undefined)
            ? c_deployRun
            : (js_runStore.fn_activeRun() ?? '');
    const c_run = (c_runId !== '') ? js_runStore.fn_run(c_runId) : null;

    // the map layers follow the tab's visibility + the shown run
    const c_active = p_props.p_active === true;
    useEffect(() => {
        js_runMapLayer.fn_setActive(c_active);
        if (c_active === true) js_runMapLayer.fn_setRun(c_runId);
        return undefined;
    }, [c_active, c_runId, c_snap.v]);
    useEffect(() => () => js_runMapLayer.fn_setActive(false), []);

    const c_runChoices = useMemo(() => c_runs
        .map((r) => ({ run: r.run_id, label: `${r.operation_name || '?'} · ${r.run_id.slice(0, 8)}` })),
        [c_runs.length]); // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className="css_margin_top_small" data-role="run-view">
            {c_runs.length > 1 && (
                <div className="d-flex align-items-center gap-1 mb-1" data-role="run-picker">
                    <span className="text-muted">{fn_T('runPick', 'run')}:</span>
                    <select className="form-select form-select-sm w-auto py-0"
                        aria-label={fn_T('runPick', 'run')}
                        value={m_pick} onChange={(e) => setPick(e.target.value)}>
                        <option value="">{fn_T('runPickActive', '(latest)')}</option>
                        {c_runChoices.map((r) => (
                            <option key={r.run} value={r.run}>{r.label}</option>))}
                    </select>
                </div>)}

            {c_run === null && (
                <p className="text-muted" data-role="run-empty">
                    {fn_T('runEmpty', 'no live run yet — deploy + start an operation, or wait for roster traffic')}
                </p>)}
            {c_run !== null && (
                <>
                    <ClssRunBanner p_run={c_run} />
                    <ClssRunTimeline p_run={c_run} />
                    <ClssRunCards p_run={c_run} />
                </>)}
        </div>
    );
}

export default ClssRunView;
