# Argo — Design

> Managed by basalt-ui — run `basalt-ui doctor` for the version. This is a **thin** instantiation — it records this app's **deltas
> only** on top of the shipped `basalt-*` rules. The universal law (earned color, neutral-by-default,
> three-tier `--vx-*` tokens, theme-is-data, the chart primitive contract, the elevation/density/shape
> doctrine) lives in those rules and the `/basalt:design` skill, and is **not** repeated here. Touch
> this file only to confirm identity, register the app's series, or record a genuine deviation.

## Precedence (when guidance conflicts)

This file's deltas win, then the shipped rules, then any skill:

1. **This file** (Argo DESIGN.md) — app-specific deltas. Highest authority.
2. **`basalt-*` rules** (`.claude/rules/basalt-*.md`) — the shipped law and its enforcement.
3. **Skills** (`/basalt:design`, `/basalt:charts`, `/frontend-design`, …) — generic method, lowest.

A skill never overrides this file or the `basalt-*` rules. When a skill's instinct collides with the
law, the law wins.

## Identity

Argo inherits the basalt-ui identity verbatim: a calm, dense, professional surface — **modern zinc**
(cool-neutral zinc surfaces, Tailwind zinc family, on both light and dark), **one earned accent: a
saturated sky-blue** — split by role: as INK (links, icons, chart lines) `#0077bd` light / `#8ec5ff`
dark; as a FILLED SURFACE `#0077bd` in both schemes with a white label — neutral grey as the default
data ink, `shadow-card` elevation (a whisper shadow + 1px ring, no plain hairline border on cards), a
three-font system (Nunito Sans body / Hubot Sans condensed headings / JetBrains Mono for all numerals

- micro-labels) carried by the shared `--basalt-font-*` vars. Neutrals do ~90% of the surface; the
  accent only points (primary data series, active-nav icons/child labels, links, primary buttons, focus
  rings, meter leader bars) — never floods. Light mode has cards (`#f4f4f5`) lifting subtly off a
  slightly darker page (`#ececee`-ish) with near-black ink text; dark mode is cool zinc (not steel-blue,
  not pure black). **Dense by default** (compact nav, `sm` gaps/padding); all cards render identically
  — **`shadow-card` depth, one radius token (`--vx-radius-card`)** — never inline-override a
  surface's shadow/radius/bg (enforced by `basalt-ui check-theme`). The theme runs a **strict surface
  system**: it collapses Mantine's raw ramp steps onto the `--vx-surface-*` tokens, so every component
  shares one bg/radius/depth. **Use Mantine primitives, not raw HTML**
  (`Box`/`Flex`/`Grid`/`SimpleGrid`/`Stack`/`Group`/`Paper`/`Card` over `<div>`/`<span>` with inline
  `style`) — also enforced by `check-theme`. See `docs/DESIGN-CORE.md` in the basalt-ui repo for the
  full visual spec this identity is drawn from.

* **Accent hue:** blue (default: the saturated sky accent — `var(--vx-line)` neutral is still the
  default for single-series marks)
* **Tone deltas:** _(none — inherits)_. Argo's pre-migration Blueprint identity was also anchored on
  blue as its one earned hue, so this migration is a hue-family swap (Blueprint blue → basalt sky),
  not an identity change.

### Series colour rules (owner-validated on the usage page, 2026-10-27)

- **Siblings are shades, not hues.** Series of the same kind (the Claude subscriptions, the top-N
  ranked tools or projects) take shades of the one accent, the biggest or first the strongest; a
  different kind of thing in the same chart goes neutral grey. A hue per series is the exception
  that has to be argued (status, or identities the reader already knows by colour), never the default.
  Gold / violet / turquoise for three subscriptions read as "childish" and was replaced.
- **Shades on one chart sit at least two ramp steps apart.** Adjacent steps (e.g. `blue[3]` vs
  `blue[4]`) read as one colour in dark mode.
- **Plain forms, question titles.** "By hour of day" bars over a weekday × hour heatmap; a title that
  is the question ("Who served each lane", "Wait until picked again") over a noun.

The older rows of the dictionary below predate these rules; bring a page in line when it is next
touched, not in a sweep.

