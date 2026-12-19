# agents_ai_controls — EYE, CHIP, TRACK, class list, heat

Rules for the AI controls on the video tool bar and the unit-bar
thermometer. The user page with the scenario pictures is
`wiki/AI_Eye_Chip_Scenarios.md`.

## Files

| File | Owns |
|---|---|
| `src/components/gadgets/jsc_ctrl_tracker_ai_list.jsx` | EYE icon, class list menu, governor toggle, "unselect all" draft |
| `src/components/gadgets/jsc_ctrl_tracker_button.jsx` | TRACK icon, CHIP (AI driver) icon |
| `src/components/unit_controls/jsc_ctrl_unit_main_bar.jsx` | thermometer (`fn_thermalInfo`, `fn_thermalTooltip`, heat menu) |
| `src/js/js_perceive_thermal.js` | shared helpers: `fn_perceiveTargets`, `fn_perceiveEffectiveClasses`, `fn_perceiveDetectionState`, `fn_perceiveSend`, `fn_perceiveSendDetecting`, `fn_thermalToggle`, `fn_thermalPauseFrom`, `fn_readPerceiveThermal`, `fn_thermalLevelName` |
| `wiki/images/ai_scenarios/make_ai_scenarios.py` | the fake camera scenario SVGs; update it when a colour or an order changes |

## Rules

1. **An empty class list means "every class".** On the unit, an empty
   `classes` / `active_classes` is every class. `fn_perceiveEffectiveClasses`
   turns an empty `active_classes` into all classes for the ticks. Never
   send `{classes: []}` to stop detection — send `{detecting: false}`.
2. **"unselect all" is a local draft.** It sets `m_cleared_ns[ns]` and sends
   `{detecting:false}`. `fn_selectedClasses(target)` returns `[]` while the
   draft is set, `active_classes` is empty and `target.detecting !== true`.
   The first tick sends only that class and clears the draft
   (`fn_clearDraft(ns)`). "select all" and "reset to default" clear every
   draft. Removing the last tick sets the draft and sends `{detecting:false}`.
3. **The unit state is the truth.** Ticks, the EYE colour and the governor
   item come from the unit's live state (`m_Capabilities`), so they survive
   a page reload. The draft is the only local state.
4. **A stopped module is not a source.** `fn_hasAiSource(p_unit)` =
   `has_ai_recognition && has_ai_recognition_alive !== false`. Without it,
   the EYE and the CHIP are grey with no click handler (WC-0092).
5. **The CHIP needs the EYE.** With the EYE off (`fn_readEyeState`: known and
   not active), the CHIP is grey; a press sends `detecting:true` (wake-up
   path) and does not toggle `ai_priority`. Otherwise the press calls
   `API_EnableTracking_AIDriver(p_unit, !ai_priority)`, shows yellow while it
   waits, and the unit reply sets green or white. `de_tracker` saves
   `ai_priority` in `de_tracker.local`.
6. **Heat hold greys the EYE.** A perceive target with `thermal.paused`
   makes the EYE `text-muted` with the tooltip
   `thermal hold (<level name>)` (DE-0278). Do not show "enable tracking"
   for a hold.
7. **Thermometer only with a real reading.** Show it when the unit sends a
   POW battery temperature or a `de_perceive` heat level `>= 0`. Do not gate
   it on `fn_getIsDE()`: the Andruav phone is a DE unit too. Colour comes
   from the heat level: paused or `>= 4` red, `>= 2` yellow, `>= 0` green.
   "temperature: not sent by the unit" is normal on a DE phone (no POW).
8. **One list per perceive member.** `fn_perceiveTargets` gives one entry
   per `perceive` / `perceive_<cam>` namespace (MP-0269). Each send goes to
   its own member through `fn_perceiveSend` (cam pinned in the payload).
9. **The tool bar order** is TRACK, CHIP, EYE, list arrow, above the video.
   Keep the scenario pictures in step when it changes.

## Messages sent

| Action | Event | Payload |
|---|---|---|
| EYE on/off, unselect all, last tick off | `perceive.configure` | `{detecting: bool}` |
| class tick, select all | `perceive.configure` | `{classes: [...]}` (the unit sets detecting = list not empty) |
| reset to default | `perceive.restore` | `{}` — config default, saved state removed |
| governor toggle | `perceive.configure` | `{thermal_enabled: bool}` |
| pause AI at | `perceive.configure` | `{thermal_pause_from: 4 \| 5 \| 7}` (7 = Never) |
| CHIP | tracker AI driver | `API_EnableTracking_AIDriver(p_unit, bool)` |

## Unit behaviour to keep in mind

- `de_perceive` saves `perceive_detecting` and `perceive_classes` in
  `de_perceive.local`; the saved state wins over `auto_enable_detection` /
  `auto_enable_classes` at start. On the Andruav phone a FIRST START change
  removes it (andruav 15.1.21).
- Governor steps: level 0–1 stride x1, 2 x2, 3 x3, 4+ x4; pause from
  `pause_from` (4 critical default, 5, 6, or 7 never).

## Tests

    CI=true npx react-scripts test --watchAll=false src/components/gadgets src/components/unit_controls
