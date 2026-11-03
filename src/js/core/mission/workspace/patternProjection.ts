/**
 * TASK-P6-03B — patternProjection: the pure half of the map's pattern
 * tools (draw-on-map → parametric `pattern` step, live lane preview,
 * explode to plain steps). A projection, never a second op copy — the
 * impure js_pattern_layer renders its output onto Leaflet and turns the
 * gestures back into the store actions these helpers compute.
 *
 * Everything a pattern shows or edits runs through here:
 *   - fn_patternGate          can the toolbar insert into the selection?
 *                             (the disabled tooltip names the validator's
 *                             reason — static role / sensor / template)
 *   - fn_patternStepFor       a finished draw gesture → the authored step
 *   - fn_patternExpandStep    P4B-03A expansion of ONE step (the live
 *                             redraw the spec asks for — the full op's
 *                             validate/verify stays on the U3 schedule)
 *   - fn_patternDraw          the lane model: numbered lanes, dashed
 *                             transits, outside-transit flags, concave
 *                             cells, the summary numbers the panel lists
 *   - fn_pattern*Patch        map gestures → updateStep patch objects
 *   - fn_patternExplodeOp     "convert to waypoints" — the pattern step
 *                             replaced by its expanded nav/set steps
 *
 * Pure — no Leaflet, no DOM, no session. Jest exercises it directly.
 */
import {
    fn_expandPatternStep, fn_laneKey, fn_stepPos,
    type Finding,
} from '../patterns/expandPatterns';
import { fn_placeGeoms, fn_stepPlaceResolved } from './mapProjection';
import { GEO_MAX_ITEMS } from '../geo/generators';
import { fn_missionIsSensor } from '../validate';
import {
    fn_areaM2, fn_bearing, fn_cellsUv, fn_dist, fn_footprintSpacing,
    fn_isConvexXy, fn_longestEdge, fn_offset, fn_polyToEnu, fn_project,
    fn_rotateToUv, fn_roundDeg, fn_roundM, fn_uvToEnu,
    type LatLng, type Xy,
} from '../geo/geoCore';
import type {
    Mission, Operation, PatternStep, Step,
} from '../types';

const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ *
 *  Kinds / colours                                                    *
 * ------------------------------------------------------------------ */

export const PATTERN_KINDS = ['survey', 'corridor', 'orbit', 'expanding_square'] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];

/** the geoman draw gesture that authors each kind. */
export const PATTERN_DRAW_SHAPE: Record<PatternKind, 'Polygon' | 'Line' | 'Circle'> = {
    survey: 'Polygon',
    corridor: 'Line',
    orbit: 'Circle',
    expanding_square: 'Circle',
};

/** one colour per pattern step — a fixed palette hashed by step id. */
const CONST_PATTERN_COLORS: readonly string[] = [
    '#ff4081', '#00e5ff', '#76ff03', '#ffab00',
    '#b388ff', '#18ffff', '#ff6e40', '#69f0ae',
];

export function fn_patternColor(p_key: string): string {
    let h = 0;
    for (let i = 0; i < p_key.length; ++i) h = (h * 31 + p_key.charCodeAt(i)) >>> 0;
    return CONST_PATTERN_COLORS[h % CONST_PATTERN_COLORS.length];
}

export function fn_patternStep(p_step: Step | undefined): PatternStep | null {
    if (p_step === null || p_step === undefined || typeof p_step !== 'object') return null;
    const s = p_step as PatternStep;
    if (typeof s.pattern !== 'string' || !(PATTERN_KINDS as readonly string[]).includes(s.pattern)) {
        return null;
    }
    return s;
}

/**
 * The shared selection resolved to a pattern step's steps[] index —
 * the selection addresses by id while store actions take the index.
 * Null when the selection does not name a pattern step.
 */
export function fn_patternSelected(p_op: Operation | null,
    p_sel?: { role?: string; mission?: string; step?: string }):
    { role: string; mission: string; index: number; step: PatternStep } | null {
    const role = p_sel?.role;
    const mid = p_sel?.mission;
    const stepId = p_sel?.step;
    if (p_op === null || p_op === undefined || role === undefined
        || mid === undefined || stepId === undefined) return null;
    const steps = p_op.missions?.[role]?.[mid]?.steps;
    if (!Array.isArray(steps)) return null;
    const i = steps.findIndex((s) => s !== null && typeof s === 'object' && s.id === stepId);
    if (i < 0) return null;
    const pat = fn_patternStep(steps[i]);
    if (pat !== null) return { role, mission: mid, index: i, step: pat };
    return null;
}

