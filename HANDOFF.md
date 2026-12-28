# Handoff

State of the project as of **2026-09-20**. Read this once at the start of a fresh session,
then work from `CLAUDE.md`.

The site is **built and rendering but has never been deployed, and the three data fetchers
have never run against the live APIs.** That is the whole shape of the remaining work.

**2026-09-20 update — task 1 is done.** All three fetchers have now run against the live APIs
and every check in the task passes; see *Task 1 results* below. Getting there found the
telescope fetcher **fatally broken** in two independent ways, neither reachable without
executing it. Tasks 2-5 are unchanged, except that task 5's premise now actually holds.

The sandbox could not reach the APIs (egress policy, 403 on CONNECT, `example.com` blocked
too — it is a default-deny allowlist, nothing to do with these hosts). The fetchers were run on
a GitHub Actions runner instead, via `workflow_dispatch`.

**2026-12-25 update — the rocket tabs fly launches.** Each opens on a launch simulator that replays
missions from the feed in chapters (liftoff to orbit, payload deployment, booster and ship recovery).
It was checked by eye on the live snapshot of 2026-12-24 as well as the committed seed: Starship
flights 14–16 (sea, ship catch, both catches), Falcon 9 to drone ship and landing zone, with Dragon,
Starlinks and a satellite, by day and before dawn, and Falcon Heavy with side boosters landing apart and together. Its rules and traps are
in `CLAUDE.md` under *The launch simulator*.

Still by hand: `PLACES` in `sites.js` has to be extended when SpaceX opens a new landing zone (without
it the booster still lands, but the launch pad is not drawn in the distance). Cargo ships other than
Dragon, Cygnus say, are drawn as the generic satellite, and the page's note calls them stand-ins.

---

## What exists

A complete, building, rendering dashboard:

- Three tabs (JWST / Roman / Starship), each with current location, current mission and latest
  data sections.
- A Three.js scene of the Sun–Earth–L2 neighbourhood with both telescopes on their real
  trajectories, plus a second scene for Starship (procedural vehicle model + orbital ground
  track), bloom post-processing, procedural Earth and starfield.
- Three fetchers writing static JSON snapshots, and a GitHub Actions workflow that fetches,
  builds and deploys to GitHub Pages on a schedule.
- Seeded data captured live on 2026-09-20 so the scene renders correctly on a fresh clone with
  no network.
- A headless smoke test (`npm run shots`) that screenshots every tab at two breakpoints and
  asserts the page populated.

---

## Verification status — read this before trusting anything

| Area | Status | How |
|---|---|---|
| Horizons API contract (endpoints, params, response format, error text) | **Verified live** | Real responses fetched 2026-09-20 |
| Roman exists in Horizons as NAIF `-211` | **Verified live** | Horizons lookup API |
| Reference frame is Ecliptic J2000 | **Verified live** | Sun's geocentric Z ≈ -9,000 km out of 1.5e8 |
| Seed ephemeris values | **Verified live**, cross-checked | Roman's range matches an independent single-point query digit-for-digit |
| LL2 response shape (all 18 paths `shape()` reads) | **Verified live** | `lldev.thespacedevs.com` sample |
| Spaceflight News API response shape | **Verified live** | v4 sample |
| Build | **Verified** | `npm run build` clean |
| Rendering, all tabs, both breakpoints | **Verified** | `npm run shots` passes; screenshots reviewed |
| Horizons clamp + transient retry | **Verified offline** | `npm run test:horizons`, 8 cases |
| `fetch-telescopes.mjs` against live Horizons | **Verified live** | Actions run 2, 2026-09-20 23:17 UTC |
| `fetch-starship.mjs` against live LL2 | **Verified live** | same run, production endpoint, no key |
| `fetch-news.mjs` against live SNAPI | **Verified live** | same run, all three feeds populated |
| JWST arc point count and loop closure | **Verified live** | 79 points, 92k km gap over a 2,686k km span |
| **GitHub Actions workflow** | **Verified** | runs green end to end |
| **GitHub Pages deploy** | **Verified live** 2026-12-24 | passes `npm run smoke https://abhishekir.github.io/space-dashboard/` |