## Series dictionary

The framework owns the **roles** and the **available hues** (see the `basalt-tokens` rule). This
table is the app's **data dictionary** — which metric maps to which hue, as `{light,dark}` pairs,
wired through `defineSeries()` in `apps/dashboard/src/lib/series.ts`. This is the one design artifact
that legitimately lives in the consumer; keep it the single source of truth and never inline a hex
elsewhere.

```ts
// apps/dashboard/src/lib/series.ts — the app's guard-exempt series file
import { BP, defineSeries, groupTokens, p, type SeriesMap } from 'basalt-ui/tokens'

const SERIES_MAP = defineSeries({ hrv: p(BP.blue) /* … */ } satisfies SeriesMap)

export const SERIES = groupTokens('series', SERIES_MAP)
export const ACTIVITY = groupTokens('activity', ACTIVITY_MAP)
// …USAGE_SOURCE / USAGE_PAYER follow the same groupTokens() shape.
```

### Recovery / sleep / effort / movement (`series-` prefix — `SERIES.*`, vars `--vx-series-*`)

| Series name             | Light hex | Dark hex  | `defineSeries` key   | Role / earned reason                                              |
| ----------------------- | --------- | --------- | -------------------- | ----------------------------------------------------------------- |
| HRV                     | `#0284c7` | `#38bdf8` | `hrv`                | Anchor metric — sky                                               |
| HRV weekly avg          | `#38bdf8` | `#7dd3fc` | `hrvWeekly`          | Lighter sibling of hrv                                            |
| Resting HR              | `#cd4246` | `#e76a6e` | `restingHr`          | Cardio family                                                     |
| Sleep duration          | `#0369a1` | `#0284c7` | `sleepDuration`      | Deep sky, sleep anchor                                            |
| Sleep stage: deep       | `#0c4a6e` | `#0369a1` | `deep`               | Darkest sleep-stage shade                                         |
| Sleep stage: light      | `#38bdf8` | `#7dd3fc` | `light`              | Lighter sleep-stage shade                                         |
| Sleep stage: REM        | `#147eb3` | `#3fa6da` | `rem`                | Aerobic/second-blue family                                        |
| Sleep stage: awake      | `#71717a` | `#a1a1aa` | `awake`              | Neutral (non-sleeping state)                                      |
| Intensity minutes (low) | `#238c2c` | `#29a634` | `intensityMin`       | Low end of effort ramp — forest                                   |
| Vigorous minutes        | `#d33d17` | `#eb6847` | `vigorousMin`        | High end of effort ramp — vermilion                               |
| Intensity: walking      | `#43bf4d` | `#62d96b` | `intensityWalking`   | Forest, lighter sibling                                           |
| Intensity: moderate     | `#d1980b` | `#f0b726` | `intensityModerate`  | Mid effort ramp — gold                                            |
| Intensity: vigorous     | `#d33d17` | `#eb6847` | `intensityVigorous`  | High effort ramp — vermilion                                      |
| Steps                   | `#38bdf8` | `#7dd3fc` | `steps`              | Movement — sky                                                    |
| Calories                | `#c87619` | `#ec9a3c` | `calories`           | Energy — orange                                                   |
| SpO2                    | `#147eb3` | `#3fa6da` | `spo2`               | Aerobic — cerulean                                                |
| Respiration             | `#3fa6da` | `#68c1ee` | `respiration`        | Aerobic, lighter sibling                                          |
| VO2max                  | `#d1980b` | `#f0b726` | `vo2max`             | Highlight — gold                                                  |
| ACWR                    | `#d1980b` | `#f0b726` | `acwr`               | Training-load highlight — gold                                    |
| Acute load              | `#ec9a3c` | `#fbb360` | `acute`              | Orange, lighter shade                                             |
| Chronic load            | `#935610` | `#c87619` | `chronic`            | Orange, deeper shade                                              |
| Bench press             | `#0284c7` | `#38bdf8` | `benchPress`         | Strength lift — sky                                               |
| Squat                   | `#29a634` | `#43bf4d` | `squat`              | Strength lift — forest                                            |
| Deadlift                | `#d33d17` | `#eb6847` | `deadlift`           | Strength lift — vermilion                                         |
| Pull-ups                | `#d1980b` | `#f0b726` | `pullUps`            | Strength lift — gold                                              |
| Timer phase: work       | `#29a634` | `#43bf4d` | `timerWork`          | Interval phase — forest                                           |
| Timer phase: rest       | `#147eb3` | `#3fa6da` | `timerRest`          | Interval phase — cerulean                                         |
| Skinfold: abdominal     | `#147eb3` | `#3fa6da` | `skinfoldAbdominal`  | Body-comp site — cerulean                                         |
| Skinfold: suprailiac    | `#d1980b` | `#f0b726` | `skinfoldSuprailiac` | Body-comp site — gold                                             |
| WalkingPad: distance    | `#0284c7` | `#38bdf8` | `walkingDistance`    | Anchor metric — sky                                               |
| WalkingPad: pace        | `#d1980b` | `#f0b726` | `walkingPace`        | Gold accent                                                       |
| WalkingPad: steps       | `#29a634` | `#43bf4d` | `walkingSteps`       | Forest accent                                                     |
| WalkingPad: kcal        | `#c87619` | `#ec9a3c` | `walkingKcal`        | Energy — orange                                                   |
| WalkingPad: duration    | `#946638` | `#af855a` | `walkingDuration`    | Sepia (distinct from the set above)                               |
| Core altitude           | `#0284c7` | `#38bdf8` | `coreAltitude`       | Anchor metric of the astro page — sky                             |
| Moon altitude           | `#d1980b` | `#f0b726` | `moonAltitude`       | The core's antagonist, never a sibling — gold                     |
| Cloud: low              | `#cd4246` | `#e76a6e` | `cloudLow`           | Top of the cloud severity ramp — red                              |
| Cloud: mid              | `#c87619` | `#ec9a3c` | `cloudMid`           | Middle of the severity ramp — orange                              |
| Cloud: high             | `#a1a1aa` | `#d4d4d8` | `cloudHigh`          | Bottom of the severity ramp — neutral                             |
| Transparency band       | `#147eb3` | `#3fa6da` | `transparencyBand`   | Atmospheric clarity — cerulean                                    |
| Calendar: work          | `#0284c7` | `#38bdf8` | `calendarWork`       | Booked-hours split, work (M365) — sky                             |
| Calendar: personal      | `#9d3f9d` | `#bd6bbd` | `calendarPersonal`   | Booked-hours split, personal (Google) — violet, no status reading |

