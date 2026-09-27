# op_reference — phase exit criterion

The Phase-0 reference scenario from `OPERATION_V2.md` §9 (cam_scout SAR
slice), pinned end-to-end. The hand-computed expected manifest:

| seq | item | manifest row |
|-----|------|--------------|
| 1   | TAKEOFF (alt 40, rel) | nav.takeoff `t` |
| 2   | WAYPOINT w1 | nav.wp `w1` + action `visual_tracker.start` (at_seq 2, reached) |
| 3   | DO_CHANGE_SPEED 8 | set.speed `s` — DO lands *after* the next nav item |
| 4   | WAYPOINT w2 | nav.wp `w2` |
| 5   | WAYPOINT w3 | nav.wp `w3` + action `visual_tracker.stop` (at_seq 5, reached) |
| —   | (no fc item) | emit `search.done` (at_seq 5, reached) |
| 6   | LOITER_TIME 120s @w3 | branch.hold `b` — then_seq 10 / else_seq 7 |
| 7   | LOITER_TIME 300s | end.hold (`wide_search` standby target) |
| 8   | RTL | end.contingency |
| 9   | LOITER_UNLIM | end.guard |
| 10  | WAYPOINT (guided goto) | nav.guided `g` — `orbit_track` segment start |
| 11  | GUIDED_ENABLE | nav.guided_flag `g` |
| 12  | LOITER_UNLIM | nav.loiter `l` |
| 13  | LOITER_TIME 300s | end.hold |
| 14  | RTL | end.contingency |
| 15  | LOITER_UNLIM | end.guard |

`on_timeout:"else"` on the branch emits no contingency item — timeout is
fall-through to `else_seq`. Segments: `wide_search` 1–9, `orbit_track`
10–15. Handlers pass through verbatim.
