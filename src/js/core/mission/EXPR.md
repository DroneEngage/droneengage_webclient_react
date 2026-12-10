# EXPR.md — DE-EXPR/1: the DE expression language

DE-EXPR/1 is a **tiny, safe, deterministic** expression language for
`${…}` values in `de.operation/2` documents (Phase 4B). It has no loops,
no user functions, no side effects and bounded size/depth, so it can be
evaluated identically on the GCS (TypeScript) and on the vehicle
(C++, the Supervisor). Both implementations are pinned by one shared
conformance vector file
(`test/__fixtures__/expr_vectors.json`, synced to de_comm
`src/test/fixtures/` by `src/test/sync_fixtures.sh`).

Reference implementations:

- **TS** — `src/js/core/mission/expr/expr.ts` (+ `exprGeo.ts`, `exprWorld.ts`), this repo.
- **C++** — `droneengage_communication` `src/de_mission_supervisor/expr/de_expr.{hpp,cpp}`.

## 1. Surface form

A string field whose whole text is `${<expr>}` (regex `/^\$\{.*\}$/s`)
is an expression field. `fn_isExpr(value)` performs this check.
`fn_parseExpr` takes the **inner text only** — the caller strips the
`${`/`}` wrapper.

## 2. Lexical rules

- Whitespace (` `, `\t`, `\r`, `\n`) may appear between any two tokens;
  it is never significant.
- **Numbers**: `[0-9]+ ('.' [0-9]+)?` — IEEE-754 doubles written in
  decimal. No hex, no exponent, no leading `.`, no trailing `.`.
  A literal that overflows to ±Infinity is a `syntax` error.
- **Strings**: single-quoted, e.g. `'search'`. There are **no escape
  sequences** — a `'` terminates the string; every other byte is literal.
- **Identifiers**: `[a-z_][a-z0-9_]*`. `true`, `false`, `null` are
  keywords, never identifiers.
- **Punctuation**: `( ) [ ] , .` and the operators
  `|| && == != < <= > >= + - * / % !` (longest match wins).

## 3. Grammar

```
expr     := or
or       := and ('||' and)*
and      := cmp ('&&' cmp)*
cmp      := add (('=='|'!='|'<'|'<='|'>'|'>=') add)?
add      := mul (('+'|'-') mul)*
mul      := unary (('*'|'/'|'%') unary)*
unary    := ('!'|'-') unary | postfix
postfix  := primary ('.' ident | '[' int ']')*
primary  := number | string | 'true' | 'false' | 'null' | ident | call | '(' expr ')' | array
call     := ident '(' [expr (',' expr)*] ')'
array    := '[' [expr (',' expr)*] ']'
```

Precedence, tightest first: postfix `.`/`[]` → unary `!`/`-` →
`*`/`/`/`%` → `+`/`-` → comparisons (non-associative: `a < b < c` is a
`syntax` error) → `&&` → `||`. `+`, `-`, `*`, `/`, `%`, `&&`, `||` are
left-associative; unary and `.`/`[]` chains nest right/left as written.
`[` `]` directly after a primary is **integer indexing only**
(`p[0]`); `[` `]` in primary position is an **array literal**.

## 4. Limits (enforced at parse time)

| limit | value | error code |
|---|---|---|
| source length | ≤ 512 UTF-8 **bytes** | `length` |
| AST depth | ≤ 32 (each node = 1 + deepest child; `(` `)` nesting counts too) | `depth` |
| AST nodes | ≤ 256 (every node, leaves included) | `nodes` |
| call arguments | ≤ 16 per call | `args` |

Evaluation is bounded by the same AST (recursion ≤ 32; deep-equality
recursion ≤ 64 → `limit`), so one evaluation always completes in well
under 1 ms.

## 5. Types

`number`, `string`, `bool`, `null`, `array` (of any), `object`
(read-only — objects only ever come from context roots, never from
literals or operators). A `geo` is just a `[lat, lng]` or
`[lat, lng, alt]` array; a `polygon` is an array of `geo` — they are
ordinary arrays at this level (the geo built-ins interpret them).

Rules:

- **No implicit conversions.** `1 + '1'` is a `type` error.
- `+ - * / %`, unary `-`: numbers only. `/` or `%` by zero → `div_zero`.
- `!`, `&&`, `||`: bools only. `&&`/`||` **short-circuit**:
  `a && b` = `false` when `a` is `false` (b never evaluated);
  `a || b` = `true` when `a` is `true`. A short-circuited branch never
  produces an error; an evaluated one must be a `bool` (`type`).
