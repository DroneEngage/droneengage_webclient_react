/**
 * TASK-P4B-03A — compile-time expansion of `pattern` steps.
 *
 * fn_expandPatterns returns a copy of the operation in which every
 * `pattern` step is replaced by ordinary `nav`/`set` steps produced by
 * the P4B-03 geo core — the one geometry engine shared by planning and
 * the runtime generators. Each expanded step carries the internal
 * fields `parent` (the pattern step id) and `tag` (its geometric tag);
 * the compiler copies them onto manifest rows as `step`/`sub`.
 *
 * Emission order per lane (this ordering is what makes the camera
 * trigger work under the App. B "set applies from the next nav leg"
 * rule — the expanded set sits BEFORE the nav item whose leg it
 * controls, so the FC stream reads [wp_a, DO_on, wp_b, DO_off]):
 *
 *   [set speed]                    -- once, only when `speed` is given
 *   per lane:  set cam_trigg D     -- arms DO_SET_CAM_TRIGG_DIST at the
 *              wp <first>             lane's first item
 *              ... interior items
 *              set cam_trigg 0     -- disarms at the lane's last item
 *              wp <last>
 *
 * Orbit and expanding_square are single "lanes" for trigger purposes
 * (on at the first item, off when the last item completes — after the
 * orbit's turns for a loiter).
 *
 * Start position: the last positioned nav step before the pattern in
 * the same mission (expansion-aware). None -> corner option 0 + the
 * info note PAT-START-DEFAULT. Deterministic: no unit position is read.
 *
 * Pure module — no DOM/session imports.
 */

import {
    type LatLng,
    fn_footprintSpacing,
    fn_lawnmowerCells,
    fn_corridorLanes,
    fn_roundM,
} from '../geo/geoCore';
import { fn_generate, GEO_MAX_ITEMS } from '../geo/generators';
import type {
    Mission, NavStep, Operation, PatternStep, Pos, SetStep, Step, StepAction,
} from '../types';

/** one expansion diagnostic; the compiler maps level to errors/warnings. */
export interface Finding {
    /** pointer-ish path, e.g. missions.scout.m1.steps[2]. */
    path: string;
    level: 'info' | 'warn' | 'error';
    message: string;
}

const DEG = Math.PI / 180;

/** lane<k>_* / c<c>_lane<k>_* -> the lane part; other tags are their own key. */
export function fn_laneKey(tag: string): string {
    const m = /^(c\d+_)?lane\d+/.exec(tag);
    return m === null ? tag : m[0];
}

/** one expanded geo item ready to become a nav step. */
interface PatItem {
    pos: LatLng;
    tag: string;
    kind: 'wp' | 'loiter';
    turns?: number;
    radius?: number;
    time?: number;
}

/**
 * The cam_trigger distance for a pattern: null = 'off'/absent. 'auto'
 * derives 2·alt·tan(vfov/2)·(1-front_overlap), rounded to 0.01 m, >= 1 m.
 */
function fn_triggDist(step: PatternStep, path: string, notes: Finding[]): number | null {
    const ct = step.cam_trigger;
    if (ct === undefined || ct === 'off') return null;
    if (ct === 'auto') {
        const fp = step.footprint;
        if (fp === undefined || fp.vfov_deg === undefined || fp.front_overlap === undefined) {
            notes.push({
                path: `${path}.cam_trigger`, level: 'error',
                message: "cam_trigger 'auto' needs footprint.vfov_deg + footprint.front_overlap",
            });
            return null;
        }
        return Math.max(1, fn_roundM(2 * step.alt
            * Math.tan((fp.vfov_deg * DEG) / 2) * (1 - fp.front_overlap)));
    }
    if (typeof ct === 'object' && ct !== null && typeof ct.dist_m === 'number') {
        return ct.dist_m;
    }
    notes.push({ path: `${path}.cam_trigger`, level: 'error', message: "cam_trigger must be 'off' | 'auto' | {dist_m}" });
    return null;
}

/** lane_actions.start / .end -> StepAction[] forced to on:'reached'. */
function fn_laneActions(list: StepAction[] | undefined): StepAction[] {
    return (list ?? []).map((a) => ({ on: 'reached', do: a.do, ...(a.with !== undefined ? { with: a.with } : {}) }));
}

/**
 * Expand one pattern step into plain nav/set steps (authoring order —
 * see the file header for the lane layout). `from` is the last
 * positioned nav step before the pattern, or null. Exported for the
 * P6-03B pattern tools' per-step preview (workspace/patternProjection).
 */
