# Changelog

| Field | Value |
| --- | --- |
| Audience | Developers, operators, and release reviewers inspecting historical release milestones |
| BMAD Owner | Tech Writer (`bmad-agent-tech-writer`) and Scrum Master |
| Status / Scope | Historical release log; earlier SMO/ERB entries record historical `0.0.9` and `0.0.10` milestones superseded by `clm-kernel@0.0.33` |
All notable changes to the PageSim are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

- **Installed `impeccable` (`v4.13.16`) Skill & Umbrella `EPIC-AFT` Declarative UI Alignment (`2026-12-21`)**:
  - Installed `.agents/skills/impeccable/` (`v4.13.16`, `impeccable-engine 0.1.51`) alongside untouched `.agents/skills/stageshow/` (`UPSTREAM.json` SHA-256 intact, `stageshow-install.test.mjs` `9/9` pass) to align `PageSim` lab chrome with `Operate`-mode Declarative UI and umbrella `EPIC-AFT` shared Tier 0 `--mcard-*` token projection (`mcard-studio/DESIGN.md`, React-free SPA+MPA dynamics lab). Zero production runtime source edits.

- **Published `clm-kernel@0.0.33` Consensus (`0.0.34` Workspace, `2026-12-20`)**:
  - Upgraded published `clm-kernel@0.0.33` (`sha512-TaQTfatXItLfVMva+oVDGtyu1ZhgR5oVjmXowbSy5xD/zO1yma1kR1+QlxL/IfD/vy6aizXTaNNb8KPcFV33Gg==`) across `package.json`, `package-lock.json`, `tools/ui-verify/{package.json,package-lock.json}`, `server/mcard-api.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.33'`), `server/mcard-modality.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.33'`), `js/harness/recorder.js` (`DEFAULT_CLM_KERNEL_VERSION = '0.0.33'`), unit contract suites (`tests/unit/clm-kernel-024-contracts.test.mjs`, `tests/unit/server-and-renderer-contracts.test.mjs`, `tests/unit/test-run-schema.test.mjs`, `tests/unit/check-docs-net-ids.test.mjs`), `README.md`, `tests/README.md`, `tests/TEST_DOCUMENTATION.md`, and `docs/`, tracking active `clm/` workspace `0.0.34`.
  - Scoped ephemeral `MCARD_DB_PATH` directory cleanup in `tests/fixtures/server-contract.js` to the `ws-server.js` process so `clm-kernel@0.0.33`'s `WriterLease` child lock-probe subprocess cannot remove the temp DB directory out from under the starting server.

- **Published `clm-kernel@0.0.31` Consensus (`0.0.32` Workspace, `2026-12-10`)**:
  - Upgraded published `clm-kernel@0.0.31` (`sha512-rwP8Tor3E1mtbryYxNxznn/RfzYsJREtzOEQw718WqahZ9dz3rKPikPtn625gyM8Vu/bwgnsnIx9vgRt0guMhw==`) across `package.json`, `package-lock.json`, `tools/ui-verify/{package.json,package-lock.json}`, `server/mcard-api.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.31'`), `server/mcard-modality.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.31'`), `js/harness/recorder.js` (`DEFAULT_CLM_KERNEL_VERSION = '0.0.31'`), unit contract suites (`tests/unit/clm-kernel-024-contracts.test.mjs`, `tests/unit/server-and-renderer-contracts.test.mjs`, `tests/unit/test-run-schema.test.mjs`, `tests/unit/check-docs-net-ids.test.mjs`), `README.md`, `tests/README.md`, `tests/TEST_DOCUMENTATION.md`, and `docs/`, tracking active `clm/` workspace `0.0.32`.

- **Published `clm-kernel@0.0.30` Consensus (`0.0.31` Workspace, `2026-12-07`)**:
  - Upgraded published `clm-kernel@0.0.30` (`sha512-bFCiH8q6SwtUFNCDm3wH7mmTdtfJtMlBFSXMhT1GTFJc7Ec33SZ2RlZxm9gXyGu9a3V6WFqyiMhOlxDXOVoa9A==`) across `package.json`, `package-lock.json`, `tools/ui-verify/{package.json,package-lock.json}`, `server/mcard-api.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.30'`), `server/mcard-modality.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.30'`), `js/harness/recorder.js` (`DEFAULT_CLM_KERNEL_VERSION = '0.0.30'`), unit contract suites (`tests/unit/clm-kernel-024-contracts.test.mjs`, `tests/unit/server-and-renderer-contracts.test.mjs`, `tests/unit/test-run-schema.test.mjs`, `tests/unit/check-docs-net-ids.test.mjs`), `README.md`, `tests/README.md`, `tests/TEST_DOCUMENTATION.md`, and `docs/`, tracking active `clm/` workspace `0.0.31`.