- `==` / `!=`: allowed when both sides have the **same type**, or when
  either side is `null` (`x == null` is always legal). Same-type
  equality is **deep** for arrays/objects (key sets and element values
  must match exactly). Different non-null types → `type` error
  (`1 == '1'` errors; `1 == null` → `false`; `null == null` → `true`).
- `< <= > >=`: both numbers (numeric order) or both strings
  (**code-point order**, i.e. UTF-8 byte order — same in both
  languages). Any other operand types → `type` error.
- `a.b`: object → member `b` (absent → `null`); `null` → `null`
  (missing-path propagation); anything else → `type` error.
- `a[i]` (i ≥ 0 integer literal): array → element `i`
  (out of range → `null`); `null` → `null`; anything else → `type`
  error.
- A bare `ident` resolves the context root of that name; an absent
  root → `null`. **Missing paths always produce `null`, never an
  error** — but `null` is not a number/string/bool, so `null + 1` is a
  `type` error.
- A non-finite arithmetic result (overflow to ±Infinity/NaN) → `overflow`.

## 6. Error model

Errors **never throw out of the evaluator**. Both `fn_parseExpr` and
`fn_evalExpr` return `{ok:false, error, path}`:

- `error` — one of the closed code set:
  `length`, `syntax`, `depth`, `nodes`, `args`,
  `type`, `div_zero`, `overflow`, `domain`, `arity`,
  `unknown_function`, `not_implemented`, `limit`, `internal`.
- `path` — `"src:<n>"`, the 0-based source offset of the offending
  token/node.

Success shapes: parse → `{ok:true, ast}`; eval → `{ok:true, value}`.
`internal` is reserved for unexpected implementation faults and never
appears in conformance vectors.

## 7. Built-in functions (closed list)

Unknown function name → `unknown_function`. Wrong argument count →
`arity`. Wrong argument type → `type`. Arguments are evaluated left to
right; the first argument error wins.

| function | args | rule |
|---|---|---|
| `min(a,…)` `max(a,…)` | 1–16 | all numbers → smallest/largest |
| `abs(x)` | 1 | number → \|x\| |
| `clamp(x, lo, hi)` | 3 | numbers; `lo > hi` → `domain` → `min(max(x,lo),hi)` |
| `round(x)` `round(x, d)` | 1–2 | numbers; `d` integer in `[-15,15]` else `domain`; **round-half-even** (see §8) |
| `floor(x)` `ceil(x)` | 1 | numbers |
| `sqrt(x)` | 1 | number; `x < 0` → `domain` |
| `len(a)` | 1 | array → element count; string → **code-point** count; else `type` |
| `in(x, a)` | 2 | `a` must be an array else `type`; `true` iff some element deep-equals `x` under the §5 rules — **mixed-type elements are simply unequal**, never an error |

**Geo (P4B-03):** `dist(a,b)` m · `bearing(a,b)` deg ·
`offset(p, bearing_deg, dist_m)` · `square_around(p, side_m)` → polygon ·
`circle_poly(p, r_m, n)` · `area_m2(poly)` · `centroid(poly)` ·
`contains(poly, p)` · `footprint_spacing(alt_m, hfov_deg, overlap)`.
Every geo call (arity checked as above) evaluates its arguments, then
calls the geo core — the builtins live in exactly one file per language
(`exprGeo.ts`, `de_expr_geo.cpp`) and delegate to the core's
`GEO_FUNCTIONS`/`geo::` surface. A geo argument is a `[lat,lng]` or
`[lat,lng,alt]` array of finite numbers; a polygon is an array of geo —
anything else is `type`; `footprint_spacing` overlap outside `[0, 0.9]`
is `domain`. Geo functions round their outputs to 1e-7 degrees and
0.01 m.

**World model (MP-0520):** two context-aware built-ins query facts that
are already inside `ctx`; they never access anything outside it. The
expressions stay small and need no new context root:

| function | args | rule |
|---|---|---|
| `nearest_target_dist(point, class)` | 2 | `point` is geo and `class` is a string, else `type`. Reads `ctx.self.world.targets`, whose rows use the compact `ctx.target` shape (`cls`, `pos`, `st`, …). Returns the shortest `dist(point, target.pos)` in metres for rows of that class. Rows with no usable `pos` are ignored. Rows with `st: "dismissed"` are ignored; `candidate`, `confirmed` and `served` rows take part (`served` is still a physical target). Returns `null` when the table or a matching usable target is absent. |
| `surface_contains(name, point)` | 2 | `name` is a string and `point` is geo, else `type`. Resolves a named surface in `ctx.self.world.surfaces`; surface facts are vehicle-world data only. A surface is a polygon array, or an object whose `poly` (world-fact shape) or `points` (place shape) member is a polygon. Returns the `contains(poly, point)` boolean. Returns `null` when the named surface is absent or malformed. |

