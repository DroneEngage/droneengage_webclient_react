`ClssRunTimeline` is the Run tab's live Gantt timeline — one row per unit in the run, showing mission spans, gate-hold and pause spans, event/fault/approval marks, a journal tick lane, and a sensor-mission sub-row.

It renders pure projections built by `runView.ts` (`fn_timelineRows` / `fn_timelineExtent`) over the `CRunStore` per-unit history. The component itself only handles the window (zoom / pan / follow-now / replay cursor), virtualised rows, and the hover journal tooltip.

![Run timeline legend](images/run_timeline_legend.svg)

---

### Anatomy of one row

```
┌────────────┬──────────────────────────────────────────────────────────┐
│ ⊙ name     │  ▓▓ mission bar ▓▓  ● ● ○ marks        ▒▒ gate/pause ▒▒    │  nav lane (C_ROW_H = 30)
│   role     │  ▄ ▄ ▄ journal ticks (#e599f7)                             │  bottom 3px of nav lane
│            │  ─ ─ ─ sensor mission bars (dashed) ─ ─ ─                  │  sensor lane (C_SUBROW_H = 14, optional)
└────────────┴──────────────────────────────────────────────────────────┘
   C_LABEL_W = 140
```

- **Name column** (140px): engine-state badge + unit name on line 1, role on line 2.
- **Nav lane**: mission/gate/pause bars (spans) + round marks (instants).
- **Journal lane**: 5×3px magenta ticks along the bottom edge of the nav lane.
- **Sensor sub-row**: extra lane shown only when the unit carries sensor missions.

---

### Status colours

#### Engine badge (next to the unit name)

| Colour | State | Icon |
|---|---|---|
| green `bg-success` | `RUNNING` | `bi-play-circle` |
| red `bg-danger` | `FAULT` | `bi-exclamation-triangle` |
| grey `bg-secondary` | `READY` · `PAUSED` · `COMPLETED` · `STOPPED` · `NO_PACKAGE` · none | flag / pause / check / stop / dash |

Icon map: `C_ENGINE_ICON` in `jsc_run_cards.jsx`. Unknown states fall back to `bi-question-circle` + grey.

#### Row background (peer link state)

| Background | `peer_state` | Meaning |
|---|---|---|
| (none) | `alive` | roster heartbeat fresh |
| yellow `bg-warning` | `stale` | heartbeat overdue, or unit only ever sent 1087 status (no roster) |
| red tint `bg-danger-subtle` | `lost` | no roster heartbeat |

Computed by `fn_runPeerState` in `runView.ts` from `roster.received_at_ms` + `roster_rate_hz`.

#### Nav-lane bars (spans)

| Kind | Colour | Style | Meaning |
|---|---|---|---|
| `mission` | per-mission palette colour | opacity **0.85** while open (running now), **0.65** once closed | active nav mission |
| `gate` | `#f0ad4e` amber | opacity 0.45 + grey border | engine holding at a gate, waiting on an event (label = awaited event / step) |
| `pause` | `#8a6dbb` purple | opacity 0.45 + grey border | engine paused (label = pause reason) |

- Mission colour = `fn_mapMissionColor(role, mission)` — a hash of `role.mission` into `MAP_MISSION_COLORS` (10 fixed colours, `mapProjection.ts`). **Same mission → same colour everywhere**, including the map editor. It identifies *which* mission, not a status.
- A span with `t1 === null` is still open — it renders out to the right edge ("now" in live mode, the replay cursor in replay).
- Bars are clipped to the visible window; a span opened before the window renders flush against the left edge.

Mission palette (order in `MAP_MISSION_COLORS`):

`#00bcd4` `#ff9800` `#8bc34a` `#e91e63` `#9c27b0` `#ffee58` `#03a9f4` `#66bb6a` `#ff7043` `#b0bec5`

#### Sensor sub-row

Same mission palette, opacity **0.5**, **dashed white border**, 8px tall. One span per live sensor-mission slot, rebuilt from the slot snapshot each `sensor` history entry carried. Lane only exists when the unit has sensor missions.

#### Marks (instant dots, `MARK_STYLE`)

| Kind | Colour | Size | Meaning |
|---|---|---|---|
| `fault` | `#ff5252` red | r4 | engine fault |
| `sep` | `#ff1744` bright red | r4 | separation/proximity alert |
| `approval` | `#ffa94d` orange | r4 | pending approval request |
| `event` | `#4dabf7` blue | r3 | 1090 event emitted — **only mark with an event-log row** |
| `pause` | `#8a6dbb` purple | r3 | pause/resume edge |
| `state` | `#adb5bd` grey | r3 | engine state — only `FAULT`/`STOPPED`/`COMPLETED` transitions become marks |
| `step` | `#868e96` grey | r2.5 | mission step change |