The parsing logic was written against real captured responses and the field paths are
confirmed, so the risk is in **execution paths** — network handling, error branches, the
coverage-window clamp retry — not in the shape of what gets parsed. That judgement was right:
the clamp retry is exactly where the breakage was.

### Fetcher bugs found and fixed (2026-09-20)

Replaying the real captured responses through `fetch-telescopes.mjs` surfaced three defects in
`scripts/lib/horizons.mjs`, all on the retry path, none reachable without executing it:

1. **The clamp never advanced, so every telescope fetch hard-failed.** `ymd()` truncates
   `START_TIME` to a date, so Roman's request went out as `2026-08-30` (midnight). Horizons
   rejects that against an ephemeris starting `11:59:09` that day — but the guard asked
   `lim >= startD` against the in-memory `12:30`, read false, and re-sent an identical request
   until the attempt budget ran out. `fetch-telescopes.mjs` could never have completed a run.
   Comparisons are now made against the truncated value actually sent.
2. **Coverage was always `{null, null}`.** Coverage is only ever stated in an *error* response,
   and the success path parsed it out of the *successful* reply. It is now carried across
   attempts, so `coverage.notAfter` names a date as the seed always claimed it would.
3. **`arcClamped` could never clear.** It was set by a start clamp as well as an end clamp, and
   Roman's launch-day start clamps on every run forever — so the short-arc warning would have
   been permanently stuck on. It now tracks the end clamp only, which is what the UI warns
   about. This is what task 5 below depends on.

Retries also went from 3 attempts to 4: Roman's real case needs exactly 3, which left no margin.

A fourth defect showed up the moment the fetchers first ran for real:

4. **One transient 503 sank the whole telescope fetch.** The very first CI run died 0.4s in on
   `Horizons HTTP 503 for 10`. `rawQuery` threw on any non-OK status, so a single 503 on any of
   the six requests a refresh makes killed the run — and with `continue-on-error` the site would
   have kept serving the previous snapshot with nothing going red. 5xx, 429 and connection
   failures now get two retries with a 0.5s/1s backoff; other 4xx still fail immediately, since
   a malformed request will not fix itself. The next run succeeded. Whether the retry fired or
   Horizons had simply recovered is not distinguishable from the logs — but the exposure was
   real either way, and it is now covered.

`scripts/test-horizons.mjs` (`npm run test:horizons`, also a CI step) locks all four in across
8 cases. It fails against the pre-fix file, which is how each one was confirmed to be real.

---

## Task queue, in order

### 1. Run the three fetchers — DONE (2026-09-20)

All three ran green on a GitHub Actions runner at 23:17 UTC. Every check in the original task
passes:

| check | expected | live result |
|---|---|---|
| `bodies.roman.arcClamped` | `true` | yes |
| `bodies.roman.coverage.notAfter` | names a date | `2026-Oct-12 13:01:09` |
| `bodies.jwst.arc` | ~78 points, closed loop | 79 points, first-to-last gap 92k km over a 2,686k km span |
| `starship.json` `next` | a real upcoming flight | Starship Flight 14 / Starlink Group 31-1, 2026-09-28 12:15 UTC |
| `news.json` | all three feeds populate | jwst 10 · roman 10 · starship 8 |

Two things the old notes predicted, both confirmed: Roman's arc end **moved**, 12:58:00 →
13:01:09, and `tidy()` in `horizons.mjs` parses the real Horizons error wording, which had only
ever been tested against a replay.

Live snapshot at that moment: JWST 1.2298M km from Earth (451k from L2), Roman 1.2497M km
(563k from L2), L2 at 1.5027M km. Roman's arc is 42 points at a 1-day step.

Starship ran against the **production** LL2 endpoint with no API key and succeeded, so the
production path and its rate-limit handling are exercised. It took 11.5s versus 3s on the
previous run — LL2 is slow from shared runner IPs and the 15 req/hr cap is shared across them,
so a run can be refused; the site then keeps its last launches.