export function fn_expandPatternStep(step: PatternStep, from: LatLng | null, path: string, notes: Finding[]): Step[] {
    const kind = step.pattern;
    const laneKind = kind === 'survey' || kind === 'corridor';

    // ---- start option ------------------------------------------------
    let startOption = typeof step.start === 'number' ? step.start & 3 : undefined;
    if (laneKind && from === null && startOption === undefined) {
        // the spec default: no positioned step and no authored option ->
        // corner option 0, recorded for the operator
        notes.push({
            path, level: 'info',
            message: `PAT-START-DEFAULT: no positioned nav step before pattern '${step.id}' — corner option 0 used`,
        });
        startOption = 0;
    }

    // ---- spacing -----------------------------------------------------
    // PAT-FOOTPRINT-REL — a footprint derives metres from the altitude;
    // with any frame but 'terrain' the altitude is not above ground, so
    // the image overlap varies with the terrain under the lanes.
    if (step.footprint !== undefined && (step.frame ?? 'rel') !== 'terrain') {
        notes.push({
            path: `${path}.footprint`, level: 'warn',
            message: 'PAT-FOOTPRINT-REL: altitude is not above ground — image overlap varies with terrain',
        });
    }
    let spacing = step.spacing;
    if (spacing === undefined && step.footprint !== undefined && laneKind) {
        spacing = fn_footprintSpacing(step.alt, step.footprint.hfov_deg, step.footprint.side_overlap);
    }

    const triggDist = fn_triggDist(step, path, notes);
    const accept = step.accept_radius ?? 5;

    // ---- geometry ----------------------------------------------------
    const items: PatItem[] = [];
    try {
        if (kind === 'survey') {
            const res = fn_lawnmowerCells({
                area: step.area as [number, number][],
                spacing: spacing as number,
                accept,
                heading: step.heading,
                from: from === null ? undefined : from,
                startOption,
                overshoot: step.overshoot,
                inset: step.inset,
            });
            for (const w of res.warnings) {
                notes.push({ path, level: 'warn', message: w });
            }
            for (const it of res.items) items.push({ pos: it.pos, tag: it.tag, kind: 'wp' });
        } else if (kind === 'corridor') {
            const res = fn_corridorLanes({
                path: step.path as [number, number][],
                width: step.width as number,
                spacing: spacing as number,
                from: from === null ? undefined : from,
                overshoot: step.overshoot,
                inset: step.inset,
            });
            for (const w of res.warnings) {
                notes.push({ path, level: 'warn', message: w });
            }
            for (const it of res.items) items.push({ pos: it.pos, tag: it.tag, kind: 'wp' });
        } else if (kind === 'orbit') {
            const res = fn_generate('orbit', {
                center: step.center, r: step.r, turns: step.turns, alt: step.alt,
            });
            for (const it of res.items) {
                items.push(it.k === 'loiter_turns'
                    ? { pos: it.pos as LatLng, tag: it.tag, kind: 'loiter', turns: it.p?.turns, radius: it.p?.radius }
                    : { pos: it.pos as LatLng, tag: it.tag, kind: 'wp' });
            }
            for (const w of res.warnings) {
                notes.push({ path, level: 'warn', message: w });
            }
        } else if (kind === 'expanding_square') {
            const res = fn_generate('expanding_square', {
                center: step.center, step: step.step, max_r: step.max_r,
                alt: step.alt, heading: step.heading ?? 0,
            });
            for (const it of res.items) {
                items.push({ pos: it.pos as LatLng, tag: it.tag, kind: 'wp' });
            }
            for (const w of res.warnings) {
                notes.push({ path, level: 'warn', message: w });
            }
        }
    } catch (e) {
        notes.push({
            path, level: 'error',
            message: `pattern '${step.id}' (${kind}) failed to expand: ${e instanceof Error ? e.message : String(e)}`,
        });
        return [];
    }
    if (items.length === 0) {
        notes.push({ path, level: 'warn', message: `pattern '${step.id}' expands to no items — every lane dropped` });
        return [];
    }

    // ---- lanes / groups ----------------------------------------------
    // survey+corridor group consecutive items sharing a lane tag;
    // orbit/expanding_square are one group (the whole pattern).
    const groups: PatItem[][] = [];
    if (laneKind) {
        let cur: PatItem[] = [];
        let curKey = '';
        for (const it of items) {
            const key = fn_laneKey(it.tag);
            if (cur.length > 0 && key !== curKey) {
                groups.push(cur);
                cur = [];
            }
            curKey = key;
            cur.push(it);
        }
        if (cur.length > 0) groups.push(cur);
    } else {
        groups.push(items);
    }

    const laneStart = fn_laneActions(step.lane_actions?.start);
    const laneEnd = fn_laneActions(step.lane_actions?.end);
    const patStart = (step.actions ?? []).filter((a) => a.on === 'start');
    const patEnd = (step.actions ?? []).filter((a) => a.on === 'reached');
    const out: Step[] = [];
    const navStepOf = (it: PatItem, index: number, actions: StepAction[]): NavStep => {
        const s: NavStep = {
            id: `${step.id}_${it.tag}_${index}`,
            nav: it.kind === 'loiter' ? 'loiter' : 'wp',
            pos: [it.pos[0], it.pos[1], fn_roundM(step.alt)] as Pos,
            parent: step.id,
            tag: it.tag,
        };
        if (it.kind === 'loiter') {
            if (it.turns !== undefined) s.turns = it.turns;
            if (it.radius !== undefined) s.radius = it.radius;
        } else {
            s.accept_radius = fn_roundM(accept);
        }
        if (step.frame !== undefined) s.frame = step.frame;
        if (actions.length > 0) s.actions = actions;
        return s;
    };
    const triggStep = (dist: number, tag: string, index: number): SetStep => ({
        id: `${step.id}_trigg_${tag}_${index}`,
        set: 'cam_trigg',
        dist_m: dist,
        parent: step.id,
        tag,
    });

    if (step.speed !== undefined) {
        out.push({
            id: `${step.id}_speed`,
            set: 'speed',
            speed: step.speed,
            parent: step.id,
            tag: 'speed',
        });
    }

    let seq = 0;
    for (const group of groups) {
        const n = group.length;
        // lane_actions anchor to the GEOMETRIC lane ends (the _a/_b tags)
        // per spec §4 — a lane flying b-first still fires 'start' at _a.
        // For orbit/expanding_square (no _a/_b tags) start/end fall back
        // to the first/last item of the pattern.
        let aIdx = 0;
        let bIdx = n - 1;
        for (let i = 0; i < n; ++i) {
            if (/_a$/.test(group[i].tag)) aIdx = i;
            if (/_b$/.test(group[i].tag)) bIdx = i;
        }
        // the arm set is authored before the group's first FLOWN item
        // (emits right after it on the FC stream -> on during the lane);
        // the disarm set is authored before the last FLOWN item (emits
        // right after it -> off when the lane completes). For a 1-item
        // group both sets precede it -> [wp, DO_on, DO_off], one shot.
        if (triggDist !== null) {
            out.push(triggStep(triggDist, group[0].tag, seq));
        }
        for (let i = 0; i < n; ++i) {
            const it = group[i];
            if (triggDist !== null && i === n - 1) {
                out.push(triggStep(0, it.tag, seq));
            }
            const actions: StepAction[] = [];
            if (i === aIdx) {
                actions.push(...laneStart);
            }
            if (i === bIdx) {
                actions.push(...laneEnd);
            }
            if (seq === 0) actions.push(...patStart);
            if (seq === items.length - 1) actions.push(...patEnd);
            out.push(navStepOf(it, seq, actions));
            seq += 1;
        }
    }
    if (out.length > GEO_MAX_ITEMS) {
        notes.push({
            path, level: 'error',
            message: `pattern '${step.id}' expands to ${out.length} items (limit ${GEO_MAX_ITEMS})`,
        });
    }
    return out;
}

