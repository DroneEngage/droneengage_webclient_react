# verify/ — the static verifier framework (TASK-P5-01)

The verifier analyses a validated `de.operation/2` (and the compiled
`de.package/2.x`) like a program — cross-mission, cross-role, physical
and timing rules — and blocks deploy on errors. Phase-5 decisions V1–V6
apply: this directory is **pure TypeScript** — no DOM, no network, no
clock (time arrives as `ctx.now`), the input is never mutated, and the
same input always yields the same findings in the same order.

## API

```ts
import {
    fn_verifyOperation, fn_verifyPackage,
    fn_registerRule, fn_registeredRules, fn_ackKey,
} from './verify/index';

fn_verifyOperation(op: Operation, ctx?: VerifyCtx): Finding[]  // VER-000 gate inside
fn_verifyPackage(pkg: Package, ctx?: VerifyCtx): Finding[]
fn_registerRule(r: Rule): void        // called at module scope of each rule file
fn_registeredRules(): readonly Rule[]
fn_ackKey(f: Finding): string         // `${rule}@${path}#<8 hex of sha256(msg)>` — the stored ack key
```

`Finding = { rule, sev: 'error'|'warning'|'info', msg, path, where?,
related?, data?, assumptions? }` — sorted `(sev, rule, path, msg)`.
Severities (V3): **error** blocks deploy, **warning** needs a
per-finding acknowledgement (`ack: [...]` on 1085, `meta.ack` on the
P4A-09 archive), **info** is display only.

`VerifyCtx = { binding?, registries?, fleet?, fences?, dem?,
airframes?, now?, seed? }` — every key optional (V4). A rule that
lacks a `needs` key emits one info (`"not checked — <readable
reason>"`, `data: { skipped: true, missing }`) instead of guessing; the
UI collapses skipped rules into one summary row.

## How to add a rule

1. Create `verify/<name>.ts`:

```ts
import { fn_registerRule } from './registry';
import type { Operation } from '../types';

fn_registerRule({
    id: 'LIV-001',                     // stable id — acks are stored by id
    title: 'what it checks',
    level: 'op',                       // 'op' -> validated Operation
                                       // 'package' -> compiled Package
    needs: ['binding'],                // optional VerifyCtx keys required
    run(input, ctx, emit) {
        const op = input as Operation;
        // …inspect…
        emit({ sev: 'warning', path: 'missions.scout.m1', msg: '…',
               where: { role: 'scout', mission: 'm1' } });
    },
});
```

2. Register it in `verify/index.ts` — add ONE line inside the marked
   block (parallel tasks append there, one line each):

```ts
// --- rule modules (add one import per file) ---
import './ver010';
import './saf010';
import './<name>';
// --- end rule modules ---
```

3. Add the fixture pair (global rule 2 — enforced by
   `test/verify.fixtures.test.ts`, which fails on a registered rule
   without one):

   - `test/__fixtures__/verify/<RULE>.bad.op.json` — an op that produces
     >= 1 finding of `<RULE>`
   - `test/__fixtures__/verify/<RULE>.good.op.json` — an op that
     produces none
   - package-level rules use `.bad.pkg.json` / `.good.pkg.json`
   - optional `test/__fixtures__/verify/<RULE>.ctx.json` — the
     `VerifyCtx` sidecar (JSON-able keys only: `binding`, `fleet`,
     `fences`, `now`, `seed`; `registries` carries serialized 1089
     `UnitCapabilities` — the CAP rules normalize either form)
   - a per-kind sidecar `<RULE>.<bad|good>.ctx.json` wins over the shared
     one for that kind (P5-06 uses it to point the `ctx.dynamic.mock`
     seams — 'overlap' / 'nondet' — at the bad fixture only)

## Rules of the house

- Rule ids are stable (`LIV-*`, `SAF-*`, `CAP-*`, `SEN-*`, `GEO-*`,
  `END-*`, `TIM-*`, `DYN-*`, `PLC-*`, `ASM-*`). Renaming needs an alias —
  acks are stored as `<rule>@<path>#<msg fingerprint>`.
