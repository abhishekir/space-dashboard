# CLAUDE.md

Project memory for Claude Code. Read `HANDOFF.md` once at the start of a fresh session
for current state and the task queue. `README.md` is the human-facing doc.

**Deep Field** — a live 3D dashboard for JWST, the Nancy Grace Roman Space Telescope, Euclid,
and SpaceX's Falcon 9, Falcon Heavy and Starship. Vanilla JS + Vite + Three.js. No framework, no runtime dependencies beyond
`three`.

---

## Commands

```bash
npm run dev            # vite dev server, localhost:5173
npm run build          # -> dist/
npm run shots          # headless render of dist: screenshots + smoke assertions
npm run shots -- --dev # same, against the running dev server
npm run smoke <url>    # smoke-test a deployed URL
npm run fetch:all      # refresh all three data snapshots
npm run seed           # regenerate the committed seed snapshot
npm run test:horizons  # offline test of the Horizons coverage-window clamp
```

`npm run shots` needs `npx playwright install chromium` once.

---

## Hard invariants

Do not undo these without a deliberate reason. Each exists because the alternative is broken.

1. **The browser never calls an upstream API.** CI writes `public/data/*.json`; the page reads
   those. Horizons has no CORS headers, LL2 has CORS disabled *and* a 15 req/hour per-IP cap.
   Moving a fetch into the client breaks the site for everyone at once.

2. **Cloudflare Pages stays a Direct Upload project, not Git-connected.** The free plan allows
   500 *Cloudflare-run* builds/month; the 30-minute refresh is ~1,440 deploys/month. Building in
   Actions and uploading `dist/` sidesteps the quota entirely. Connecting the repo to Pages in
   the dashboard silently re-enables the cap and the site stops updating partway through a month.

3. **One reference frame everywhere: Ecliptic of J2000.0, geocentric (`CENTER=500@399`).**
   Spacecraft, Sun and the derived L2 point all come from Horizons in that frame. Mixing in an
   equatorial (`REF_PLANE=FRAME`) vector produces a plot that looks plausible and is wrong by
   the 23.4° obliquity.

4. **L2 is computed from the live Sun vector**, not hardcoded. It sits on the anti-Sun line at
   `1.00038%` of the Sun's current distance. Hardcoding 1.5e6 km introduces a ~25,000 km
   seasonal error.

5. **Never fabricate a number.** Every figure on the page traces to a fetched snapshot or a
   cited published spec. If data is missing, render the empty state — there is one for every
   panel. This applies to seed data too: `scripts/make-seed.mjs` contains real captured
   ephemeris rows, not plausible-looking ones.

6. **The 3D view states its own exaggerations.** Earth is drawn ~9× oversized and the telescopes
   are simplified models at one shared, vastly enlarged scale (`CRAFT_SCALE`); the location cards
   say so, including that the roll about the Sun line is illustrative. If you change `EARTH_DRAW_RADIUS`, the stated
   factor updates automatically via `EARTH_EXAGGERATION` — keep that link intact.

