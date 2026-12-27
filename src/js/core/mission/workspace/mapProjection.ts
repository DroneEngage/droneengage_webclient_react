/**
 * TASK-P6-03 — mapProjection: the pure model the workspace Map tab draws
 * on Leaflet (decision U1/U2 — a projection, never a second op copy).
 *
 * fn_mapMissions projects the operation's mission libraries onto drawable
 * geometry: per-mission track polylines (one colour per mission, the
 * selected mission last/on top), positioned-step marks (nav steps,
 * gate/branch hold positions with their timeout labels) and authored
 * pattern outlines (P4B-03A — drawn dashed; the pattern tools of P6-03B
 * plug in behind fn_mapPatternOutline). The position resolution is the
 * verifier's own fn_missionItems (verify/geometry.ts), so a marker sits
 * exactly where GEO- / DYN- rules see it — an inherited gate/branch hold
 * pos, an rtl break, a ground item all share the one reading.
 *
 * The edit helpers turn map gestures into the store actions the impure
 * layer dispatches: fn_mapDragPatch (drag → the pos patch), the
 * fn_mapInsertIndex (polyline click → insertion step index) and
 * fn_mapNewStepId (a free 'wp<k>' id). Everything is pure — no Leaflet,
 * no DOM, no session; Jest exercises it directly.
 */
import {
    fn_centroid, fn_dist, fn_project, fn_roundDeg,
    type LatLng,
} from '../geo/geoCore';
import { fn_itemRuns, fn_missionItems } from '../verify/geometry';
import { fn_missionIsSensor } from '../validate';
import {
    fn_isPlaceRef, fn_placeGeometry, fn_placeRefName,
    type PlaceGeometry,
} from '../places/places';
import type { Finding } from '../verify/types';
import type {
    Mission, Operation, OpFence, PatternStep, Place, Step,
} from '../types';

/* ------------------------------------------------------------------ *
 *  Colours                                                            *
 * ------------------------------------------------------------------ */

/**
 * One colour per mission — a fixed high-contrast palette hashed by
 * 'role.mission' so the same mission keeps its colour across reloads
 * (and differs from the party palette the alloc view/preview use).
 */
export const MAP_MISSION_COLORS: readonly string[] = [
    '#00bcd4', '#ff9800', '#8bc34a', '#e53935', '#9c27b0',
    '#fdd835', '#03a9f4', '#66bb6a', '#ff5722', '#b0bec5',
];

export function fn_mapMissionColor(p_role: string, p_mission: string): string {
    const s = `${p_role}.${p_mission}`;
    let h = 0;
    for (let i = 0; i < s.length; ++i) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return MAP_MISSION_COLORS[h % MAP_MISSION_COLORS.length];
}

export const RE_MISSION_COLOR = /^#[0-9a-f]{6}$/;

/** MP-0399 — the mission's chosen colour, else its automatic one. */
export function fn_opMissionColor(p_op: Operation | null | undefined, p_role: string, p_mission: string): string {
    const c_color = (p_op?.missions?.[p_role]?.[p_mission] as { color?: unknown } | undefined)?.color;
    return (typeof c_color === 'string' && RE_MISSION_COLOR.test(c_color))
        ? c_color : fn_mapMissionColor(p_role, p_mission);
}

/** the RGB complement of '#rrggbb': each channel 255 minus its own, so yellow gives blue. */
export function fn_mapColorComplement(p_color: string): string {
    const c_rgb = parseInt(p_color.slice(1), 16);
    return `#${(0xffffff - c_rgb).toString(16).padStart(6, '0')}`;
}

/**
 * A lighter tint of '#rrggbb': each channel blended toward white by
 * p_factor. The home map draws a unit's mission line as the lighter
 * solid tint of its dashed flight path so plan and trail read as
 * related but distinct.
 */
export function fn_mapColorLighter(p_color: string, p_factor = 0.45): string {
    const c_rgb = parseInt(p_color.slice(1), 16);
    const c_blend = (p_shift: number) => {
        const c_ch = (c_rgb >> p_shift) & 0xff;
        return Math.round(c_ch + (255 - c_ch) * p_factor).toString(16).padStart(2, '0');
    };
    return `#${c_blend(16)}${c_blend(8)}${c_blend(0)}`;
}

/**
 * MP-0399 — a waypoint pin data-url in the RGB complement of its
 * mission's line colour, with the line colour kept as the centre dot
 * so pin and path read as one set. Shared by the op map editor and the
 * home map's mission renderer (the unit's flightPath colour stands in
 * as its mission colour there).
 */
