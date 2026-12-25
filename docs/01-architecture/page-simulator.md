# PageSim as a Page Simulator

| | |
| --- | --- |
| Status | **Current** as of 2026-12-25. The terminal conditions and the terminal lens are built and gated, through DoD-AFT-10A-06 in the root repository. Bombadil exploration through the external driver is built and runs locally. Laya as a learner is a measured spike, not part of any gate. |
| Code | [`tests/fixtures/terminal-conditions.js`](../../tests/fixtures/terminal-conditions.js), [`terminal-laws.js`](../../tests/fixtures/terminal-laws.js), [`terminal-lens.js`](../../tests/fixtures/terminal-lens.js), [`scripts/bombadil/terminal-driver.mjs`](../../scripts/bombadil/terminal-driver.mjs), [`tests/bombadil/terminal.external.ts`](../../tests/bombadil/terminal.external.ts) |
| Related | [Bombadil property testing](../08-testing/BOMBADIL_PROPERTY_TESTING.md) · [Astro host and islands](astro-host-and-islands.md) |

The *Sim* in PageSim means simulator. Every Astro page and island should be reachable through a test
page. PageSim drives that page under simulated **terminal conditions** and observes its HTML, CSS and
JavaScript behaviour in all three browser engines: WebKit, Chromium and Gecko (Firefox).

## 1. Terminal conditions

A terminal condition is one combination of:

- engine;
- device, from the ERB-05 registry in `js/device-registry.js`;
- orientation;
- position (geolocation);
- sensor readings: device motion (the accelerometer) and device orientation (tilt).

`terminalCondition()` builds one condition. `terminalMatrix()` builds the default matrix: three devices
(`iphone-16-pro`, `ipad-air-11`, `desktop-standard`) × two orientations, per engine. `contextOptions()`
turns a condition into Playwright context options.

Each condition records its **fidelity**: what the engine emulates, so a run never claims more than it
drove.

| Value | Meaning |
| --- | --- |
| `native` | The engine emulates it, for example Chromium's DevTools device-orientation override. |
| `synthetic` | PageSim dispatches a DOM event (`devicemotion`, `deviceorientation`) that the page cannot tell apart from a real one. |
| `absent` | The engine cannot give it, for example `isMobile` in Firefox. The option is dropped and the gap recorded. |
| `off` | The condition does not ask for it, for example touch on a desktop. |
| `viewport` | Orientation comes from the viewport's aspect ratio. |

Measured per engine (Playwright 1.64.1):

| | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| mobile | native | absent | native |
| touch | native | native | native |
| geolocation | native | native | native |
| motion | synthetic | synthetic | synthetic |
| tilt | native | synthetic | synthetic |

Native motion is synthetic in every engine. Chromium's native motion path needs the accelerometer,
linear-acceleration and gyroscope overrides together, and setting them replaces the orientation reading
with nulls.

A test page reports what it observes through probe attributes on its root:

- `data-viewport` and `data-orientation`;
- `data-pointer`: coarse on touch, fine otherwise;
- `data-position`;
- `data-motion` and `data-tilt`.

The page ignores null sensor readings. The probe is one module, `mcard-studio`'s `installTerminalProbe`
(`src/membrane/workbench/terminalProbe.ts`). It describes each reading as data and marks the root with
`data-terminal-probe`, which is how the lens finds a probed page. All three test pages carry it:
`aft-epoch-harness`, `cp03-harness` and `dp-drag-surface`. Each page's viewport meta is what makes mobile
widths real.

## 2. The terminal as a lens

PageSim's code follows the declarative UI patterns in the vault's notes. The terminal is a **lens** on
the page:

- **get** ([`terminal-lens.js`](../../tests/fixtures/terminal-lens.js)) is the forward view: the page's
  own readings, as a frozen object.