/* ------------------------------------------------------------------ *
 *  The insert gate — can the toolbar add a pattern here?              *
 * ------------------------------------------------------------------ */

export type PatternGate =
    | { ok: true; role: string; mission: string; index: number }
    | { ok: false; reason: 'noop' | 'nomission' | 'static' | 'template' | 'sensor' };

/**
 * Where a new pattern step would land: after the selected step of the
 * selected flight mission, else at its end. When the tool is disabled
 * `reason` names the validator's complaint — the toolbar shows it as
 * the tooltip (static role, sensor/template mission, no mission).
 */
export function fn_patternGate(p_op: Operation | null,
    p_sel?: { role?: string; mission?: string; step?: string }): PatternGate {
    if (p_op === null || p_op === undefined) return { ok: false, reason: 'noop' };
    const role = p_sel?.role;
    const mid = p_sel?.mission;
    if (role === undefined || mid === undefined) return { ok: false, reason: 'nomission' };
    const roleDef = p_op.roles?.[role];
    if (roleDef !== null && typeof roleDef === 'object' && roleDef.vehicle === 'static') {
        return { ok: false, reason: 'static' };
    }
    const mission = p_op.missions?.[role]?.[mid];
    if (mission === undefined || mission === null || typeof mission !== 'object') {
        return { ok: false, reason: 'nomission' };
    }
    if (mission.gen !== undefined) return { ok: false, reason: 'template' };
    const steps = mission.steps ?? [];
    // an empty draft has no nav step yet — that does not make it a sensor
    if (steps.length > 0 && fn_missionIsSensor(mission) === true) return { ok: false, reason: 'sensor' };
    let index = steps.length;
    if (typeof p_sel?.step === 'string') {
        const i = steps.findIndex((s) => s !== null && typeof s === 'object' && s.id === p_sel.step);
        if (i >= 0) index = i + 1;
    }
    return { ok: true, role, mission: mid, index };
}

/* ------------------------------------------------------------------ *
 *  A drawn shape → the authored step                                  *
 * ------------------------------------------------------------------ */

/** a camera overlap as the fraction the schema wants: 30 means 30 %, at most 0.9. */
export function fn_patternOverlap(p_v: number): number {
    return Math.max(0, Math.min(0.9, p_v > 1 ? p_v / 100 : p_v));
}

const C_COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** the compass name of p_to as seen from p_from. */
export function fn_compassName(p_from: LatLng, p_to: LatLng): string {
    const dx = (p_to[1] - p_from[1]) * Math.cos(p_from[0] * Math.PI / 180);
    const dy = p_to[0] - p_from[0];
    const deg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    return C_COMPASS[Math.round(deg / 45) % 8];
}

/** the first free `<kind>_<n>` step id inside a mission. */
export function fn_patternNewId(p_mission: Mission | undefined, p_kind: PatternKind): string {
    const used = new Set<string>();
    for (const s of (p_mission?.steps ?? [])) {
        if (s !== null && typeof s === 'object' && typeof s.id === 'string') used.add(s.id);
    }
    for (let n = 1; n < 10000; ++n) {
        const id = `${p_kind}_${n}`;
        if (!used.has(id)) return id;
    }
    return `${p_kind}_${used.size + 1}`;
}

/** a finished geoman shape reduced to its outline (matches MapPatternMark's). */
export interface PatternShape {
    type: 'polygon' | 'line' | 'circle';
    points?: LatLng[];
    center?: LatLng;
    radius?: number;
}

/** the authored fields a new pattern step gets (panel/defaults merge in). */
export interface PatternDefaults {
    alt?: number;
    frame?: 'rel' | 'abs' | 'terrain';
    spacing?: number;
    footprint?: PatternStep['footprint'];
    cam_trigger?: PatternStep['cam_trigger'];
    width?: number;
    r?: number;
    turns?: number;
    step?: number;
    max_r?: number;
    heading?: number;
    speed?: number;
}

/**
 * The pattern step a finished draw gesture produces. The shape supplies
 * the geometry (polygon → area, line → path, circle → center + r/max_r);
 * p_defaults carries the panel's defaults (alt, frame, spacing, camera).
 * Returns null when the shape cannot hold the kind's geometry.
 */
