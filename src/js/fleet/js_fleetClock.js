/**
 * P4A-07 / CLOCK.md — js_fleetClock: the GCS's fleet clock.
 *
 * Impure singleton over the pure CEvFleetClock core: feeds the estimator
 * from the comm-server connection (9007 connect push + 9005 ping/pong,
 * driven by js_andruav_ws.js) with performance.now() as the monotonic
 * clock. fn_nowFleet() is the read API for t_start alignment, countdowns
 * and replay.
 */

import { CEvFleetClock } from '../core/fleet/fleetClock';

class CFleetClockClient {

    constructor() {
        this.m_clock = new CEvFleetClock();
    }

    /** local monotonic ms (page-origin steady clock) */
    fn_nowMono() {
        return performance.now();
    }

    /** 9007 "connected" carried the server clock ts (unix ms) */
    fn_onConnectPush(p_ts_ms) {
        this.m_clock.onConnectPush(p_ts_ms, this.fn_nowMono());
    }

    /** 9005 pong: the server echoed our tm/b and stamped ts (unix ms) */
    fn_onPong(p_tm_ms, p_ts_ms, p_burst_id) {
        return this.m_clock.onPong(p_tm_ms, this.fn_nowMono(), p_ts_ms, p_burst_id || 0);
    }

    /** {ms, tq, err_ms} - ms is the server-clock estimate; tq 0 = never synced */
    fn_nowFleet() {
        const now = this.fn_nowMono();
        return {
            ms: this.m_clock.nowFleet(now),
            tq: this.m_clock.tq(now),
            err_ms: this.m_clock.errMs(now),
        };
    }

    /** drop the sync (socket closed) - back to tq 0 */
    fn_reset() {
        this.m_clock.reset();
    }
}

export const js_fleetClock = new CFleetClockClient();