### Garmin activities (`activity-` prefix — `ACTIVITY.*`)

| Series name | Light hex | Dark hex  | `defineSeries` key | Role / earned reason  |
| ----------- | --------- | --------- | ------------------ | --------------------- |
| Gym         | `#cd4246` | `#e76a6e` | `gym`              | Cardio/exertion — red |
| Cycling     | `#0284c7` | `#38bdf8` | `cycling`          | Sky                   |
| Tennis      | `#d1980b` | `#f0b726` | `tennis`           | Gold                  |
| Running     | `#29a634` | `#43bf4d` | `running`          | Forest                |
| Hiking      | `#c87619` | `#ec9a3c` | `hiking`           | Orange                |
| Surfing     | `#147eb3` | `#3fa6da` | `surfing`          | Cerulean              |
| Other       | `#a1a1aa` | `#d4d4d8` | `other`            | Neutral (catch-all)   |

### Usage tracker — source (`usage-` prefix — `USAGE_SOURCE.*`)

| Series name   | Light hex | Dark hex  | `defineSeries` key | Role / earned reason |
| ------------- | --------- | --------- | ------------------ | -------------------- |
| Claude Code   | `#0284c7` | `#38bdf8` | `claudeCode`       | Sky                  |
| LiteLLM       | `#147eb3` | `#3fa6da` | `litellm`          | Cerulean             |
| agent-gateway | `#d1980b` | `#f0b726` | `agentGateway`     | Gold                 |
| Hermes Agent  | `#cd4246` | `#e76a6e` | `hermesAgent`      | Red                  |
| Audio proxy   | `#29a634` | `#43bf4d` | `audioProxy`       | Forest               |
| Feuer         | `#d33d17` | `#eb6847` | `feuer`            | Vermilion            |
| OpenCode      | `#c87619` | `#ec9a3c` | `opencode`         | Orange               |
| Other         | `#a1a1aa` | `#d4d4d8` | `other`            | Neutral (catch-all)  |