- **Published `clm-kernel@0.0.29` Consensus (`0.0.30` Workspace, `2026-12-01`)**:
  - Upgraded published `clm-kernel@0.0.29` (`sha512-oRkgpXbVYROwVCHIh4KolTQ6JCE7tgPOFZXIiZXRifqFxBdzjAdihKcuRoDRIBvSj1WLZmOmW1caSyHgoj72nw==`) across `package.json`, `package-lock.json`, `tools/ui-verify/{package.json,package-lock.json}`, `server/mcard-api.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.29'`), `server/mcard-modality.mjs` (`KERNEL_PROVENANCE = 'clm-kernel@0.0.29'`), `js/harness/recorder.js` (`DEFAULT_CLM_KERNEL_VERSION = '0.0.29'`), unit contract suites (`tests/unit/clm-kernel-024-contracts.test.mjs`, `tests/unit/server-and-renderer-contracts.test.mjs`, `tests/unit/test-run-schema.test.mjs`, `tests/unit/check-docs-net-ids.test.mjs`), `README.md`, `tests/README.md`, `tests/TEST_DOCUMENTATION.md`, and `docs/`, tracking active `clm/` workspace `0.0.30` and verified by `npm run docs:check` (`298` docs) and `npm run test:unit` (`322/322` tests).

- **Published `clm-kernel@0.0.26` Consensus (`0.0.27` Workspace), `PKC-06` Integration, and `Program DCI` Graduation (`2026-11-26`)**:
  - Upgraded published `clm-kernel@0.0.26` consumer pins (`0.0.27` active `clm/` workspace) across `package.json`, `package-lock.json`, `tools/ui-verify/`, `server/mcard-api.mjs`, `server/mcard-modality.mjs`, `js/harness/recorder.js`, and documentation hubs.
  - Integrated `PKC-06`: migrated `CanonicalTriadBackend` (`server/mcard-api.mjs`) onto `MCardFileSystem` (`clm-kernel/store`) and `NodeSqliteBackend` (`clm-kernel/node`), added Web-LLM zero-lease TFZ gating (`js/modules/web-llm/tfz-gate.js`, `llm-manager.js`), mounted `<pkc-card>` (`js/harness/pkc-dragology-preview.js`, `src/islands/PkcCardIsland.jsx`) on `src/pages/responsive-lab.astro`, added `scripts/check-pkc-client-contract.mjs`, and preserved `ws-server.js` byte-identical (`SHA-256 ac2012f4dc5547138f3127655c6ccb2171d2598cd13c7f507a51dcb885035864`).
  - Graduated `Program DCI` (`SPRINT-DCI-00..05` archived to `docs/sprints/programs/dci/`), verified by `322/322` unit tests, `298` docs passing `docs:check`, `check:net` (`38` places / `96` transitions), and `check-pkc-client-contract.mjs`.

- **Program SLC Graduated (`SPRINT-SLC-00..04`, 2026-11-20)**:
  - **Infrastructure Subtraction (`SPRINT-SLC-00`)**: Removed `61` unmaintained `k8s/`, root `argocd-*.yaml`, `.github/workflows/deploy-k8s.yml`, and Grafana metrics collector workflow/dump/script files while preserving `Dockerfile`, `docker-compose*.yml`, `docker/bombadil/`, and CI test workflows.
  - **Legacy Example Games Subtraction (`SPRINT-SLC-01`)**: Deinitialized the `3DObjectViewer` submodule and removed `.gitmodules`, `public/examples/games/`, `public/examples/3DGames/`, `js/modules/tic-tac-toe-p2p/`, `docs/06-components/games/`, and game net transitions while keeping `Music/`, `WaveVisualizers/`, `THREEJS_ANIMEJS/`, and `location-map.html`.
  - **Full `app.astro` and Mission Control Retirement (`SPRINT-SLC-02`)**: Retired `src/pages/app.astro`, `MCardManager`, `UIComponents`, `app-bootstrap.js`, `mcard-manager.css`, `ViewManager.js`, `app-views.json`, `ui-inline-handlers.js`, `local-ui-app`, PenPot `app.html` navigation, and `4` legacy Mission Control specs (`38` places, `85` transitions, `20` StageShow sweep snapshots) while preserving `public/js/mcard-kernel/compat.js` and `fiber-conformance.astro`.
  - **Redux Store and Dependency Cleanup (`SPRINT-SLC-03`)**: Deleted `js/redux/`, `js/store/`, `public/vendor/redux/`, and `js/libs/redux*.js`, removed `@reduxjs/toolkit` and `redux` from `package.json`/`package-lock.json`, replaced remaining stores with vanilla JavaScript pub/sub stores, moved `CONTENT_TYPES` into `js/renderers/index.js`, and cleaned import maps and `webrtc-dashboard/` hooks.
  - **Auth Router Retirement and Graduation (`SPRINT-SLC-04`)**: Deleted `routes/auth.js`, `js/modules/auth-manager.js`, `js/modules/auth-module.js`, and `js/components/AuthStatusComponent.js`, unmounted `/api/auth` from `ws-server.js`, updated `rootServer` `bytes`/`sha256`/routes in `scripts/package-source-parity.json`, removed `/api/auth/*` from `scripts/check-net.mjs` and `src/net/workbench-net.yaml`, passed host and Docker `bombadil-gate` matrices, and archived the program to `docs/sprints/programs/slc/`.