- **put** is the backward update. It applies a declarative change such as `{ motion: { x, y, z } }`,
  `{ viewport }`, `{ position }` or `{ tilt }`, then waits for the readings to settle.

A lawful lens satisfies three laws ([`terminal-laws.js`](../../tests/fixtures/terminal-laws.js), pure
functions that Node and Bombadil both load):

| Law | Statement | Checked by |
| --- | --- | --- |
| PutGet | `get(put(p, c))` agrees with `c` on every field `c` sets; the page observes what was set | `putGetViolations` in the Playwright spec and the `putGet` Bombadil property |
| GetPut | `put(p, get(p))` leaves `get(p)` unchanged; re-asserting the readings is a no-op | `sameView` in the `getPut` Bombadil property (the `Reassert` action) |
| PutPut | `put(put(p, c1), c2) = put(p, c2)`; the last change wins | implied by PutGet at every step |

`put` applies position first. A test page reads its position once, at load, so a position change
reloads the page; applying the viewport and sensors afterwards keeps GetPut lawful. All tilts on a page
go through one DevTools session, because Chromium refuses a second session's override of a sensor that
is already overridden. Bombadil found both of these defects on its first exploration run; the fixed
Playwright matrix never found them.

## 3. Two ways to drive a page

**A fixed matrix.** [`tests/features/aft/terminal-conditions.spec.js`](../../tests/features/aft/terminal-conditions.spec.js)
drives the epoch harness under every condition of the default matrix in whichever engine the run uses.
It asserts what the page observes and holds PutGet, and checks that the MPA unload still stops the
decode. Then it writes `aft-terminal-conditions-<engine>.json` with what the page reported. The root
gate's DoD-AFT-10A-06 drain witness runs it in all three engines.

[`tests/features/aft/terminal-pages.spec.js`](../../tests/features/aft/terminal-pages.spec.js) does the
same for every other probed test page (`TEST_PAGES`: `cp03-harness` and `dp-drag-surface`). It holds
PutGet and the pointer reading, requires no page error, and writes `aft-terminal-pages-<engine>.json`.
That is 12 runs per engine. On its first run, Chromium's mobile emulation showed `dp-drag-surface` laid
out 462 px wide on a 393 px phone held upright: the ZX SVG stage had a fixed 460 px width plus its
border. Studio now lets the stage shrink to its container (`width: 100%`, `max-width: 460px`,
`box-sizing: border-box`); `toSvgCoords` already scales pointer positions by the rendered size. Firefox
has no mobile emulation and WebKit did not widen the layout, so only Chromium showed it.

**Production pages.** The detached PWA's production pages (`/`, the Studio workbench, plus `/console/`
and `/workbench/`) carry no test probe. Production code should not carry test code, so PageSim installs
its own probe instead. [`tests/fixtures/terminal-probe.js`](../../tests/fixtures/terminal-probe.js)
(`installInjectedProbe`) runs as a Playwright init script before the page's scripts. It reports the
same readings on the document element, with the same marker, so the lens reads every page alike and
the same laws hold both probes to one contract. Chromium and WebKit run init scripts before the
document element exists, so the probe waits for it there.

[`tests/features/aft/terminal-app-pages.spec.js`](../../tests/features/aft/terminal-app-pages.spec.js)
drives the three pages under the default matrix (18 runs per engine). It holds PutGet and the pointer
reading and requires no page error.

Every terminal spec also checks **fit** (`fit` in `terminal-probe.js`): the page must not scroll
sideways. Visible elements that a clipping container cuts off at the right edge are recorded as
`clipped` in the evidence, for review rather than failure. On 2026-12-25 all three engines recorded the
same layout finding. On an iPhone 16 Pro held upright, the home page's "Storage Service Nodes" and
"Computational Service Nodes" cards reached 413 px on a 393 px screen and were cut off: their grid
forced a 360 px minimum column. A separate measurement found the hero title white on
`rgb(248,250,252)` in the light colour scheme, a contrast ratio of 1.05:1, because the welcome view
hard-coded the dark theme's colours. Studio fixed both:

- the grid now uses `minmax(min(360px, 100%), 1fr)`;
- the welcome view's text colours are theme tokens, keeping the old values as fallbacks.

The hero title now measures 17.06:1 in light and 10.38:1 in dark, and nothing is clipped in any engine.

**Adaptive exploration.** Bombadil's external driver protocol lets PageSim be the driver.
[`scripts/bombadil/terminal-driver.mjs`](../../scripts/bombadil/terminal-driver.mjs) is a Moore machine
over the page:

- **update** is one interpreter (`ACTIONS`) of declarative actions: `Rotate`, `SetPosition`, `Motion`,
  `Tilt`, `Reassert`, `Reload` and `Click`. `Click` targets are buttons only; following a link would
  leave the test page, and navigation is the browser driver's work;
- **expose** reports one immutable state per step: the terminal as the page reads it, the change the
  last action asked for, the readings before it, the page's clickable test ids, and any page errors.

The specification [`tests/bombadil/terminal.external.ts`](../../tests/bombadil/terminal.external.ts)
reads that state as a position of the page's polynomial interface. It derives the available actions,
the directions, from the state: the terminal changes plus a `Click` for each listed test id. Its
properties are the lens laws, a probe-present check, no page errors, and witnesses that both
orientations were reached. Bombadil fills the generated leaves (floats and integers in fixed ranges),
explores, and shrinks a violation to a short replay.

```bash
TKN_WEB_BUILD_DIR=…/mcard-studio/dist-pwa-test npm run bombadil:terminal -- --engine webkit --device ipad-air-11 --orientation landscape
TKN_WEB_BUILD_DIR=…/mcard-studio/dist-pwa-test npm run bombadil:terminal:planted -- --engine firefox
```

The external driver reaches WebKit, which none of Bombadil's own drivers can. The planted run is the
negative control: the driver applies a distorted motion reading but reports the change it was asked
for, and the run passes only when Bombadil reports PutGet violated.

**Hosted pages.** Studio's server-rendered pages need the hosted Studio server.
[`tests/features/aft/terminal-hosted-pages.spec.js`](../../tests/features/aft/terminal-hosted-pages.spec.js)
drives `/catalog/`, `/mcard-library/`, `/navigate?scope=aft-spa` and `/pcard/render/mermaid` with the
injected probe (24 runs per engine), and skips itself when no server is given. Studio's dev-only
harnesses (`parts-gallery`, `zen-harness`, `flux-panel`) answer 404 in a production build, so they are
not hosted pages. The card routes need a seeded workspace. To run the spec, start Studio's production
server and point `TKN_STUDIO_ORIGIN` at it:

```bash
(cd ../mcard-studio && npm run build && HOST=127.0.0.1 PORT=4330 MCARD_DATA_ROOT=$(mktemp -d) MCARD_DISABLE_INPROCESS_WS_SERVER=true node scripts/start-server.mjs) &
TKN_STUDIO_ORIGIN=http://127.0.0.1:4330 npx playwright test tests/features/aft/terminal-hosted-pages.spec.js
```

The three route specs share one interpreter,
[`tests/fixtures/terminal-routes.js`](../../tests/fixtures/terminal-routes.js) (`simulateRoutes`). A spec
names its routes, where they are served and whether PageSim injects the probe, and the interpreter
holds the same checks for every route.

`fit` records an element as cut off only when it reaches past the left or right edge and the user
cannot reach it:

- content inside a sideways-scrolling container is reachable;
- content inside a visually hidden container (the 1 px screen-reader pattern) is not shown at all.

Screen readings also refresh on `load`, because Firefox can run the injected probe before the viewport
settles.

On 2026-12-25 all three engines recorded the same hosted findings, all on an iPhone 16 Pro held
upright. Studio fixed all three, and nothing on a hosted page is now cut off in any engine:

- **`/navigate`.** The navigation surface was wider than the phone and shifted left, cut off at both
  edges. The card-embed shell centred it with flex `center`, which spills a too-wide child past both
  edges. The shell now uses `safe center`, its child is capped at the terminal, and long tokens such
  as the marking hash wrap.
- **`/pcard/render/mermaid`.** The PCard frame reached 435 px, cutting off its VCard badge and code
  block. The route's container now has `max-width: min(1000px, 100%)` (and `PCardView`'s
  `min(900px, 100%)`), and the renderer bridge's header rows wrap.
- **`/mcard-library/`.** The facet button row ran off the right edge (400 to 608 px). It now wraps.

**Errors belong to their document.** The `noPageErrors` property judges only errors the current
document raises. An error that arrives between a main-frame navigation request and the next document's
commit belongs to the document being torn down. The driver reports it as a teardown error, on stderr
and as `teardownErrors` in the state, and does not judge it. On 2026-12-25 WebKit, and only WebKit,
raised such errors on the production pages (37 on `/console/` in one 45-second run), when a reload
landed while a page was fetching its startup assets.

These are not app defects. The app handles those fetches (`hydrateSeedCas` awaits each one inside
try/catch). A minimal page shows the cause:

- with a fetch awaited inside try/catch and a reload during the transfer, WebKit under Playwright
  reports 8 page errors, while Chromium and Firefox report none;
- with the rejection handler attached directly (`.then(onFulfilled, onRejected)`), no engine reports
  anything;
- aborting the fetches on `pagehide` does not change WebKit's report.

Classifying them as teardown errors is therefore the fix.

Measured on 2026-12-25 (60-second runs, iPhone 16 Pro, portrait start):

| Engine | Actions applied | Not applied | Violations |
| --- | --- | --- | --- |
| Chromium | 189 | 0 | none |
| Firefox | 175 | 0 | none |
| WebKit | 182 | 0 | none |
| planted (WebKit) | — | — | `putGet`, as intended |

## 4. Who explores, who steers, who judges

- **Bombadil explores.** It generates actions, checks properties and shrinks failures.
- **A learner steers, never judges.** It may change which actions are tried: Bombadil 0.9.0's
  `fuzz --weights` takes per-state action weights. A learner may also triage a failure. It never turns
  a failure into a pass. Laya, an open-source typed-decision model, was measured as a triage learner;
  see the root [Bombadil architecture page](https://github.com/bkoo/MCard_TDD/blob/main/docs/architecture/bombadil-property-based-ui-verification-across-four-estates.md).
  Antithesis Quest is not used, because it uploads traces off the machine.
- **CLM triplets judge.** A failure Bombadil finds and shrinks becomes a fixed Balanced case in a gate
  triplet. Any learned weights or model checkpoint in a gate path is pinned by hash.

## 5. Limits

- Firefox has no mobile emulation; `isMobile` is dropped and recorded as `absent`.
- No engine gives native device motion under Playwright; motion is synthetic everywhere.
- A test page reads its position at load, so `SetPosition` reloads the page and restarts its work.
- Bombadil's BiDi driver (Firefox) cannot run fuzzing campaigns or shrink violations yet, and Firefox
  history navigation can time out during state capture (logged as a retry).

## 6. Theory sources

The patterns come from these StudyNotes (in the DataVault, not in this repository):

- *Double Operadic Theory for Declarative UI*: polynomial interfaces, lenses, generalized Moore machines.
- *Declarative Dragging and Dragology*: positions as immutable object states, speculative rendering.
- *Spencer Breiner, Polynomial Interfaces*: positions and directions, free monads and cofree comonads as
  finite runs and infinite interaction trees.

A Bombadil trace is a finite run (a free-monad path) through the page's interaction tree (its cofree
comonad). A shrunk failing path is the fixed case that a triplet keeps.