Still not verified: `LL2_DEV=1` against the dev mirror. The production path is the one that
matters and it works, so this is a convenience for local iteration, not a gap.

**A fetcher failing does not fail the run** — `continue-on-error` is deliberate, and since
2026-12-24 it leaves the live site's own data in place, not the seed. Check the
step summary, which now reports what each snapshot actually contains, not just step outcomes.

### 2. Deploy — DONE (2026-12-24)
*2026-10-02:* the SpaceX fetcher (`fetch-spacex.mjs`, replacing `fetch-starship.mjs`) now makes
4 LL2 requests per run, 8/hour — under the unauthenticated cap of 15. Runners share IPs, so a run can
still be refused. A key is for The Space Devs' paying supporters, not free as these notes once said.

The site is at https://abhishekir.github.io/space-dashboard/, published by the workflow. It was
planned for Cloudflare Pages, but that needed an account, and `space-dashboard.pages.dev` is someone
else's.

### 3. Watch the first scheduled run
The workflow's per-step `continue-on-error` means a fetcher can fail without failing the
deploy. A site that deploys with stale data and no visible error is this architecture's main
failure mode, and step outcomes alone do not catch it — a fetcher can exit 0 having written a
thinner payload than yesterday.

`scripts/summarize-data.mjs` now reports what each snapshot actually contains into the step
summary: arc point counts and spans, whether Roman's arc is end-clamped, the next Starship
flight, article counts per feed, and each file's age. Seed data and the LL2 dev mirror are
called out explicitly, because both look like a healthy fetch from the outside. It earned its
place on the first run, flagging `⚠️ SEED DATA, fetcher did not run` when Horizons 503'd.

So: read the snapshot table, not just the outcome list.

### 4. Add the post-deploy smoke test
Append to `.github/workflows/deploy.yml` as a job that `needs: deploy`, after checkout, Node setup
and `npm ci`:
```yaml
      - run: npx playwright install --with-deps chromium
      - run: npm run smoke https://abhishekir.github.io/space-dashboard/
```
This catches the failure mode above — it asserts data actually loaded, not just that files
uploaded.