export function fn_navIconUrl(p_lineColor: string): string {
    const c_svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        + `<path fill="${fn_mapColorComplement(p_lineColor)}" stroke="#000" stroke-opacity=".4"`
        + ' d="M16 1C9.4 1 4 6.4 4 13c0 8.6 12 18 12 18s12-9.4 12-18C28 6.4 22.6 1 16 1z"/>'
        + `<circle cx="16" cy="13" r="6" fill="#fff"/><circle cx="16" cy="13" r="3.5" fill="${p_lineColor}"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(c_svg)}`;
}

/**
 * The pseudo-role key of the store's detached-mission bucket — a mission
 * "attached to nothing". '_detached' fails RE_ID (`^[a-z][a-z0-9_]*$`) on
 * purpose: no declared role can ever collide with it, and it must never
 * appear inside a saved de.operation/2 document (the store keeps the
 * bucket in a separate slice — the merge below is display-only).
 */
export const CONST_DETACHED_ROLE = '_detached';

/**
 * Display-only view of the op with the detached drafts riding as a
 * `missions._detached` library, so projections (`fn_mapMissions`,
 * `fn_flowLayout`, `fn_opMissionColor`, …) render them like a role's
 * missions without any signature change. The result is NEVER stored,
 * validated or hashed — `fn_opHash`/`fn_opGraphJson` callers must use
 * the real op. Identity is preserved when there is nothing to merge so
 * useMemo deps stay stable.
 */
export function fn_opWithDetached(
    p_op: Operation | null | undefined,
    p_detached?: Record<string, Mission> | null,
): Operation | null {
    if (p_op === null || p_op === undefined) return null;
    if (p_detached === null || p_detached === undefined
        || Object.keys(p_detached).length === 0) return p_op;
    return {
        ...p_op,
        missions: {
            ...(p_op.missions ?? {}),
            [CONST_DETACHED_ROLE]: p_detached,
        },
    };
}

/* ------------------------------------------------------------------ *
 *  Named places — read-side geometry lookup (MP-0307 / D-0017)        *
 *                                                                     *
 *  The map draws the AUTHORED doc — '@name' refs stay on the steps.    *
 *  These helpers substitute bound place geometry for display only;    *
 *  nothing mutates the operation. Unbound/placeholder refs stay        *
 *  unresolved — the step they sit on just does not draw (validate/    *
 *  verify carry the unbound diagnostics).                             *
 * ------------------------------------------------------------------ */

/** name → bound geometry of every declared place (provisional decls skipped). */
export function fn_placeGeoms(p_op: Operation | null | undefined): Map<string, PlaceGeometry> {
    const out = new Map<string, PlaceGeometry>();
    for (const [name, decl] of Object.entries(p_op?.places ?? {})) {
        if (decl === null || typeof decl !== 'object') continue;
        const d = decl as Place;
        if (d.placeholder === true) continue;
        const g = fn_placeGeometry(d);
        if (g !== null) out.set(name, g);
    }
    return out;
}

/** which place kinds fill each geometry slot (the resolve pass's SLOT_ACCEPTS). */
type PlaceSlotKind = 'pos' | 'pos2' | 'poly' | 'line';

const PLACE_SLOT_ACCEPTS: Record<PlaceSlotKind, readonly string[]> = {
    pos: ['point'],
    pos2: ['point'],
    poly: ['polygon'],
    line: ['polyline', 'route'],
};

/**
 * '@name' → the slot's bound geometry: 'pos' keeps a 3-element pos
 * (alt preserved), 'pos2' trims to [lat,lng], 'poly'/'line' take the
 * points. A non-ref, unknown, unbound or wrong-kind value returns
 * itself unchanged — the caller's own handling still applies.
 */
export function fn_placeSlotValue(p_geoms: ReadonlyMap<string, PlaceGeometry>,
    p_v: unknown, p_slot: PlaceSlotKind): unknown {
    if (!fn_isPlaceRef(p_v)) return p_v;
    const g = p_geoms.get(fn_placeRefName(p_v));
    if (g === undefined || !PLACE_SLOT_ACCEPTS[p_slot].includes(g.type)) return p_v;
    switch (p_slot) {
        case 'pos':
            return (g as { pos: number[] }).pos;
        case 'pos2': {
            const pos = (g as { pos: number[] }).pos;
            return [pos[0], pos[1]];
        }
        default:
            return (g as { points: LatLng[] }).points;
    }
}

/**
 * The step the map draws: '@name' refs on pos and the pattern geometry
 * (area/path/center) substituted by bound place geometry. Returns the
 * authored step unchanged when nothing resolves — never mutates.
 */
