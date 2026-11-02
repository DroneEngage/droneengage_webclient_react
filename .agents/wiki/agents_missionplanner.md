# droneengage_webclient_react — mission planner (operation workspace)

The planning page (`src/pages/planning.js`) puts the Leaflet map
(`#mapid`) in `row_1` and the **operation workspace**
(`ClssOpWorkspace`, `src/components/planning/workspace/jsc_op_workspace.jsx`)
in `row_2`, split by a draggable `#row_split`. **The map is always
visible beside the workspace** — workspace tabs never own the map, they
only own what is painted on it and which panel shows under it.

## Workspace shell

- `C_TABS`: library · flow · map · story · requirements · deploy · run ·
  replay. All panes stay mounted (`display:none` when hidden) so view
  state survives tab switches. Alt+1..8 switches; Ctrl+Z/Shift+Z/S are
  store-level.
- One typed store (`src/js/core/mission/workspace/opStore.ts`) holds the
  document; React reads it through `useOpStore()`. **Every edit is one
  named `OpAction`** (`addStep`, `setArea`, `setFence`, `commit`, …) so
  undo/redo and the audit trail cover map gestures exactly like panel
  edits. A refused dispatch leaves the op untouched and the refusal
  text lands in `js_opMapEditor.fn_diag()` (the Map panel shows it
  verbatim).
- `js_operation` (`src/js/plan/js_operation.js`) is the adapter the
  classic components still use: `m_operation` is a store-backed
  getter/setter, `fn_dispatchEdit` is the edit path, and it re-emits
  `EE_operationUpdated` only when the document identity changes
  (selection/checks changes are filtered out in `fn_onStoreChanged`).

## The map editor — `src/js/plan/js_op_map_editor.js`

One impure singleton owns every Leaflet artefact of the Map tab. It
projects the op document through the **pure**
`src/js/core/mission/workspace/mapProjection.ts` (`fn_mapMissions`,
`fn_mapArea`, `fn_mapFences`, `fn_mapStaticRoles`, `fn_mapFindings`,
`fn_homePlacePos`, …) and diffs the result onto `js_leafletmap.m_Map`:
mission polylines + draggable step markers, hold pins, the editable op
area, fences, static-role pins, SU-04 footprints, finding markers, the
anchor preview, and ghost layers.

- **Lifecycle**: `ClssOpMapPanel` calls `fn_setActive(true)` only while
  the Map tab is shown. Deactivation sweeps all editor layers via
  `fn_clearAll()`; activation repaints
  and redraws the kept template-preview doc.
- **Draw scaffolding**: shapes drawn for the workspace carry
  `options.deOpMapEdit` (`'area' | 'fence' | 'param'`). `pm:create`
  routes them through `EE_opMapShapeCreated` to `fn_onShapeCreated`,
  which **hides the drawn layer** and re-paints the authoritative
  geometry from the store (or hands the ring to a waiting param
  callback). The toolbar's waypoint marker (no flag) reaches `fn_onToolbarDraw`
  through `EE_onShapeCreated`, which also hides the layer and commits to the store.
- **Context menus**: `fn_openMenu(latlng, actions)` renders an action
  list through `mapPopupService` → `jsc_op_map_menu.jsx`. Right-click on
  map/track/step/fence all funnel into per-kind action builders.
  `fn_openFenceMenu(fenceId)` opens the fence menu anchored at the
  fence's resolved geometry (panel list callers).

## Library tab — `jsc_library_view.jsx`

Mission templates insert into a role; operation templates create a new
document (`newFromTemplate` — replacing the op is the feature, a
confirm dialog fires only when dirty).

- **Params**: `geo`/`poly` params can be filled by map pick/draw
  (`js_opMapEditor.fn_armParamPick('geo'|'poly', cb)`), by the op-area
  seed buttons, or typed. `fn_seedParams` seeds them from the op area /
  map centre on selection. `fn_fitPolyParams` adds/drops the ring's
  closing point depending on whether the body uses the param as a
  `path` (perimeter) or `area` (survey).