`gate` / `mission` / `sensor` entries in `MARK_STYLE` are defensive — those history kinds render as bars, not dots.

#### Journal lane

Tiny `#e599f7` ticks (5×3px) along the row's bottom edge — one per parsed **1088 journal line** (CLOCK lines skipped). Rendered only after that unit's journal has been paged in by `js_runJournal` (hovering a row triggers `fn_request`). Tick density = journal activity.

#### Chrome / indicators

| Element | Meaning |
|---|---|
| `local clock` badge (grey, top-right) | fleet clock `tq === 0` — axis shows local receive ms, never presented as fleet time |
| `follow now` button highlighted `btn-info` | right edge pinned to fleet now |
| vertical `--bs-info` line | replay cursor (replay mode only; a sub-pixel drag is a click-to-seek) |
| axis labels | **elapsed time since the run's first timestamp**, not wall clock |

---

### Where the data comes from

Three separate feeds — important when something "doesn't match" the event log:

| Source | Lands in | Renders as |
|---|---|---|
| **1087 status diffs** (state/mission/step/wait/pause/sensors/approvals/sep) | `unit.history` | mission/gate/pause **bars**, sensor lane, step/state/pause/approval/sep/fault **marks** |
| **1090 event envelopes** (`env.n`, incl. `sys.*`) + GCS operator actions | `run.events` *and* `unit.history` | `event` **dots** on the sender's row + rows in the **event log** panel |
| **1088 journal pages** | `js_runJournal` cache | `#e599f7` tick lane + hover tooltip lines |

So a mission switch (a 1087 diff) draws a new-coloured bar but produces **no** event-log row; only 1090 emissions do.

---

### Reading a real capture

![Live timeline, follow-now](images/run_timeline_follow.png)

- All units `RUNNING` (green play badges), all bars reaching the right edge = missions still open while **follow now** pins the window to fleet now.
- `s1`, `s2`, `s3` share the same pink bar → same `searcher` mission (same palette hash).
- `scout1` orange = its own mission; `sdr1` yellow = the SDR mission.
- The **dashed line across s2** is its sensor sub-row — a live sensor mission separate from its nav bar.
- Blue dots = 1090 events; grey dots = step/state marks; magenta ticks = downloaded journal lines.

![Mission switch on scout1](images/run_timeline_mission_switch.png)

- `scout1`'s bar changes orange → **blue** mid-run: its 1087 reported a new `mission_id`, closing the first span and opening a second. The blue is just the *next mission's* palette colour (`#03a9f4`) — **not** an event or a status change.
- Correspondingly the event log shows no scout1 rows: mission switches are history diffs, not 1090 emissions. `scout1` doesn't even appear in the unit filter — options list only units present in `run.events`.

![Event log unit filter](images/run_eventlog_unit_filter.png)

---

### Interactions

- **Zoom**: `+`/`−` buttons or mouse wheel (zooms around the cursor position); min span 10s.
- **Double-click** on a lane: zoom in one step (same factor as `+`), centered on the clicked time; the name column is ignored.
- **Pan**: `◀`/`▶` buttons (±25% of span) or drag.
- **Follow now**: `m_view = null` — right edge tracks fleet now (live mode only).
- **Click-to-seek**: a sub-pixel drag in replay mode seeks the replay cursor.
- **Hover**: requests the unit's 1088 journal pages and shows the lines nearest the hovered time in a tooltip (`journal loading…` / `no journal lines` states included).
- Rows are virtualised — only those inside the 420px viewport render.

---

### See Also

- `src/components/planning/workspace/jsc_run_timeline.jsx` — the component (MARK_STYLE, window controls, row renderer)
- `src/js/core/mission/run/runView.ts` — `fn_timelineRow` / `fn_timelineRows` / `fn_timelineExtent` (bars, marks, peer state)
- `src/js/core/mission/run/runStore.ts` — `RunHistoryKind`, `RunEventMark`, `fn_noteEvent` / `fn_noteOp` (the two event feeds)
- `src/js/core/mission/workspace/mapProjection.ts` — `MAP_MISSION_COLORS` / `fn_mapMissionColor`
- `src/js/fleet/js_runJournal.js` — `fn_marks` / `fn_near` (journal lane + hover tooltip)
- `src/components/planning/workspace/jsc_run_eventlog.jsx` — the event log panel (`run.events` view)
- `src/components/planning/workspace/jsc_run_cards.jsx` — `C_ENGINE_ICON` / `C_ENGINE_BADGE` (shared badge styling)