export function fn_stepPlaceResolved(p_step: Step,
    p_geoms: ReadonlyMap<string, PlaceGeometry>): Step {
    if (p_step === null || typeof p_step !== 'object' || p_geoms.size === 0) return p_step;
    const s = p_step as unknown as Record<string, unknown>;
    const out = { ...s };
    if (s.pos !== undefined) out.pos = fn_placeSlotValue(p_geoms, s.pos, 'pos');
    if (s.pattern !== undefined) {
        if (s.area !== undefined) out.area = fn_placeSlotValue(p_geoms, s.area, 'poly');
        if (s.path !== undefined) out.path = fn_placeSlotValue(p_geoms, s.path, 'line');
        if (s.center !== undefined) out.center = fn_placeSlotValue(p_geoms, s.center, 'pos2');
    }
    return out as unknown as Step;
}

/** the '@name' on a step's geometry field (pos/area/path/center), else undefined. */
function fn_stepPlaceRef(p_step: Step | undefined): string | undefined {
    if (p_step === null || typeof p_step !== 'object') return undefined;
    const s = p_step as unknown as Record<string, unknown>;
    const v = [s.pos, s.area, s.path, s.center].find((x) => fn_isPlaceRef(x));
    return typeof v === 'string' ? v : undefined;
}

/** a fence's '@name' place → its drawn {shape, geometry} (null when unresolvable). */
function fn_fencePlaceGeometry(p_geoms: ReadonlyMap<string, PlaceGeometry>,
    p_ref: unknown): Record<string, unknown> | null {
    if (!fn_isPlaceRef(p_ref)) return null;
    const g = p_geoms.get(fn_placeRefName(p_ref));
    if (g === undefined) return null;
    switch (g.type) {
        case 'circle':
            return { shape: 'circle', center: g.center, radius_m: g.radius_m };
        case 'polygon':
            return { shape: 'polygon', points: g.points };
        case 'polyline':
        case 'route':
            return { shape: 'line', points: g.points };
        default:
            return null;
    }
}

/* ------------------------------------------------------------------ *
 *  Mission geometry                                                   *
 * ------------------------------------------------------------------ */

export type MapMarkKind = 'nav' | 'gate' | 'branch';

/** One positioned mission step the map draws (nav marker or hold icon). */
export interface MapMark {
    /** steps[] index — the store actions address steps by index. */
    index: number;
    id: string;
    kind: MapMarkKind;
    /** the nav kind for nav marks ('takeoff'|'wp'|loiter|land|rtl|guided). */
    navKind?: string;
    /** resolved draw position (a gate/branch without pos holds at the previous item). */
    pos: LatLng;
    /** the step itself carries pos — its marker is draggable. */
    ownPos: boolean;
    /** MP-0307 — the authored pos is a '@name' place ref (the mark tracks the place, drag refused). */
    place?: string;
    alt?: number;
    /** short marker label ('wp', 'takeoff', 'gate', 'branch'). */
    label: string;
    /** gate/branch hold text ('60s', '→ rtl'). */
    holdLabel?: string;
    /** the leg into this item is not drawn (takeoff-at-home/rtl break). */
    breakBefore: boolean;
    /** a land item (drawn with the ground style). */
    ground?: boolean;
    /** loiter/hold radius, metres, when the step declares one. */
    radius?: number;
}

/** P4B-03A — an authored pattern step's outline (drawn, not yet editable). */
export interface MapPatternMark {
    index: number;
    id: string;
    kind: 'pattern';
    pattern: string;
    outline:
        | { type: 'polygon'; points: LatLng[] }
        | { type: 'line'; points: LatLng[] }
        | { type: 'circle'; center: LatLng; radius: number };
    alt?: number;
    /** MP-0307 — the authored pattern geometry is a '@name' place ref. */
    place?: string;
}

export interface MapMissionDraw {
    role: string;
    mission: string;
    /** one colour per mission (fn_mapMissionColor). */
    color: string;
    /** 'template' when mission.gen exists, else sensor/flight (validate.ts rule). */
    kind: 'flight' | 'sensor' | 'template';
    /** the shared selection names this mission (drawn last, highlighted). */
    selected: boolean;
    /** the selection's role — this mission's marks are draggable. */
    editable: boolean;
    /** contiguous track runs (a breakBefore item starts a new run). */
    tracks: LatLng[][];
    marks: MapMark[];
    patterns: MapPatternMark[];
}

/** steps[i] index out of a GeoItem path ('…steps[3]'). */
function fn_stepIndexOfPath(p_path: string): number {
    const m = /\.steps\[(\d+)\]$/.exec(p_path);
    return m === null ? -1 : parseInt(m[1], 10);
}

/** the hold marker's label text ('60s · rtl', 'hold', 'if event → then'). */
function fn_holdLabel(p_step: Step): string {
    if (p_step === null || typeof p_step !== 'object') return '';
    const timeout = (p_step as { timeout?: unknown }).timeout;
    const onTimeout = (p_step as { on_timeout?: unknown }).on_timeout;
    const parts: string[] = [];
    if (typeof timeout === 'number') parts.push(`${timeout}s`);
    if (typeof onTimeout === 'string') parts.push(`→ ${onTimeout}`);
    return parts.join(' · ');
}

