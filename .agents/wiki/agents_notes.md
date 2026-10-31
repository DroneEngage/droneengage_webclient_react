# droneengage_webclient_react — notes & rules

- `js_mavlink_v2.js` is a small ESM adapter over `src/js/mavlink_generated/mavlink.js`
  (real generated code from pymavlink `JavaScript_NextGen`, all.xml, wire 2.0).
  The adapter re-exports `mavlink20`/`MAVLink20Processor` and installs compat
  getters (`id`/`name`/`header`/`msgbuf`/`payload`/`format`/`data`/`reason` →
  `_`-prefixed internals) so the rest of the app keeps the pre-PR431 API.
  Regenerate with `src/js/mavlink_generated/regen.sh` — it re-creates the
  `node_modules` symlinks to `local_modules/` and re-applies the patch that
  fixes the broken async jspack loader and hides `require("events")`/`util`
  from webpack. Never edit `mavlink.js` by hand.
- The old `v_ADSB_Exchange`/`v_adsbObject` jQuery implementation and the
  `AdsbExchangeProvider` (VirtualRadar endpoint) have been removed; OpenSky
  is the active aircraft provider.
- The webclient structural-refactor task specs (TASK-01 … TASK-15,
  `README.md`, `FINDINGS.md`, `MapPlan.md`) have moved to the workspace-level
  `../Tasks/webclient/` folder — see `../Tasks/` for all cross-module task
  specs and plans. The `README.md` there has the dependency order and the
  rules that apply to every task (behaviour-preserving, `fn_`/`m_`/`p_`
  naming, never edit `js_mavlink_v2.js`, don't touch the build, don't
  rename rendering-contract fields, safety-critical events stay
  immediate, leave the tree green, commit per step). `MapPlan.md` holds
  a 3D-map gap analysis vs. QGC/DJI/Auterion/UgCS.
