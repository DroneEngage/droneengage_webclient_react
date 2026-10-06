# scripts/ — GLB model generators + CI verifier gate

## verify-all.js / verify-op.js — the CI verifier gate (TASK-P5-09, VG-05)

`node scripts/verify-all.js [dir ...]` is the pure-Node verifier gate
(pure-gates.yml runs it with no args). It transpiles `src/**/*.ts` on the
fly — no build step needed. Sections:

- **§1–§2 fixture pairs** — every `test/__fixtures__/verify/<RULE>.{bad,good}.{op,pkg}.json`
  pair must produce / not-produce its rule's finding, and every
  registered rule must own a pair.
- **§3 extra roots** — every `*.op.json` / `*.deop` under the argument
  roots (plus the default `scenarios/`, skipped with a `skip … (absent)`
  line when missing) runs the **deploy pipeline**: op verify → DYN run
  at the full 20 anchors → `fn_mergeDynamic` → compile per role →
  package re-check → `fn_deployVerdict` with all warnings acked
  (CI policy: only errors block). `*.pkg.json` files are checked at
  **package** level via `fn_verifyPackage`.
- **§4 builtin corpus** — every `library/*.template.json` with
  `kind:"operation"` is instantiated with its param defaults and must
  pass the same pipeline.
- **§5 gate negatives** — every error-severity `DYN-*.bad` fixture,
  `SAF-020.bad`, `__fixtures__/gate/missing_approval.op.json`, a
  tampered wire hash (SAF-004), an 8-anchor run (VER-002) and a
  simulated DYN crash (VER-001) must each make the verdict fail —
  a pass means the deploy gate let a known defect through.

Exit code and the `N file(s) checked, M violation(s)` summary are
unchanged. `verify-op.js <file>` verifies a single op/ctx pair the same
way for ad-hoc checks.

Known issue (B8): ops using module actions outside the Phase-1 stub
registry (`gpio.*`, `precision_landing.*`, …) fail validation with
VER-000 — e.g. `../droneengage_simulation_land/scenarios/gpio`. That is
a false block, not a gate bypass; it waits on the registry-aware
validation work.

## GLB model generators

Standalone Node.js scripts that procedurally build the simple 3D vehicle
models used by the 3D map (`js_map3d.js`) and emit them as binary glTF
(`.glb`) files into `public/models/`.

Each script:
- Uses **only Node.js built-ins** (`fs`, `path`) — no npm dependencies,
  no need to `npm install` first.
- Accepts an **optional output-path CLI argument** (resolved relative to
  CWD). Without it, the script writes to its default location
  `<repo>/public/models/<name>.glb`. Geometry params are constants at
  the top of each file; edit there and re-run to change the model.
- Is **not** marked executable (`-rw-rw-r--`), so invoke it through
  `node` rather than `./script.js`.

## Files

| Script                          | Output                          | Purpose                                              |
| ------------------------------- | ------------------------------- | ---------------------------------------------------- |
| `generate_arrow_glb.js`         | `public/models/arrow.glb`       | Yellow-orange cone arrowhead (heading indicator).    |
| `generate_plane_glb.js`         | `public/models/plane.glb`       | Yellow fixed-wing plane (fuselage + wings + fin).    |
| `generate_quad_glb.js`          | `public/models/quad.glb`        | Quadcopter X-frame, 4 materials (body + rear rotors + white front rotors + chassis). |
| `generate_groundstation_glb.js` | `public/models/groundstation.glb` | Blue ground-station box + antenna rod + cap.       |
| `generate_homebase_glb.js`      | `public/models/homebase.glb`      | Rounded helipad disc + rim + white "H" mark (home).|

All models use the Y-up glTF convention with **-Z = forward (North)**,
matching the MAVLink yaw convention (0 = North, 90 = East, clockwise)
used by `js_map3d.js`.

## How to call them

### One script

```bash
# Default output location (public/models/<name>.glb):
node scripts/generate_plane_glb.js
# Generated /home/.../droneengage_webclient_react/public/models/plane.glb (1234 bytes, 96 vertices, 144 indices)
# Bounds: X[-2, 2]  Y[-0.075, 1.075]  Z[-1.5, 1.5]

# Custom output path (resolved relative to CWD):
node scripts/generate_plane_glb.js ./build/models/my_plane.glb
node scripts/generate_plane_glb.js /tmp/test.glb
```

### All of them at once

Use the bundled runner:

```bash
# Default: regenerate all four into public/models/
node scripts/generate_all.js

# Custom output directory (created if missing; writes <dir>/<name>.glb):
node scripts/generate_all.js ./build/models
```

### From npm

Add to `package.json` if you want them wired into the build:

```json
"scripts": {
  "models": "node scripts/generate_all.js",
  "models:plane": "node scripts/generate_plane_glb.js"
}
```

Then: `npm run models` (regenerates all four `.glb` files into
`public/models/`). To target a custom dir via npm, use
`npm run models -- ./build/models` (npm forwards trailing args after
`--` to the script).

## When to re-run

- After editing the geometry constants at the top of a generator
  (`RADIUS`, `WING_SPAN`, `ARM_OUTER`, `BASE_HEIGHT`, …).
- After deleting or branching the repo (the `.glb` files are build
  artifacts; regenerate them whenever `public/models/` is missing or
  stale).

The generated `.glb` files are checked into `public/models/`, so a
fresh checkout does not strictly need to run these scripts — they
exist to **regenerate** the models when the procedural geometry
changes.