export function fn_patternStepFor(p_kind: PatternKind, p_shape: PatternShape,
    p_mission: Mission | undefined, p_defaults?: PatternDefaults): PatternStep | null {
    const d = p_defaults ?? {};
    const step: PatternStep = {
        id: fn_patternNewId(p_mission, p_kind),
        pattern: p_kind,
        alt: d.alt ?? 50,
    };
    if (d.frame !== undefined) step.frame = d.frame;
    if (d.speed !== undefined) step.speed = d.speed;
    switch (p_kind) {
        case 'survey': {
            if (p_shape.type !== 'polygon' || !Array.isArray(p_shape.points)
                || p_shape.points.length < 3) return null;
            step.area = p_shape.points.map((p) => [fn_roundDeg(p[0]), fn_roundDeg(p[1])]);
            break;
        }
        case 'corridor': {
            if (p_shape.type !== 'line' || !Array.isArray(p_shape.points)
                || p_shape.points.length < 2) return null;
            step.path = p_shape.points.map((p) => [fn_roundDeg(p[0]), fn_roundDeg(p[1])]);
            step.width = d.width ?? 40;
            break;
        }
        case 'orbit': {
            if (p_shape.type !== 'circle' || !Array.isArray(p_shape.center)) return null;
            step.center = [fn_roundDeg(p_shape.center[0]), fn_roundDeg(p_shape.center[1])];
            step.r = Math.max(5, fn_roundM(p_shape.radius ?? (d.r ?? 100)));
            step.turns = d.turns ?? 2;
            break;
        }
        case 'expanding_square': {
            if (p_shape.type !== 'circle' || !Array.isArray(p_shape.center)) return null;
            step.center = [fn_roundDeg(p_shape.center[0]), fn_roundDeg(p_shape.center[1])];
            step.step = d.step ?? 50;
            step.max_r = Math.max(0, fn_roundM(p_shape.radius ?? (d.max_r ?? 100)));
            if (d.heading !== undefined) step.heading = d.heading;
            break;
        }
        default:
            return null;
    }
    if (p_kind === 'survey' || p_kind === 'corridor') {
        if (d.footprint !== undefined) step.footprint = { ...d.footprint };
        else step.spacing = d.spacing ?? 40;
    }
    if (d.heading !== undefined && p_kind === 'survey') step.heading = d.heading;
    if (d.cam_trigger !== undefined) step.cam_trigger = d.cam_trigger;
    return step;
}

/* ------------------------------------------------------------------ *
 *  Per-step expansion — the live preview                              *
 * ------------------------------------------------------------------ */

/**
 * The `from` a pattern expands against: the last positioned nav item of
 * the mission's steps before p_index (expansion-aware — an earlier
 * pattern's last expanded item counts, exactly like fn_expandPatterns).
 */
export function fn_patternFrom(p_op: Operation, p_role: string, p_mid: string, p_index: number): LatLng | null {
    const mission = p_op.missions?.[p_role]?.[p_mid];
    const src = mission?.steps ?? [];
    const mpath = `missions.${p_role}.${p_mid}`;
    // MP-0307 — earlier steps' '@name' refs resolve for the read-side
    // anchor too (a pattern chained on a linked wp follows the place)
    const c_geoms = fn_placeGeoms(p_op);
    let from: LatLng | null = null;
    for (let i = 0; i < p_index && i < src.length; ++i) {
        const s = fn_stepPlaceResolved(src[i] as Step, c_geoms);
        if (s === null || typeof s !== 'object') continue;
        if ('pattern' in s && s.pattern !== undefined) {
            const skipped: Finding[] = [];
            // a draft skips validation: a bad earlier pattern adds no position
            try {
                const expanded = fn_expandPatternStep(s as PatternStep, from, `${mpath}.steps[${i}]`, skipped);
                for (const es of expanded) {
                    const p = fn_stepPos(es);
                    if (p !== null) from = p;
                }
            } catch (e) {
                continue;
            }
        } else {
            const p = fn_stepPos(s as Step);
            if (p !== null) from = p;
        }
    }
    return from;
}

/**
 * Expand ONE pattern step (the 150 ms redraw path). `notes` carries the
 * step's PAT-* findings; the caller's full validate/verify still runs
 * on the U3 schedule.
 */
