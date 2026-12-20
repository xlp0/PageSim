# Responsive UI Lab, Penpot & Design System

| Field | Value |
| --- | --- |
| Audience | Engineers, architects, and QA reviewers consulting capability-level reference architecture |
| BMAD Owner | UX Designer (`bmad-agent-ux-designer`), Architect, and Test Architect |
| Classification | Maintained Capability Reference (`DECISIONS.tsv` row 63), distinct from operational quickstarts |
| Operational Guide | [../00-getting-started/OPEN_AND_USE.md](../00-getting-started/OPEN_AND_USE.md) |
> **Location**: [`LandingPage/docs/functionalities/09-RESPONSIVE-LAB-PENPOT-AND-DESIGN-SYSTEM.md`](./09-RESPONSIVE-LAB-PENPOT-AND-DESIGN-SYSTEM.md)  
> **Source Files**: [`responsive-lab.html`](../../src/pages/responsive-lab.astro), [`js/device-registry.js`](../../js/device-registry.js), [`design/landing-navigation.penpot`](../../design/landing-navigation.penpot), [`scripts/penpot-*.mjs`](../../scripts)  
> **Styles & Tokens**: [`public/css/tokens.css`](../../public/css/tokens.css), [`public/css/semantic-tokens.css`](../../public/css/semantic-tokens.css)  
> **Status**: Comprehensive Functional Specification

---

## 1. Overview & Workbench Architecture

The PageSim frontend is engineered to guarantee perfect visual fidelity, accessibility, and responsiveness across the entire spectrum of consumer hardware (mobile phones, foldable devices, tablets, desktop monitors, and 4K/8K displays).

Rather than relying on basic browser devtools, the platform includes a built-in, standalone **Responsive UI Lab** ([`responsive-lab.html`](../../src/pages/responsive-lab.astro)) and an automated **Penpot Design-to-Code Drift Verification Pipeline**.

```mermaid
graph TD
    subgraph "Design Source of Truth"
        Penpot[Penpot Design: landing-navigation.penpot]
        PenpotScripts[penpot-drift.mjs & penpot-nav.mjs]
    end

    subgraph "Device Simulation & Lab"
        Registry[Device Registry: device-registry.js]
        Lab[Responsive Lab Workbench: responsive-lab.html]
        Viewport[Simulated Responsive Iframe]
    end

    subgraph "Token & Theming Pipeline"
        CoreTokens[tokens.css: Primitives & Scales]
        SemanticTokens[semantic-tokens.css: Dark/Light/High-Contrast]
        Audits[Style Audits: style-audit/*.json]
    end

    Penpot --> PenpotScripts
    PenpotScripts -->|Visual Drift Assertion| Audits
    Registry --> Lab
    Lab --> Viewport
    CoreTokens --> SemanticTokens
    SemanticTokens --> Viewport
```

---

## 2. Declarative Device Registry (`js/device-registry.js`)

Governed by specification **RVP-02**, the device registry replaces ad-hoc CSS media queries with a validated, persistent preset catalog:

### 2.1 Geometric Contracts & Invariants
- **Closed Dimension Contract (`INV-RVP-03`)**: Enforces dimension boundaries $100\text{px} \le \text{dimension} \le 7680\text{px}$.
- **Zero Drift Aspect Ratios**: Aspect ratios are never hardcoded strings; they are computed dynamically from pixel dimensions using the Greatest Common Divisor ($gcd(w, h)$), eliminating label-to-geometry drift.
- **Pure Store Invariant (`INV-RVP-05`)**: Implemented as pure ESM with zero DOM dependencies, using Web Storage (`pkc_responsive_lab_devices_v1`) for user-customized presets.

### 2.2 Standard Built-in Device Profiles

| Device Identifier | Model Name | Category | CSS Dimensions (W x H) | Aspect Ratio | Device Pixel Ratio (DPR) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `iphone-16-pro` | iPhone 16 Pro | Phone | 393 x 852 px | 131:284 | 3.0 |
| `iphone-se` | iPhone SE | Phone | 375 x 667 px | 375:667 | 2.0 |
| `pixel-8` | Google Pixel 8 | Phone | 412 x 915 px | ~9:20 | 2.625 |
| `galaxy-s24` | Samsung Galaxy S24 | Phone | 360 x 780 px | 6:13 | 3.0 |
| `ipad-air-11` | iPad Air 11" | Tablet | 820 x 1180 px | 41:59 | 2.0 |
| `ipad-mini` | iPad Mini | Tablet | 744 x 1133 px | ~2:3 | 2.0 |
| `macbook-air-13`| MacBook Air 13" | Desktop | 1280 x 832 px | 20:13 | 2.0 |
| `desktop-fhd` | Desktop 1080p | Desktop | 1920 x 1080 px | 16:9 | 1.0 |

---

## 3. Responsive Lab Capabilities ([`responsive-lab.html`](../../src/pages/responsive-lab.astro))