- Report through `emit` only; the engine stamps your rule id.
- Never throw on purpose — a crash becomes a `VER-001` error finding.
- A rule that cannot run without a context key declares it in `needs`
  rather than emitting a false pass.
- Estimates print their assumptions (V6) — see `ESTIMATES.md` when the
  endurance rules land (P5-05).

## Rule semantics amendments (B6)

Where the implementation deliberately sharpens or relaxes the P5 spec
texts (decisions recorded in
`Tasks/mission_planner/Redesigned/B6-verifier-gate/REDESIGN-NOTE.md`):

- **P5-02 — `else` exits** (`eventGraph.ts`): a branch `else` target
  counts as a reachable activation only when the branch's
  `on_timeout === 'else'`; other `on_timeout` policies keep the else arm
  out of the liveness graph (the supervisor also takes else only on
  `on_timeout: "else"`).
- **P5-02 — LIV-006 fleet count** (`eventGraph.ts`): barrier checks
  count the **bound** units, falling back to the role's `min` count
  when unbound — not the role max. The finding names which count it
  used.
- **P5-04 — pattern expansion** (`geometry.ts`): GEO-001/002/003/006
  expand `pattern` steps through `fn_expandPatternStep` and check the
  lanes the vehicle actually flies; the spec's "patterns NOT expanded"
  note is superseded (map callers that need the raw form keep
  `expandPatterns: false`).
- **P5-04 — GEO-003 assumed home** (`geometry.ts`, OD-3): with no bound
  unit home, `home_elev` is the *lowest* terrain under the role's items
  and findings are capped at **warning**; with homes, the lowest bound
  home is used.
- **P5-05 — TIM-001 first emit** (`timing.ts`, OD-4): a sticky term is
  released by the producer's *first* nominal emit, not the latest;
  `all_of` is checked per term and `any_of` warns only when every term
  is known and even the earliest is late.
- **P5-05 — endurance legs** (`endurance.ts`): only the most expensive
  alternative of one branch counts as nominal (the rest go to the
  worst case), and the mission's own `end: rtl/land` leg is priced into
  the nominal plan; both print as assumptions.
- **P5-06 — generated legs** (`dynamic.ts`): DYN-003 checks fence
  crossings on legs between consecutive generated points, not only on
  the points and the transit leg.
- **P5-06 — deploy grade** (`gate.ts`, OD-7): the deploy verdict
  requires a completed dynamic run at `DEPLOY_ANCHORS = 20` whose
  signature covers the exact operation + binding; the editor's
  8-anchor run still shows live findings but never satisfies the gate.
- **PF-03 — resource names** (`capability.ts`): CAP-001's module-event
  leg skips names the op itself emits, names outside the unit's
  namespaces that are not stub-known, and `<ns>.<key>.<verb>` names an
  advert cannot express; the new **CAP-006** warns (never errors) when
  such a `<key>` is not in the bound unit's resource set — the advert's
  `resources` map (PF-02), else the gpio fallback (`state` keys +
  per-pin `actions` minus `write`/`read`).
- **PF-02 — pattern events** (`capRegistry.ts`, `capability.ts`):
  adverts may carry `resources` ({key: class}) and `event_patterns`
  (`*.<verb>` entries with `kind` fact|command, `res` class whitelist,
  `payload`). `registry.event()` resolves a `<ns>.<key>.<verb>` name
  through a matching fact pattern (exact `events` entries still win);
  `registry.command()` does the same for command patterns;
  `registry.resources(ns)` exposes the map. CAP-001's module-event leg
  treats a pattern-resolved name as advertised — a 3+-token name with
  no matching fact or command pattern is still the unknown-verb error;
  CAP-006 additionally warns when the key's class is outside the verb
  pattern's `res`; the new **CAP-007** warns when a waited-on name is a
  command (only the plan's own emit can release the wait).
- **Ack key** (`verify.ts` `fn_ackKey`, OD-5):
  `${rule}@${path}#<8 hex sha256(msg)>` — an ack survives only while
  the identical warning exists; old-format keys in archives are kept
  but never re-read for gating.
- **Missing approval** (OD-1, rejected): the vehicle still runs a
  package `action` row with no `approval` under the `auto` policy —
  SAF-020 here is the only guard and must not be weakened.