### 5. Roman's phase transition — DONE (2026-12-24)
Roman reached its orbit with a 6-second burn on 8 December 2026
([NASA](https://science.nasa.gov/blogs/roman/2026/12/11/nasas-roman-completes-orbital-insertion-burn-arrives-at-l2/)).
The old test, "within 400,000 km of L2", would have flipped back and forth: a live fetch had Roman
533,000 km from the point while in orbit. The phase now goes by that date. NASA expected full
science operations by 1 January 2027: update Roman's status row once it announces them.

---

## Worthwhile next features, roughly by value

- **JWST observing schedule.** STScI publishes weekly observing schedules and MAST has an API
  (`mast.stsci.edu/api/v0/`). "What is Webb looking at this week" is the most compelling thing
  the JWST tab is currently missing. Not yet investigated — treat the API shape as unknown.
- **Roman commissioning milestones.** NASA's Roman blog has an RSS feed. During cruise and
  commissioning this is where the real news is, and it is higher-signal than the general news
  search.
- **A daily "what changed" narrative.** Diff consecutive snapshots and have Claude write a
  short summary as another static JSON file. This needs the data committed to git for history —
  currently it is not, deliberately, to avoid repo bloat. Decide that tradeoff before building.
- **Starship flight history.** Done for all three rockets (2026-10-02): `spacex.json` carries `previous` and `outcomes` from
  LL2; nothing renders them yet. A flight-by-flight outcome strip would be cheap and good.
- **Deep-link the Starship 3D mode** (`#starship/profile`) so a specific view is shareable.

---

## Verified reference facts

Do not re-derive these; they cost real API calls to establish.

| Fact | Value |
|---|---|
| JWST NAIF id | `-170` (also `@jwst`, `500@-170`) |
| Roman NAIF id | `-211`, alias "RST Nancy Grace" |
| Sun / Moon ids | `10` / `301` (Moon verified live 2026-12-24) |
| Horizons default reference plane | **Ecliptic of J2000.0** |
| Horizons geocentric center | `500@399` |
| Roman ephemeris starts | `2026-Aug-30 11:59:09 TDB` (33 min after liftoff) |
| Roman arc ended | `2026-Oct-12 13:01:09` as of 2026-09-20 23:17 UTC (was `12:58` at 08:00) — **this moves** |
| JWST arc coverage | through `2031-Sep-06` |
| Roman launch | 2026-08-30 11:26:04 UTC, Falcon Heavy, KSC LC-39A |
| L2 ratio | `0.0100038` × Sun distance, anti-Sun direction |
| Euclid NAIF id | `-680` (source `Euclid_current`), verified live 2026-10-02 |
| Hubble NAIF id | `-48` (source `hst`); ephemeris ended `2027-Feb-16 07:27:50 TDB` as of 2026-12-08 — **moves** |
| Chandra NAIF id | `-151` (source `chandra_merged`); ended `2027-Jun-02 12:01:09 TDB` as of 2026-12-08 |
| TESS NAIF id | `-95` (source `TESS_merged`); no end within 2027 |
| Fermi | **not in Horizons**. CelesTrak NORAD `33053` ("FGRST (GLAST)"); Hubble is NORAD `20580` |
| TLE frame check | Hubble TLE vs Horizons `-48`: 0.3 km over 4 h, 2026-12-08 (after the TDB fix) |
| Measured orbits, 2026-12-08 | Hubble 93.9 min, 470–475 km alt; Fermi 94.3 min; Chandra 63.5 h; TESS ~12.8 d |
| LL2 SpaceX agency id | `lsp__id=121` |
| LL2 configs | Falcon 9 Block 5 `164`, Falcon Heavy `161`, Starship V3 `522` (V1 `464`, V2 `527`, generic `528`) |
| LL2 `__in` filters | **silently ignored** — returns every provider; never use |
| Starbase Pad 2 | 25.99677 N, -97.15799 W (from LL2) |
| LL2 rate limit | 15 req/hr unauthenticated, more for paying supporters, **CORS disabled** |
| CelesTrak | each two-hourly update once per address, then HTTP 403; repeat offenders are firewalled |
| GitHub Pages | 1 GB site, 100 GB/month traffic (soft); its 10 builds/hour don't apply to a custom workflow; no online shops or businesses |
| Workers Free CPU | 10 ms/invocation — too tight to parse Horizons in a Worker, which is why this uses Actions |

As of the 2026-09-20 snapshot: JWST 1.2166M km from Earth (422k km from L2), Roman 1.2265M km
(544k km from L2, ~82% of the way out), L2 at 1.5036M km. Both telescopes happen to be at
nearly the same range from Earth right now, in completely different directions.

---

## 2026-12-08 — Earth-orbit telescopes added

Hubble, Chandra, TESS and Fermi have tabs and a new `OrbitScene` (Earth at true size, craft
moving live along their ephemerides). Verified live against Horizons and CelesTrak from a
machine with network access; build and `npm run shots` pass on both live and seed data.
Found on the way and fixed: Horizons TDB timestamps (525 km in LEO), CelesTrak's 500-with-body.
Not yet run in CI: the first Actions run should show four rows in the "earth orbiter" table of
the step summary, and Fermi's `elements … old` should stay under a day.

## 2026-12-08 — Click-to-select and time-lapse

Clicking a telescope in the L2 or Earth-orbit scene selects its tab and flies there; hovering an
untagged craft in the L2 scene shows its name. The Earth-orbit scene has a **Speed up time**
control (100× / 1,000× / 10,000×) driven by a 16-day look-ahead the fetcher now adds to each
Earth orbiter; tiles say "at the time shown" while it runs. Verified in the browser on live data
(toggle, speeds, loop readout, return to real time, picking in both scenes, 414 px layout).
The control is disabled on seed data, which has no look-ahead. Look-ahead adds roughly
10,000 points to `telescopes.json` per run. Not done: a time-lapse for the L2 scene.

## 2026-12-08 — One scene for all seven telescopes

`L2Scene` and `OrbitScene` are merged into `SpaceScene`: one continuous zoom from a Hubble
close-up out past L2, an **All orbits** button, tags on every craft with screen-space
declutter, L2 telescopes moving by the scene clock (so the time-lapse covers them, and their
distance tiles are live). Earth is true size with a 10 px minimum on screen; the old L2 view's
~9× Earth is gone because it swallowed the low orbits. Fixed on the way: the sky never actually
followed the camera (`matrixAutoUpdate` off on the group being moved), labels lagged the camera
by a frame, normal-blended gradient trails drew dark stripes over Earth, fixed-size dashes
shimmered, the camera was left behind when the time-lapse switched off, and the camera could
pass into models and through Earth. Verified in the browser and `npm run shots`.

## 2026-12-09 — Review fixes on PR #1

Two reviews of abhishekir/space-dashboard#1; every finding fixed except where noted.

- **Interpolation** moved to `src/scene/track.js`: cubic Hermite with five-point tangents
  in time. Against 1-minute Horizons on a live snapshot, Hubble's 3/5-minute arc/look-ahead
  join went from 68.5 km / 9.8% speed error to 0.27 km / 0.04%, the time-lapse end from
  167 km / 16% to 0.38 km / 0.06%. Chandra now samples every 15 minutes, not 30: its
  perigee went from 39 km / 2.6% to 0.53 km / 0.05%. The time-lapse stops one sample short
  of each series' end. `npm run test:track` (also in CI) guards it.
- **`updateThickLine`** writes in place, or swaps in a new geometry and disposes the old:
  `setPositions` leaked GPU buffers every frame, and three's cached instance count cut
  growing trails short and over-drew shrinking ones.
- **Camera**: Earth's size is fitted before the keep-out floor, so switching from an L2 tab
  or All orbits to Hubble no longer strands the camera thousands of km out.
- **Fetcher**: the empty-window check compares what is sent. When an ephemeris ends inside
  `currentPosition`'s 2-day window — before now, or later the same UTC day (missed by the
  first fix, caught in re-review) — it reads one minute-resolution sample (at now, or the
  arc's last minute flagged `stale`) instead of aborting the whole fetch. Roman's L2 figures
  are measured against L2 at its sample's own minute, and a stale card says "as of".
  `npm run test:horizons` covers both (15 cases, arc ending 48 h ago to 30 h ahead).
- **Page**: off-clock L2 tiles revert to the snapshot's figures; "No ephemeris past" names
  the look-ahead's end; switching back from a rocket tab mid time-lapse updates the scene
  first; negative durations clamp; a focused tag with no free slot still claims its space;
  flow sparks hide with their trail.
- **Rockets**: no next flight → no pin, ring or track and copy that says why (the old
  default was Starbase's coordinates); removed objects and every texture slot are disposed.
  Not changed: Starship's base steel and tile textures are never drawn (only clones are),
  so they never reach the GPU.

## 2026-12-24 — A real sky, NASA's Webb, and the Moon

- **Sky.** The random stars and generated band are gone. `scripts/build-sky.mjs` turns Hipparcos
  (25,493 stars to V 7.5) and NASA's Deep Star Maps 2020 into `public/sky/`, in ecliptic J2000,
  and refuses to write if any of nine landmarks is out of place. In the flight profile the sky is
  turned to the launch time; that rotation agrees with the subsolar point to 0.005° over a year.
  The old twinkle went too: stars do not twinkle in space.
- **Webb** is NASA's 3D Resources model, loaded after the page is up, with our own gold and foil
  finishes. Its mirror reflects the real sky. The old model stands in until it arrives.
- **The Moon** comes from Horizons `301`, 28 days back and 32 ahead at 12 h, which the page's
  interpolation reproduces to 0.3 km. Position, phase and near side are real; libration is not
  modelled. Older snapshots without it, the seed included, keep the "Moon's distance" ring.

About 2.2 MB of new files, plus 0.25 MB for the model's decoder. Verified on live and seed data,
with the files blocked, in the time-lapse, and with `npm run shots`, which now also fails if a sky,
Moon or model file is missing. Not yet run in CI: the first Actions run should name the Moon in the
step summary.

Check before any commercial use: NASA states no restriction on Deep Star Maps, but its Milky Way
layer is derived from ESA Gaia data, which at least one other project lists as CC BY-NC 3.0 IGO.

## 2026-12-24 — Quality pass before publishing

Measured at 1512×900 at 2x on an M5 Pro, in Chromium. Every view already held 60 fps; the stutters
were the problem.

| | Before | After |
|---|---|---|
| Longest freeze while loading | 333 ms | 100–117 ms, in the first half-second |
| First rocket tab | 217 ms | 33 ms |

- **Navigation**: eased wheel zoom, flights that back off, cross and close in, a dissolve between
  the two scenes, and a resolution governor for slower machines.
- **Views**: low-orbit close-ups look toward the horizon; the opening side is the one with the
  Milky Way behind; All orbits is fitted to the paths, from the angle that opens them widest.
- **Fixed**: Roman's status; the Starship tab cut off at 1440px; Hubble's and Chandra's doors
  floating off their tubes; the launch-site tag showing through the far side of the globe; Webb
  black after a lost graphics context; phones opening a tab part-way down its cards; a woven
  grain in the faint sky; unreadable clock and credits over a sunlit Earth.

Tried on purpose: fast tab switching, wheel and drag during a flight, both zoom limits, resizing
across 900px, Back/Forward and deep links, touch, the time-lapse across tabs, seed data, missing
files. **Not tested: Safari, Firefox, a real phone, or a slow GPU** — the governor was checked by
simulation.

## 2026-12-24 — Close-ups that never vanish, and new telescope models

- **Fixed: the tabs for Hubble, TESS, Chandra and Fermi opened on the wide view.** The committed
  seed's ephemerides ran out between 8 and 22 December 2026, and a craft with no current position was
  hidden, taking its close-up with it. `main` did the same. They now wait at their last known
  position, dated on the clock and the tiles, except in a time-lapse. A live snapshot looks 16 days
  ahead, so a deployed site only gets there if the refresh stops for that long.
- **Hubble, Chandra, TESS, Fermi, Roman and Euclid are rebuilt by hand** (`craftKit.js`): 13,000 to
  44,000 triangles each in 11 to 17 draw calls. Webb keeps NASA's model, with 18 separate mirror
  segments, a smoother sunshield and real solar cells; its mirror's centre was 80 cm off.
- **Light**: craft cast shadows on themselves and reflect the Milky Way, the Sun and Earth.
- **Fixed**: black hexagons in the sky behind small craft up close; close-ups that caught the solar
  arrays edge-on; an uncaught error when a rocket tab was opened while its shaders were still
  compiling (`compileShaders` replaces three's `compileAsync`).

- **From the review of the pull request**: models never built on a slow CPU; the rocket view could
  stay black after quick tab changes; cloud shadows smeared as the page stayed open; a held craft
  was lit by another month's Sun; a missing star file drew false stars; stars and sparks grew when
  the resolution dropped; a missing Milky Way cost Webb its model.

Still 60 fps on an M5 Pro in Chromium; the models add one 67 ms frame after the opening flight.
**Not tested: Safari, Firefox, a real phone, or a slow GPU.** The seed is out of date:
`npm run fetch:telescopes` gives a local copy live data.

## Open decisions for the user

1. **Refresh cadence.** Every 30 minutes since 2026-12-24, from a timer each run starts as it ends
   (`next-refresh.yml`; README § Adjusting the refresh rate).
2. **Custom domain.** The site is at `abhishekir.github.io/space-dashboard/`. GitHub Pages takes a
   custom domain for free, and nothing in the code would need to change.
3. **Committing data snapshots to git.** Currently not committed — deploys are built from a
   fresh fetch each run. Committing them enables the "what changed" narrative and gives a
   history to diff, at the cost of ~200 KB per commit, 48 times a day.
4. **Whether to add more programmes.** The tab structure and scene code generalise — another L2
   or deep-space mission would mostly be a new entry in `fetch-telescopes.mjs` plus a panel.