## [0.0.1] - 2026-11-20

Starts the official `package.json` (`0.0.1`) versioned release line, superseding earlier historical `0.1.0..0.3.0` program milestone labels.

- **Vite 8 / Astro Dev Preact JSX Scan Fix (`2026-11-20`)**:
  - Added `vite.optimizeDeps.include` (`preact`, `preact/jsx-runtime`, `preact/jsx-dev-runtime`) and `vite.optimizeDeps.rolldownOptions.transform.jsx` (`runtime: 'automatic'`, `importSource: 'preact'`) in `astro.config.mjs` so Vite `8.3.5` (`astro@7.4.2`) dependency scanning no longer emits `react/jsx-dev-runtime` imports when scanning `src/islands/*.jsx`.
  - Added config regression assertion in `tests/unit/target-policy-and-config.test.mjs`.

- **Estate 3 Reorganization and Hygiene (`EPIC-FRO`, `fro-01..07`, 2026-11-19 to 2026-11-20)**:
  - Aligned `PageSim` as Estate 3 (`Submodule 3`) across `README.md` and `docs/`, migrated `server/mcard-modality.mjs` imports to `clm-kernel/primitives` and `clm-kernel/browser` subpaths, aligned remaining `ssg-plan.md` kernel references to `0.0.24`, and removed legacy `docs/03-data-management/mcard/CLM_Language_Specification_v2.md` (`fro-06`, `fro-07`).
  - Added `schemas/crd_landing_viewport.schema.json` and `scripts/pull-registry-projection.mjs`, relocated private `tools/ui-verify/` with its own `package-lock.json` and scoped Vitest exception, removed legacy `routes/clm-api.js`, `js/observability/lagrangian.js`, and unused package bin entries, pruned relocated links from `scripts/docs-link-allowlist.json`, anchored `mcard.yaml`, aligned `retired-islands.yaml`, and tracked post-SSG local cleanup in `docs/sprints/programs/ssg/ssg-local-backlog.md` (`fro-01..05`).

- **Program SSG Graduated (`SPRINT-SSG-00..08`, 2026-11-19 to 2026-11-20)**:
  - Installed StageShow `1.1.1` (`tools/stageshow/`, `.agents/skills/stageshow/`), added `postcss`, excluded `public/stageshow/` from npm tarballs, hardened `scripts/stageshow/run.mjs`, and documented transferable vs house-style craft in `docs/06-components/STAGESHOW_DESIGN_CONTRACT.md` (`SPRINT-SSG-00`).
  - Subtracted duplicate CSS tokens/rules and eliminated non-Lab mobile clip/overflow across `index.astro`, `sprint-registry.astro`, `fiber-inspector.astro`, `app.astro`, and `mcard-manager.css` (`SPRINT-SSG-01`).
  - Consolidated viewport geometry (`js/harness/viewport-geometry.js`) and reconciled `12` built-in device presets (`js/device-registry.js`) alongside closed `responsive_test_run:v1` persistence projections and memoized conformance fetches (`SPRINT-SSG-02`), then wrapped exact `1:1` `.stage-screen-slot` pixels inside 6 parametric StageShow `data-frame-style` bezels (`SPRINT-SSG-03`).
  - Built subprocess-isolated Bombadil runner APIs and Triad handle contracts (`server/bombadil-runner-service.mjs`, `/api/test-runs/bombadil/*`, `urn:mcard:bombadil:*`, `js/harness/bombadil-client.js`, `workbench-net.yaml` `40` Places / `90` Transitions) plus `BombadilDashboardIsland` (`8th` Astro island), StageShow 4-mode workbench shell, `js/ui/icons.js`, local WOFF2 fonts, shared `PresentationController`, and responsive `desktop`/`tablet`/`compact` tiers (`SPRINT-SSG-04..06`).
  - Authored and rehearsed the `workbench-bombadil-pair` Device Pair StageShow showcase (`REHEARSAL.md`, `35,331 B` gzipped embed) mounted inside open Shadow DOM on `index.astro?noredirect=1` with `0` Astro islands (`SPRINT-SSG-07`), wired StageShow checks into `docker/bombadil/` and `scripts/bombadil/nightly.sh`, aligned maintained documentation, and graduated `Program SSG` from `docs/sprints/_active/` to `docs/sprints/programs/ssg/` on operator approval (`SPRINT-SSG-08`).

