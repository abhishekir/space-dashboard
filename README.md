# Deep Field

A live 3D dashboard for space telescopes and SpaceX's rockets: **JWST**, **Roman** and **Euclid**
at Sun–Earth L2; **Hubble**, **Chandra**, **TESS** and **Fermi** in Earth orbit; and **Falcon 9**,
**Falcon Heavy** and **Starship**. One tab each, with current location, current mission and
latest data, over a real-time WebGL scene.

Positions are real. Every telescope is drawn where JPL Horizons says it is, on its actual
trajectory, in Ecliptic J2000 geocentric coordinates — except Fermi, which Horizons does not
carry; its position is propagated from CelesTrak orbital elements and converted into the same
frame. The Earth-orbiting telescopes move along their ephemerides by the wall clock: Hubble laps
the planet every ~95 minutes, so a position frozen at fetch time would be wrong within minutes.

All seven telescopes share one 3D view: zoom out from a close-up of Hubble past the Moon's
distance to Webb, Roman and Euclid around L2, or press **All orbits** to jump there. Every
telescope carries a name tag; click one to switch to its tab and fly to it. **Speed up time**
runs the clock at 100×, 1,000× or 10,000× along each craft's predicted ephemeris (16 days ahead
for the Earth orbiters, fetched with the rest of the data, never extrapolated), looping back to
now at the end; toggle it off to snap back to real-time positions.

Each rocket tab opens on a launch you can fly: pick a real mission, then watch it from countdown to
orbit or jump to a chapter — liftoff, separation, reaching orbit, deploying the payload, the booster
coming home to a drone ship, a landing zone or the tower's arms, and Starship's ship doing the same.
Play it cinematically, in real time or slowly; follow the director's cut, chase it, ride on board or
stand on the ground; or drag and scroll to take the camera yourself. **Vehicle** and **Ground track**
are the other two views.

Earth and the Moon are drawn at true size, enlarged only when zoomed out so far they would shrink
below a few pixels; the telescopes are models about 6,000× life size at one shared scale. The
stars and the Milky Way behind them are the real ones, where they really are.

---

## The one architectural decision that matters

**The browser never calls an upstream API.** CI fetches, the browser reads static JSON.

This is not a stylistic preference — every upstream source forbids the alternative:

| Source | Why it can't be called from the page |
|---|---|
| JPL Horizons | No CORS headers. A browser `fetch` fails outright. |
| CelesTrak | Asks clients not to re-download unchanged elements more than every two hours. One CI fetch per run, not one per visitor. |
| Launch Library 2 | CORS disabled, **and** 15 requests/hour per IP (more for paying supporters). A few dozen visitors would exhaust the quota. |
| Spaceflight News API | CORS works, but there's no reason for every visitor to re-fetch the same articles. |

So: a GitHub Actions job runs on a schedule, writes `public/data/*.json`, builds, and
publishes the result to GitHub Pages. The page loads those three JSON files plus the images,
star catalogue and Webb model that ship with the site, and calls nobody else.

### Why the site is built in Actions

The snapshots are fetched during the run and never committed, so the build has to happen in the
same run. GitHub Pages is set to publish what the workflow uploads, not a branch of the
repository. Pages and Actions are both free for public repositories; Pages has a soft limit of
100 GB of traffic a month, roughly 14,000 first visits.

---

## Setup

The site is live at **https://abhishekir.github.io/space-dashboard/**. To run a copy of your own:

1. Push the repository to GitHub, with `main` as the default branch.
2. In **Settings → Pages**, set the source to **GitHub Actions**. Don't choose "Deploy from a
   branch": that publishes the repository's files, not the built site.
3. In **Settings → Environments**, make an environment called `refresh-timer` with a **wait timer** of
   30 minutes. That is the time between refreshes. Without it the site still refreshes, but only when
   GitHub's scheduler gets round to it.
4. Push to `main`, or use **Actions → Refresh data and deploy → Run workflow**. After that it
   refreshes itself.