### Usage tracker — payer (`payer-` prefix — `USAGE_PAYER.*`)

The page's default split and filter. The API derives the payer from billing + account. The credit pools (`api_credit` rows the inference gateway writes, one pool per subscription) are a third kind of money, neither a subscription nor a metered API: they take SHADES of one family of their own, sepia, in the subscriptions' order, so a credit never reads as the plan that grants it (credit pools, 2026-11-02; the Flow tab's pool nodes, pace chart and pool detail draw them). The Max subscriptions are one family (the same Claude Code usage), so they take SHADES of the one accent, the biggest plan the strongest; the metered APIs are a different kind of spend and stay neutral grey. Owner verdict 2026-10-27: the v5/v6 hues (gold, violet, turquoise) read as unprofessional; shades replace them.

| Series name | Light hex | Dark hex  | `defineSeries` key | Role / earned reason                                                                                                                       |
| ----------- | --------- | --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| IU Ultra    | `#0c4a6e` | `#7dd3fc` | `iuSub`            | IU-paid Ultra ($200) — strongest accent shade                                                                                              |
| Me Max      | `#0284c7` | `#0284c7` | `meSub`            | Personal Max 5x — middle accent shade                                                                                                      |
| Me2 Max     | `#38bdf8` | `#0369a1` | `me2Sub`           | Third Max 5x — lightest accent shade (light), deep (dark)                                                                                  |
| IU credit   | `#5e4123` | `#d0b090` | `iuCredit`         | API credit of the IU Ultra plan ($200 a cycle) — strongest sepia shade                                                                     |
| Me credit   | `#946638` | `#946638` | `meCredit`         | API credit of the Me Max plan ($100) — middle sepia shade                                                                                  |
| Me2 credit  | `#af855a` | `#7a542e` | `me2Credit`        | API credit of the Me2 Max plan ($100) — lightest sepia shade (light), deep (dark)                                                          |
| IU API      | `#52525c` | `#a1a1aa` | `iuApi`            | IU metered API — neutral, a different kind of spend                                                                                        |
| Athena team | `#a1a1aa` | `#e4e4e7` | `iuTeamApi`        | IU team key (Athena Teamchat) — grey ramp steps 2 / 4: two steps from IU API (0 / 2) in both modes, the strongest legible light step       |
| Me API      | `#e4e4e7` | `#71717a` | `meApi`            | Personal pay-per-token API (OpenRouter, ~$0, a card only from $1) — neutral; the faint light step is the price of keeping four greys apart |
| Unknown     | `#d4d4d8` | `#d4d4d8` | `unknown`          | Neutral (Max row without an account, anything else)                                                                                        |

Shades sit at least two ramp steps apart where they share a chart (adjacent steps read as one colour in dark mode, routing shot 2026-10-27). Shades separate by lightness, so the legend, the segment captions and the hover name every wallet; colour is never the only carrier.

### Usage tracker — rank (`rank-` prefix — `USAGE_RANK.*`, `RANK_PALETTE`)

The nth-ranked series of a stacked chart (tools, models, projects), assigned by rank, not by identity. Rank is an order, so lightness carries it: three accent shades two steps apart (adjacent steps blur in dark mode), then three greys; the folded Other is the default grey.

| Series name | Light hex | Dark hex  | `defineSeries` key | Role / earned reason |
| ----------- | --------- | --------- | ------------------ | -------------------- |
| Rank 1      | `#0c4a6e` | `#7dd3fc` | `rank1`            | Strongest shade      |
| Rank 2      | `#0284c7` | `#0284c7` | `rank2`            | Accent shade         |
| Rank 3      | `#38bdf8` | `#0369a1` | `rank3`            | Lightest accent      |
| Rank 4      | `#52525c` | `#a1a1aa` | `rank4`            | Grey                 |
| Rank 5      | `#71717a` | `#71717a` | `rank5`            | Grey                 |
| Rank 6      | `#d4d4d8` | `#52525c` | `rank6`            | Grey                 |

### Routing — reason (`routing-` prefix — `ROUTING_REASON.*`)

Why the Claude account picker chose an account (the subscription detail's Routing section). Shades of the one accent, the lane's own account (`home`) the strongest; every unrecognised reason is a grey. Spill and no-eligible-account are not series: the view draws them in `VX.status.warn` and `VX.status.bad`, the only status inks of the section. An account itself is its payer shade (`USAGE_PAYER.*`).

| Series name | Light hex | Dark hex  | `defineSeries` key | Role / earned reason                      |
| ----------- | --------- | --------- | ------------------ | ----------------------------------------- |
| Home        | `#0c4a6e` | `#7dd3fc` | `home`             | The lane's own account, strongest shade   |
| Pace        | `#0369a1` | `#38bdf8` | `pace`             | Healthy, second shade                     |
| Session     | `#0284c7` | `#0284c7` | `session`          | Healthy, third shade                      |
| Other       | `#52525c` | `#a1a1aa` | `other`            | Any other reason (interactive-fallback …) |

### Light pollution ramp (`lp-` prefix — `LP.*`)

A **diverging** map ramp, ordered by sky brightness. Stop values are the raw tile payload
(mpsas × 100, ascending from the polluted end because `interpolate` stops must ascend); the alpha
is ramp geometry and lives with the stops in the map component, not in the token. Several rows
below reuse the same token at a different alpha rather than mint a new one — `LP.*` has exactly
seven members and stays there; an intermediate row is a finer step through one of those seven, not
an eighth hue.

| Series name  | Light hex | Dark hex  | `defineSeries` key | Role / earned reason                                                                                 |
| ------------ | --------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| LP: city     | `#cd4246` | `#e76a6e` | `lpCity`           | Warm end, stop `1800`, alpha `.72` — red                                                             |
| LP: urban    | `#d33d17` | `#eb6847` | `lpUrban`          | Stop `1960`, alpha `.66` — vermilion                                                                 |
| LP: suburban | `#c87619` | `#ec9a3c` | `lpSuburban`       | Stop `2060`, alpha `.62`; and again at stop `2095`, alpha `.58` — orange, approaching the crossing   |
| LP: rural    | `#d1980b` | `#f0b726` | `lpRural`          | The neutral crossing, stop `2130`, alpha `.56`; and again past it at stop `2145`, alpha `.56` — gold |
| LP: dark     | `#0284c7` | `#38bdf8` | `lpDark`           | Sky, stop `2155`, alpha `.58` — the band our sites live in; and again at stop `2170`, alpha `.62`    |
| LP: darker   | `#0284c7` | `#38bdf8` | `lpDarker`         | Sky, stop `2180`, alpha `.66`; and again at stop `2190`, alpha `.70` — same hue, deeper alpha        |
| LP: pristine | `#0284c7` | `#38bdf8` | `lpPristine`       | Cool end, stop `2200`, alpha `.74` — same hue, deepest alpha                                         |

**Corrected 2026-08-19.** This ramp used to put the alpha MINIMUM exactly on `lpRural`'s crossing
stop (`2130`, `.12`, rising to `.44` at the pristine end) on the theory that a diverging ramp has to
fade to its most transparent exactly at the point it diverges around, or the map reads as flat
colour blocks with an offset, near-invisible gap rather than a gradient. Rendered against real
tiles and shown on screen, that theory was WRONG in practice: the user's own words were "red, then
nothing, then blue" — the entire rural plateau this map exists to distinguish (21.2–21.8, right
around the crossing) washed out to a barely-visible grey, with no yellow anywhere. The fix keeps
alpha roughly FLAT (`.56`–`.74`, rising gently toward both ends rather than dipping) so HUE alone
carries the ramp — a continuous red → orange → gold-across-the-rural-band → blue gradient, verified
side by side against the old ladder. The reasoning that survives: this is still a DIVERGING ramp
(the crossing stays the alpha minimum, `lpRural` stays neutral gold), and it still never drops to
fully transparent anywhere — a transparent crossing is exactly what erased the band the map is read
for, whether that transparency is near-zero (the old `.12`) or literal zero.

The `LP.*` group is reused verbatim (same tokens, same stops, same alpha ladder) for the sky
panorama's skyglow field on the Forecast tab: `GET /astro/skyglow`'s rose is the same mag/arcsec²
quantity this ramp already encodes, measured in the sky rather than on the ground, so it earns the
same ramp rather than a second one. `rampFill` in `charts/sky-panorama.tsx` walks the table
generically (by length and index), so it tracks this ramp's shape with no code change of its own.

The ramp's own opacity and its `color-relief` resampling mode (`linear`, smooth and the default —
`nearest`, the atlas's true 30 arcsec granularity) are both drawer-controlled, riding in the `lp`
search param as `<year>[:<percent>[:<smooth|sharp>[:<min>-<max>]]]`. Neither is ramp geometry — they
scale/soften the whole table above rather than reshape it — so neither lives in this table. The
trailing `<min>-<max>` slot is the ramp's SENSITIVITY window (a drawer `RangeSlider`, mag×100): it
linearly remaps the table's eleven stops onto an arbitrary domain narrower or wider than the
canonical one, so the whole ramp can be spent on a band as tight as the one an actual scouting trip
cares about. The stop values in the table above are the CANONICAL, un-windowed positions — what a
window of `[1800, 2200]` (the default, spanning the whole domain) reduces to — not what is
necessarily painted on screen once a narrower window is selected.

### Finance (`finsplit-` / `finacct-` prefixes — `FINANCE_SPLIT.*`, `FINANCE_ACCOUNT.*`)

The money split of a month on the `/finance` pages. Routine money is one kind of thing, so regular
net and the fixed / variable spending parts are **shades of the accent** (fixed and variable two
steps apart); one-offs (trips, shared costs, their reimbursements) are the exception worth seeing and
keep their warm hue on every finance page; what is left over reads green. Accounts are one kind
too: three accent shades two steps apart (the usage-rank ladder), then greys, the folded `other` last.
Categories and merchants stay neutral. Ported from the standalone finances dashboard, whose purple
`fixed` and five-hue account set were dropped by the "no purple, siblings are shades" rule.

| Series name      | Light hex             | Dark hex              | `defineSeries` key      | Role / earned reason                              |
| ---------------- | --------------------- | --------------------- | ----------------------- | ------------------------------------------------- |
| Split: regular   | `#0284c7`             | `#38bdf8`             | `regular`               | Regular net per month (income minus routine cost) |
| Split: one-off   | `#c87619`             | `#ec9a3c`             | `oneoff`                | Trips and shared costs; categorical exception     |
| Split: fixed     | `#0c4a6e`             | `#7dd3fc`             | `fixed`                 | Committed monthly costs — strongest accent shade  |
| Split: variable  | `#0284c7`             | `#0284c7`             | `variable`              | Everyday spending — middle accent shade           |
| Split: left over | `#238551`             | `#32a467`             | `leftover`              | What the month kept; best-case forecast line      |
| Account 1        | `#0c4a6e`             | `#7dd3fc`             | `account1`              | First account — strongest accent shade            |
| Account 2        | `#0284c7`             | `#0284c7`             | `account2`              | Second account — middle accent shade              |
| Account 3        | `#38bdf8`             | `#0369a1`             | `account3`              | Third account — lightest accent shade             |
| Account 4 / 5    | `#52525c` / `#71717a` | `#a1a1aa` / `#71717a` | `account4` / `account5` | Greys by position                                 |
| Account 6+       | `#d4d4d8`             | `#52525c`             | `other`                 | Folded grey                                       |

### Models (`model-` prefix — `MODEL_CREATOR.*`)

The three vendors the owner's agw slots run on, drawn on the `/models` scatter and its catalog dots by the colour the reader already knows them by (identities, the stated exception to "siblings are shades"). Every other creator is neutral grey; effort ladders, rings and the frontier carry no hue of their own.

| Series name | Light hex | Dark hex  | `defineSeries` key | Role / earned reason |
| ----------- | --------- | --------- | ------------------ | -------------------- |
| OpenAI      | `#29a634` | `#43bf4d` | `openai`           | Forest               |
| Anthropic   | `#c87619` | `#ec9a3c` | `anthropic`        | Orange               |
| Google      | `#0284c7` | `#38bdf8` | `google`           | Sky                  |

Rules for this table (from the `basalt-tokens` / `basalt-charts` rules — do not relax):

- One hue per series, drawn from the identity families only. Never raw Material/AntD/Tailwind.
- A series earns a color only for **trend**, **signal/status**, or **categorical separation**.
  A lone single-series metric stays neutral (`var(--vx-line)`).
- Light is one shade **deeper**, dark one shade **lighter** — same hue, never the same hex.

`ARGO_DERIVED` in `series.ts` also carries one derived (non-`defineSeries`) var: `--vx-optimalZone`,
a `color-mix` tint of `--vx-good-solid` fed to `BasaltProvider`'s `paletteOptions.derived` — not a
per-metric series, so it isn't in the table above.

## App deviations

Genuine, intentional departures from the basalt-ui defaults — each with a one-line justification. An
empty section is the correct default; do not invent deviations to fill it.

- **The three cloud layers are a severity ramp, not three peers.** `cloudLow` takes the red
  normally reserved for status/cardio because at a 13° target it is low cloud that actually ends
  the night; mid steps down to orange and high goes fully NEUTRAL, because by "ink earns its
  colour" a layer that only costs a little contrast has not earned a hue. Read as an escalation,
  the same way the effort ramp (`intensityMin` → `vigorousMin`) is. Sepia was tried for the high
  layer first and read as a second orange against mid on the same axis. The map's cloud-mask
  overlay reuses `cloudHigh` alone, at ascending alpha (`CLOUD_RAMP` in
  `features/astro-window/map-layers.ts`), rather than minting a token of its own — the same
  argument the `LP.*` group's reuse for the skyglow rose already makes: a satellite cloud mask is a
  single BINARY field, and by "ink earns its colour" a lone series that is neither a trend nor a
  status nor a categorical set does not earn a hue. `cloudHigh` is already the dictionary's neutral
  cloud ink, so the mask reads as cloud without spending the accent.
- **The light-pollution ramp's dark end is opaque, not transparent, and its five cool-side rows
  (across the three sky-blue tokens `lpDark`/`lpDarker`/`lpPristine`) share one hue.** A severity
  ramp fades out where nothing is wrong; this one is DIVERGING, so the cool half is the actual
  answer — "go here" — and fading it out would erase the only band the map exists to show. Those
  rows therefore all take `p(BP.blue)` — the sky family every other blue series in the app is drawn
  from — and separate by alpha alone (`.58` → `.62` → `.66` → `.70` → `.74`), which is why the alpha
  ladder lives with the ramp stops in the map component rather than in the token.
  **Corrected 2026-08-19: alpha stays near-flat across the WHOLE table, not just the cool half.**
  The crossing itself — `lpRural`, gold, at stops `2130`/`2145` — used to carry the ramp's ALPHA
  MINIMUM at `.12` (rising to `.15`), on the theory that a diverging ramp has to fade to its most
  transparent exactly at the point it diverges around, or the map reads as two disconnected halves
  rather than one gradient. Tested on screen against real tiles, that theory produced exactly the
  failure it was meant to avoid: the crossing's near-zero alpha erased the entire rural plateau this
  map is read for (21.2–21.8, centred on the crossing) into a barely-visible grey hole, described in
  the moment as "red, then nothing, then blue" with no yellow anywhere. The corrected minimum is
  `.56`, still the ramp's lowest value and still exactly on the crossing (so the diverging structure
  — one continuous gradient, not two disconnected halves — survives), but no longer transparent
  enough to blank the band it sits on. The rest of the table rises gently from that floor rather
  than climbing steeply from a near-zero one, which is what keeps hue doing the work of separating
  city from suburb from rural from dark instead of alpha doing it by fading half the ramp away.