export function fn_patternExpandStep(p_op: Operation, p_role: string, p_mid: string,
    p_index: number): { steps: Step[]; notes: Finding[] } {
    const mission = p_op.missions?.[p_role]?.[p_mid];
    const step = mission?.steps?.[p_index];
    const pat = fn_patternStep(step);
    if (pat === null) return { steps: [], notes: [] };
    const from = fn_patternFrom(p_op, p_role, p_mid, p_index);
    const notes: Finding[] = [];
    // MP-0307 — bound '@name' geometry feeds the expansion read-side
    const patR = fn_stepPlaceResolved(pat, fn_placeGeoms(p_op)) as PatternStep;
    const c_path = `missions.${p_role}.${p_mid}.steps[${p_index}]`;
    // a draft skips validation, so a bad value reaches here: report it,
    // never break the panel or the map
    try {
        return { steps: fn_expandPatternStep(patR, from, c_path, notes), notes };
    } catch (e) {
        notes.push({ path: c_path, level: 'error', message: (e as Error).message });
        return { steps: [], notes };
    }
}

/* ------------------------------------------------------------------ *
 *  The lane model the map draws                                       *
 * ------------------------------------------------------------------ */

/** one expanded nav item — the unit of lanes/transits/labels. */
export interface PatternDrawItem {
    pos: LatLng;
    tag: string;
    nav: string;
    /** the lane's `_a`/`_b` geometric end (lane-action anchors). */
    end?: 'a' | 'b';
}

export interface PatternLane {
    /** the lane's geometric key ('lane3' / 'c1_lane3' / the orbit group). */
    key: string;
    /** display number, flight order. */
    index: number;
    pts: LatLng[];
    /** lane leg length, metres. */
    m: number;
}

export interface PatternTransit {
    a: LatLng;
    b: LatLng;
    /** PAT-TRANSIT-OUTSIDE — the leg leaves the survey area. */
    outside: boolean;
    /** the destination item's tag (finding highlight). */
    intoTag: string;
}

export interface PatternDraw {
    role: string;
    mission: string;
    /** steps[] index — store actions address by index. */
    index: number;
    id: string;
    pattern: PatternKind;
    step: PatternStep;
    /** numbered lane polylines in flight order. */
    lanes: PatternLane[];
    /** dashed legs between lanes; `outside` draws red. */
    transits: PatternTransit[];
    /** concave cells (survey, > 1), lightly shaded with their index. */
    cells: { index: number; ring: LatLng[] }[];
    /** every expanded nav item in flight order (the "S" marker is items[0]). */
    items: PatternDrawItem[];
    /** the step's expansion notes (PAT-* findings). */
    notes: Finding[];
    /** expanded step count incl. set steps — the 400-item budget. */
    itemCount: number;
    laneCount: number;
    cellCount: number;
    /** lane legs only — the camera-trigger distance divides this. */
    laneM: number;
    /** inter-lane legs. */
    transitM: number;
    /** flown distance (laneM + transitM) — the ETA numerator. */
    totalM: number;
    /** the resolved trigger distance (null = off), for the photo count. */
    triggDistM: number | null;
    /** the resolved lane spacing (authored or footprint-derived). */
    spacingM?: number;
}

/**
 * The cam_trigger distance a pattern resolves to — the same formula
 * fn_expandPatternStep applies (kept private there): 'auto' derives
 * 2·alt·tan(vfov/2)·(1-front_overlap) rounded to 0.01 m, >= 1 m.
 */
export function fn_patternTriggDist(p_step: PatternStep): number | null {
    const ct = p_step.cam_trigger;
    if (ct === undefined || ct === 'off') return null;
    if (ct === 'auto') {
        const fp = p_step.footprint;
        if (fp === undefined || fp.vfov_deg === undefined || fp.front_overlap === undefined) {
            return null;
        }
        return Math.max(1, fn_roundM(2 * p_step.alt
            * Math.tan((fp.vfov_deg * DEG) / 2) * (1 - fp.front_overlap)));
    }
    if (typeof ct === 'object' && ct !== null && typeof ct.dist_m === 'number') {
        return ct.dist_m;
    }
    return null;
}

/** the lane spacing the expansion will use (undefined when unresolvable). */
export function fn_patternSpacing(p_step: PatternStep): number | undefined {
    if (p_step.spacing !== undefined) return p_step.spacing;
    if (p_step.footprint !== undefined && typeof p_step.alt === 'number' && p_step.alt > 0) {
        // a draft skips validation: a bad value has no spacing, it never throws
        try {
            return fn_footprintSpacing(p_step.alt, p_step.footprint.hfov_deg, p_step.footprint.side_overlap);
        } catch (e) {
            return undefined;
        }
    }
    return undefined;
}