A Launch Library key is optional (`LL2_API_KEY` in **Settings → Secrets and variables → Actions**).
Keys are for [The Space Devs' supporters](https://thespacedevs.com/llapi); a refresh every 30 minutes
stays inside the free limit without one.

Every address in the page is relative to the page itself, so the site works in a folder like
`/space-dashboard/` and at the root of a domain alike.

---

## Local development

```bash
npm install
npm run dev          # http://localhost:5173
```

The repo ships with **seeded** data captured from the live APIs on 2026-09-20, so the scene
renders correctly on first clone with no network access. That snapshot has no Moon or look-ahead,
so it shows a ring at the Moon's distance and no time-lapse. To pull fresh data:

```bash
npm run fetch:all              # all three sources
npm run fetch:telescopes       # JPL Horizons + CelesTrak (Fermi)
npm run check:tle              # live check: TLE→ecliptic conversion vs Horizons, via Hubble
LL2_DEV=1 npm run fetch:spacex     # LL2 dev mirror: no rate limit, stale data
npm run seed                   # regenerate the committed telescope seed
npm run fetch:spacex -- --seed # recapture the SpaceX seed (4 production LL2 requests)
```

Use `LL2_DEV=1` while iterating. The production LL2 endpoint gives you 15 requests an hour
and you will hit that faster than you expect.

---

## Data sources and their sharp edges

Each of these cost real debugging time. They're handled in the code; this is so you know why.

**Roman's ephemeris has a hard start.** Horizons has nothing for NAIF `-211` before
`2026-Aug-30 11:59:09 TDB` — 33 minutes after liftoff. Requesting anything earlier returns an
error string, not an empty table.

**Roman's ephemeris has a moving end.** It is a short-arc solution that JPL re-issues as
tracking data arrives. When this was written the arc ended `2026-Oct-12`. A naive fetcher that
asks for "launch → today + 120 days" fails outright the moment it passes the arc's end.
`scripts/lib/horizons.mjs` parses the coverage window out of the error text and retries inside
it, and the UI surfaces a warning when the plotted path had to be truncated.

**Horizons' default reference plane is Ecliptic of J2000.0**, not the equatorial ICRF frame.
Verified by checking that the Sun's geocentric Z stays near zero (~-9,000 km out of 1.5×10⁸).
Everything — spacecraft, Sun, the computed L2 point — is fetched in that one frame. Mixing
frames here produces a plot that looks plausible and is wrong.

**Horizons stamps rows in TDB, which runs ~69 s ahead of UTC.** At L2 that is a few km. In
low Earth orbit at 7.6 km/s it put Hubble 525 km from where its timestamp said. The client
asks for `TIME_TYPE=UT`.

**Fermi is not in Horizons**, and its two-line elements are in the TEME frame. `scripts/lib/tle.mjs`
undoes precession since J2000 and tilts by the obliquity; `npm run check:tle` runs Hubble's own
elements through that code and compares with Horizons' Hubble — 0.3 km apart when written.
CelesTrak can answer a repeat request with **HTTP 500 and a valid body**, so elements are judged
by the body, not the status code.

**L2 is computed, not hardcoded.** It sits on the anti-Sun line at 1.00038% of the Sun's
current distance, derived from the live Sun vector, so it stays correct as Earth moves between
perihelion and aphelion. Hardcoding 1.5 million km introduces a ~25,000 km seasonal error.

**There is no public live telemetry for Starship.** Launch timing, status, pad and mission come
from Launch Library 2 and are live. The ground track drawn in the *Ground track* view is a
**planned** trajectory computed from the launch site and orbital inclination. The UI says so
rather than implying a downlink exists.

**The launches are reconstructions, not recordings.** Launch Library publishes event times for each
flight (engine cutoff, separation, landing burn, …), normally as planned beforehand. A flight model
(`src/flight/trajectory.js`) works out the height and speed that fit those times from published thrust,
estimated empty weights and the air's drag. The readout says "computed, not telemetry", and shows "—"
where nothing published fixes a figure.

---

## What's real and what's illustrative in the 3D view

Being clear about this is the difference between a data visualisation and a screensaver.

**Real:** spacecraft positions, trajectory paths, the Sun direction, the L2 point, the
Sun–Earth–L2 axis, the Moon's position and phase, Starship's orbital ground-track geometry, and
the sky: every star brighter than magnitude 7.5 (about 25,500, from ESA's Hipparcos catalogue) in
its true place, brightness order and colour, over NASA's map of the Milky Way.

**Illustrative:** the telescopes are drawn at one shared scale, about 6,000× life size (at true
scale Webb's 6.5 m mirror is far below one pixel at a 1.2-million-km viewing distance). Webb is
NASA's own 3D model with finishes chosen to look like photographs of it; the others are built
by hand to published overall sizes, with layout and finishes taken from photographs and fittings
placed by eye. Each holds its real Sun-facing attitude, but its roll
about the Sun line is a fixed choice, not the current pointing. The sky is much brighter than an
eye or camera would see it beside a sunlit spacecraft. Behind the rocket models, the sky's angle
is chosen for the view; in *Launch* and *Ground track* it is the sky at the launch time.

**In a launch:** the Sun, the stars and the land below are where they were at that moment, so a
pre-dawn launch is dark and its first stage can climb into sunlight. Pads, landing sites, the nearby
coast, smoke and most payloads are simplified stand-ins, and rockets stay visible in Earth's shadow.
The note at the foot of each rocket page says which of these applies to the mission being flown.

**Real but not live:** Earth imagery is NASA Blue Marble (Dec 2004), Black Marble 2016 city
lights and a static cloud composite — real geography, not today's weather. Its pixels are 10 to
20 km across, so detail finer than that, in the views from low orbit, is generated.

The UI states the exaggeration factor on the location cards.

---

## Further docs

- `CLAUDE.md` — working notes for Claude Code: invariants, platform gotchas, how to verify a change.
- `HANDOFF.md` — current state, verification status, and the task queue.

## Project layout

```
.github/workflows/deploy.yml   fetch → build → GitHub Pages
.github/workflows/next-refresh.yml  the 30-minute timer between refreshes
scripts/
  lib/horizons.mjs             JPL Horizons client; coverage-window clamping lives here
  lib/tle.mjs                  CelesTrak elements + SGP4, TEME → ecliptic J2000 (Fermi)
  lib/orbit.mjs                period, perigee, apogee, inclination measured from an arc
  fetch-telescopes.mjs         JWST (-170), Roman (-211), Euclid (-680), Hubble (-48), Chandra (-151),
                               TESS (-95), Sun (10), Moon (301), Fermi (NORAD 33053) → telescopes.json
  check-tle-frame.mjs          live cross-check of the Fermi frame conversion
  fetch-spacex.mjs             Launch Library 2: Falcon 9, Falcon Heavy, Starship → spacex.json
  fetch-news.mjs               Spaceflight News API → news.json
  make-seed.mjs                regenerates the committed seed snapshot
  build-sky.mjs                star catalogue + Milky Way map → public/sky/ (run by hand)
  test-flight.mjs              offline checks on every launch the page can fly
  screenshot.mjs               headless render + smoke assertions (npm run shots)
public/data/*.json             the static snapshots the page reads
public/sky, textures, models   real stars, Milky Way, Earth and Moon images, NASA's Webb model
src/
  main.js                      data loading, panel rendering, tab + countdown logic
  styles.css                   the whole interface
  launchControls.js            the controls over a launch: chapters, pace, cameras, mission, free look
  engineSound.js               engine noise, synthesised, off until asked for
  flight/
    missions.js                which launches can be flown, and their event times
    trajectory.js              the flight model: climb, boostback, re-entry, landing
    program.js                 chapters: how the show's time maps to the mission's
  scene/
    common.js                  Earth, Moon, labels, thick lines, bloom, env map, overlay pass
    textures.js                loads the maps, unpacked off the main thread
    sky.js                     the real stars and Milky Way, and their turn into Earth-fixed axes
    craftKit.js                foil, solar cells, panels and shapes the hand-built telescopes share
    craftLight.js              what a telescope reflects up close, and the shadows it casts
    models.js                  Roman and Euclid models, a stand-in Webb, Sun-facing attitude
    webb.js                    NASA's detailed Webb model, its finishes and reflections (lazy)
    orbitModels.js             Hubble, Chandra, TESS, Fermi models
    rockets.js                 Falcon 9, Falcon Heavy, Starship models, in parts that move
    SpaceScene.js              all seven telescopes in one scene, Earth at true size, zoomable
                               from a close-up of Hubble out past L2
    RocketScene.js             the rocket tabs' three views: launch, model, ground track
    flight/
      FlightScene.js           draws a launch at any moment of it
      shots.js                 the director's cut, and the other cameras
      skyEarth.js              sky, sea and land from the pad to orbit, in one shader
      plume.js, smoke.js       flames, clouds and trails
      sites.js, cargo.js       pads, landing zones and drone ship; what rides on top
```

### Implementation notes worth knowing before you edit the scenes

- **Thick lines need `Line2`.** `THREE.Line` ignores `linewidth` on nearly every platform
  (ANGLE/D3D clamps it to 1px). `LineMaterial.resolution` must be updated on every resize or
  the widths go wrong.
- **Metals need an environment map.** A `metalness: 0.9` material lit only by directional
  lights renders essentially black — there is nothing for it to reflect. `createSpaceEnvironment`
  bakes a tiny procedural sky into a PMREM cubemap. Removing it turns the Starship stack into a
  silhouette.
- **`modelMatrix` is not available in Three's fragment shader prefix**, only the vertex one.
  World position has to be passed as a varying.
- **The camera view is offset 15% to the right on desktop** so the scene clears the reading
  panel, and `frameObjects` compensates the camera distance by `0.5 / (0.5 - bias)`. Without
  that compensation the subject simply slides out of frame.

---

## Adjusting the refresh rate

Every refresh ends by starting a timer (`.github/workflows/next-refresh.yml`), and the timer starts
the next refresh. The time between them is the wait timer of the `refresh-timer` environment, in
**Settings → Environments**: 30 minutes. Less than that would go over Launch Library's free limit of
15 requests an hour with only a few extra runs. To stop, disable **Next refresh** on the Actions tab.

GitHub's own schedule, in `deploy.yml`, is the backup that restarts the chain if it breaks. It can't
set the pace: asked for every 30 minutes, it ran about every 6.5 hours over 60 runs between
17 November and 24 December 2026, and once not for 19 days.

GitHub switches a workflow with a schedule off after 60 days without activity in the repository. If the
"updated … ago" label stops moving, look for that on the Actions tab first.

## Licence and attribution

Not affiliated with NASA, ESA, CSA, STScI or SpaceX. Data from JPL Horizons (public domain),
CelesTrak (orbital elements for Fermi),
The Space Devs' Launch Library 2 and Spaceflight News API (free, community-funded — they take
[Patreon support](https://www.patreon.com/TheSpaceDevs)).

Images and models: Milky Way from NASA/Goddard Scientific Visualization Studio's
[Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851), made from ESA Gaia DR2; stars from the ESA
Hipparcos Catalogue; Moon from NASA's CGI Moon Kit (Lunar Reconnaissance Orbiter); Webb model from
NASA 3D Resources; Earth from NASA Blue Marble and Black Marble.