- **The three Open-Meteo forecast layers paint in a third party's colours, not ours.**
  `model-cloud` / `model-cloud-low` / `model-precip` are rendered inside
  `@openmeteo/weather-map-layer`'s `om://` protocol, which rasterises the model field to RGBA on
  its own before MapLibre ever sees it — so these are the one surface in the app whose colour does
  not come from a `--vx-*` token, and the theme guard cannot see them (there is no hex in our
  source to find). Measured from the shipped scales on 2026-08-20 rather than assumed: cloud runs
  white-to-slate with alpha `0 → .925` across 0–100 % (the package's light palette, requested in
  both schemes since 2026-10-21: its dark palette ends near-white and buried the dark base's labels),
  precipitation is the conventional blue → green → red radar ramp with alpha `0` below 0.055 mm. **Both are fully transparent at
  zero**, which is the property that actually matters here — a forecast layer that washed the
  whole viewport at 0 % would bury the pollution ramp the same way the ramp was burying the
  hillshade. Accepted as-is for the first version because the package's scales are legible and
  correct; the hook to bring them onto our palette exists (`colorScales` on
  `OmProtocolSettings`, passed as `omProtocol`'s third argument) and is the right follow-up if
  these layers ever need to sit alongside our own series ink rather than replace the view.

- **Radar paints in RainViewer's palette, not ours.** The `radar` tiles arrive pre-coloured in RainViewer's
  colour scheme 2 "Universal Blue" (grey-beige faint → blue → yellow, orange → dark red heavy), the only
  scheme the free tier serves since 2026-01-01. Its blue would read as the atlas's dark-sky blue, which is
  one reason the map shows one answer field at a time (`docs/design/astro-window.md` § Wave 53): radar
  hides the atlas rather than sharing the canvas with it. Its key names the ramp in words.

- **The EUMETSAT weather legends are third-party rasters on a white plate we draw ourselves, in
  both schemes.** The GeoServer `GetLegendGraphic` ignores `fontColor`, `fontSize`, `bgColor` and
  `transparent=false` (checked 2026-10-21: the PNG is RGBA with a transparent background and black
  text on a fixed 640×80 canvas), so the legend can neither follow the palette nor arrive on a
  plate of its own. It is requested at `WIDTH=300` and cropped to its content in the key rail, and
  `WeatherLegendCard` wraps it in a `Box` with `bg="white"`: black text on a white plate stays
  legible in dark and light. The plate is a key, not a surface: no radius, shadow or border. The
  colours are the provider's, like the Open-Meteo entry above; the hook is not ours to build.

- **The depot chart (`/finance/depot`) is built on `lightweight-charts` directly, outside basalt-ui's chart primitives.** basalt-ui's charts
  have no candlesticks, no markers bound to a bar and no drawing tools, and building them into basalt-ui is far more work than one screen
  earns (owner decision 2026-11-22). The exception is one component, `features/finance/components/depot-chart.tsx` with its primitives `depot-hollow-markers.ts` (hollow arrows, savings-plan diamonds, paused-month gaps) and `depot-next-execution.ts` (the dashed line of the next execution): nothing else imports
  `lightweight-charts` and `lightweight-charts-drawing`; every other chart in the app stays on `basalt-ui/charts`. Colours are read from
  `VX.*` tokens at runtime (a canvas library cannot read `var()`) and re-read when the scheme changes, so the page has no literal colour and
  no `series.ts` row; up and down are `VX.status.good` and `VX.status.bad`, the average cost neutral ink, the drawings the accent. No lint
  exception was needed: `basalt/chart-engine-boundary` bans `@visx` and the `@tanstack/charts` subpaths it does not list, not other
  libraries. The screen's concept: `docs/design/depot-chart.md`.

- **`VX.muted` is used instead of `VX.tooltipMuted`** in two bespoke tooltip/legend labels
  (readiness-strain, time-of-day): the opaque secondary-ink token reads equivalently there. Note
  this is now a preference, not a constraint — basalt-ui 1.0.0 does export `VX.tooltipMuted`
  (the earlier claim that it did not was written against a pre-1.0 build). Retire this entry if
  those two call sites ever move to `VX.tooltipMuted`.
