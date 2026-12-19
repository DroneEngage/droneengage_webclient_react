# AGENTS.md — droneengage_webclient_react

Browser-based GCS for DroneEngage/Andruav. React 19 + Bootstrap 5 +
Leaflet, built with `react-scripts` (CRA) + a custom
`webpack.config.js` override.

## Quickstart

    npm start           # dev server (HTTPS, openssl-legacy-provider)
    npm run build       # production build
    npm run lint        # eslint src
    npm run typecheck   # tsc --noEmit (src/js/core/**/* only)

## Conventions

- **Components are classes.** Every React component in `src/**/*.jsx`
  extends `React.Component` — no function components, no hooks in
  components. Canonical patterns:
  - field re-render: `subscribeUnitField` in `componentDidMount` +
    unsubscribe in `componentWillUnmount` (`m_flag_mounted`, `m_unsubs`,
    `m_update` counter) — see `src/components/modules/gpio/jsc_ctrl_gpio.jsx`
  - event subscription: render `<EventBridge>` in JSX —
    see `src/components/de_pilot/jsc_ctrl_depilot_control.jsx`
  - i18n: `withTranslation` HOC, `t`/`i18n` via props
  - exceptions: `src/js/hooks/UnitFieldValue.jsx` and
    `src/js/hooks/EventBridge.jsx` are hook utility components — leave
    them as functions
  - module-level helper functions (`fn_*`) stay outside the class

## Index — `.agents/wiki/`

Read only the file(s) the task needs — each file covers one topic.

| File | What it covers |
|---|---|
| [`agents_build.md`](.agents/wiki/agents_build.md) | build/lint/typecheck semantics, tsconfig quirks, TASK-06 event-payload layout |
| [`agents_adsb.md`](.agents/wiki/agents_adsb.md) | ADSB provider abstraction (OpenSky/AISStream), config & override priority |
| [`agents_map3d.md`](.agents/wiki/agents_map3d.md) | Mapbox GL 3D map: vendor isolation, markers, popups via portals |
| [`agents_missionplanner.md`](.agents/wiki/agents_missionplanner.md) | operation workspace: store/map-editor lifecycle, Library params & ghosts, the two fence pipelines (`op.fences` vs classic shapes) |
| [`agents_ai_controls.md`](.agents/wiki/agents_ai_controls.md) | AI controls: EYE, CHIP, TRACK, class list ("empty = every class", unselect-all draft), heat thermometer and governor; user page with fake-camera scenarios in `wiki/AI_Eye_Chip_Scenarios.md` |
| [`agents_notes.md`](.agents/wiki/agents_notes.md) | `js_mavlink_v2.js` regen rules, removed providers, task-spec pointers |

See `../AGENTS.md` for the workspace architecture and config conventions.

## Deploy rule (cloud.ardupilot.org shadow)

When deploying to the shadow webclient (`/home/ap_cloud/de_server_shadow/webclient`),
first bump `build_number` in `package.json` to `YYYYMMDD-NN` (today's date, increment
the suffix for same-day rebuilds), then run `npm run build` locally, then rsync the
FULL repo from local HEAD — `src/`, `build/`, `package.json`, `public/`, `server.js`,
`webpack.config.js` — to the shadow path. Never sync only `build/` and leave `src/`
at an old commit. A stale `src/` cannot reproduce the served `build/` and any later
on-server build produces an ancient site. Verify remote `src/` git HEAD equals local
HEAD after deploy. See the `de-cloud-deploy` skill for the full procedure.
