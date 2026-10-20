# site_patrol — worked interview transcript

The full example: story → interview → generated artifacts → verifier
result. The interview follows `../../PROTOCOL_FOR_LLMS.md` §2 — one
batched round per topic, a default offered for every question, the
legal/safety line always asked.

## Story (user input)

See `story.md`: a variable fleet of two to four identical quads waits
on the ground; on a manually fired inspection they launch together,
partition the site into strips and each sweeps its sector taking
photos; stand-down sends everyone home.

## Interview

### Round 1 — actors & hardware

**LLM:** I read one role that maps to *several* units. Confirm so I
pick real capability ids:

1. The copters are interchangeable — one `patrol_unit` role with
   `requires: ["camera"]`, and `count` as a range `{min: 2, max: 4}`
   instead of a fixed number: you bind whichever charged units you
   have at deploy. Correct?
2. Photos along the sweep — `camera.capture` on each generated point.
   Correct?
3. "Call an inspection" and "stand down" are actions **you** fire from
   the GCS (`patrol.inspect`, `patrol.stand_down`) — no module produces
   them. Correct?

**User:** 1) yes — same model, one role, 2 to 4 depending on the day.
2) yes, a photo per lane point. 3) yes, both are my buttons.

### Round 2 — places

**LLM:** One drawing — I reference it by name only:

| name | kind | hint | why |
|---|---|---|---|
| `patrol_area` | polygon | patrol | the yard — the op boundary, the sweep region (allocated in strips), the launch envelope and the geofence, all in one |

**User:** drew it (see `site.json`).

### Round 3 — numbers (defaults offered)

**LLM:** Proposed defaults — correct any in one pass:

- altitude layers: base 40 m, step 10 m, 4 layers — each bidder flies
  its strip at its own `alloc.layer_alt`, so up to four units stay
  vertically separated over adjacent strips
- partition: `strips` across `op.area`, `max_n` 4 (never more sectors
  than units), 5 s bid window
- camera footprint: ~60° hfov at layer altitude with 30% forward
  overlap sets the lane spacing automatically
- launch envelope: inside `op.area`, ≤ 90 m altitude, ≤ 800 m from
  home, ≤ 20 min flight, ≥ 50 % battery, 3 launches per grant
- bidder precheck: `self.bat >= 50`

**User:** all defaults fine.

### Round 4 — policy

**LLM:**

- every sweep activation AND every launch need your approval —
  `approval: "operator"` on `sector_sweep`, launches gated by the
  `launch` envelope; never `auto`. ok?
- failsafes: `comm_lost: rtl`, `battery_low: rtl`, `geofence: rtl`,
  `peer_lost: continue`; a hard keep-inside fence on `@patrol_area`.
  ok?
- the operation ends on `patrol.stand_down` — an event you fire from
  the GCS (everyone RTLs). ok?

**User:** yes to all.

### Round 5 — legal & safety (always asked)

**LLM:** Confirm the operation complies with local airspace law —
including any rules on operating multiple aircraft — and you accept
the risk of autonomous action.

**User:** confirmed.

## Generated artifacts (LLM output)

1. **The operation** — `operation.json` (reproduced below). `places`
   are declarations only (`{type, hint}` — no geometry); every use is
   a whole-value `"@name"`: `op.area` and `fence.place`. The allocated
   template reads `region: "op.area"` — the sampler resolves that
   literal against the bound polygon at instantiation.
   `assumptions[]` lists the defaults the user did not re-decide.
2. **Site requirements** — the single row in Round 2 above; the
   operator's drawing is `site.json` (`de.site/1`).
3. **Plain-language summary** — `summary.md`.
4. **Assumptions list** — `assumptions[]` (a1 sweep cadence, a2 layer
   deconfliction, a3 camera footprint).

### operation.json

