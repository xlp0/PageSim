# Master Functional Overview & Architecture Map

| Field | Value |
| --- | --- |
| Audience | Engineers, architects, and QA reviewers consulting capability-level reference architecture |
| BMAD Owner | Architect (`bmad-agent-architect`) and Product Manager (`bmad-agent-pm`) |
| Classification | Maintained Capability Reference (`DECISIONS.tsv` row 63), distinct from operational quickstarts |
| Operational Guide | [../01-architecture/landing-page-architecture.md](../01-architecture/landing-page-architecture.md) |
> **Location**: [`PageSim/docs/functionalities/00-OVERVIEW-AND-FUNCTIONALITY-MAP.md`](./00-OVERVIEW-AND-FUNCTIONALITY-MAP.md)  
> **Target Project**: [`PageSim`](../../README.md) (`pkc-landing-page-monorepo`)\
> **Status**: Comprehensive Functional Specification  
> **Related Architecture**: [`docs/01-architecture/`](../01-architecture/README.md)

---

## 1. Executive Summary

The **PageSim** project (formally `pkc-landing-page-monorepo`) is a distributed, client-centric **Personal Knowledge Container (PKC)** and **GovTech OS** platform. It provides sovereign knowledge storage, fault-isolated component execution, mathematical and scientific hypermedia rendering, serverless and signaled peer-to-peer (WebRTC) collaboration, in-browser artificial intelligence (WebLLM), type-theoretic state verification (Cubical Logic Model / CLM), and GitOps-ready Kubernetes deployment.

Rather than a static promotional site, the PageSim project is a rich, multi-tiered web operating environment that integrates local-first browser computing with distributed microservices and declarative design systems.

```mermaid
graph TD
    User([User Browser]) --> AppShell[GovTech OS Shell]
    
    subgraph "Core Client Applications"
        AppShell --> MC[Mission Control / MCard Manager: app.html]
        AppShell --> RL[Responsive UI Lab: responsive-lab.html]
        AppShell --> FI[Fiber Inspector: fiber-inspector.html]
        AppShell --> FC[Fiber Conformance: fiber-conformance.html]
        AppShell --> SR[Sprint Registry: sprint-registry.html]
    end

    subgraph "Execution & Rendering Engines"
        MC --> PR[Polymorphic Content Pipeline: RendererRegistry]
        MC --> CLM[Cubical Logic Model: clm-kernel v0.0.33]
        MC --> WLLM[In-Browser AI: WebLLM / WebGPU]
        MC --> P2P[WebRTC Mesh: Serverless & WebSocket Signaled]
    end

    subgraph "Host Services (Node.js)"
        CLM --> WS[Express & WebSocket Server: ws-server.js]
        P2P --> WS
        WS --> MCardAPI[SQLite Storage: server/mcard-api.mjs]
        WS --> TestRunsAPI[Test Runs & Bombadil: server/test-run-api.mjs]
        WS --> CLMAPI[CLM Registry API: routes/clm.js]
    end

    subgraph "Infrastructure & Delivery"
        WS --> Docker[Docker & Local Bombadil Compose]
        WS --> STUN[Coturn STUN/TURN Service]
        WS --> R2[Cloudflare R2 Object Storage]
    end
```

---

## 2. Monorepo Package Topology

The repository is structured as an npm workspaces monorepo containing modular libraries under [`packages/`](../../packages):

| Package | Path | Purpose | Key Exports & Dependencies |
| :--- | :--- | :--- | :--- |
| **`@pkcjs/core`** | [`packages/core`](../../packages/core/README.md) | Lightweight module loader and capability detection for browser environments | Feature detection (`webworkers`, `webrtc`, `indexeddb`, `webgpu`), modular loader |
| **`@pkcjs/markdown-renderer`** | [`packages/markdown-renderer`](../../packages/markdown-renderer/README.md) | Modular Markdown parser with math and diagram support | `marked`, `katex`, `mermaid`, sanitized HTML generation |
| **`@pkcjs/p2p`** | [`packages/p2p`](../../packages/p2p/README.md) | Serverless peer-to-peer networking | WebRTC connection orchestrator, manual SDP/QR code exchange |
| **`pkc-server`** | [`packages/server`](../../packages/server/README.md) | Server utilities, WebSocket gateway & Express middleware | Signaling bridge, room registry, proxy handlers |

---

## 3. High-Level Functional Capabilities

```mermaid
mindmap
  root((PageSim Platform))
    Mission Control & MCard Management
      MCard Lifecycle & CRUD
      Local-First SQLite & IndexedDB Storage
      Dynamic View Portals (Maps, Calendars, 3D)
      PWA Offline Engine & Install Modals
    Polymorphic Rendering Pipeline
      Markdown with Callouts & Code Blocks
      LaTeX Math (KaTeX & MathJax v3)
      TikZ-CD Commutative Diagrams (TikZJax / SVG)
      Audio Synthesis (Tone.js) & Waveforms
      Video & PDF In-Browser Viewing
    Cubical Logic Model (CLM)
      clm-kernel v0.0.33 Evaluation
      Fault-Isolated Iframe Membrane
      Fiber Inspector & Conformance Harness
      Redux Type-Theoretic State Middleware
    WebRTC P2P Collaboration
      Serverless P2P (QR Code / Manual SDP)
      WebSocket Signaled Multi-User Mesh
      Multi-Party Video Meeting Rooms
      STUN/TURN NAT Traversal
    Multiplayer Realtime Games
      P2P Tic-Tac-Toe
      Authenticated Monopoly
      Authenticated Chess
      Authenticated Go
      D&D Bali Adventure Engine
    Authentication & Security
      Zitadel OAuth 2.0 / OIDC
      PKCE Code Challenge Verification
      Secure Session State & Redux Auth Slice
    In-Browser Artificial Intelligence
      WebLLM Client Engine (@mlc-ai/web-llm)
      WebGPU Hardware Acceleration
      Zero-Server Streaming Chat & Inference
    Observability & Variational Principles
      Software Lagrangian Mechanics (L = S - H)
      Fibration Dashboard & Correctness Evaluation
      Grafana Faro Real User Monitoring (RUM)
    Design System & Viewport Workbench
      Responsive UI Lab & Rotation Simulation
      Declarative Device Preset Registry
      Penpot Design Sync & Drift Verification
    DevOps & Cloud Native Delivery
      Docker & Multi-Container Compose
      ArgoCD GitOps & Kubernetes Ingress
      Cloudflare R2 Storage Synchronization
      Automated Daily Metric Reports
```