- **Single Target Ingestion (`?target=<URL>`)**: Dynamically binds the laboratory viewport stage to any designated PageSim URL (e.g., `http://localhost:4321/` or `/index.html`), enabling focused benchmarking of a single web target.
- **Linkable Lab URL State (`?device=...&w=...&h=...&orientation=...&mode=...`)**: Synchronizes user-committed device preset (`device`), custom dimensions (`w`, `h`), orientation (`portrait`, `landscape`), and dock mode (`explore`, `guided-spa`, `bombadil`, `verify`) into the address bar with `history.replaceState` and a `#btn-copy-lab-link` copy button, while reporting ignored query parameters in `#lab-url-state-notice`. Example link: `/responsive-lab.html?target=%2Findex.html&device=iphone-16-pro&orientation=landscape&mode=verify`.
- **Disabled Control Refusal Reasons (`SPRINT-DCI-04`)**: Disabled stage and recorder controls surface visible explanations in `#stage-refusal-hint` and `#rec-start-reason` linked via `aria-describedby` (`js/harness/refusal-reasons.js`):

  | Code | Condition | Controls Named | Sentence |
  | --- | --- | --- | --- |
  | `full-size-has-no-device` | Full stage selected | `btn-rotate-viewport`, `btn-orient-vertical`, `btn-orient-horizontal`, `btn-safe-area-toggle` | `Rotate, orientation, and Safe-area need a device. Pick a preset or enter a width and a height.` |
  | `square-size-has-one-orientation` | Custom square size selected | `btn-rotate-viewport`, `btn-orient-vertical`, `btn-orient-horizontal` | `A square size has one orientation, so Rotate has nothing to change.` |
  | `device-has-no-safe-area` | Non-full device without insets | `btn-safe-area-toggle` | `Safe-area guides need a device that declares insets. Pick a phone preset.` |
  | `capture-unavailable` | Recording source unavailable | `btn-rec-start` | `sourceReason` (fallback `Recording unavailable`) |

- **Full-Window Viewport Workbench**: Emulates target screen sizes inside an isolated sandbox container.
- **Dynamic Rotation (`INV-RVP-01`)**: One-click toggle between Portrait and Landscape orientations, recalculating layout constraints and swapping width/height in real time.
- **Layout Freeze & Overflow Detection**: Stress-tests reflow performance by cycling rapidly through viewport dimensions and asserting zero element clipping or horizontal overflow.
- **Zoom & Pan Scaling (`INV-RVP-02`)**: Scales the preview container via CSS `--frame-scale-factor: s` to fit 4K/desktop viewports on small laptop displays without window scrollbars.
- **Viewport-Only Fidelity (T0)**: The lab iframe emulates CSS viewport size and rotation only. Pixel ratio, touch and coarse pointer, hover, mobile user agent, media preferences, and safe-area insets need Playwright contexts (T1/T2) or a real device (T3). See the fidelity tiers in the [ERB sprint index](../sprints/08-testing/INDEX.md).
- **Event Capture Ring Buffer (`INV-ERB-01..05`)** - implemented across `ERB-00..06` and `SPRINT-GQC-00..07` using `clm-kernel@0.0.33`. Captures interaction streams with scale-free normalization $[0.0, 1.0]$ computed in the target's own viewport (same-origin listeners or a cross-origin probe agent), serializes runs canonically into MCard datasets via `clm-kernel`, and feeds Playwright replay and device-sensitive conformance checks.

---

## 4. Penpot Design-to-Code Synchronization

The project integrates directly with open-source design tool **Penpot**:

- **Design Specification**: [`design/landing-navigation.penpot`](../../design/landing-navigation.penpot) defines the canonical screen hierarchy, component boundaries, and navigation graph.
- **Drift Detection** ([`scripts/penpot-drift.mjs`](../../scripts/penpot-drift.mjs)):
  - Compares the Penpot navigation graph with the live Express and client-side routes.
  - Flags unbound routes, unmapped buttons, drifted color palettes, and broken link cases (`INV-CDO-11`, `INV-CDO-12`, `INV-CDO-13`).
- **Automated Screen Export** ([`scripts/penpot-screens.mjs`](../../scripts/penpot-screens.mjs)): Extracts SVG assets and screen thumbnails directly from the `.penpot` zip archive.

---

## 5. Design Tokens & Accessibility Audits

- **Token Cascade**:
  - [`public/css/tokens.css`](../../public/css/tokens.css): Defines foundational scales (spacing, typography, border-radii, motion durations, z-indexes).
  - [`public/css/semantic-tokens.css`](../../public/css/semantic-tokens.css): Maps primitives to contextual roles (`--bg-primary`, `--text-muted`, `--accent-focus`).
- **Theme Modes**: Supports `dark`, `light`, and `high-contrast` themes via `data-theme` DOM attributes.
- **Style Audits** (`style-audit/`, written by [`tests/features/style-audit.spec.js`](../../tests/features/style-audit.spec.js); git-ignored): Machine-generated audits validating color contrast ratios against WCAG 2.1 AA standards across all views.

- **PenPot Scope Boundary**: `design/landing-navigation.penpot` compiles PageSim's own navigation bar into `js/nav.js`. External PenPot MPA target assessment inside Responsive UI Lab remains **Optional / Deferred** pending explicit Product Manager approval and live Playwright verification.