/** the heading the expansion applies (authored or the longest-edge default). */
export function fn_patternHeading(p_step: PatternStep): number | undefined {
    if (typeof p_step.heading === 'number') return ((p_step.heading % 360) + 360) % 360;
    if (p_step.pattern === 'survey' && Array.isArray(p_step.area) && p_step.area.length >= 3) {
        const { pts } = fn_polyToEnu(p_step.area);
        return fn_longestEdge(pts).dirDeg;
    }
    return p_step.pattern === 'expanding_square' ? 0 : undefined;
}

/**
 * The concave-cell decomposition the survey expansion flies: the same
 * UV projection fn_lawnmowerCells makes (heading = authored or the
 * longest edge), mapped back to [lat,lng]. A convex survey is one cell.
 */
export function fn_patternCells(p_step: PatternStep): { index: number; ring: LatLng[] }[] {
    if (p_step.pattern !== 'survey' || !Array.isArray(p_step.area) || p_step.area.length < 3) {
        return [];
    }
    const { proj, pts } = fn_polyToEnu(p_step.area);
    const headingDeg = fn_patternHeading(p_step) ?? fn_longestEdge(pts).dirDeg;
    const { uv, uHat, vHat } = fn_rotateToUv(pts, headingDeg);
    const cellRings = fn_isConvexXy(pts) ? [uv] : fn_cellsUv(uv);
    return cellRings.map((ring, index) => ({
        index,
        ring: ring.map((p: Xy) => proj.toLla(fn_uvToEnu(p, uHat, vHat))),
    }));
}

/** tags the PAT-TRANSIT-OUTSIDE notes name — the legs into them draw red. */
function fn_outsideTags(p_notes: Finding[]): Set<string> {
    const out = new Set<string>();
    for (const n of p_notes) {
        const m = /PAT-TRANSIT-OUTSIDE at (\S+)/.exec(n.message ?? '');
        if (m !== null) out.add(m[1]);
    }
    return out;
}

/**
 * The lane model of one pattern step: expanded items grouped into
 * numbered lanes (consecutive items sharing the lane tag), the dashed
 * transit legs between them, the concave cells, and the summary numbers
 * the panel's Summary group lists. Null when the step is not a pattern.
 */
export function fn_patternDraw(p_op: Operation, p_role: string, p_mid: string,
    p_index: number): PatternDraw | null {
    const mission = p_op.missions?.[p_role]?.[p_mid];
    const step = mission?.steps?.[p_index];
    const pat = fn_patternStep(step);
    if (pat === null) return null;

    const { steps, notes } = fn_patternExpandStep(p_op, p_role, p_mid, p_index);
    const laneKind = pat.pattern === 'survey' || pat.pattern === 'corridor';

    const items: PatternDrawItem[] = [];
    for (const s of steps) {
        if (s === null || typeof s !== 'object' || !('nav' in s)) continue;
        const e = s as { nav?: string; pos?: [number, number]; tag?: string };
        if (!Array.isArray(e.pos) || e.pos.length < 2 || typeof e.tag !== 'string') continue;
        const end = /_a$/.test(e.tag) ? 'a' : (/_b$/.test(e.tag) ? 'b' : undefined);
        items.push({ pos: [e.pos[0], e.pos[1]], tag: e.tag, nav: e.nav ?? 'wp', end });
    }

    const lanes: PatternLane[] = [];
    const transits: PatternTransit[] = [];
    const outside = fn_outsideTags(notes);
    if (laneKind) {
        let cur: PatternDrawItem[] = [];
        let curKey = '';
        const fn_flush = (): void => {
            if (cur.length === 0) return;
            lanes.push({ key: curKey, index: lanes.length, pts: cur.map((i) => i.pos), m: 0 });
            cur = [];
        };
        for (const it of items) {
            const key = fn_laneKey(it.tag);
            if (cur.length > 0 && key !== curKey) {
                const prev = cur[cur.length - 1];
                const lane: PatternLane = {
                    key: curKey, index: lanes.length, pts: cur.map((i) => i.pos), m: 0,
                };
                lanes.push(lane);
                transits.push({ a: prev.pos, b: it.pos, outside: outside.has(it.tag), intoTag: it.tag });
                cur = [];
            }
            curKey = key;
            cur.push(it);
        }
        fn_flush();
    } else if (items.length > 0) {
        lanes.push({
            key: items[0].tag, index: 0, pts: items.map((i) => i.pos), m: 0,
        });
    }

    let laneM = 0;
    let transitM = 0;
    for (const lane of lanes) {
        for (let i = 1; i < lane.pts.length; ++i) {
            lane.m += fn_dist(lane.pts[i - 1], lane.pts[i]);
        }
        laneM += lane.m;
    }
    for (const t of transits) transitM += fn_dist(t.a, t.b);
    const cells = fn_patternCells(
        fn_stepPlaceResolved(pat, fn_placeGeoms(p_op)) as PatternStep);

    return {
        role: p_role, mission: p_mid, index: p_index,
        id: pat.id, pattern: pat.pattern, step: pat,
        lanes, transits, cells, items, notes,
        itemCount: steps.length,
        laneCount: lanes.length,
        cellCount: cells.length,
        laneM, transitM, totalM: laneM + transitM,
        triggDistM: fn_patternTriggDist(pat),
        spacingM: fn_patternSpacing(pat),
    };
}