/** the authored pattern step's drawn outline (null when not drawable). */
function fn_patternOutline(p_step: Step, p_index: number): MapPatternMark | null {
    if (p_step === null || typeof p_step !== 'object' || !('pattern' in p_step)) return null;
    const s = p_step as PatternStep;
    const base = { index: p_index, id: s.id, kind: 'pattern' as const, pattern: s.pattern, alt: s.alt };
    switch (s.pattern) {
        case 'survey':
            return (Array.isArray(s.area) && s.area.length >= 3)
                ? { ...base, outline: { type: 'polygon', points: s.area.map((p) => [p[0], p[1]] as LatLng) } }
                : null;
        case 'corridor':
            return (Array.isArray(s.path) && s.path.length >= 2)
                ? { ...base, outline: { type: 'line', points: s.path.map((p) => [p[0], p[1]] as LatLng) } }
                : null;
        case 'orbit':
        case 'expanding_square':
            return (Array.isArray(s.center) && s.center.length >= 2)
                ? {
                    ...base,
                    outline: {
                        type: 'circle', center: [s.center[0], s.center[1]],
                        radius: (typeof s.r === 'number' && s.r > 0) ? s.r
                            : (typeof s.max_r === 'number' && s.max_r > 0) ? s.max_r : 0,
                    },
                }
                : null;
        default:
            return null;
    }
}

/**
 * Project one mission library onto map geometry. `fn_missionItems`
 * resolves the positions (inherited hold pos, breaks, ground items) —
 * the same reading the verifier's GEO rules take. Steps with no static
 * position (emit/set/do, land-at-current) yield no mark. An rtl step
 * carries no position of its own, but it still gets a read-only mark at
 * the role's home place (fn_homePlacePos), else at the mission's first
 * positioned nav item, so the step is visible and selectable.
 */
export function fn_mapMissionDraw(p_op: Operation, p_role: string, p_mid: string,
    p_selectedRole: string | undefined, p_selectedMission: string | undefined): MapMissionDraw {
    const c_m = p_op.missions?.[p_role]?.[p_mid];
    const c_mpath = `missions.${p_role}.${p_mid}`;
    // MP-0307 — the draw resolves '@name' refs against op.places; the
    // authored steps stay untouched (unlink still sees the ref)
    const c_geoms = fn_placeGeoms(p_op);
    const c_stepsAuth = (c_m !== null && typeof c_m === 'object')
        ? ((c_m as Mission).steps ?? []) : [];
    const c_mDraw = (c_m !== null && typeof c_m === 'object' && c_geoms.size > 0)
        ? { ...(c_m as Mission), steps: c_stepsAuth.map((s) => fn_stepPlaceResolved(s, c_geoms)) }
        : c_m;
    const c_items = (c_mDraw !== null && typeof c_mDraw === 'object')
        ? fn_missionItems(c_mDraw as Mission, c_mpath) : [];
    const c_marks: MapMark[] = [];
    for (const it of c_items) {
        const c_idx = fn_stepIndexOfPath(it.path);
        if (c_idx < 0) continue;
        const c_step = (c_mDraw as Mission).steps?.[c_idx];
        const c_auth = c_stepsAuth[c_idx];
        const c_nav = (c_step !== null && typeof c_step === 'object' && 'nav' in c_step)
            ? (c_step as { nav?: string }).nav : undefined;
        const c_authPos = (c_auth !== null && typeof c_auth === 'object')
            ? (c_auth as unknown as { pos?: unknown }).pos : undefined;
        const c_place = fn_isPlaceRef(c_authPos) ? c_authPos : undefined;
        const c_ownPos = c_step !== null && typeof c_step === 'object'
            && Array.isArray((c_step as { pos?: unknown }).pos)
            && ((c_step as { pos: unknown[] }).pos).length >= 2
            && c_place === undefined;
        c_marks.push({
            index: c_idx, id: it.step, kind: it.kind, navKind: c_nav,
            pos: it.pos, ownPos: c_ownPos === true, place: c_place,
            alt: it.alt, label: c_nav ?? it.kind,
            holdLabel: (it.kind === 'gate' || it.kind === 'branch') && c_step !== undefined
                ? fn_holdLabel(c_step) : undefined,
            breakBefore: it.breakBefore, ground: it.ground, radius: it.radius,
        });
    }
    /* DE-0078 — the runs come from the shared builder (breakBefore closes
     * a run, 1-vertex runs drop): a lone point paints no segment — the
     * step mark already shows it, and a 1-vertex polyline crashes
     * leaflet-pm's snap scan while the layer exists. The synthetic RTL
     * mark below is a badge, not a track vertex. */
    const c_tracks: LatLng[][] = fn_itemRuns(c_marks)
        .map((run) => run.map((m) => m.pos));

    // MP-0537 — RTL returns home, so geometry yields no positioned item
    // for it. Draw it at the role's home place (else the shared home);
    // only an operation with no home place falls back to the first
    // positioned nav item. Read-only: a sequence step, not a draggable
    // point. A mission that starts in the air (event missions) can have
    // its first waypoint far from home, so the home place comes first.
    const c_homePos = fn_homePlacePos(p_op, p_role)
        ?? c_items.find((it) => it.kind === 'nav')?.pos;
    const c_home = c_homePos === undefined ? undefined : { pos: c_homePos };
    if (c_home !== undefined) {
        for (let i = 0; i < c_stepsAuth.length; ++i) {
            const c_step = c_stepsAuth[i];
            if (c_step === null || typeof c_step !== 'object' || !('nav' in c_step)) continue;
            if ((c_step as { nav?: string }).nav !== 'rtl') continue;
            if (c_marks.some((m) => m.index === i)) continue;
            c_marks.push({
                index: i, id: (c_step as { id: string }).id, kind: 'nav', navKind: 'rtl',
                pos: c_home.pos, ownPos: false,
                label: 'rtl', breakBefore: true,
            });
        }
    }

    const c_patterns: MapPatternMark[] = [];
    if (Array.isArray((c_mDraw as Mission | undefined)?.steps)) {
        const c_steps = (c_mDraw as Mission).steps ?? [];
        for (let i = 0; i < c_steps.length; ++i) {
            const c_p = fn_patternOutline(c_steps[i], i);
            if (c_p !== null) {
                c_p.place = fn_stepPlaceRef(c_stepsAuth[i]);
                c_patterns.push(c_p);
            }
        }
    }

    const c_isTemplate = c_m !== null && typeof c_m === 'object'
        && (c_m as Mission).gen !== undefined;
    return {
        role: p_role, mission: p_mid,
        color: fn_opMissionColor(p_op, p_role, p_mid),
        kind: c_isTemplate ? 'template' : (fn_missionIsSensor(c_m as Mission) ? 'sensor' : 'flight'),
        selected: p_role === p_selectedRole && p_mid === p_selectedMission,
        editable: p_role === p_selectedRole,
        tracks: c_tracks, marks: c_marks, patterns: c_patterns,
    };
}