---

## 4. Master Entry Points & Routing Directory

| Entry Point / View | URL / File Path | Core Functionality |
| :--- | :--- | :--- |
| **Mission Control Portal** | [`index.html`](../../src/pages/index.astro) | System navigation hub, environment configuration loader, single-page 4-modality MCard viewer (`?noredirect=1`). |
| **MCard Manager (Retired `SLC-02`)** | app.html (retired in `SPRINT-SLC-02`) | Legacy IndexedDB dashboard retired; SQLite Triad API remains served via [`server/mcard-api.mjs`](../../server/mcard-api.mjs). |
| **Responsive UI Lab** | [`responsive-lab.html`](../../src/pages/responsive-lab.astro) | Multi-device viewport testing workbench with device rotation, custom dimension scaling, and layout freeze analysis. |
| **Fiber Inspector** | [`fiber-inspector.html`](../../src/pages/fiber-inspector.astro) | Observability and correctness panel evaluating epistemic capability ($S$) against axiomatic entropy ($H$). |
| **Fiber Conformance Harness** | [`fiber-conformance.html`](../../src/pages/fiber-conformance.astro) | Automated test harness verifying Triad compliance and membrane isolation invariants. |
| **CLM Sprint Registry** | [`sprint-registry.html`](../../src/pages/sprint-registry.astro) | Visual SSoT display projection of the 122 sprints and 284 grammar handles from `clm-registry.yaml`. |
| **PKC Design Archive** | [`pkc-docs-index.html`](../../pkc-docs-index.html) | Curated interactive reader for foundational whitepapers (Yoneda Arithmetic, Sovereign Knowledge Networks). |

---

## 5. Functional Documentation Series Index

The functionalities extracted from the PageSim codebase are organized into the following series of dedicated specifications:

1. [`01-MISSION-CONTROL-AND-MCARD-MANAGEMENT.md`](./01-MISSION-CONTROL-AND-MCARD-MANAGEMENT.md)  
   *MCard lifecycle, storage backends (SQLite/WAL), PWA offline caching, and dynamic view management.*
2. [`02-POLYMORPHIC-CONTENT-RENDERING-PIPELINE.md`](./02-POLYMORPHIC-CONTENT-RENDERING-PIPELINE.md)  
   *RendererRegistry, Markdown with callouts, KaTeX/MathJax, TikZ-CD vectorization, and Tone.js audio synthesis.*
3. [`03-CUBICAL-LOGIC-MODEL-AND-FIBER-CORRECTNESS.md`](./03-CUBICAL-LOGIC-MODEL-AND-FIBER-CORRECTNESS.md)  
   *CLM kernel integration (v0.0.33), iframe membrane isolation, Redux CLM middleware, and Fiber conformance.*
4. [`04-WEBRTC-P2P-MESH-AND-REALTIME-COLLABORATION.md`](./04-WEBRTC-P2P-MESH-AND-REALTIME-COLLABORATION.md)  
   *Dual-mode WebRTC (serverless QR/SDP vs WebSocket signaling), RoomService v3, video meetings, and STUN/TURN NAT traversal.*
5. [`05-REALTIME-MULTIPLAYER-BOARD-GAMES.md`](./05-REALTIME-MULTIPLAYER-BOARD-GAMES.md)  
   *Distributed game engines: P2P Tic-Tac-Toe, Authenticated Monopoly, Chess, Go, and D&D Bali adventure.*
6. [`06-AUTHENTICATION-AND-IDENTITY-SYSTEM.md`](./06-AUTHENTICATION-AND-IDENTITY-SYSTEM.md)  
   *Zitadel OAuth2/OIDC integration, PKCE code challenge verification, token refresh cycles, and Redux auth slices.*
7. [`07-IN-BROWSER-AI-AND-WEB-LLM-RUNTIME.md`](./07-IN-BROWSER-AI-AND-WEB-LLM-RUNTIME.md)  
   *Zero-server in-browser WebLLM engine, WebGPU acceleration, model lifecycle management, and streaming chat.*
8. [`08-OBSERVABILITY-LAGRANGIAN-AND-TELEMETRY.md`](./08-OBSERVABILITY-LAGRANGIAN-AND-TELEMETRY.md)  
   *Principle of Least Action (ℒ), Lagrangian software scoring, Fibration dashboards, and Grafana Faro RUM.*
9. [`09-RESPONSIVE-LAB-PENPOT-AND-DESIGN-SYSTEM.md`](./09-RESPONSIVE-LAB-PENPOT-AND-DESIGN-SYSTEM.md)  
   *Responsive UI Lab, device registry, Penpot design sync & drift detection, CSS tokens, and accessibility audits.*
10. [`10-DEV-OPS-ARGO-CD-AND-INFRASTRUCTURE.md`](./10-DEV-OPS-ARGO-CD-AND-INFRASTRUCTURE.md)  
    *Containerization, Kubernetes manifests, ArgoCD GitOps, Cloudflare R2 object storage, and automated daily reporting.*