- **Published `clm-kernel@0.0.24` Consumer Consensus (2026-11-19)**:
  - Install and lock published `clm-kernel@0.0.24` (`sha512-Ew88il...`) in `package.json`, `package-lock.json`, and rebuilt `public/js/vendor/mcard-bundle.js` while tracking active `clm/` workspace `0.0.25` (`01edfca1`, additive "One interpreter, one fiber" `Sprints 624..632` release with zero breaking export removals).
  - Advance `KERNEL_PROVENANCE = 'clm-kernel@0.0.24'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, `DEFAULT_CLM_KERNEL_VERSION = '0.0.24'` in `js/harness/recorder.js`, unit contract suites (`tests/unit/clm-kernel-024-contracts.test.mjs` aligned to `0.0.24` unified guard-term literal truthiness and `'unmatched'` unbound/malformed handling, `server-and-renderer-contracts.test.mjs`, `test-run-schema.test.mjs`, `check-docs-net-ids.test.mjs`), `clm-registry.yaml` (`kernel_version: 0.0.25`), and living documentation (`README.md`, `docs/`, `tests/`).

- **Program GQC and Program BPV Graduated (2026-11-18)**:
  - Graduated **Program GQC** (`SPRINT-GQC-00..07`) from `docs/sprints/_active/` to `docs/sprints/programs/gqc/` after completing all ten execution units, closing the cross-browser matrix (`60/60` Firefox/WebKit smoke), re-baselining `layout-freeze`, and reconciling documentation on `clm-kernel@0.0.23`.
  - Graduated **Program BPV** (`SPRINT-BPV-00..07`) from `docs/sprints/_active/` to `docs/sprints/programs/bpv/` on operator approval (waiving the remaining 4 nightly calendar waits based on clean full-budget and shortened Docker nightlies while `landingpage-bombadil-bombadil-scheduler-1` continues running daily at `02:30` UTC).

- **Published `clm-kernel@0.0.23` Consumer Consensus (2026-11-17)**:
  - Install and lock authentic published `clm-kernel@0.0.23` (`sha512-Kfks6Y...`) in `package.json` and `package-lock.json` while tracking active CLM workspace version `0.0.24`.
  - Migrate server and Petri net imports to `ADR-014` capability subpaths (`clm-kernel/primitives` in `server/mcard-api.mjs`, `clm-kernel/petri` and explicit host-free `clm-kernel/store` `MCardCollection`/`MemoryBackend` in `scripts/check-net.mjs`, `scripts/net-to-netmcard.mjs`, and `tests/unit/gui-coverage-registry.test.mjs`), remove the unused barrel import in `server/test-run-api.mjs`, and normalize kernel card bytes via `toRawBuffer`.
  - Update `server/mcard-modality.mjs` for `KC-15`'s 95-type dictionary and compound extensions (`.excalidraw.json`, `.mcard.petri.json`, `.url.txt`, `.jsx`, `.sh`, `font/*`, `application/3d-obj`).
  - Harden `scripts/check-docs.mjs` to verify `server/mcard-api.mjs` provenance, lockfile tarball/integrity, and installed `clm-kernel` `KC-01`/`KC-18` exports, add `tests/unit/clm-kernel-023-contracts.test.mjs` (`KC-01`, `KC-02` SQLite `runConsumerConformance`, `KC-04`, `KC-15`, `KC-18`, `KC-19`, `KC-20`, `KC-22`, `KC-26`), and align living documentation (`README.md`, `docs/`, `tests/`) to `clm-kernel@0.0.23`.
  - Resolve `astro/bin/astro.mjs` dynamically via `createRequire` in `npm run dev` (working in both standalone and workspace-hoisted installs) and load `.env` in `astro.config.mjs` so dev proxy routes align with `ws-server.js`'s configured `PORT`.
  - Verified after final edits: `190/190` unit tests passing (`npm run test:unit`, `0` failed SQLite `KC-02` `runConsumerConformance` cases), `229` Markdown files passing `npm run docs:check`, and `30/30` Playwright smoke tests passing (`npm run test:smoke`).

- **Published `clm-kernel@0.0.22` Consumer Consensus (2026-11-15)**:
  - Pin `clm-kernel` to `"0.0.22"` in `package.json`, `package-lock.json`, and `public/js/vendor/mcard-bundle.js` in lockstep with `mcard-studio` while tracking active CLM workspace version `0.0.23`.
  - Advance `KERNEL_PROVENANCE = 'clm-kernel@0.0.22'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, plus `DEFAULT_CLM_KERNEL_VERSION = '0.0.22'` in `js/harness/recorder.js`.
  - Update the stale-version check in `scripts/check-docs.mjs`, unit contract assertions, `clm-registry.yaml` display projection across graduated `EPIC-PKD`, and living documentation in `README.md`, `docs/00-getting-started/START_HERE.md`, `tests/README.md`, and `tests/TEST_DOCUMENTATION.md`.

- **Published `clm-kernel@0.0.21` Consumer Consensus (2026-11-11)**:
  - Pin `clm-kernel` to `"0.0.21"` in `package.json`, `package-lock.json`, and `public/js/vendor/mcard-bundle.js` in lockstep with `mcard-studio` while tracking active CLM workspace version `0.0.22`.
  - Advance `KERNEL_PROVENANCE = 'clm-kernel@0.0.21'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, plus `DEFAULT_CLM_KERNEL_VERSION = '0.0.21'` in `js/harness/recorder.js`.
  - Update the stale-version check in `scripts/check-docs.mjs`, unit contract assertions, `clm-registry.yaml` display projection, and living documentation in `README.md`, `docs/00-getting-started/START_HERE.md`, `tests/README.md`, and `tests/TEST_DOCUMENTATION.md`.

- **Published `clm-kernel@0.0.20` Consumer Consensus (2026-11-09)**:
  - Exact-pinned `clm-kernel` to `"0.0.20"` in `package.json` and `package-lock.json` in lockstep with `mcard-studio`.
  - Updated `KERNEL_PROVENANCE = 'clm-kernel@0.0.20'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, `DEFAULT_CLM_KERNEL_VERSION = '0.0.20'` in `js/harness/recorder.js`, stale-version documentation checks in `scripts/check-docs.mjs`, unit contract assertions, and living documentation in `README.md`, `docs/00-getting-started/START_HERE.md`, `tests/README.md`, and `tests/TEST_DOCUMENTATION.md`.

- **Published `clm-kernel@0.0.19` Consumer Consensus (2026-11-04)**:
  - Exact-pinned `clm-kernel` to `"0.0.19"` in `package.json` and `package-lock.json` in lockstep with `mcard-studio`.
  - Updated `KERNEL_PROVENANCE = 'clm-kernel@0.0.19'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, `DEFAULT_CLM_KERNEL_VERSION = '0.0.19'` in `js/harness/recorder.js`, stale-version documentation checks in `scripts/check-docs.mjs`, unit contract assertions, and living documentation in `README.md` and `docs/00-getting-started/START_HERE.md`.

- **Published `clm-kernel@0.0.14` Consumer Consensus (2026-10-29)**:
  - Exact-pinned `clm-kernel` to `"0.0.14"` in `package.json` and `package-lock.json` in lockstep with `mcard-studio`.
  - Updated provenance and version references across documentation and configuration.

- **Program GQC (`SPRINT-GQC-00..07`)** aligned the Astro 7.4.2 and Preact 11.1.0 workbench host (`responsive-lab.html` with 7 islands), formalized the 31-Place / 65-Transition Petri net (`src/net/workbench-net.yaml`), persisted Layer 1/Layer 4 `NetMCard`, `FiringReceiptMCard`, and `urn:gqc:navigation-run-link:v1` MCards, updated `js/harness/recorder.js` to stamp `clm-kernel@0.0.13` while preserving historical `0.0.10` and `0.0.12` record reads, and added `npm run docs:gen-net` plus `npm run docs:check`.

### Added
- **Kernel Provenance Export & Explicit `ajv` Dev Dependency (`CLA-05`)**: Exported `KERNEL_PROVENANCE = 'clm-kernel@0.0.12'` from `server/mcard-api.mjs` and `server/mcard-modality.mjs` (subsequently advanced to `clm-kernel@0.0.13`), and declared `ajv` (`^8.17.1`) explicitly in `package.json` `devDependencies` for standalone schema validation.
- **Responsive UI Lab Omnibar & Target Switching (`responsive-lab.html`, `js/harness/lab-toolbar.js`)**: Added direct URL typing omnibar with `normalizeInputUrl` and preset target switching coordinated via `TargetMembrane` (`INV-STU-01`, `INV-STU-02`).

### Changed
- **Published `clm-kernel@0.0.13` Consumer Consensus & Direct `cordis` Runtime Dependency (2026-10-28)**:
  - Exact-pinned `clm-kernel` to `"0.0.13"` in `package.json` and `package-lock.json` in lockstep with `mcard-studio`, and declared `"cordis": "^4.0.0-rc.10"` directly in `dependencies` after `clm-kernel@0.0.13` moved `cordis` out of runtime `dependencies`.
  - Advanced `KERNEL_PROVENANCE = 'clm-kernel@0.0.13'` in `server/mcard-api.mjs` and `server/mcard-modality.mjs`, `DEFAULT_CLM_KERNEL_VERSION = '0.0.13'` in `js/harness/recorder.js`, stale-version doc enforcement in `scripts/check-docs.mjs`, unit test assertions (`tests/unit/gqc-mcard-persistence.test.mjs`, `tests/unit/mcard-api-triad.test.mjs`), and living documentation across `README.md` and `docs/`. Verified `185/185` unit tests (`npm run test:unit`) and `npm run docs:check`.
- **Published `clm-kernel@0.0.12` Dependency Advance & Bundler Shim Subtraction (`CLA-01`, `CLA-05`)**:
  - Exact-pinned `clm-kernel` to published `"0.0.12"` in `package.json` and `package-lock.json` in lockstep with `mcard-studio` (`check_kx_release_artifacts.py`, `check-kernel-version-consensus.mjs`), and rebuilt `public/js/vendor/mcard-bundle.js`.
  - Replaced 7 disk shim files (`public/js/mcard-kernel/node-shims/{dgram,fs,http,https,module,url,zlib}.js`) with an inline esbuild `node-noop` virtual plugin in `scripts/build-mcard-bundle.js`, and retired zero-byte `routes/auth.mjs` plus stale `public/js/vendor/mcard-js.bundle.js.map` (`-128` non-kernel LOC: `8,036` to `7,908`).
  - Anchored `scripts/penpot-init.mjs` and `scripts/penpot-drift.mjs` to `SELF_UNIT_DIR` so `node PageSim/scripts/penpot-drift.mjs` resolves HTML routes regardless of caller working directory, and refreshed `clm-registry.yaml` for `EPIC-CLA` (`CLA-01`..`CLA-06`). Verified 97/97 unit tests (`npm run test:unit`).
- **Penpot Navigation Flow & Display Registry Projection (`index.html`, `js/nav.js`, `design/landing-navigation.penpot`, `clm-registry.yaml`) (`CLC-06`)**:
  - Synchronized Penpot navigation flow graph archive digest (`e4d0e5fd...`) in `js/nav.js` and `design/landing-navigation.penpot`.
  - Refreshed `clm-registry.yaml` to project the `EPIC-CLC` (`CLC-01`..`CLC-06`) sprint records with verified zero penpot drift (`node PageSim/scripts/penpot-drift.mjs`). Verified 97/97 unit tests (`npm run test:unit`).

## [0.3.0] - 2026-10-21

### Completed & Graduated - Program SMO (Submodule Modularity, Universal MCard Content Browser, and Organizational Alignment)
Successfully implemented, verified, and graduated all 6 sprints of **Program SMO** (`SMO-00` through `SMO-05`) from `docs/sprints/_active/` to permanent architectural home `docs/sprints/01-architecture/`.

- **SMO-00 (Program Charter & Invariants)**: Defined Program Charter, established invariants `INV-SMO-01..05`, standardized the Universal 4-Modality MCard Content Browser architecture (Static Media, Text/Documents, Inert Source Code, Sandboxed Executable Web Pages), and aligned four-estate positioning across `MCard_TDD`, `clm`, `mcard-studio`, and `PageSim`.
- **SMO-01 (Submodule Topology, Monorepo Duality & Binary-Safe Triad API)**: Enforced submodule sovereignty (`INV-SMO-01`, zero cross-submodule imports) and monorepo duality. Upgraded `CanonicalTriadBackend` in `server/mcard-api.mjs` to verify digests over raw `Buffer` / `Uint8Array` bytes before UTF-8 decoding (`INV-SMO-03`), preventing binary corruption for media files, and implemented raw byte streaming via `GET /api/mcard/:hash/raw` with `X-Content-Type-Options: nosniff`.
- **SMO-02 (Published Latest `clm-kernel@0.0.10` Consensus & Universal Type Judgment)**: Enforced exact-pin parity on published `clm-kernel@0.0.10` across `package.json`, `package-lock.json`, and `recorder.js` (`INV-SMO-02`), passing live npm registry consensus checks. Integrated `clm-kernel`'s 48-type `TypeInterpreter`, `detectMime`, and `isBinary` into `server/mcard-modality.mjs` to classify all content into the four universal modalities.
- **SMO-03 (Four-Estate Cross-Boundary Contracts & 4-Modality Browser Membrane)**: Unified `js/landing-page-mcard.js`, `js/renderers/RendererRegistry.js`, and `js/external-portal-membrane.js` into an execution-isolated 4-modality browser dispatcher (`INV-SMO-03`, `INV-SMO-04`). Hardened `EmbedRenderer.js` with `sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"`. Seeded deterministic 4-modality sample corpus in `scripts/seed-portal-samples.mjs` and permitted `:5320` workbench target.
- **SMO-04 (Documentation Hygiene, Universal MCard Canon & Tier Reorganization)**: Eliminated loose root documentation sprawl in `docs/` by relocating files to numbered tiers (`02-authentication/`, `03-data-management/`, `06-components/games/`, `archive/`). Authored canonical architecture specification `docs/01-architecture/UNIVERSAL_MCARD_BROWSER_ARCHITECTURE.md` and synchronized `docs/INDEX.md` and `docs/README.md`.
- **SMO-05 (Master README Alignment & Full-Program Verification)**: Overhauled root `README.md` to document the Universal 4-Modality MCard Content Browser and testing workbench, cross-estate positioning, and verified the complete test battery across `PageSim`.

### Verification Battery
- **Kernel Version Consensus**: 100% green against live npm registry `clm-kernel@0.0.10` (`check-kernel-version-consensus.mjs`).
- **Single-Page MCard Tests**: 24/24 passing (`node --test tests/single-page-mcard.test.mjs`).
- **Unit Test Suite**: 97/97 passing (`npm run test:unit`).
- **Portal Sample Corpus**: 6/6 samples seeded and verified with 4 modalities (`node scripts/seed-portal-samples.mjs`).
- **Submodule Boundary**: 0 cross-submodule filesystem imports in `server/`, `js/`, `scripts/`, `tests/`.
- **Documentation Integrity**: 100% relative link resolution in `README.md`, `docs/INDEX.md`, and all sprint specs.

## [0.2.0] - 2026-10-21

### Completed & Graduated - Program ERB (Device-Sensitive Testing Infrastructure)
Successfully implemented, verified, and graduated all 7 sprints of the **Event Capture Ring Buffer & Device-Sensitive Testing Infrastructure** (`SPRINT-ERB-00` through `SPRINT-ERB-06`) from `docs/sprints/_active/` to permanent functional home `docs/sprints/08-testing/`.

- **ERB-00 (Infrastructure Modularization)**: Decomposed monolithic `responsive-lab.html` into clean ES modules under `js/harness/` (`viewport-stage.js`, `target-membrane.js`, `lab-toolbar.js`). Preserved all stage invariants (`INV-RVP-01..03`, `INV-REF-01`) with zero regression.
- **ERB-01 (Ring Buffer Core & State Engine)**: Implemented bounded in-memory `EventRingBuffer` (`INV-ERB-01`) and deterministic `RecordingStateMachine` (`INV-ERB-03`) with loss detection via gap-free sequence numbers, transition table enforcement, and monotonic injected timebase.
- **ERB-05 (Device Capability Profiles & Fidelity Tiers)**: Upgraded `DeviceRegistry` to schema v2 with comprehensive capability profiles (touch, pointer, mobile, hover, safe-area insets, pixelRatio) and declared fidelity tiers T0–T3 (`INV-DSF-01`, `INV-DSF-02`).
- **ERB-02 (Target Membrane & Touch Ergonomics)**: Implemented parent-iframe membrane interception (`membrane-interceptor.js`), opt-in cross-origin probe agent (`lab-probe-agent.js`) with origin- and nonce-checked validation, scale-free coordinate normalization $[0.0, 1.0]$ (`INV-ERB-02`), and privacy redaction (`INV-PRV-01`). Added live tap-target ergonomic inspection ($\ge 44\text{px} \times 44\text{px}$, `INV-DEV-02`).
- **ERB-03 (Device Telemetry & MCard Persistence)**: Implemented in-target telemetry collector (`telemetry-collector.js`) detecting horizontal bleed (`INV-DEV-01`), frame timing budget ($16.6\text{ms}$ / $60\text{fps}$) and layout stability CLS (`INV-DEV-04`). Integrated SQLite Triad test-run persistence (`/api/test-runs`, `data/mcard-api.db`) with canonical Blake3 hashing via `clm-kernel` (`INV-ERB-04`).
- **ERB-04 (Playwright Replay & Systematic Sweeps)**: Delivered headless Playwright deterministic replay driver (`scripts/playwright-replay-driver.mjs`) supporting paced (1×/2×/5×) and instant execution, paired with a 16-configuration systematic multi-device sweep matrix (`tests/features/systematic-landing-test.spec.js`, `npm run test:responsive`, `npm run test:replay`).
- **ERB-06 (Device Conformance Suite & Certification)**: Implemented 15-check modular conformance catalog under `tests/conformance/checks/`, automated regression verification (`tests/features/device-conformance.spec.js`, `npm run test:conformance`), and minted official responsive certification record `urn:mcard:certification:responsive:v1`.

### Verification Battery
- **Unit Tests**: 73/73 passing (`npm run test:unit`).
- **Orientation & Viewport Integration**: 17/17 passing (`tests/features/responsive-rotation-and-devices.spec.js`).
- **Event Capture**: 8/8 passing (`tests/features/responsive-capture.spec.js`).
- **Deterministic Replay**: 4/4 passing (`npm run test:replay`).
- **Systematic Device Sweeps**: 16/16 passing across 8 device profiles × portrait/landscape (`npm run test:responsive`).
- **Device Conformance & Certification**: 16/16 passing checks with minted MCard certificate (`npm run test:conformance`).
### Documentation Architecture & 12-Tier Monorepo Alignment
- **Four-Estate Alignment (`ULR-01`)**: Realigned all 12 architectural documentation tiers (`docs/00-getting-started` through `docs/11-standards`) to reflect PageSim's role as Submodule 3 (Estate 4) within the `MCard_TDD` monorepo (Responsive Test Workbench, single-page distillation `SMR-09`, and SSRF-guarded portal membrane).
- **Onboarding Overhaul (`docs/00-getting-started/`)**: Modernized `START_HERE.md`, `QUICKSTART.md`, and `OPEN_AND_USE.md` to document the Responsive UI Lab (`responsive-lab.html`), server startup on port 3001, target URL ingestion (`?target=<URL>`), and test suites. Populated `STATUS.md` with 100% certified status and Program ERB graduation records.
- **Architectural Specification (`docs/01-architecture/`)**: Rewrote `landing-page-architecture.md` detailing the 14 core system invariants (`INV-STU-*`, `INV-RVP-*`, `INV-ERB-*`, `INV-DSF-*`, `INV-PRV-*`, `INV-DEV-*`), stage containment, and clean-room unit contracts.
- **Data Management & Kernel Consensus (`docs/03-data-management/`)**: Populated authoritative specifications for `CONTENT_RENDERING_SYSTEM.md` (Markdown, KaTeX/MathJax dual engine, Three.js 3D, Mermaid), `MCARD_LIBRARY_STRATEGY.md` (`clm-kernel@0.0.9` consensus, zero duplicate hash providers, canonical SQLite Triad schema), `MCARD_LIBRARY_USAGE.md`, and `MCARD_LIBRARY_ISSUE.md`.
- **Master Navigation**: Overhauled `docs/INDEX.md` and `docs/README.md` with complete 12-tier categorized directory tables, direct relative links, and Program ERB graduation pointers.

### Added
- **Responsive UI Lab Target (`responsive-lab.html`)**: Added `http://localhost:4321/` to `#public-site-selector` for live iframe viewport inspection and responsive reflow testing of local Astro and frontend applications.
- **CORS Allowlist (`ws-server.js`)**: Added `http://localhost:4321` to allowed origins for local cross-origin WebSocket and REST API interoperability.

### Changed
- **Portal Streamlining & Direct Navigation (`index.html`)**: Streamlined `index.html` to present Responsive UI Lab as the single choice and added top-level automatic navigation to `responsive-lab.html` (`window.self === window.top`), while preserving iframe embeddability and vertical scrollability invariants.
- **Dependency Alignment (`package.json`, `package-lock.json`)**: Upgraded `clm-kernel` dependency to published `0.0.9`.

## 0.1.0 - 2026-10-18

### Added - SMR-09: Single-Page MCard Distillation & Portal Samples

- **Single-page MCard distillation** (`js/landing-page-mcard.js`): the landing page renders as a self-describing content-addressed MCard record, completing the corpus-supplier role under `EPIC-SMR`.
- **External portal membrane** (`js/external-portal-membrane.js`): third-party portal embedding is isolated behind an explicit membrane boundary.
- **Portal sample corpus**: `data/samples/` and `scripts/seed-portal-samples.mjs` provide deterministic seed records for local development and verification.
- **Tests**: `tests/single-page-mcard.test.mjs` (node:test) and `tests/smoke/single-page-mcard.spec.js` (Playwright smoke spec).
- **Registry projection**: `clm-registry.yaml` refreshed to project all 218 encoded sprints (including the newly registered `SMR-19`..`SMR-30`).

### Changed

- **`server/mcard-api.mjs`**: ESM MCard API surface, replacing the legacy CommonJS `server/mcard-api.js` (removed).
- **`index.html` / `js/nav.js`**: wired the single-page MCard and portal membrane surfaces into the page.

### Sprint status

- `DoD-SMR-09`: **8/8 verified** - first SMR sprint fully green in the umbrella program.