/* ------------------------------------------------------------------ *
 *  Authored geometry (the panel's read-only numbers + edit patches)   *
 * ------------------------------------------------------------------ */

/** the vertex list a kind authors ('' for center-driven kinds). */
export function fn_patternGeomKey(p_step: PatternStep): 'area' | 'path' | '' {
    if (p_step.pattern === 'survey') return 'area';
    if (p_step.pattern === 'corridor') return 'path';
    return '';
}

/** the authored vertices ([lat,lng] tuples, not a shared reference). */
export function fn_patternVertices(p_step: PatternStep): LatLng[] {
    const key = fn_patternGeomKey(p_step);
    const pts = key === 'area' ? p_step.area : (key === 'path' ? p_step.path : undefined);
    return Array.isArray(pts) ? pts.map((p) => [p[0], p[1]] as LatLng) : [];
}

/** the Geometry group's read-only numbers (metres). */
export function fn_patternGeom(p_step: PatternStep): { vertices: number; lengthM: number; areaM2: number } {
    const key = fn_patternGeomKey(p_step);
    const pts = fn_patternVertices(p_step);
    if (key !== '' && pts.length > 0) {
        let lengthM = 0;
        const closed = key === 'area';
        const n = closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; ++i) {
            lengthM += fn_dist(pts[i], pts[(i + 1) % pts.length]);
        }
        return {
            vertices: pts.length, lengthM,
            areaM2: closed ? fn_areaM2(pts)
                : lengthM * (typeof p_step.width === 'number' ? p_step.width : 0),
        };
    }
    if (p_step.pattern === 'orbit') {
        const r = typeof p_step.r === 'number' ? p_step.r : 0;
        const turns = typeof p_step.turns === 'number' ? p_step.turns : 1;
        return { vertices: 1, lengthM: 2 * Math.PI * r * turns, areaM2: Math.PI * r * r };
    }
    if (p_step.pattern === 'expanding_square') {
        const max_r = typeof p_step.max_r === 'number' ? p_step.max_r : 0;
        return { vertices: 1, lengthM: 0, areaM2: 4 * max_r * max_r };
    }
    return { vertices: 0, lengthM: 0, areaM2: 0 };
}

/**
 * A dragged vertex → the updateStep patch. area/path keep their arity
 * ([lat,lng] pairs); the drag's rounding matches the pipeline's 1e-7°.
 */
export function fn_patternVertexPatch(p_step: PatternStep, p_index: number,
    p_ll: LatLng): Record<string, unknown> | null {
    const key = fn_patternGeomKey(p_step);
    if (key === '') return null;
    const pts = fn_patternVertices(p_step);
    if (p_index < 0 || p_index >= pts.length) return null;
    pts[p_index] = [fn_roundDeg(p_ll[0]), fn_roundDeg(p_ll[1])];
    return { [key]: pts };
}

/** a midpoint "+" handle → insert a vertex after p_index. */
export function fn_patternInsertVertex(p_step: PatternStep, p_afterIndex: number,
    p_ll: LatLng): Record<string, unknown> | null {
    const key = fn_patternGeomKey(p_step);
    if (key === '') return null;
    const pts = fn_patternVertices(p_step);
    if (p_afterIndex < 0 || p_afterIndex >= pts.length) return null;
    pts.splice(p_afterIndex + 1, 0, [fn_roundDeg(p_ll[0]), fn_roundDeg(p_ll[1])]);
    return { [key]: pts };
}

/** right-click / Delete removes a vertex — refused at the kind's minimum. */
export function fn_patternDeleteVertex(p_step: PatternStep, p_index: number): Record<string, unknown> | null {
    const key = fn_patternGeomKey(p_step);
    const min = key === 'area' ? 3 : 2;
    if (key === '') return null;
    const pts = fn_patternVertices(p_step);
    if (p_index < 0 || p_index >= pts.length || pts.length <= min) return null;
    pts.splice(p_index, 1);
    return { [key]: pts };
}

