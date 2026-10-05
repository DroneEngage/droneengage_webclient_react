/**
 * TASK-P6-08 — js_replayStore: the Replay tab's playback engine.
 *
 * Thin runtime shell over the pure replay core: it owns the picked run,
 * the replay cursor (fleet ms), play/pause/speed, and the cached merged
 * model (rebuilt only when js_replayCollect's snapshot moves). The view
 * projects the model through fn_replayRun(model, t) — this store never
 * touches a frame itself.
 *
 * The cursor ticks on a 250 ms timer while playing (t += speed * 250),
 * clamped to the model's extent and parked at the end. Slider scrubs
 * while playing are legal — the tick resumes from the scrubbed t.
 */
import { js_replayCollect } from './js_replayCollect.js';

const C_TICK_MS = 250;
const C_SPEEDS = [1, 2, 5, 10, 30, 60];

class CReplayStore {

    constructor() {
        this.m_run = '';                 // picked run id
        this.m_cursor = null;            // fleet ms; null = extent end
        this.m_playing = false;
        this.m_speed = 5;
        this.m_timer = null;
        /** merged model cache — {run, v, model}; v is collect's snapshot */
        this.m_cache = { run: '', v: -1, model: null };
        this.m_listeners = new Set();
        this.m_snapshot = { v: 0 };

        js_replayCollect.fn_subscribe(() => this.fn_onCollectTick());
    }

    fn_bump() {
        this.m_snapshot = { v: this.m_snapshot.v + 1 };
        for (const fn of this.m_listeners) fn();
    }

    /** collect moved (a journal page landed) — drop the cached merge. */
    fn_onCollectTick() {
        this.m_cache = { run: this.m_run, v: -1, model: null };
        this.fn_bump();
    }

    /* ------------------------------------------- run / model */

    fn_run() { return this.m_run; }

    /** pick a run; the cursor parks at the end of the (new) extent. */
    fn_setRun(p_run) {
        const c_run = (typeof p_run === 'string') ? p_run : '';
        if (c_run === this.m_run) return;
        this.m_run = c_run;
        this.m_cursor = null;
        this.m_cache = { run: c_run, v: -1, model: null };
        this.fn_pause();
        this.fn_bump();
    }

    /**
     * The merged model for the picked run — rebuilt when collect's
     * snapshot version moved since the cache fill. Null while no unit
     * journal is held.
     */
    fn_model() {
        const c_v = js_replayCollect.fn_getSnapshot().v;
        if (this.m_cache.run !== this.m_run || this.m_cache.v !== c_v) {
            this.m_cache = {
                run: this.m_run, v: c_v,
                model: (this.m_run !== '')
                    ? js_replayCollect.fn_model(this.m_run) : null,
            };
        }
        return this.m_cache.model;
    }

    /* ------------------------------------------- cursor / play */

    /** the effective cursor: the extent end until the operator seeks. */
    fn_t() {
        if (this.m_cursor !== null) return this.m_cursor;
        const c_model = this.fn_model();
        return (c_model !== null && c_model.extent !== null)
            ? c_model.extent.t1 : 0;
    }

    fn_extent() {
        const c_model = this.fn_model();
        return c_model !== null ? c_model.extent : null;
    }

    fn_seek(p_t) {
        const c_extent = this.fn_extent();
        if (c_extent === null) return;
        this.m_cursor = Math.min(c_extent.t1, Math.max(c_extent.t0, p_t));
        this.fn_bump();
    }

    fn_playing() { return this.m_playing; }
    fn_speed() { return this.m_speed; }
    fn_speeds() { return C_SPEEDS; }

    fn_setSpeed(p_speed) {
        const c_s = (typeof p_speed === 'number' && p_speed > 0)
            ? p_speed : this.m_speed;
        if (c_s === this.m_speed) return;
        this.m_speed = c_s;
        this.fn_bump();
    }

    fn_toggle() {
        if (this.m_playing === true) this.fn_pause();
        else this.fn_play();
    }

    fn_play() {
        if (this.m_playing === true || this.fn_extent() === null) return;
        const c_extent = this.fn_extent();
        // at the end: restart from the beginning
        if (this.fn_t() >= c_extent.t1) this.m_cursor = c_extent.t0;
        this.m_playing = true;
        this.m_timer = setInterval(() => this.fn_tick(), C_TICK_MS);
        this.fn_bump();
    }

    fn_pause() {
        if (this.m_playing !== true) return;
        this.m_playing = false;
        if (this.m_timer !== null) { clearInterval(this.m_timer); this.m_timer = null; }
        this.fn_bump();
    }

    fn_tick() {
        const c_extent = this.fn_extent();
        if (c_extent === null) { this.fn_pause(); return; }
        let c_t = this.fn_t() + this.m_speed * C_TICK_MS;
        if (c_t >= c_extent.t1) {
            c_t = c_extent.t1;
            this.m_cursor = c_t;
            this.fn_pause();
            return;                            // fn_pause already bumped
        }
        this.m_cursor = c_t;
        this.fn_bump();
    }

    /* --------------------------------- useSyncExternalStore contract */

    fn_subscribe(p_listener) {
        this.m_listeners.add(p_listener);
        return () => this.m_listeners.delete(p_listener);
    }

    fn_getSnapshot() { return this.m_snapshot; }
}

export const js_replayStore = new CReplayStore();