```json
{
  "fileType": "de_operation",
  "schema": "de.operation/2",
  "op": "site_patrol",
  "comment": "a fleet of 2–4 identical copters waits on the ground; when the operator fires patrol.inspect they launch together, partition the yard into strips and each sweeps its sector on a lawnmower lane pattern snapping photos — patrol.stand_down sends everyone home",
  "params": {
    "launch_min_bat": 50,
    "min_vsep_m": 10
  },
  "area": "@patrol_area",
  "alt_layers": {
    "base": 40,
    "step": 10,
    "count": 4
  },
  "events": {
    "patrol.inspect": {},
    "patrol.stand_down": {}
  },
  "roles": {
    "patrol_unit": {
      "count": { "min": 2, "max": 4 },
      "vehicle": "copter",
      "requires": ["camera"],
      "start": "ground",
      "auto_launch": true,
      "launch": {
        "sources": ["gcs"],
        "missions": ["sector_sweep"],
        "area": "op.area",
        "max_alt_m": 90,
        "max_range_m": 800,
        "max_flight_s": 1200,
        "min_bat": 50,
        "max_launches": 3
      }
    }
  },
  "missions": {
    "patrol_unit": {
      "sector_sweep": {
        "trigger": {
          "event": "patrol.inspect"
        },
        "priority": 20,
        "precheck": ["${self.bat >= op.params.launch_min_bat}"],
        "allocate": {
          "policy": "partition",
          "split": "strips",
          "region": "op.area",
          "max_n": 4,
          "bid_window_s": 5
        },
        "gen": {
          "type": "lawnmower",
          "params": {
            "area": "${alloc.sector}",
            "spacing": "${footprint_spacing(alloc.layer_alt, 60, 0.3)}",
            "alt": "${alloc.layer_alt}"
          }
        },
        "each_point": {
          "actions": [
            {
              "on": "reached",
              "do": "camera.capture"
            }
          ]
        },
        "approval": "operator",
        "end": "hold",
        "end_backstop": {
          "timeout": 120,
          "then": "rtl"
        }
      }
    }
  },
  "end": {
    "on": "patrol.stand_down",
    "then": {
      "patrol_unit": "rtl"
    }
  },
  "fences": [
    {
      "id": "ops_bounds",
      "place": "@patrol_area",
      "keep": "inside",
      "hard": true,
      "roles": ["patrol_unit"]
    }
  ],
  "places": {
    "patrol_area": {
      "type": "polygon",
      "hint": "patrol"
    }
  },
  "assumptions": [
    {
      "id": "a1",
      "text": "two to four copters give an acceptable sweep cadence — fewer units simply cover the same area more slowly"
    },
    {
      "id": "a2",
      "text": "altitude layers base 40 m / step 10 m deconflict up to four units while their strips are adjacent"
    },
    {
      "id": "a3",
      "text": "the camera's ~60° hfov at layer altitude gives a usable lane footprint — 30% forward overlap assumed"
    }
  ],
  "handlers": {
    "comm_lost": "rtl",
    "battery_low": "rtl",
    "geofence": "rtl",
    "peer_lost": "continue"
  }
}
```


## What the operator does next

Import `operation.json` (+ `site.json`) in the planning page → the
site binds `@patrol_area` → Verify → SITL → approve and deploy.

## Verifier result (`verify_report*.json`)

Two views, both committed:

- **`verify_report.json`** — the *resolved* operation (the deploy
  artifact — every `@name` substituted). **0 errors**, 3 warnings,
  15 info: `DYN-006` — the worst instantiated sweep needs ~4202 s
  against a ~900 s endurance estimate (the dynamic check actually ran
  the lawnmower over the real polygon — acknowledge or shrink the
  sweep); `LIV-002` — `patrol.inspect` is manual-only, intended;
  `LIV-006` — `patrol.stand_down` is manual-only, intended.
- **`verify_report_bound.json`** — the bound document the live editor
  verifies. **0 errors**, 6 warnings, 15 info: the three `ASM-001`
  assumption acknowledgements the deploy wizard presents, the same
  `DYN-006` endurance warning (the sampler resolves `@name` op.area /
  allocate geometry out of bound `op.places` — fixed in DE-0005 after
  this fixture first surfaced the gap) and the `LIV-002`/`LIV-006`
  manual-only notes.

Validated, resolved, compiled (`patrol_unit` → `de.package/2.3` —
`sector_sweep` ships in `templates`, `fleet.roles.patrol_unit.count`
carries the `{min: 2, max: 4}` range, `launch` carries the resolved
envelope polygon) and verified by `../../test/scenario.test.ts` — the
test is the contract for this fixture, so the example cannot silently
drift from the code it teaches.