/** the orbit/expanding_square center drag → {center}. */
export function fn_patternCenterPatch(p_step: PatternStep, p_ll: LatLng): Record<string, unknown> {
    return { center: [fn_roundDeg(p_ll[0]), fn_roundDeg(p_ll[1])] };
}

/**
 * Move the whole pattern so its anchor lands at p_ll — the center drag
 * AND the panel's lat/lng fields share this: orbit/expanding_square
 * patch {center}, vertex kinds (survey/corridor) translate every
 * vertex by the anchor→p_ll offset.
 */
export function fn_patternMoveCenterPatch(p_step: PatternStep,
    p_ll: LatLng): Record<string, unknown> | null {
    if (Array.isArray(p_step.center)) {
        return fn_patternCenterPatch(p_step, p_ll);
    }
    const key = fn_patternGeomKey(p_step);
    if (key === '') return null;
    const anchor = fn_patternAnchor(p_step);
    if (anchor === null) return null;
    const proj = fn_project(anchor);
    const dEnu = proj.toEnu(p_ll);
    const pts = fn_patternVertices(p_step).map((p) => {
        const e = proj.toEnu(p);
        const lla = proj.toLla([e[0] + dEnu[0], e[1] + dEnu[1]]);
        return [fn_roundDeg(lla[0]), fn_roundDeg(lla[1])] as LatLng;
    });
    return { [key]: pts };
}

/** the radius handle → {r} (orbit) or {max_r} (expanding_square). */
export function fn_patternRadiusPatch(p_step: PatternStep, p_ll: LatLng): Record<string, unknown> | null {
    if (!Array.isArray(p_step.center)) return null;
    const d = fn_dist(p_step.center as LatLng, p_ll);
    if (p_step.pattern === 'orbit') return { r: Math.max(5, fn_roundM(d)) };
    if (p_step.pattern === 'expanding_square') return { max_r: Math.max(0, fn_roundM(d)) };
    return null;
}

/**
 * The rotate handle drag → {heading} (degrees, normalized 0..360).
 * Only the kinds the validator lets carry heading (survey,
 * expanding_square) take a rotate patch — corridor/orbit return null.
 */
export function fn_patternHeadingPatch(p_step: PatternStep, p_ll: LatLng): Record<string, unknown> | null {
    if (p_step.pattern !== 'survey' && p_step.pattern !== 'expanding_square') return null;
    const anchor = fn_patternAnchor(p_step);
    if (anchor === null) return null;
    const h = fn_bearing(anchor, p_ll);
    return { heading: fn_roundM(h) };
}

/** a geometry anchor for the rotate handle (centroid / center / first vertex). */
export function fn_patternAnchor(p_step: PatternStep): LatLng | null {
    if (Array.isArray(p_step.center)) return [p_step.center[0], p_step.center[1]];
    const pts = fn_patternVertices(p_step);
    if (pts.length === 0) return null;
    const proj = fn_project(pts[0]);
    let x = 0;
    let y = 0;
    for (const p of pts) {
        const e = proj.toEnu(p);
        x += e[0];
        y += e[1];
    }
    return proj.toLla([x / pts.length, y / pts.length]);
}

/**
 * The camera footprint rectangle at a lane point: the hfov/vfov ground
 * image at `alt`, rotated to the lane bearing (vfov absent → square).
 * Camera-mode patterns only — null otherwise.
 */
export function fn_patternFootprintRect(p_step: PatternStep, p_at: LatLng,
    p_bearingDeg: number): LatLng[] | null {
    const fp = p_step.footprint;
    if (fp === undefined || !(p_step.alt > 0)) return null;
    const w = 2 * p_step.alt * Math.tan((fp.hfov_deg * DEG) / 2);
    const h = (typeof fp.vfov_deg === 'number' && fp.vfov_deg > 0)
        ? 2 * p_step.alt * Math.tan((fp.vfov_deg * DEG) / 2) : w;
    const a = p_bearingDeg;
    return [
        fn_offset(fn_offset(p_at, a + 90, w / 2), a, h / 2),
        fn_offset(fn_offset(p_at, a - 90, w / 2), a, h / 2),
        fn_offset(fn_offset(p_at, a - 90, w / 2), a + 180, h / 2),
        fn_offset(fn_offset(p_at, a + 90, w / 2), a + 180, h / 2),
    ];
}