/**
 * Every role's missions, draw order: non-selected first so the selected
 * mission paints last (on top). Roles not in `selection` draw dimmed and
 * read-only — the selection makes them editable.
 */
export function fn_mapMissions(p_op: Operation | null,
    p_selection?: { role?: string; mission?: string }): MapMissionDraw[] {
    if (p_op === null || p_op === undefined) return [];
    const out: MapMissionDraw[] = [];
    for (const role of Object.keys(p_op.missions ?? {})) {
        for (const mid of Object.keys(p_op.missions?.[role] ?? {})) {
            out.push(fn_mapMissionDraw(p_op, role, mid,
                p_selection?.role, p_selection?.mission));
        }
    }
    const c_selMission = out.filter((m) => m.selected === true);
    const c_selRole = out.filter((m) => m.selected !== true && m.editable === true);
    const c_rest = out.filter((m) => m.editable !== true && m.selected !== true);
    return [...c_rest, ...c_selRole, ...c_selMission];
}

/* ------------------------------------------------------------------ *
 *  Edit gestures → store action inputs                                *
 * ------------------------------------------------------------------ */

/**
 * Drag a positioned step to p_ll → the 'updateStep' patch. pos keeps its
 * arity: a 3-element [lat,lng,alt] keeps its alt, a 2-element [lat,lng]
 * stays 2 elements. Coordinates round to fn_roundDeg (1e-7°, the
 * pipeline's deterministic convention).
 */
export function fn_mapDragPatch(p_step: Step | undefined, p_ll: LatLng): Record<string, unknown> {
    const c_cur = (p_step !== null && p_step !== undefined && typeof p_step === 'object')
        ? (p_step as { pos?: unknown }).pos : undefined;
    const c_pos: number[] = [fn_roundDeg(p_ll[0]), fn_roundDeg(p_ll[1])];
    if (Array.isArray(c_cur) && c_cur.length === 3
        && typeof (c_cur as number[])[2] === 'number') {
        c_pos.push((c_cur as number[])[2]);
    }
    return { pos: c_pos };
}

/** point→segment distance in metres (ENU at p_ref). */
function fn_segDistM(p_a: LatLng, p_b: LatLng, p_p: LatLng): number {
    const proj = fn_project(p_a);
    const a = proj.toEnu(p_a);
    const b = proj.toEnu(p_b);
    const p = proj.toEnu(p_p);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = (len2 === 0) ? 0
        : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    const cx = a[0] + t * dx;
    const cy = a[1] + t * dy;
    return Math.sqrt((p[0] - cx) * (p[0] - cx) + (p[1] - cy) * (p[1] - cy));
}

