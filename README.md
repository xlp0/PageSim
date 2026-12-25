# PageSim

PageSim is the PKC responsive test workbench, page simulator and four-modality MCard browser. As a page simulator it drives each test page under simulated terminal conditions (engine, device, orientation, position and sensor readings) in WebKit, Chromium and Firefox; see [PageSim as a Page Simulator](docs/01-architecture/page-simulator.md). Clone [xlp0/PageSim](https://github.com/xlp0/PageSim) for standalone development. In the `MCard_TDD` workspace, its checkout directory is `PageSim/`.

| Field | Value |
| --- | --- |
| Audience | Developers, architects, QA engineers, and operators working on PageSim in standalone or `MCard_TDD` monorepo mode |
| BMAD Owner | Product Manager (`bmad-agent-pm`), Architect (`bmad-agent-architect`), and Tech Writer (`bmad-agent-tech-writer`) |
| Source of Truth | [`package.json`](./package.json), [`ws-server.js`](./ws-server.js), [`astro.config.mjs`](./astro.config.mjs), and [`src/net/workbench-net.yaml`](./src/net/workbench-net.yaml) |
| Consensus Kernel | `clm-kernel@0.0.34` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.34'`, `DEFAULT_CLM_KERNEL_VERSION = '0.0.34'`; tracking active `clm/` workspace `0.0.35`) |
| Drift Gates | `npm run check:net`, `node scripts/check-package-source-parity.mjs`, `npm run docs:check`, and `npm run build` |

## Quick Start and Port Map

Run these commands from the PageSim repository root.

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3000/responsive-lab.html` in Chromium, Firefox, or WebKit. Visiting `http://localhost:3000/` redirects automatically to `/responsive-lab.html`, while `http://localhost:3000/?noredirect=1` opens the single-page 4-modality MCard viewer directly.

| Port | Owner / Command | Purpose |
| --- | --- | --- |
| **`3000`** | `npm start` or `npm run ws-server` (`node ws-server.js`) | Default Express API, WebSocket `/ws/`, and built Astro SSR middleware port (`PORT` overrides) |
| **`4322`** + **`3000`** | `npm run dev` (`astro dev --port 4322 & node ws-server.js`) | Parallel Astro dev server on `4322` plus Express API/WS server on `3000`. Port `4322` avoids colliding with external Lab target port `4321` |
| **`3001`** | `npm test` / `npx playwright test` (`TEST_PORT=3001`) | Isolated Playwright test server port with temporary `MCARD_DB_PATH` |
| **`4321`** | External target under test (optional) | Default external local target port selectable via `?target=http://localhost:4321/` |
| **`8765:3000`** | `docker-compose.yml` | Host-to-container port mapping when running the containerized `ws-server.js` image (`EXPOSE 3000`) |

---

## Core Roles and Surface Boundaries

`PageSim` operates as **Estate 3 (Submodule 3)** of the `MCard_TDD` four-estate workspace (`ULR-01`). It maintains a strict boundary between the **workbench** and **targets under test**.

1. **Responsive UI Lab Workbench (`/responsive-lab.html`, Place `p_page_responsive_lab`)**
   Hosted by [`src/pages/responsive-lab.astro`](src/pages/responsive-lab.astro) (`astro@7.4.2`, `@astrojs/node@11.1.9` middleware, `@astrojs/preact@6.1.1`, `preact@11.1.0`) with 8 Preact islands (`BombadilDashboardIsland` deferred with `client:visible`). Certifies a chosen target URL across 12 built-in device presets (`js/device-registry.js`), 2D orientation swap (`INV-RVP-01`), parametric `data-frame-style` bezels (`INV-SSG-GEOM`), scale-free interaction capture (`[0.0, 1.0]`, `INV-ERB-02`), 5-step guided SPA Petri net verification, Bombadil runner handles, Triad persistence, and deterministic Playwright replay.
2. **Targets Under Test (Distinct from the Workbench)**
   - **Approved SPA Target** at [`/tests/fixtures/spa-test-target.html`](tests/fixtures/spa-test-target.html) modeled by [`tests/fixtures/spa-test-target.graph.json`](tests/fixtures/spa-test-target.graph.json) (`spa-test-target-net`).
   - **MPA Candidate** at `/index.html` when embedded inside `#mission-control-iframe`.
   - **Cross-Origin and Policy Probe Fixtures** (`/tests/fixtures/probe-target.html`, `/tests/fixtures/no-probe-target.html`, and blocked cross-origin targets).
3. **Single-Page 4-Modality MCard Content Browser (`/?noredirect=1`, Place `p_view_index_mcard_viewer`)**
   Powered by [`server/mcard-api.mjs`](server/mcard-api.mjs), [`server/mcard-modality.mjs`](server/mcard-modality.mjs) (`clm-kernel@0.0.34` via `clm-kernel/primitives` and `clm-kernel/browser` subpaths, supporting `KC-15`'s 95-type dictionary and compound extensions such as `.excalidraw.json`, `.mcard.petri.json`, `.url.txt`, `.jsx`, `.sh`, `font/*`, and `application/3d-obj`), [`schemas/crd_landing_viewport.schema.json`](schemas/crd_landing_viewport.schema.json), and [`js/landing-page-mcard.js`](js/landing-page-mcard.js). Verifies raw bytes in the canonical 3-table SQLite Triad (`card`, `handle_registry`, `handle_history`) and renders `media`, `document`, inert `code` (`data-execution="inert"`), and sandboxed `webapp` payloads.

---

## CLM Petri Net, Three Hash Domains, and PenPot Scope

- **Page-as-Place and Functional-Link-as-Transition.** Workbench routes (`38` Places, `85` Transitions in [`src/net/workbench-net.yaml`](src/net/workbench-net.yaml)) and SPA target views map Pages to `PlaceMCard` nodes (`clm://type/view/...` and `clm/views/petri/v1`, kept separate from `mcard:route:/...` and `mcard:target:/...` handles in `urn:gqc:net-bindings:v1`) and Functional Links to `TransitionMCard` edges producing `FiringReceiptMCard` receipts. Petri net validation and trace replay consume `ADR-014` (`KC-18`) host-free capability subpaths (`clm-kernel/petri` and `clm-kernel/store`), verified alongside `KC-01`/`KC-02` SQLite `runConsumerConformance` in [`tests/unit/clm-kernel-024-contracts.test.mjs`](tests/unit/clm-kernel-024-contracts.test.mjs). Invalid target transitions enter `p_error_modal` (`p_spa_missing_transition`) and require explicit recovery (`t_spa_recover_overview`).
- **Closed `responsive_test_run:v1` Schema.** `urn:mcard:schema:responsive_test_run:v1` stays closed at 12 keys (`js/harness/recorder.js` stamps `lab.clmKernel: '0.0.33'`, while historical `0.0.10` records remain readable without rewriting). Navigation receipts attach via a separate `urn:gqc:navigation-run-link:v1` MCard (`nav_run_link_<runHash>`), and interrupted captures persist as `urn:gqc:interrupted-capture:v1`.
- **Three Distinct Hash Domains.**
  1. **Triad Blake3** in [`server/mcard-api.mjs`](server/mcard-api.mjs) via `clm-kernel@0.0.34` (`clm-kernel/primitives` `computeHash`, sole server MCard and receipt authority).
  2. **Browser Compatibility Hash** in [`public/js/mcard-kernel/compat.js`](public/js/mcard-kernel/compat.js) (Web Crypto SHA-256 used by `/fiber-inspector.html` and `/fiber-conformance.html`).
  3. **PenPot Graph Hash** in [`scripts/penpot-zip.mjs`](scripts/penpot-zip.mjs) (build-time SHA-256 over `design/landing-navigation.penpot` for `js/nav.js` drift checks).
- **PenPot Scope.** [`design/landing-navigation.penpot`](design/landing-navigation.penpot) compiles PageSim's own navigation bar into [`js/nav.js`](js/nav.js). Assessing an external PenPot MPA target in Responsive UI Lab is **Optional / Deferred** pending Product Manager approval and live Playwright verification.
- **Stack Note.** Earlier statements saying `PageSim` did not adopt Astro or Vitest are **superseded for Astro** (`astro@7.4.2` + Preact `11.1.0` islands are active), while **Vitest remains un-adopted** for `PageSim` itself (with a single private tool-local Vitest exception scoped strictly to `tools/ui-verify/`). `node:test` and Playwright remain canonical.

---

## Verification Commands

```bash
npm run check:net
npm run check:explorable-gui
npm run check:bombadil-nets
node scripts/check-package-source-parity.mjs
npm run docs:gen-net
npm run docs:check
npm run stageshow:check-css
npm run stageshow:sweep -- --strict
npm run build
npm run test:unit
npm run check:playwright-discovery
npm run test:smoke
npm run test:components
npm run test:features
npm run test:smoke:cross-browser
npm run test:responsive
npm run test:replay
npm run test:conformance
npm run bombadil:docker
```

---

## Sprint Programs

| Program | Directory | Scope | Status |
| --- | --- | --- | --- |
| **Program SMO** (`SMO-00..05`) | [`docs/sprints/01-architecture/`](docs/sprints/01-architecture/INDEX.md) | Submodule modularity, 3-table SQLite Triad, 4-modality MCard browser (historical `clm-kernel@0.0.10` baseline, now `0.0.33`) | Graduated |
| **Program ERB** (`ERB-00..06`) | [`docs/sprints/08-testing/`](docs/sprints/08-testing/INDEX.md) | Viewport stage, ring buffer, membrane normalization, Triad test-run persistence, Playwright replay, 15-check conformance | Graduated |
| **Program GQC** (`SPRINT-GQC-00..07`) | [`docs/sprints/programs/gqc/`](docs/sprints/programs/gqc/INDEX.md) | Petri net verification, Astro 7 + 7 Preact islands, SPA target workbench, Layer 1/Layer 4 `NetMCard` + `FiringReceiptMCard` Triad persistence, performance baselines, and living docs gate (`npm run docs:check`) | Graduated (`2026-11-18`) |
| **Program BPV** (`SPRINT-BPV-00..07`) | [`docs/sprints/programs/bpv/`](docs/sprints/programs/bpv/INDEX.md) | Bombadil `0.7.10` property verification, page-state contract, explorable GUI checks, trace-to-net replay, and local Docker nightly scheduler | Graduated (`2026-11-18`) |
| **Program SSG** (`SPRINT-SSG-00..08`) | [`docs/sprints/programs/ssg/`](docs/sprints/programs/ssg/INDEX.md) | StageShow `1.1.1` device frames and craft (`tools/stageshow/`, `.agents/skills/stageshow/`), Bombadil runner dashboard (`8th` island), `12` built-in device presets, responsive tiers, and Shadow DOM portal showcase | Graduated (`2026-11-20`) |
| **Program SLC** (`SPRINT-SLC-00..04`) | [`docs/sprints/programs/slc/`](docs/sprints/programs/slc/INDEX.md) | Post-SSG local cleanup: retired `k8s/`/ArgoCD/Grafana collectors, legacy example games, `app.astro` Mission Control, Redux stores and packages, and `routes/auth.js` (`/api/auth`) | Graduated (`2026-11-20`) |
| **Program DCI** (`SPRINT-DCI-00..05`) | [`docs/sprints/programs/dci/`](docs/sprints/programs/dci/INDEX.md) | Declared reach, closed navigation, and interface state: safe grouped/filterable sprint registry, zero-script `WorkbenchNav` + `page-place-without-link` net rule, linkable Lab URL parameters, stage/recorder refusal reasons, and in-page dialogs (`clm-kernel@0.0.33`) | Graduated (`2026-11-26`) |

All five post-SSG local cleanup items from [`docs/sprints/programs/ssg/ssg-local-backlog.md`](docs/sprints/programs/ssg/ssg-local-backlog.md) were executed in **Program SLC**, and `clm-registry.yaml` projections refresh via `node scripts/pull-registry-projection.mjs`. Workspace UI-craft skills live under `.agents/skills/stageshow/` (StageShow `1.1.1`, `UPSTREAM.json`-pinned) and `.agents/skills/impeccable/` (`v4.13.16`, `Operate`-mode Declarative UI alignment for umbrella `EPIC-AFT` React-free SPA+MPA verification).

---

## Documentation Directory (`docs/`)

See **[`docs/INDEX.md`](docs/INDEX.md)** and **[`docs/README.md`](docs/README.md)** for full navigation.

| Tier | Category | Key Guides | Entry Point |
| :---: | :--- | :--- | :--- |
| **00** | **Getting Started** | Onboarding, 5-minute setup, port map, interactive lab controls | [docs/00-getting-started/](docs/00-getting-started/README.md) |
| **01** | **Architecture** | [PageSim Architecture](docs/01-architecture/landing-page-architecture.md), [Astro Host and Islands](docs/01-architecture/astro-host-and-islands.md), [Workbench Net](docs/01-architecture/workbench-net.md), [Page Simulator](docs/01-architecture/page-simulator.md), [Universal 4-Modality MCard Browser](docs/01-architecture/UNIVERSAL_MCARD_BROWSER_ARCHITECTURE.md) | [docs/01-architecture/](docs/01-architecture/README.md) |
| **02** | **Authentication** | Unified CSP without `unsafe-eval`, privacy redaction (`INV-PRV-01`); legacy `/api/auth` retired in `SLC-04` | [docs/02-authentication/](docs/02-authentication/README.md) |
| **03** | **Data Management** | Canonical SQLite Triad (`card`, `handle_registry`, `handle_history`), `clm-kernel@0.0.34`, 6-sample corpus | [docs/03-data-management/](docs/03-data-management/README.md) |
| **04** | **Networking** | WebRTC P2P mesh, WebSocket `/ws/` signaling on port `3000`, SSRF membrane guards | [docs/04-networking/](docs/04-networking/README.md) |
| **05** | **State Management** | `lab-runtime.js` coordinator, Astro Preact island state, 20-pair `RecordingStateMachine` | [docs/05-state-management/](docs/05-state-management/README.md) |
| **06** | **Components** | Preact islands, Responsive Lab ES modules, CLM Three Sets framework, 3D Theater | [docs/06-components/](docs/06-components/README.md) |
| **07** | **Deployment** | Docker (`EXPOSE 3000`, compose `8765:3000`), local Bombadil compose, R2 storage, CI gates | [docs/07-deployment/](docs/07-deployment/README.md) |
| **08** | **Testing** | `node:test` unit suites, Playwright `smoke`/`components`/`features` projects, replay, conformance, Bombadil `0.9.0` exploration in Chromium and Firefox, and terminal exploration in all three engines through the external driver ([Bombadil property testing](docs/08-testing/BOMBADIL_PROPERTY_TESTING.md)) | [docs/08-testing/](docs/08-testing/README.md) |
| **09** | **Performance** | [GQC-06 SPA and Island Baselines](docs/09-performance/gqc-06-spa-and-island-baselines.md), place byte budgets, Grafana Faro/Loki | [docs/09-performance/](docs/09-performance/README.md) |
| **10** | **Project Management** | BMAD ownership, agile workflows, epics, and stories | [docs/10-project-management/](docs/10-project-management/README.md) |
| **11** | **Standards** | CSS token contracts (`tokens.css`, `semantic-tokens.css`), clean-room and documentation gates | [docs/11-standards/](docs/11-standards/README.md) |

Additional references include the **[Capability Reference Library (`docs/functionalities/`)](docs/functionalities/README.md)**, **[Test Suite Guide (`tests/README.md`)](tests/README.md)**, and **[Playwright Test Documentation (`tests/TEST_DOCUMENTATION.md`)](tests/TEST_DOCUMENTATION.md)**.