/* ------------------------------------------------------------------ *
 *  Explode — "convert to waypoints"                                    *
 * ------------------------------------------------------------------ */

export interface PatternExplodeResult {
    steps: Step[];
    /** cam_trigg sets dropped — the authored doc cannot carry them. */
    droppedTrigg: number;
}

/**
 * The expanded steps as authored `nav`/`set` steps: ids renamed to
 * `<pattern id>_<tag>` (first free variant vs p_used), `parent`/`tag`
 * removed, lane actions already sitting on the _a/_b waypoints.
 *
 * `set cam_trigg` steps cannot be authored (the validator keeps them
 * internal to expansion — P4B-03A), so they are dropped and counted in
 * droppedTrigg; the confirm dialog warns when it is > 0.
 */
export function fn_patternExplodeSteps(p_expanded: Step[], p_patternId: string,
    p_used: ReadonlySet<string>): PatternExplodeResult {
    const used = new Set(p_used);
    const out: Step[] = [];
    let droppedTrigg = 0;
    for (const s of p_expanded) {
        if (s === null || typeof s !== 'object') continue;
        if ('set' in s && (s as { set?: string }).set === 'cam_trigg') {
            ++droppedTrigg;
            continue;
        }
        const tag = typeof (s as { tag?: unknown }).tag === 'string'
            ? String((s as { tag: string }).tag) : 'x';
        let id = `${p_patternId}_${tag}`;
        if (used.has(id)) {
            let n = 2;
            while (used.has(`${id}_${n}`)) ++n;
            id = `${id}_${n}`;
        }
        used.add(id);
        const c: Record<string, unknown> = { ...(s as unknown as Record<string, unknown>), id };
        delete c.parent;
        delete c.tag;
        out.push(c as unknown as Step);
    }
    return { steps: out, droppedTrigg };
}

/**
 * "Convert to waypoints": the document with the pattern step at
 * [p_index] replaced by its expanded nav/set steps in place — one
 * 'commit' so undo restores the original pattern. Null when the step is
 * not a pattern.
 */
export function fn_patternExplodeOp(p_op: Operation, p_role: string, p_mid: string,
    p_index: number): { op: Operation; droppedTrigg: number; added: number } | null {
    const mission = p_op.missions?.[p_role]?.[p_mid];
    const steps = mission?.steps;
    if (mission === undefined || mission === null || !Array.isArray(steps)) return null;
    if (fn_patternStep(steps[p_index]) === null) return null;
    const { steps: expanded } = fn_patternExpandStep(p_op, p_role, p_mid, p_index);
    const used = new Set<string>();
    steps.forEach((s, i) => {
        if (i !== p_index && s !== null && typeof s === 'object' && typeof s.id === 'string') {
            used.add(s.id);
        }
    });
    const pid = (steps[p_index] as PatternStep).id;
    const { steps: plain, droppedTrigg } = fn_patternExplodeSteps(expanded, pid, used);
    const next: Step[] = [...steps.slice(0, p_index), ...plain, ...steps.slice(p_index + 1)];
    const op: Operation = {
        ...p_op,
        missions: {
            ...p_op.missions,
            [p_role]: { ...p_op.missions?.[p_role], [p_mid]: { ...mission, steps: next } },
        },
    };
    return { op, droppedTrigg, added: plain.length };
}

/* ------------------------------------------------------------------ *
 *  The panel's Summary group                                          *
 * ------------------------------------------------------------------ */

export interface PatternSummary {
    lanes: number;
    cells: number;
    /** flown distance (lanes + transits), metres. */
    totalM: number;
    /** lane legs only. */
    laneM: number;
    /** ETA at the effective speed (null when unknown). */
    etaS: number | null;
    /** floor(laneM / trigger distance), null when the trigger is off. */
    photos: number | null;
    /** expanded item count against the 400 cap. */
    items: number;
    limit: number;
}

export function fn_patternSummary(p_draw: PatternDraw, p_speed: number | undefined): PatternSummary {
    const speed = (typeof p_speed === 'number' && p_speed > 0) ? p_speed : undefined;
    return {
        lanes: p_draw.laneCount,
        cells: p_draw.cellCount,
        totalM: p_draw.totalM,
        laneM: p_draw.laneM,
        etaS: speed === undefined ? null : p_draw.totalM / speed,
        photos: p_draw.triggDistM === null || p_draw.triggDistM <= 0
            ? null : Math.floor(p_draw.laneM / p_draw.triggDistM),
        items: p_draw.itemCount,
        limit: GEO_MAX_ITEMS,
    };
}