/**
 * A click on a mission track → the steps[] index an 'addStep' inserts at:
 * the step after the nearest leg's start item. When the click sits past
 * the last item or no leg is nearer than an endpoint, the click falls to
 * the closest item's index +1 (append lands at the end).
 */
export function fn_mapInsertIndex(p_draw: MapMissionDraw, p_ll: LatLng): number {
    const c_ordered = [...p_draw.marks].sort((a, b) => a.index - b.index);
    if (c_ordered.length === 0) return 0;
    let c_best = Infinity;
    let c_at = c_ordered[c_ordered.length - 1].index + 1;
    for (let i = 0; i < c_ordered.length - 1; ++i) {
        const a = c_ordered[i];
        const b = c_ordered[i + 1];
        if (b.breakBefore === true) continue;
        const d = fn_segDistM(a.pos, b.pos, p_ll);
        if (d < c_best) {
            c_best = d;
            c_at = b.index;
        }
    }
    // an endpoint nearer than any leg keeps the closest-item choice
    for (const m of c_ordered) {
        const d = fn_dist(m.pos, p_ll);
        if (d < c_best) {
            c_best = d;
            c_at = m.index + 1;
        }
    }
    return c_at;
}

/** a free step id inside the mission ('wp', 'wp1', 'wp2', …). */
export function fn_mapNewStepId(p_mission: Mission | undefined, p_prefix = 'wp'): string {
    const c_used = new Set<string>();
    for (const s of (p_mission?.steps ?? [])) {
        if (s !== null && typeof s === 'object' && typeof s.id === 'string') c_used.add(s.id);
    }
    let c_id = p_prefix;
    for (let i = 1; c_used.has(c_id); ++i) c_id = `${p_prefix}${i}`;
    return c_id;
}

/** the emit steps directly after a step: they fire when it is reached. */
export function fn_mapStepEmits(p_steps: Step[] | undefined, p_index: number): { index: number; event: string }[] {
    const out: { index: number; event: string }[] = [];
    if (!Array.isArray(p_steps)) return out;
    for (let i = p_index + 1; i < p_steps.length; ++i) {
        const c_emit = (p_steps[i] as { emit?: unknown } | null | undefined)?.emit;
        if (typeof c_emit !== 'string') break;
        out.push({ index: i, event: c_emit });
    }
    return out;
}

/**
 * The altitude a map-added waypoint takes: the mission's last declared
 * nav altitude (wp pos[2], loiter alt, takeoff alt — the newest wins),
 * else p_defaultAlt. nav:'wp' positions need [lat,lng,alt] — alt is not
 * optional (validate.ts).
 */
export function fn_mapInferAlt(p_mission: Mission | undefined, p_defaultAlt = 50): number {
    const c_steps = p_mission?.steps ?? [];
    for (let i = c_steps.length - 1; i >= 0; --i) {
        const s = c_steps[i] as { nav?: unknown; pos?: unknown; alt?: unknown } | undefined;
        if (s === null || typeof s !== 'object' || s.nav === undefined) continue;
        if (typeof s.alt === 'number') return s.alt;
        if (Array.isArray(s.pos) && s.pos.length === 3 && typeof s.pos[2] === 'number') {
            return s.pos[2];
        }
    }
    return p_defaultAlt;
}

/** the appended waypoint step a map click creates ([lat,lng,alt]). */
export function fn_mapNewWpStep(p_mission: Mission | undefined, p_ll: LatLng,
    p_defaultAlt?: number): Step {
    return {
        id: fn_mapNewStepId(p_mission, 'wp'),
        nav: 'wp',
        pos: [fn_roundDeg(p_ll[0]), fn_roundDeg(p_ll[1]), fn_mapInferAlt(p_mission, p_defaultAlt)],
    };
}

/* ------------------------------------------------------------------ *
 *  Area / fences / altitude layers                                    *
 * ------------------------------------------------------------------ */

/** the operation area ring (null when absent); a '@name' ref resolves
 *  to the bound place's polygon (MP-0307/D-0017). */
export function fn_mapArea(p_op: Operation | null): LatLng[] | null {
    const c_area = p_op?.area;
    const c_geom = (fn_isPlaceRef(c_area))
        ? fn_placeGeoms(p_op).get(fn_placeRefName(c_area)) : undefined;
    const c_pts = (c_geom !== undefined)
        ? ((c_geom.type === 'polygon') ? c_geom.points : undefined)
        : c_area;
    return (Array.isArray(c_pts) && c_pts.length >= 3)
        ? c_pts.map((p) => [p[0], p[1]] as LatLng) : null;
}

