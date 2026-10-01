/**
 * P4A-07 / CLOCK.md T2-T4 — CEvFleetClock: the fleet clock estimator
 * (TypeScript twin of de_comm's ev_clock.cpp; fleetClock.test.ts runs the
 * same scenario vectors as the C++ test_ev_fleet.cpp).
 *
 * Pure bookkeeping - no sockets, no globals, no timers. The fleet clock is
 * the comm server's clock: the client keeps its monotonic clock
 * (performance.now) plus an offset to the server, fed by two kinds of
 * samples (CLOCK.md T2):
 *
 *   1. onConnectPush(ts, rx_mono) - the 9007 "connected" message's
 *      `ts: Date.now()`. Coarse: offset = ts - rx_mono, the one-way
 *      transit is unknown so err is EV_CLOCK_COARSE_ERR_MS.
 *   2. onPong(tx_mono, rx_mono, ts, bid) - a 9005 pong. The server
 *      echoed our ping and stamped `ts`. offset = ts - (tx + rtt/2),
 *      err = rtt/2. Pings carry a burst id `b` (0 = a lone watchdog
 *      ping); inside a burst only the best round trip so far is a
 *      candidate ("keeps the one with the smallest round trip").
 *
 * While freshly synced (tq 2) a sample whose round trip is far worse
 * than the best adopted one is a queueing spike, not a clock shift -
 * it is rejected and the clock just keeps running (50 ppm drift is 6 ms
 * per 2 min, negligible). In holdover (tq 1) every sample is welcome.
 *
 * nowFleet() = mono + offset; tq(): 2 = synced in the last 10 min,
 * 1 = older (holdover), 0 = never synced since boot. Callers gate on
 * tq (envelope/roster t = 0 when tq is 0).
 */

export const EV_CLOCK_FRESH_MS = 600000;      // tq 2 while the last sync is this fresh (CLOCK.md T3)
export const EV_CLOCK_SPIKE_FLOOR_MS = 100;   // a sample much worse than this is a spike, not a shift
export const EV_CLOCK_SPIKE_MULT = 4;
export const EV_CLOCK_COARSE_ERR_MS = 2000;   // the connect push's one-way delay is unknown - a coarse bound
export const EV_CLOCK_RTT_SANE_MS = 300000;   // a pong older than this is garbage, not a measurement
export const EV_CLOCK_DRIFT_NUM = 50;         // holdover drift: ~50 ppm crystal error (CLOCK.md T2.3)
export const EV_CLOCK_DRIFT_DEN = 1000000;

export class CEvFleetClock {
    private m_offset_ms = 0;        // fleet = mono + offset
    private m_err_ms = 0;           // last adopted sample's rtt/2
    private m_last_sync_ms = -1;    // mono of the last adopted sample
    private m_ref_rtt_ms = -1;      // best adopted rtt (spike gate)
    private m_synced = false;
    private m_burst_id = -1;        // the burst being collected: id + its best rtt so far
    private m_burst_best = -1;

    /** 9007 ts (server unix ms) received at rx_mono (steady ms) */
    onConnectPush(ts_ms: number, rx_mono_ms: number): void {
        // CLOCK.md T2.1: coarse sync - offset = ts - rx_mono, the one-way
        // transit is unknown so the error bound is EV_CLOCK_COARSE_ERR_MS.
        // The first ping burst refines it right away.
        this.m_offset_ms = ts_ms - rx_mono_ms;
        this.m_err_ms = EV_CLOCK_COARSE_ERR_MS;
        this.m_last_sync_ms = rx_mono_ms;
        this.m_synced = true;
        this.m_ref_rtt_ms = -1;     // no rtt yet - the next sample always
        this.m_burst_id = -1;       // passes the spike gate
        this.m_burst_best = -1;
    }

    /**
     * 9005 pong: tx/rx steady ms, server ts ms, bid = burst id
     * (0 = a lone ping - every sample is its own burst). Returns
     * true when the sample was adopted (best of its burst AND not
     * a spike).
     */
    onPong(tx_mono_ms: number, rx_mono_ms: number, ts_ms: number, bid = 0): boolean {
        const rtt = rx_mono_ms - tx_mono_ms;
        if (rtt < 0 || rtt > EV_CLOCK_RTT_SANE_MS) return false;

        if (bid !== 0 && bid === this.m_burst_id && this.m_burst_best >= 0 &&
            rtt >= this.m_burst_best)
            return false;           // not the burst's best so far
        this.m_burst_id = bid;      // bid 0 = a lone ping: its own burst
        this.m_burst_best = rtt;

        // spike gate: while the last sync is still fresh a sample far worse
        // than the best we ever saw is queueing delay - the old offset stays
        // (in holdover every sample is welcome: it beats drifting)
        if (this.m_synced && this.m_ref_rtt_ms >= 0 &&
            rx_mono_ms - this.m_last_sync_ms <= EV_CLOCK_FRESH_MS &&
            rtt > Math.max(this.m_ref_rtt_ms * EV_CLOCK_SPIKE_MULT,
                           this.m_err_ms * EV_CLOCK_SPIKE_MULT +
                               EV_CLOCK_SPIKE_FLOOR_MS))
            return false;

        this.m_offset_ms = ts_ms - (tx_mono_ms + Math.trunc(rtt / 2));
        this.m_err_ms = Math.trunc(rtt / 2);
        this.m_last_sync_ms = rx_mono_ms;
        this.m_synced = true;
        if (this.m_ref_rtt_ms < 0 || rtt < this.m_ref_rtt_ms) this.m_ref_rtt_ms = rtt;
        return true;
    }

    /** fleet ms = now_mono + offset (meaningful only when tq >= 1) */
    nowFleet(now_mono_ms: number): number {
        return now_mono_ms + this.m_offset_ms;
    }

    /** 0 never synced / 1 holdover / 2 synced in the last 10 min */
    tq(now_mono_ms: number): number {
        if (!this.m_synced) return 0;
        return (now_mono_ms - this.m_last_sync_ms <= EV_CLOCK_FRESH_MS) ? 2 : 1;
    }

    /**
     * ms uncertainty: the last sync's half-RTT plus 50 ppm drift in
     * holdover (CLOCK.md T3)
     */
    errMs(now_mono_ms: number): number {
        if (!this.m_synced) return 0;
        if (this.tq(now_mono_ms) === 2) return this.m_err_ms;
        return this.m_err_ms +
               Math.trunc((now_mono_ms - this.m_last_sync_ms) * EV_CLOCK_DRIFT_NUM /
                   EV_CLOCK_DRIFT_DEN);
    }

    synced(): boolean { return this.m_synced; }
    offset(): number { return this.m_offset_ms; }
    lastSyncMono(): number { return this.m_last_sync_ms; }

    /** boot semantics: forget everything (tq 0) */
    reset(): void {
        this.m_offset_ms = 0;
        this.m_err_ms = 0;
        this.m_last_sync_ms = -1;
        this.m_ref_rtt_ms = -1;
        this.m_synced = false;
        this.m_burst_id = -1;
        this.m_burst_best = -1;
    }
}
