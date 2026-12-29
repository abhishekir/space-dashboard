# CLAUDE.md

Project memory for Claude Code. Read `HANDOFF.md` once at the start of a fresh session
for current state and the task queue. `README.md` is the human-facing doc.

**Deep Field** — a live 3D dashboard for JWST, the Nancy Grace Roman Space Telescope, Euclid,
Hubble, Chandra, TESS and Fermi, and SpaceX's Falcon 9, Falcon Heavy and Starship. Vanilla JS + Vite + Three.js. No framework, no runtime dependencies beyond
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
npm run test:track     # offline test of the page's interpolation between ephemeris samples
npm run test:news      # offline test of the news fetch: pacing, retries, what it keeps
npm run test:flight    # offline test of the launches the rocket tabs fly: events, heights, speeds, no jumps
npm run test:published # offline test that a failed fetch keeps the live site's data, not the seed
npm run check:tle      # live: Fermi's TLE→ecliptic conversion vs Horizons, via Hubble
```

`public/sky/` is built by hand with `node scripts/build-sky.mjs <exr> <tsv>` and committed; its
header has the download commands. CI does not run it.

`npm run shots` needs `npx playwright install chromium` once.

---

## Hard invariants

Do not undo these without a deliberate reason. Each exists because the alternative is broken.

1. **The browser never calls an upstream API.** CI writes `public/data/*.json`; the page reads
   those. Horizons has no CORS headers, LL2 has CORS disabled *and* a 15 req/hour per-IP cap.
   Moving a fetch into the client breaks the site for everyone at once.

2. **The site is built and published by the workflow.** GitHub Pages' source stays "GitHub
   Actions" (Settings → Pages): the snapshots are never committed, so "Deploy from a branch" would
   publish a repository, not the site. It is served from `/space-dashboard/`, so **no address in the
   page starts with `/`** — `'data/…'`, not `'/data/…'`, with `base: './'` in `vite.config.js`.
   `npm run shots` serves `dist/` from that folder and fails on one that does.

3. **One reference frame everywhere: Ecliptic of J2000.0, geocentric (`CENTER=500@399`).**
   Spacecraft, Sun and the derived L2 point all come from Horizons in that frame. Mixing in an
   equatorial (`REF_PLANE=FRAME`) vector produces a plot that looks plausible and is wrong by
   the 23.4° obliquity. The one non-Horizons body, Fermi (TLE, TEME frame), is converted in
   `scripts/lib/tle.mjs`; `npm run check:tle` must stay within a few km.

4. **L2 is computed from the live Sun vector**, not hardcoded. It sits on the anti-Sun line at
   `1.00038%` of the Sun's current distance. Hardcoding 1.5e6 km introduces a ~25,000 km
   seasonal error.

5. **Never fabricate a number.** Every figure on the page traces to a fetched snapshot or a
   cited published spec. If data is missing, render the empty state — there is one for every
   panel. This applies to seed data too: `scripts/make-seed.mjs` contains real captured
   ephemeris rows, not plausible-looking ones.

6. **The 3D view states its own exaggerations.** All seven telescopes share one scene
   (`SpaceScene`). Earth and the Moon are drawn at **true** size, held at `EARTH_MIN_PX` and
   `MOON_MIN_PX` on screen only once the camera is so far out they would be smaller — the zoom at
   which low orbits are inside Earth's pixels anyway. Every telescope is a model at one shared
   scale (`CRAFT_SCALE` in `models.js`, ~6,000×); Webb's is NASA's own, the rest are
   built by hand to published overall sizes, with fittings placed by eye.
   The stars and Milky Way are real and in their true places, but brightened. The location cards
   state all of this through `SCALE_NOTE` in `main.js`, built from those constants — keep that
   link intact — and say the roll about the Sun line is illustrative. Hubble's and Fermi's also say
   that Earth's finest detail is generated and that the craft stays lit in Earth's shadow
   (`NEAR_EARTH_NOTE`). (The L2 view used to draw Earth ~9× at every zoom; that swallowed
   Hubble's and Fermi's orbits at 1.08 R, which is why the views were once separate.)

7. **Rocket ground tracks are computed, never presented as tracked.** No public live telemetry
   feed exists for any SpaceX vehicle. Launch timing and status are live from LL2; a track is
   drawn only when the orbit class fixes the inclination (SSO, polar, GTO/GEO due east;
   Starship's due-east profile) and otherwise the view says it will not guess one —
   `RocketScene.inclinationFor()`. Do not let the copy imply otherwise.
   **The same goes for the launches the rocket tabs fly.** A mission can be flown only if the feed
   publishes its event times (`missionsFor`), and those are normally the plan, not what was measured.
   Height and speed between them are `trajectory.js`'s sums, tagged "computed, not telemetry" beside
   the figures; where nothing published fixes them the readout shows "—". `launchNote()` in `main.js`
   lists what is illustrative: keep it true when you change the scene.

---

## Gotchas that have already cost time

**JPL Horizons**
- Spacecraft ephemerides have a start *and* a moving end. Roman (`-211`) has nothing before
  `2026-Aug-30 11:59:09 TDB`, and its arc is a short-arc solution JPL re-issues as tracking
  arrives. Requesting outside the window returns an error string with no `$$SOE`/`$$EOE`
  markers. `scripts/lib/horizons.mjs` parses the window out of that error and retries inside it.
  Keep that behaviour — without it the telescope fetcher hard-fails on a schedule.
- **Roman's phase goes by date** (`ROMAN_AT_L2`, its insertion burn on 8 December 2026), not by
  distance to L2: its orbit swings 300,000 to 770,000 km from the point, so a distance test
  flipped it back to "in cruise".
- Data is fenced between `$$SOE` and `$$EOE`. Absence of those markers *is* the error signal.
- **`START_TIME`/`STOP_TIME` go out as dates, so Horizons judges the window at midnight.** A
  `Date` of `2026-08-30T12:30Z` is inside Roman's coverage; the `2026-08-30` that `ymd()`
  actually sends is not. Every clamp comparison must be made against the truncated value, not
  the in-memory `Date` — getting this wrong makes the retry re-send an identical request and
  the fetcher fails every run. `npm run test:horizons` guards it.
- Coverage bounds appear **only in error responses**. The successful reply that ends the retry
  loop says nothing about the window, so carry the bounds across attempts or they come back
  null.

- **Horizons table times are TDB unless `TIME_TYPE=UT`.** TDB runs ~69 s ahead of UTC —
  invisible at L2, 525 km of along-track error for Hubble. `buildUrl` sends `TIME_TYPE=UT`;
  coverage limits in error text are still TDB, which the clamp margins absorb.
- Low-orbit arcs need **minute-resolution** windows (`vectors(..., { precise: true })`, sent as
  `'YYYY-MM-DD HH:MM'`, quoted). The clamp compares against the sent minute, as with dates.

**Earth-orbit telescopes**
- **Fermi is not in Horizons** (lookup finds only asteroid 8103 Fermi). It comes from CelesTrak
  elements for NORAD 33053 via SGP4 (`satellite.js`, a dev/CI dependency only).
- **CelesTrak answers repeat requests with HTTP 500 and a valid JSON body.** Judge by the body.
- The page moves every craft (the L2 ones too) along its arc by the **scene clock** and
  never extrapolates. Off its arc in real time, an Earth orbiter waits at its last known position
  and the page dates it (`heldAt`); hiding it took its close-up away once the seed ran out. While
  it is selected, Earth's rotation, the Moon and the light are of that moment too (`_heldMoment`).
  If the snapshot's Sun doesn't reach it, `sunDirectionEcliptic` works out the direction (within
  0.02° of Horizons), for light only: L2 and every figure still use the fetched Sun. In a
  time-lapse the craft is hidden. An L2 craft is on the clock only while the
  snapshot's `sunArc` also reaches it (L2 follows the Sun); otherwise, in real time, it stands
  at its snapshot position and its tiles keep the snapshot's figures. The committed seed's Sun
  stops months before its JWST arc does — clocking the craft alone put it against an L2 from
  another season. Orbit figures (period, perigee, apogee, inclination) are measured from
  the arc by `scripts/lib/orbit.mjs`, not quoted: TESS ran ~12.8 days when added, not the
  13.7 nominal.
- Models are drawn after bloom with depth cleared (`renderOverlay`). Here craft pass behind
  Earth, so `SpaceScene` puts a **depth-only Earth occluder on `MODEL_LAYER`**; labels of
  occluded craft are hidden by a ray test. Remove either and craft float over the planet. Both
  scale with Earth's minimum-size enlargement.
- **The time-lapse runs on predicted ephemeris, never extrapolation.** Each body carries a
  `lookahead` (`{start, stepMinutes, xyz}` flat, 0.1 km) out to `LOOKAHEAD_HOURS` (16 days);
  `SpaceScene.simNow()` is the only clock the scene reads, and at speed it loops back to now
  one sample short of the end (`Track.safeEnd`) of the shortest ephemeris of the craft on
  screen. L2 and the Sun line follow the snapshot's `sunArc` at that clock. Seed data has no
  look-ahead, so the toggle is disabled when nothing live has a future — that is correct, not
  a bug.
- **`Track` (`src/scene/track.js`) interpolates in time, not per sample.** Cubic Hermite with
  five-point tangents from the samples' real times. Uniform Catmull-Rom, which it replaced,
  put Hubble 70 km off with a 22% speed error at the 3→5-minute arc/look-ahead join and
  171 km off at a series' end; three-point tangents alone still cost 0.6–1.8% of speed,
  which the tiles show. Sample steps are set by what this needs (Chandra's perigee: 15
  minutes, not 30). `npm run test:track` guards both, against an analytic orbit.
- **Click-to-select is screen-space**, `attachPicking()` in `common.js`: nearest projected
  marker within max(26 px, the model's projected radius), and only a click (≤6 px, <600 ms)
  counts, so orbiting the camera never switches tabs.
- **Every craft keeps a tag, placed in screen space** (`_layoutLabels`): focused first, then by
  priority, each in the first free slot around its anchor; a tag with no free slot hides, and
  Earth's disk is an obstacle. Zoomed out, Hubble and Fermi share Earth's pixels and the three
  L2 craft overlap — fixed world offsets stacked them illegibly.
- **Anything that reads the camera runs after `controls.update()`** in `render()`. Labels,
  marker sizes, near/far and the occlusion test used to run before it, a frame stale, and with
  damping the tags swam off their craft while the view turned.
- **One camera spans five orders of magnitude**, so per frame: near from the target distance;
  far, the sky's scale and the Sun's distance from the camera's distance to everything. A sky
  of fixed radius ends up in front of Earth from the far end of the zoom, and a Sun at a fixed
  distance from the camera lands in front of Earth once the camera backs past it. Flights follow
  `zoomPath()` (van Wijk & Nuij): back off, cross, close in. Straight-line flights crossed
  1.5 million km a hundred km from the target, all blur.
- **The wheel is ours, not OrbitControls'** (`attachSmoothZoom`): its damping covers rotation only,
  so a mouse wheel zoomed in jumps. Ours eases toward a goal distance; touch pinch is still
  OrbitControls'. `controls.update(dt)` needs its `dt`, or the idle turn runs at frame rate.
- **Trails that fade by colour must be `additive` or `soft`** (`makeThickLine`). With normal
  blending a gradient to black is an opaque dark line — a stripe across the sunlit Earth. The core
  is additive without round caps, which beaded it; the wide glow is capsules blended with MAX,
  since adding them beaded it and dropping the caps speckled every bend. Both patch LineMaterial's
  shader: it writes `vec4(diffuseColor.rgb, alpha)`, so a fade must change `alpha`. The glow is
  drawn from a subset of the points (`glowIndices`) — each capsule costs its full width.
  Earth-orbiter trails also fade once their whole loop is a few dozen pixels: from far out the
  four summed into a white knot over the planet.
- **Dash sizes are world units**, so set them from the path (`_dash`): a fixed 600 km dash was
  sub-pixel along TESS's orbit from any wide view and shimmered as the camera turned.

**The launch simulator** (`src/flight/`, `src/scene/flight/`, `src/launchControls.js`)
- **Everything is a function of mission time**: models, smoke, cameras, sky. Nothing is stepped from
  frame to frame, so dragging the timeline to a moment gives the same picture as playing up to it.
  `missions.js` reads the feed, `trajectory.js` flies it, `program.js` maps show time to mission time
  in chapters, `FlightScene.js` draws it, `shots.js` is the director's cut.
- **The craft being followed is always at the origin**, in metres (+X downrange, +Y up, +Z = X×Y);
  the ground, the pad and the other stage are placed round it in 64 bits by `_rel()`. Place anything
  by its distance from Earth's middle and it jitters.
- **`pow()` of a negative number is NaN in GLSL**, and bloom spreads one NaN pixel into a black square
  over the frame. Every base is wrapped in `max(…, 0.0)`. `long` is a reserved word there, too: a
  shader that fails to compile leaves the sky black.
- **Bloom and exposure are set per mode.** The launch works in physical-ish light (`SUN_POWER`) with
  its own exposure and a bloom threshold above 1 (`FLIGHT_BLOOM`); the other two modes need
  `toneMappingExposure` back at 1. In a launch `composer.passes[0]` draws the flight's scene and camera.
- **An old mission is freed three frames after the new one is drawn** (`_retire`). Freed at once, the
  shaders both use go with it and are compiled again: a hitch on every change of mission.
- **Smoke is two draws, either side of the flame** (`smoke.js`). Flames write no depth, so only draw
  order can hide one behind a cloud. Per-puff shading fades with distance, or trails look like popcorn.
- **One noise texture shows as a tile** in anything that catches light (Sun glitter, city lights).
  Sum two octaves, one of them turned.
- **`_side()` is the side of the flight plane the Sun is on**, fixed per chapter; cameras stay there,
  and the Falcon pad is mirrored so its tower doesn't stand in front of them.
- **Falcon Heavy's side boosters don't always land together**: Roman's went to zones 8.6 km apart. The
  paired shots run only where the two zones are neighbours (`mate`).
- **Roman flies folded** (`createRoman({ folded: true })`): the deployed model is wider than the fairing.
- The sound is synthesised (`engineSound.js`) and off until asked for; a browser refuses it otherwise. It is
  suspended while the tab is hidden: drawing stops there, and with it everything that would turn it down.
- **A third burn (`ses3`) makes the figures unknown** unless the payload has already gone: GOES-U and
  ViaSat-3 F3 burn a third time before letting go, and the feed doesn't say what orbit that left.
- **The view note is written after the mission has loaded** (`syncNote`): a new pick shows only once the
  screen has dipped, and until then `shipScene` still holds the flight before.
- **On a touch screen the chapter strip either scrolls or scrubs**, never both (`fitStrip`,
  `touch-action`). A scroll container turns panning back on for its children, so both elements need it.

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
- Budget: 4 requests per run, 8/hour at the 30-minute refresh, of 15 without a key. Keys are for The
  Space Devs' paying supporters, not free. Iterate with `LL2_DEV=1`.

**Spaceflight News API**
- **It allows 5 requests a second per address** (in its source, not its docs). The fetcher needs 16,
  so `scripts/lib/news.mjs` sends them one at a time, 0.4 s apart, and retries. Sent at once, 7 of 9
  runs were refused and got no news.

**CelesTrak**
- **It gives each two-hourly update once per address (HTTP 403 after that) and firewalls clients that
  keep asking.** Fermi's elements travel in the snapshot and are used again until two hours old
  (`heldElements` in `tle.mjs`). Don't fetch them every run.

**The 30-minute refresh**
- Each run of `deploy.yml` ends by starting `next-refresh.yml`, which waits on the `refresh-timer`
  environment's wait timer and starts `deploy.yml` again. The `schedule` trigger is only the backup:
  GitHub ran it about every 6.5 hours. An environment without its timer would make a tight loop, so
  the timer refuses to go on after less than 5 minutes.

**When a fetch fails** (`scripts/lib/published.mjs`)
- **In Actions the file on disk is always the committed seed**, so a failed fetch used to publish
  data weeks old. It now writes back what the live site shows and still exits 1, so the run reports
  it. One Earth orbiter, the Moon or one news feed can be kept on its own, dated in `keptFrom` or
  `kept`; never from a seed, which would pass for fetched.
- **A new version of the page can therefore meet a snapshot an older fetcher wrote.** Keep new fields
  optional, as the seeds already require.
- The page's "updated … ago" goes by the older of the telescope and launch data.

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
- **`SpaceScene` sets `camera.up = +Z` before creating OrbitControls** (ecliptic north). With
  the default +Y the idle orbit wobbles on a tilted axis. The Starship globe instead rotates
  Earth-fixed +Z onto world +Y.
- **Earth is real NASA imagery in `public/textures/`, served by the site itself** — never a
  third-party URL (invariant 1). `createEarth` works in Earth-fixed coordinates (+Z north,
  +X Greenwich; `SphereGeometry` is turned +90° about X to match). `SpaceScene` orients it with
  obliquity + `earthRotationAngle()`; the Starship profile is lit by
  `sunDirectionEarthFixed()` at the snapshot's NET. Keep both — they are what make the
  continents and terminator true rather than decorative.
- **Telescope attitude is not decorative.** `models.js` builds both in a body frame (+X boresight,
  −Y toward the Sun) and `orientToSun()` puts the shield normal on the Sun vector from each
  spacecraft. Don't reintroduce a spin or a fixed rotation.
- **The sky is real, and arrives already in ecliptic J2000.** `scripts/build-sky.mjs` rotates
  Hipparcos and NASA's Deep Star Maps from equatorial once, so `SpaceScene` turns nothing. It
  checks nine landmarks (Magellanic Clouds, Polaris, Orion's Belt…) and refuses to write if one
  is off, because a mirrored Milky Way looks perfectly plausible. The flight profile is
  Earth-fixed, so `RocketScene` turns the sky by `eclipticToEarthFixed()` at the launch time; the
  rocket model view places the vehicle nowhere, so there its angle is only scenery (`SCENIC_SKY`).
- **Odd shapes in the Milky Way are usually real.** The dark curved edge right of the rocket
  models is the Corona Australis cloud; it is in NASA's map too. The map plots catalogued stars,
  so other galaxies apart from the Magellanic Clouds (Andromeda, say) are not in it.
- **Load maps with `loadMap()` (`textures.js`), never `TextureLoader`.** The browser unpacks an
  `<img>` on the main thread at first draw: 180 ms at load, and again for the rocket scene's own
  GL context. Uploads also take turns, one a frame.
- **A lost GL context comes back without its reflections.** Three re-uploads what it has a source
  for; environment maps were drawn on the GPU. Both scenes rebake on `webglcontextrestored`.
- **The rocket scene is warmed up in idle time** (`prewarm`), about 4.5 s after boot, a piece per idle
  moment. Its first frame used to freeze the first rocket tab for 217 ms; built in one go, the launch
  froze the page in front for 190.
- **`createResolutionGovernor` lowers the pixel ratio only when that helps.** It judges by median
  frame time, tries the lowest setting before giving up (frames come in whole refreshes, so one
  step can save work and show nothing), and goes back to full if the display is the limit.
- **Earth's fine detail is noise** (`DETAIL_GLSL`), at scales below the maps' pixels only: what is
  where still comes from them, and mipmaps average it to nothing from farther out.
- **`space.covered` holds the page furniture's rectangles**, so name tags keep clear of it. Update
  it (`syncCovered` in `main.js`) if you move the controls or the panel.
- **Some hosts answer a missing file with `index.html` and a 200** (Cloudflare Pages without a
  `404.html`, Vite's dev server; GitHub Pages sends a real 404). Anything parsed as raw bytes must
  check what it got: the home page made a sky of 1,600 false stars.
- **A sky, Moon or Webb file that fails to load warns and degrades** — no stars, a grey Moon, the
  simple Webb — and never falls back to invented stars. `npm run shots` fails on those warnings,
  since in a deploy they mean a missing file.
- **The Moon needs both its own ephemeris and the Sun's at the clock's moment**, or its phase
  would be wrong; without them the "Moon's distance" ring shows instead, as it does on seed data.
  Its near side faces Earth to within libration, which is not modelled. The fetch is best effort:
  a failed Moon request must not cost the telescopes their refresh.
- **The hand-built telescopes share one kit, `craftKit.js`**: metres everywhere, texture
  coordinates included, one mesh per finish. `Assembly.build()` centres each model on its middle,
  which is what the camera turns about. Foil is a normal map of sharp creases with pillows between;
  flat facets looked like galvanised steel and plain folds like water.
- **Models are built one at a time after load** (`_buildModels`), the selected one first and the
  rest at rest, and kept across data refreshes (`_models`). Until then `reach` in `BODIES` stands in
  for a model's size: update it if a model's overall size changes. The `requestIdleCallback` there
  needs its `timeout`: a machine too slow for its own frames is never idle, and showed no models.
- **Only the craft nearest the camera gets its own light** (`_lightModels`, `craftLight.js`): what
  its foil reflects (Milky Way, Sun, and Earth filling half the sky in low orbit) and the shadows it
  casts on itself. The model pass draws with that craft at the origin, because shadows are worked
  out in world space in 32 bits, too coarse 1,500 units out. The shadow map is redrawn only when the
  craft turns.
- **The near plane is never under 4e-7 of the far plane** (`_fitDepth`). Below that, rounding clips
  points near the far end at random: black hexagons in the Milky Way behind small craft.
- **`_closeUpDir` scores angles instead of assuming one.** The Sun and Earth can be any way round an
  Earth orbiter; a fixed rule caught Hubble's arrays edge-on against empty sky.
- **Webb's cold side is lit by almost nothing**, so its mirror and shadowed foil get their look
  from an environment baked in `webb.js`: the real sky plus its own sunshield. It is rebaked only
  when the attitude moves by 2°. Mirror normals are computed from the 15.88 m radius of curvature,
  as the file's own are faceted, about a centre at y = 3.375 m in the file (`PRIMARY`); the 18
  segments are told apart in the shader. `webb.js` is imported dynamically — keep it out of the main
  chunk: with the Draco decoder and model it is 1.3 MB nothing should wait for.

**CSS**
- `#tabs` carries `flex: 1` (flex-basis `0%`) in the base rule, which beats `width: 100%` in the
  mobile media query. That kept the tab row on line one, squeezed to ~70px, with the buttons
  overflowing off-screen and unclickable on phones. The mobile rule now resets
  `flex: 0 0 100%`. Watch for the same trap if you add another wrapping flex child.
- Compact-tab media rules must come *after* `.tab`: placed before it they lost to the base rule,
  and Starship's tab was cut off at 1440px.
- On a phone (≤900px) the page itself scrolls, not `.panel-inner`; use `window.scrollTo`.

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
context, horizontal overflow at 414px, the fixed footer covering a panel card, or a launch chapter that
shows a blank picture or an unreadable figure. It has caught every real bug in this project so far,
including two that were invisible on screen.

For data-layer changes, run the actual fetcher (`npm run fetch:telescopes`, etc.) and inspect
the JSON — do not assume the parse worked because the build passed.

---

## Style

Vanilla JS, ES modules, no framework. Comments explain *why*, especially where a line encodes a
non-obvious API or platform constraint — most of the comments in `scene/` and `scripts/lib/`
are load-bearing knowledge, not narration. Keep them when refactoring.