/** the default template anchor: the operation area's centroid. */
export function fn_mapAnchorDefault(p_op: Operation | null): LatLng | null {
    const c_area = fn_mapArea(p_op);
    return (c_area === null) ? null : fn_centroid(c_area);
}

/**
 * A flying role's proposed home: a bound 'home'-hinted point place named
 * `home_<role>` wins (per-drone staging — endurance legs start there),
 * then the shared `home` place, then any home-hinted point place in name
 * order. Null when none is bound — callers fall back to the preview
 * anchor / area centroid / map centre.
 */
export function fn_homePlacePos(p_op: Operation | null, p_role?: string): LatLng | null {
    const c_places = p_op?.places ?? {};
    const isHome = (name: string): LatLng | null => {
        const d = c_places[name];
        if (d === null || typeof d !== 'object' || d.hint !== 'home'
            || d.placeholder === true || !Array.isArray(d.pos)) return null;
        return [d.pos[0], d.pos[1]];
    };
    if (p_role !== undefined) {
        const own = isHome(`home_${p_role}`);
        if (own !== null) return own;
    }
    const shared = isHome('home');
    if (shared !== null) return shared;
    for (const name of Object.keys(c_places).sort()) {
        const pos = isHome(name);
        if (pos !== null) return pos;
    }
    return null;
}

/**
 * op.fences in document order (the editable layer list). A fence whose
 * geometry is a '@name' place ref draws the bound place's shape — the
 * `place` field stays on the projection so the editor keeps it
 * read-only and labels the link (MP-0307/D-0017).
 */
export function fn_mapFences(p_op: Operation | null): OpFence[] {
    const c_fences = (Array.isArray(p_op?.fences))
        ? (p_op!.fences as OpFence[]).filter((f) => f !== null && typeof f === 'object')
        : [];
    if (c_fences.length === 0) return c_fences;
    const c_geoms = fn_placeGeoms(p_op);
    return c_fences.map((f) => {
        if (f.place === undefined) return f;
        const geom = fn_fencePlaceGeometry(c_geoms, f.place);
        return (geom === null) ? f : { ...f, ...geom } as OpFence;
    });
}

export interface MapAltLayerRow {
    index: number;
    alt: number;
    /** the role that reserved this layer (role.layer), else undefined. */
    role?: string;
}

/**
 * The altitude-layer legend rows (P4B-07): op.alt_layers {base, step,
 * count} → layer i at base + i*step, marked with the reserving role.
 * Null when the op declares no alt_layers.
 */
export function fn_mapLayerLegend(p_op: Operation | null): {
    base: number; step: number; count: number; rows: MapAltLayerRow[];
} | null {
    const c_al = p_op?.alt_layers;
    if (c_al === null || c_al === undefined
        || typeof c_al.base !== 'number' || typeof c_al.step !== 'number'
        || typeof c_al.count !== 'number') return null;
    const c_reserved = new Map<number, string>();
    for (const [role, def] of Object.entries(p_op?.roles ?? {})) {
        if (def !== null && typeof def === 'object' && typeof def.layer === 'number') {
            c_reserved.set(def.layer, role);
        }
    }
    const rows: MapAltLayerRow[] = [];
    for (let i = 0; i < c_al.count; ++i) {
        rows.push({ index: i, alt: c_al.base + i * c_al.step, role: c_reserved.get(i) });
    }
    return { base: c_al.base, step: c_al.step, count: c_al.count, rows };
}

/* ------------------------------------------------------------------ *
 *  Static roles (SU-03/04)                                            *
 * ------------------------------------------------------------------ */

/** roles declared vehicle:'static' — no flight geometry, a site marker. */
export function fn_mapStaticRoles(p_op: Operation | null): string[] {
    const out: string[] = [];
    for (const [role, def] of Object.entries(p_op?.roles ?? {})) {
        if (def !== null && typeof def === 'object' && def.vehicle === 'static') out.push(role);
    }
    return out;
}

export interface MastFootprintCfg {
    /** mast baselocation. */
    pos: LatLng;
    /** camera height above ground, metres (> 0). */
    heightM: number;
    /** camera depression below the horizon, degrees (> 0 to hit ground). */
    pitchDeg: number;
    /** camera azimuth, degrees north-clockwise (mount yaw + base heading). */
    yawDeg: number;
    /** horizontal field of view, degrees. */
    hfovDeg: number;
    /** vertical field of view, degrees (0 → a single-ray footprint line). */
    vfovDeg?: number;
}

/**
 * SU-04 — the camera mast's projected ground footprint: the four image
 * corner rays (yaw ± hfov/2, pitch ± vfov/2) intersected with z = 0,
 * flat-earth. A ray at or above the horizon bounds nothing — the whole
 * footprint is dropped (the SU-04 horizon guard). Returns null when the
 * geometry cannot be projected.
 */