7. **Rocket ground tracks are computed, never presented as tracked.** No public live telemetry
   feed exists for any SpaceX vehicle. Launch timing and status are live from LL2; a track is
   drawn only when the orbit class fixes the inclination (SSO, polar, GTO/GEO due east;
   Starship's due-east profile) and otherwise the view says it will not guess one —
   `RocketScene.inclinationFor()`. Do not let the copy imply otherwise.

---

## Gotchas that have already cost time

**JPL Horizons**
- Spacecraft ephemerides have a start *and* a moving end. Roman (`-211`) has nothing before
  `2026-Aug-30 11:59:09 TDB`, and its arc is a short-arc solution JPL re-issues as tracking
  arrives. Requesting outside the window returns an error string with no `$$SOE`/`$$EOE`
  markers. `scripts/lib/horizons.mjs` parses the window out of that error and retries inside it.
  Keep that behaviour — without it the telescope fetcher hard-fails on a schedule.
- Data is fenced between `$$SOE` and `$$EOE`. Absence of those markers *is* the error signal.
- **`START_TIME`/`STOP_TIME` go out as dates, so Horizons judges the window at midnight.** A
  `Date` of `2026-08-30T12:30Z` is inside Roman's coverage; the `2026-08-30` that `ymd()`
  actually sends is not. Every clamp comparison must be made against the truncated value, not
  the in-memory `Date` — getting this wrong makes the retry re-send an identical request and
  the fetcher fails every run. `npm run test:horizons` guards it.
- Coverage bounds appear **only in error responses**. The successful reply that ends the retry
  loop says nothing about the window, so carry the bounds across attempts or they come back
  null.

**Launch Library 2**
- **LL2 silently ignores filters it doesn't support** — `rocket__configuration__id__in=…` among
  them — and answers as if unfiltered, with every provider's launches. Only filters verified
  live are used in `fetch-spacex.mjs` (`lsp__id=121`, `rocket__configuration__id=N`, `search=`),
  and every list is re-checked client-side by rocket family. Test a new filter by checking
  `count` against an unfiltered call before trusting it.
- **"Upcoming" keeps a launch for a while after liftoff.** `next` excludes anything already in
  the history or with a flown status, or the countdown shows a launch that has happened.
- LL2 fills unassigned boosters and landings with placeholders ("Unknown FH", "Unknown (N/A)");
  the fetcher and UI treat those as not-yet-assigned.
- Budget: 4 requests per run, 8/hour at the 30-minute schedule. Iterate with `LL2_DEV=1`.

**Three.js**
- `THREE.Line` ignores `linewidth` on nearly every platform (ANGLE/D3D clamps to 1px).
  Trajectories use `Line2`/`LineMaterial`. `LineMaterial.resolution` **must** be updated on
  every resize or widths go wrong.
- A `metalness: ~0.9` material lit only by directional lights renders **black** — there is
  nothing for it to reflect. `createSpaceEnvironment()` bakes a procedural sky into a PMREM
  cubemap. Deleting it turns the Starship stack into a silhouette.
- `modelMatrix` is injected into Three's *vertex* shader prefix only, **not** the fragment
  prefix. Pass world position across as a varying. (`cameraPosition` and `viewMatrix` *are*
  available in the fragment prefix.)
- The camera view is offset 15% right on desktop so the scene clears the reading panel.
  `frameObjects()` compensates distance by `0.5 / (0.5 - bias)`. Skip the compensation and the
  subject slides out of frame — this is why the halo orbit kept getting clipped.
- `setViewOffset` is in **pixels**, so it must be rebuilt on every resize and cleared below the
  900px breakpoint.
- **Colour literals in GLSL are not colour-managed.** `THREE.Color` uniforms are converted from
  sRGB to linear; `vec3(...)` literals in a `ShaderMaterial` are not, and `OutputPass` re-encodes
  everything as if linear. Literals picked by eye come out pastel. Wrap them in `lin()` (see
  `createEarth`).
- **`BackSide` shells see only faces pointing away from the camera**, so `dot(normal, view)` is
  always ≤ 0 and a front-face Fresnel term is stuck at a constant. The atmosphere rendered as a
  flat hard ring for this reason, hidden while heavy bloom smeared it.
- **Bloom blurs the finished frame**, so nothing drawn inside the composer can sit cleanly on
  top of a bright line. Labels are on `LABEL_LAYER`, and spacecraft/vehicle models on
  `MODEL_LAYER`, both drawn after it by `renderOverlay()`. Models were moved there to kill glare:
  sunlit shield and steel sit far above any threshold that still lets trails glow. **Lights that
  should reach a model must `layers.enable(MODEL_LAYER)`**, or it renders unlit.
  Bloom thresholds are per scene and, in the Starship scene, per mode — a globe filling the
  frame is almost all above the vehicle's 0.22.

- **The composer renders into its own target, so the canvas's `antialias` does nothing.**
  `createComposer` passes a `samples: 4` HalfFloat target; without it every edge is aliased.
- **The L2 scene sets `camera.up = +Z` before creating OrbitControls** (ecliptic north). With
  the default +Y the idle orbit wobbles on a tilted axis. The Starship globe instead rotates
  Earth-fixed +Z onto world +Y.
- **Earth is real NASA imagery in `public/textures/`, served by the site itself** — never a
  third-party URL (invariant 1). `createEarth` works in Earth-fixed coordinates (+Z north,
  +X Greenwich; `SphereGeometry` is turned +90° about X to match). The L2 scene orients it with
  obliquity + `earthRotationAngle()`; the Starship profile is lit by
  `sunDirectionEarthFixed()` at the snapshot's NET. Keep both — they are what make the
  continents and terminator true rather than decorative.
- **Telescope attitude is not decorative.** `models.js` builds both in a body frame (+X boresight,
  −Y toward the Sun) and `orientToSun()` puts the shield normal on the Sun vector from each
  spacecraft. Don't reintroduce a spin or a fixed rotation.
- The Milky Way and starfield are generated in galactic coordinates and rotated by
  `GALACTIC_TO_ECLIPTIC`, so the band is where it really is in the L2 view.

**CSS**
- `#tabs` carries `flex: 1` (flex-basis `0%`) in the base rule, which beats `width: 100%` in the
  mobile media query. That kept the tab row on line one, squeezed to ~70px, with the buttons
  overflowing off-screen and unclickable on phones. The mobile rule now resets
  `flex: 0 0 100%`. Watch for the same trap if you add another wrapping flex child.

**Headless rendering**
- Under SwiftShader the render loop can starve the main thread, so DOM assertions need long
  timeouts (tens of seconds), not fixed sleeps. Real GPUs are instant.
- `npm run shots` opens the page with `reducedMotion: 'reduce'`, which skips the L2 fly-in.
  Under SwiftShader the flight is still running at capture time otherwise.
- Chromium hangs on `goto` if background network calls to Google endpoints are blocked. The
  launch flags in `scripts/screenshot.mjs` disable them; keep them.

---

## Verifying a change

Run `npm run build && npm run shots` before calling any visual or layout change done. It fails
non-zero on page errors, console errors, a tab that renders no stat tiles, a missing WebGL
context, horizontal overflow at 414px, or the fixed footer covering a panel card. It has caught every real bug in this project so far,
including two that were invisible on screen.

For data-layer changes, run the actual fetcher (`npm run fetch:telescopes`, etc.) and inspect
the JSON — do not assume the parse worked because the build passed.

---

## Style

Vanilla JS, ES modules, no framework. Comments explain *why*, especially where a line encodes a
non-obvious API or platform constraint — most of the comments in `scene/` and `scripts/lib/`
are load-bearing knowledge, not narration. Keep them when refactoring.
