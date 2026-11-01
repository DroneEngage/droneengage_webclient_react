# AGENTS.md — droneengage_webclient_react

Browser-based GCS for DroneEngage/Andruav. React 19 + Bootstrap 5 +
Leaflet, built with `react-scripts` (CRA) + a custom
`webpack.config.js` override.

## Quickstart

    npm start           # dev server (HTTPS, openssl-legacy-provider)
    npm run build       # production build
    npm run lint        # eslint src
    npm run typecheck   # tsc --noEmit (src/js/core/**/* only)

## Index — `.agents/wiki/`

Read only the file(s) the task needs — each file covers one topic.

| File | What it covers |
|---|---|
| [`agents_build.md`](.agents/wiki/agents_build.md) | build/lint/typecheck semantics, tsconfig quirks, TASK-06 event-payload layout |
| [`agents_adsb.md`](.agents/wiki/agents_adsb.md) | ADSB provider abstraction (OpenSky/AISStream), config & override priority |
| [`agents_map3d.md`](.agents/wiki/agents_map3d.md) | Mapbox GL 3D map: vendor isolation, markers, popups via portals |
| [`agents_missionplanner.md`](.agents/wiki/agents_missionplanner.md) | operation workspace: store/map-editor lifecycle, Library params & ghosts, the two fence pipelines (`op.fences` vs classic shapes) |
| [`agents_notes.md`](.agents/wiki/agents_notes.md) | `js_mavlink_v2.js` regen rules, removed providers, task-spec pointers |

See `../AGENTS.md` for the workspace architecture and config conventions.