export function fn_mastFootprint(p_cfg: MastFootprintCfg): LatLng[] | null {
    if (!Array.isArray(p_cfg.pos) || p_cfg.pos.length < 2) return null;
    if (!(p_cfg.heightM > 0) || !(p_cfg.hfovDeg > 0) || p_cfg.hfovDeg >= 180) return null;
    const c_vfov = (typeof p_cfg.vfovDeg === 'number' && p_cfg.vfovDeg > 0) ? p_cfg.vfovDeg : 0;
    const c_pitches = [p_cfg.pitchDeg + c_vfov / 2, p_cfg.pitchDeg - c_vfov / 2];
    for (const p of c_pitches) {
        if (!(p > 0) || p >= 90) return null;   // horizon guard: no bound
    }
    const proj = fn_project(p_cfg.pos);
    const pts: LatLng[] = [];
    // far-left, far-right, near-right, near-left (a simple ring order)
    for (const [pitch, yawOff] of [
        [c_pitches[0], -p_cfg.hfovDeg / 2], [c_pitches[0], p_cfg.hfovDeg / 2],
        [c_pitches[1], p_cfg.hfovDeg / 2], [c_pitches[1], -p_cfg.hfovDeg / 2],
    ] as [number, number][]) {
        const c_range = p_cfg.heightM / Math.tan(pitch * Math.PI / 180);
        const c_brg = (p_cfg.yawDeg + yawOff) * Math.PI / 180;
        pts.push(proj.toLla([Math.sin(c_brg) * c_range, Math.cos(c_brg) * c_range]));
    }
    return pts;
}

/* ------------------------------------------------------------------ *
 *  Findings markers                                                   *
 * ------------------------------------------------------------------ */

export interface MapFindingMark {
    key: string;
    pos: LatLng;
    sev: string;
    rule: string;
    msg: string;
    /** the shared selection a marker click dispatches. */
    where?: { role?: string; mission?: string; step?: string };
}

/** [lat,lng] of a finding data point ('anchor'/'pos' arrays), else null. */
function fn_findingDataPos(p_f: Finding): LatLng | null {
    const d = p_f.data;
    if (d === null || typeof d !== 'object') return null;
    for (const key of ['anchor', 'pos']) {
        const v = d[key];
        if (Array.isArray(v) && v.length >= 2
            && typeof v[0] === 'number' && typeof v[1] === 'number') {
            return [v[0], v[1]];
        }
    }
    return null;
}

/** the drawn position of a step id inside a mission (verifier reading). */
function fn_stepDrawPos(p_op: Operation, p_role: string, p_mid: string,
    p_stepId: string): LatLng | null {
    const c_m = p_op.missions?.[p_role]?.[p_mid];
    if (c_m === null || typeof c_m !== 'object') return null;
    const c_items = fn_missionItems(c_m as Mission, `missions.${p_role}.${p_mid}`);
    const c_hit = c_items.find((it) => it.step === p_stepId);
    return (c_hit !== undefined) ? c_hit.pos : null;
}

/**
 * GEO- / DYN- findings that carry a position: the data anchor/pos wins,
 * else the where.step's drawn position. Markers click-select the finding's
 * where — the view never recomputes the check itself.
 */
export function fn_mapFindings(p_findings: Finding[] | undefined, p_op: Operation | null): MapFindingMark[] {
    const out: MapFindingMark[] = [];
    if (p_op === null || !Array.isArray(p_findings)) return out;
    for (let i = 0; i < p_findings.length; ++i) {
        const f = p_findings[i];
        if (f === null || typeof f !== 'object') continue;
        if (!(typeof f.rule === 'string'
            && (f.rule.startsWith('GEO-') || f.rule.startsWith('DYN-')))) continue;
        let pos = fn_findingDataPos(f);
        if (pos === null && f.where?.step !== undefined
            && f.where.role !== undefined && f.where.mission !== undefined) {
            pos = fn_stepDrawPos(p_op, f.where.role, f.where.mission, f.where.step);
        }
        if (pos === null) continue;
        out.push({
            key: `${f.rule}@${f.path}#${i}`, pos,
            sev: f.sev, rule: f.rule, msg: f.msg,
            where: f.where,
        });
    }
    return out;
}

/* ------------------------------------------------------------------ *
 *  Misc                                                               *
 * ------------------------------------------------------------------ */

/** the first free fence id ('fence', 'fence1', …) for a drawn shape. */
export function fn_mapNewFenceId(p_op: Operation): string {
    const c_used = new Set((p_op.fences ?? []).map((f) => f.id));
    if (!c_used.has('fence')) return 'fence';
    for (let i = 1; i < 1000; ++i) {
        const c_id = `fence${i}`;
        if (!c_used.has(c_id)) return c_id;
    }
    return `fence_${c_used.size}`;
}