Missing world data is therefore fail-closed in a precheck: a `null`
distance or surface result is not `true`, so the precheck does not pass.
A comparison such as `nearest_target_dist(p, 'person') >= 20` still
raises `type` when the distance is `null`; write the guard explicitly
when the no-target case must pass, for example
`nearest_target_dist(p, 'person') == null || nearest_target_dist(p, 'person') >= 20`.
The MP-0485 drop-rule form is:

```
nearest_target_dist(offset(target.pos, 90, op.params.drop_offset_m), 'person') >= op.params.drop_min_person_m
&& surface_contains('island_land', offset(target.pos, 90, op.params.drop_offset_m))
```

(`&&` may be written on one line — the example is split here only for
print.) `island_land` is a name in the vehicle world surface table; the
polygon is not copied into the precheck, and it need not equal `op.area`.
The transport that puts a named operation polygon into that world table
is separate follow-up work (D-0212).

## 8. Determinism

- Numbers are IEEE-754 doubles; literals parse with the correctly
  rounded nearest double (JS `parseFloat` / C `strtod` agree).
- `-0` is normalized to `+0` on every produced or context-read number.
- `round(x, d)` uses **round-half-even on the scaled double**, written
  by hand in both languages (not `Math.round`): `t = x·10^d`; let
  `fl = floor(t)`, `frac = t − fl`; `frac > 0.5` → `fl+1`,
  `frac < 0.5` → `fl`, `frac = 0.5` → `fl` when `fl` is even else
  `fl+1`; result `r / 10^d` (non-finite intermediate → `overflow`).
- String order and `len` count **code points** (UTF-8 byte order), so
  UTF-16-vs-UTF-8 differences cannot diverge.
- Output comparison in conformance is **exact** after the §7 rounding
  rule for geo outputs.
- The same expression + the same context produce the identical result
  (or the identical error code) on every vehicle and in the GCS.

## 9. Context roots

`ctx` is a JSON object whose top-level keys are the available roots.
The validator learns which roots an expression needs from
`fn_exprRoots(ast)` (the sorted set of bare identifiers). Standard
roots are defined by the embedding spec (P4B-01/04): `event` (the
triggering event), `self` (this unit), `sys` (system state). Any other
name resolves to `null`.

**Sensor lane:** `self` on a static unit is
`{pos: baselocation, bat: -1, role, party, alt_layer: null}` —
`self.bat` is `-1` when the unit has no battery telemetry, so
`self.bat >= 40` is `false` on a static unit **by design**.

**World lane (MP-0520):** the vehicle-side `self` object carries
`self.world.targets`, the unit's world-model table in the same compact
shape as `ctx.target`. `self.world.surfaces` may carry dynamic named
surface facts. These members are data inside `ctx`; neither one is a
new expression root. Operation parameters stay outside the surface
lookup in this task (D-0212).

## 10. API

TypeScript (`src/js/core/mission/expr/`):

- `fn_isExpr(value)` → `boolean` — `/^\$\{.*\}$/s`.
- `fn_parseExpr(src)` → `{ok:true, ast} | {ok:false, error, path}`.
- `fn_evalExpr(ast, ctx)` → `{ok:true, value} | {ok:false, error, path}`.
- `fn_exprRoots(ast)` → `string[]` — sorted unique root names.

C++ (`de_mission_supervisor/expr/`, namespace `de::expr`):

- `de::expr::parse(src)` → `ExprParseResult{ok, ast, error, path}`.
- `de::expr::eval(ast, const Json_de& ctx)` → `ExprResult{ok, value, error, path}`.
- `de::expr::roots(ast)` → `std::vector<std::string>`.

No exceptions escape the C++ API (bodies are wrapped; faults surface
as `internal`).

## 11. Conformance vectors

`test/__fixtures__/expr_vectors.json`: `{v, comment, cases[]}`; each
case `{name, src, ctx?, expect?|error?, roots?, geo?, skip?}`.
`ctx` defaults to `{}`. `roots` pins `fn_exprRoots` when present.
`skip` marks cases pending a later task; `geo` flags the P4B-03 geo
builtin cases. Both suites run every non-skipped case and must
agree exactly (value or error code). de_comm reads the synced copy at
`src/test/fixtures/expr_vectors.json`.

## 12. Never in DE-EXPR/1

String interpolation/concatenation, user-defined functions, loops,
assignment, access to anything outside `ctx`, platform-specific math —
all out of scope for Phase 4B.