/** the [lat,lng] a nav step leaves the vehicle at (expansion-aware `from`). */
export function fn_stepPos(step: Step): LatLng | null {
    if ('nav' in step && step.nav !== 'rtl' && step.pos !== undefined
        && Array.isArray(step.pos) && step.pos.length >= 2
        && typeof step.pos[0] === 'number' && typeof step.pos[1] === 'number') {
        return [step.pos[0], step.pos[1]];
    }
    return null;
}

/**
 * Expand every `pattern` step of the operation into nav/set steps.
 * Returns a COPY — the authored op is untouched (it is what is saved,
 * shown in the editor and hashed for op_hash).
 */
export function fn_expandPatterns(p_op: Operation): { op: Operation; notes: Finding[] } {
    const notes: Finding[] = [];
    const op = JSON.parse(JSON.stringify(p_op)) as Operation;
    for (const [roleName, lib] of Object.entries(op.missions ?? {})) {
        for (const [mid, mission] of Object.entries(lib as Record<string, Mission>)) {
            const mpath = `missions.${roleName}.${mid}`;
            const steps: Step[] = [];
            let lastPos: LatLng | null = null;
            const srcSteps = mission.steps ?? [];   // template missions carry gen, no steps
            for (let i = 0; i < srcSteps.length; ++i) {
                const s = srcSteps[i];
                const spath = `${mpath}.steps[${i}]`;
                if ('pattern' in s && s.pattern !== undefined) {
                    try {
                        const expanded = fn_expandPatternStep(s as PatternStep, lastPos, spath, notes);
                        for (const es of expanded) {
                            steps.push(es);
                            const p = fn_stepPos(es);
                            if (p !== null) lastPos = p;
                        }
                    } catch (e) {
                        // expansion overflow (GEO-MAX-ITEMS) surfaces as an
                        // error note; the caller turns it into a hard error.
                        notes.push({
                            path: spath,
                            level: 'error',
                            message: e instanceof Error ? e.message : String(e),
                        });
                    }
                    continue;
                }
                steps.push(s);
                const p = fn_stepPos(s);
                if (p !== null) lastPos = p;
            }
            mission.steps = steps;
        }
    }
    return { op, notes };
}