- **Param ghosts**: every `geo`/`poly` param's working value is
  mirrored on the map as a dashed-cyan ghost
  (`fn_syncParamGhost(name, value, type)` → `m_paramGhosts`). These are
  Library-session layers, NOT op projection — they deliberately survive
  `fn_clearAll` (Map-tab switches) and are dropped by
  `fn_clearTemplatePreview` (select/insert) and `fn_previewTemplateDoc`
  (the doc ghost supersedes them). A sig check (`JSON.stringify` of the
  value) makes every render's re-sync cheap.
- **Preview**: "Preview on map" instantiates the template
  (`skipVerify`) and ghosts the result via `fn_previewTemplateDoc`
  (`m_tplPv` layers + `m_tplPvDoc` kept for tab round-trips). It does
  **not** switch tabs — the map is beside the panel on every tab.

## Fences — one pipeline

Every fence is an `op.fences` entry made by one `setFence`, drawn with the Map
panel's Fence tools or the right-click menu (`deOpMapEdit:'fence'` →
`fn_commitDrawnFence`). The map toolbar has no fence, eraser or drag button
(MP-0381), since those acted on layers without changing the operation. The drawn
layer is scaffolding and is hidden; the projection is the only layer. Fences are
listed in the **Map panel's fence strip** (`jsc_op_map_panel.jsx`,
`data-role="map-fence-list"`) and deleted from the fence menu.

`OpFence` (`types.ts:743`): `{id, shape|place, keep, hard, points|center+radius_m, max_dist_m?, roles?}`.

- `keep:'inside'` = stay-in/flyable zone; `keep:'outside'` =
  restricted/keep-out.
- `hard` = breach triggers the `geofence` handler; off = report only.
- `roles` — **absent = every flying role**; present = only those roles'
  packages carry it. Static roles never get fences (no fence manager);
  the validator requires a non-empty array of declared roles.
- `place:'@name'` binds geometry to a named place (`fn_mapFences`
  resolves it for display; the stored fence keeps the ref and edits are
  read-only on the map).

**End-to-end** (verified): validate (`validate.ts:2442`) → compile
per-role into `pkg.fences` v1-wire form before hashing
(`compile.ts:884`) → verifier role-filters (`verify/dynamic.ts:545`) →
PREPARE counts per role (`js_opDeploy.js:349`) → de_comm parses
`pkg.fences` verbatim (`sv_package_model.cpp:728`) and installs through
`sv_fences.hpp`, reporting `m_fence_count` back to the GCS. There is
**no per-mission fence attach** — scoping is per-role only.

## Map panel — `jsc_op_map_panel.jsx`

The Map tab's control surface (React function component, `useOpStore` +
`EE_opMapEditorChanged` tick): draw tools (Operation area · Fence
polygon/circle/line · Pattern), the **fence strip** (keep/hard toggles
dispatch `setFence` directly; the id button opens `fn_openFenceMenu`
for rename/roles/delete — patches use the **raw** `op.fences` entry so
a place-linked fence keeps its `@ref`), pattern picker + gate,
`ClssPatternPanel`, the refused-edit diag line, the altitude-layer
legend, and the anchor-preview metrics.

## Conventions to keep

- New fence/param UI should reuse the store-action path
  (`js_opMapEditor.fn_dispatchOp`) — never mutate `op` directly; the
  refusal must surface in `m_diag`.
- Ghost/preview layers: `pmIgnore: true, interactive: false`,
  dashed-cyan `#00e5ff`, tracked in their own map — never inside
  `m_tracks/m_fences/...` (those are diffed against the projection).
- i18n keys go through `fn_t(key, default)` / `fn_T` — English default
  inline, no locale file needed.
- Tests live in `test/` subfolders; the editor test mocks
  `js_leafletmap` (`m_Map: null`), so new methods must null-guard the
  map.

## The classic panel is gone (MP-0367)

`ClssOpWorkspace` hosts the map editor panels. Map toolbar waypoints reach the store
through `js_opMapEditor.fn_onToolbarDraw`, Read FC is on the Map panel
(`ClssMapReadFc`), role management and the action inspector are in Flow
(`fn_renderLaneHeader`, `ClssFlowActions`). Surveys use the Map panel's pattern
picker.
