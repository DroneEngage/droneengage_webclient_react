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
  `END-*`, `TIM-*`, `DYN-*`). Renaming needs an alias — acks are stored
  as `<rule>@<path>#<msg fingerprint>`.
- Report through `emit` only; the engine stamps your rule id.
- Never throw on purpose — a crash becomes a `VER-001` error finding.
- A rule that cannot run without a context key declares it in `needs`
  rather than emitting a false pass.
- Estimates print their assumptions (V6) — see `ESTIMATES.md` when the
  endurance rules land (P5-05).
