// AFT-11 DoD-AFT-11-08: what the packaged workbench and console windows must show, and the
// pure comparison that turns one window observation into checks. No DOM and no I/O here.
import { canonicalJson, sha256 } from './canonical-json.mjs';

export const SUITE_NAME = 'native-aft-web-desktop-parity';
export const WIDTHS = Object.freeze([1440, 768, 358]);
export const WINDOW_HEIGHT = 900;
export const WINDOWS = Object.freeze(['workbench', 'console']);
// The six built-in themes of the AFT-04D reference, in its key order.
export const THEMES = Object.freeze([
  'dark-default',
  'light-clean',
  'high-contrast',
  'monochrome-eink',
  'matrix-cyber',
  'light-editorial',
]);
// mcard-studio/tests/mcard-studio/e2e/wb_gate_token_parity.spec.ts captured the reference at this density.
export const REFERENCE_DENSITY = 'comfortable';
export const VIEWS = Object.freeze(['abstract', 'concrete', 'balanced', 'topology', 'extensions']);
export const TAB_PREFIX = 'activity-bar-tab-';
export const PLATFORM_KEYS = Object.freeze({
  'darwin-arm64': 'desktop-macos-arm64',
  'linux-arm64': 'desktop-linux-arm64',
});

// PkcNodeWorkbenchShell.tsx + ActivityBar.tsx + ShellSidebarViews.tsx: the landmarks the shell owns.
// Slots (status bar, chat, presenters) are host content and stay out of the signature.
export const SHELL_SIGNATURE = Object.freeze([
  'main:1',
  'navigation[Activity bar]',
  `tablist[Workbench views]:vertical:${VIEWS.join(',')}`,
  'tabpanel#workbench-primary-sidebar:labelledby-selected:h2',
  'order:activity-bar<workbench-primary-sidebar',
]);

const unit = (id, view, ...requires) => Object.freeze({ id, view, requires });
const any = (...selectors) => Object.freeze(selectors);
const section = (label) => `section[aria-label="${label}"]`;

// AFT-04B mapping table rows 86-99 (Console) and 100-105 (Workbench). Each `requires` entry is one
// alternative group; a unit is present when every group matches somewhere in the window. The second
// selector of a Console row is the presenter's own UnavailableActions heading.
export const CONSOLE_PRESENTERS = Object.freeze([
  unit('FirstRunPresenter', 'topology', any('section.node-first-run', section('Node setup'))),
  unit('StorageBudgetPresenter', 'topology', any('[aria-label="Node storage"]')),
  unit('IdentityChainPresenter', 'topology', any('[data-testid="identity-chain-presenter"]', section('Identity chain'))),
  unit('LlmProviderConsolePresenter', 'topology', any('[data-testid="llm-provider-console"]', section('Model providers'))),
  unit('AgentGatePresenter', 'topology', any('[data-testid="agent-gate-panel"]', section('Agent governance'))),
  unit('RoutingConsolePresenter', 'topology', any('[data-testid="routing-console-presenter"]', section('Routing'))),
  unit('PeerIdentityChipPresenter', 'topology', any('[data-testid="peer-identity-chip"]', section('Peer identity'))),
  unit('PeerPanePresenter', 'topology', any('[data-testid="peer-pane-presenter"]', section('Peers'))),
  unit('BinaryConsentConsoleShell', 'topology',
    any('[data-testid="binary-consent-console-dialog"]', section('Binary execution'))),
  unit('ExaminationPacksPresenter', 'concrete', any('[data-testid="examination-packs-panel"]')),
  unit('ClmExaminerPresenter', 'concrete', any('[data-testid="clm-examiner"]'),
    any('[data-testid="examiner-lens-balanced"]', '[data-testid="examiner-panel-balanced"]')),
  unit('SeedCatalogPresenter', 'abstract', any('[data-testid="seed-catalog-presenter"]', section('Seed catalog'))),
  unit('NamespacePanePresenter', 'abstract', any('[data-testid="namespace-pane-presenter"]', section('Node namespace'))),
  unit('ExtensionGallery:console', 'extensions',
    any('[data-testid="extension-gallery-viewlet"]', '.extension-gallery-container')),
]);

export const WORKBENCH_GROUPS = Object.freeze([
  // The Web stage is DockviewSpatialWorkbench, which browserAbsorption.rendered.test.tsx pairs with it.
  unit('CardStagePresenter', 'abstract', any(
    '[data-testid="desktop-dockview-host"]',
    '[data-testid="card-stage-presenter"]',
    '[data-testid="card-stage-empty"]',
    '[data-testid="dockview-spatial-workbench"]',
  )),
  unit('CardDetailPresenter', 'abstract',
    any('[data-testid="card-detail-presenter"]', '[data-testid="card-detail-empty"]', '[aria-label="Card detail"]')),
  unit('EvidencePanelPresenter', 'balanced', any('[data-testid="evidence-panel-presenter"]')),
  unit('SessionPanePresenter', 'balanced', any('[data-testid="session-pane-presenter"]')),
  unit('ExtensionGallery:workbench', 'extensions',
    any('[data-testid="workbench-extension-gallery"]', '[data-testid="extension-gallery-viewlet"]')),
  // workbenchShell.tsx inline controls: header badges, handle relocation, byte-only file drop, REPL inputs.
  unit('workbenchShell:inline', 'concrete',
    any('[data-testid="workbench-plane-badge"]'),
    any('[data-testid="workbench-file-drop-zone"]'),
    any('[data-testid="workbench-relocate-button"]'),
    any('[data-testid="workbench-repl-controls"]')),
]);

export const ABSORBED = Object.freeze({ console: CONSOLE_PRESENTERS, workbench: WORKBENCH_GROUPS });

/** The selectors a census probe evaluates inside the page; presence is decided here, not there. */
export const probeUnits = (units) => units.map((u) => ({ id: u.id, selectors: u.requires.flat() }));

/** Reference key of web-token-reference.json; the Web index route is the bare `<theme>/` key. */
export const referenceKey = (theme, route) => `${theme}/${route === 'index' ? '' : route}`;

/** JS twin of scripts/ci/aft_checks/theme_tokens.py `compare_computed_tokens`. */
export function compareComputedTokens(webValues, desktopValues) {
  const names = new Set([...Object.keys(webValues), ...Object.keys(desktopValues)]);
  return [...names]
    .filter((name) => name.startsWith('--mcard-') && webValues[name] !== desktopValues[name])
    .sort();
}

/** Validate the reference: every theme needs both window keys with a non-empty token map. */
export function referenceRows(reference, routes = WINDOWS) {
  const rows = {};
  for (const theme of THEMES) {
    for (const route of routes) {
      const key = referenceKey(theme, route);
      const values = reference?.[key];
      if (!values || typeof values !== 'object' || Object.keys(values).length === 0) {
        throw new Error('web token reference lacks ' + key);
      }
      rows[key] = values;
    }
  }
  return rows;
}

export const referenceNames = (rows) => [...new Set(Object.values(rows).flatMap(Object.keys))].sort();

/** Derive the comparable shell landmark signature from one raw readShell() observation. */
export function shellSignature(topology) {
  if (!topology?.present) return ['shell:absent'];
  const selected = topology.tabs.find((t) => t.selected);
  const tabs = topology.tabs.map((t) => (t.id.startsWith(TAB_PREFIX) ? t.id.slice(TAB_PREFIX.length) : t.id));
  const controlled = topology.tabs.every((t) => t.controls === 'workbench-primary-sidebar');
  const panel = topology.panel;
  const labelled = panel && selected && panel.labelledby === selected.id ? 'labelledby-selected' : 'labelledby-other';
  const railAt = topology.parts.indexOf('activity-bar');
  const panelAt = topology.parts.indexOf('workbench-primary-sidebar');
  const main = topology.main_count === 1 && topology.shell_in_main ? 'main:1'
    : `main:${topology.main_count}${topology.shell_in_main ? '' : ':outside'}`;
  return [
    main,
    topology.rail ? `navigation[${topology.rail.label}]` : 'navigation:absent',
    topology.tablist
      ? `tablist[${topology.tablist.label}]:${topology.tablist.orientation}:${tabs.join(',')}${controlled ? '' : ':uncontrolled'}`
      : 'tablist:absent',
    panel ? `tabpanel#${panel.id}:${labelled}:${panel.heading ?? 'no-heading'}` : 'tabpanel:absent',
    railAt >= 0 && panelAt > railAt ? 'order:activity-bar<workbench-primary-sidebar' : `order:${topology.parts.join('<')}`,
  ];
}

/** The shell signature read with each rail view selected; an unread view yields `shell:absent`. */
export const viewSignatures = (views) => VIEWS.map((view) => [view, shellSignature(views[view]?.shell)]);

// Studio sets these inline from the container width (ShellEnvironment.ts, RESPONSIVE_PRESETS in
// themePresets.ts), so a reference captured at one viewport holds them for that width only.
export const RESPONSIVE_TOKENS = Object.freeze(['--mcard-rail-collapsed']);
export const responsiveOnly = (divergent) =>
  divergent.length > 0 && divergent.every((name) => RESPONSIVE_TOKENS.includes(name));

/** Union one window's per-view census rows into a per-unit presence verdict. */
export function censusSummary(views, units) {
  return units.map((u) => {
    const seen = new Map();
    for (const [view, record] of Object.entries(views)) {
      const row = record.rows.find((r) => r.id === u.id);
      for (const hit of row?.hits ?? []) {
        if (hit.count > 0) seen.set(hit.selector, [...(seen.get(hit.selector) ?? []), view]);
      }
    }
    const groups = u.requires.map((group) => group.filter((s) => seen.has(s)));
    return {
      id: u.id,
      present: groups.every((g) => g.length > 0),
      views: [...new Set(groups.flat().flatMap((s) => seen.get(s)))].sort(),
      expected_view: u.view,
      matched: groups.flat(),
    };
  });
}

/** Distinct token maps across themes; equal maps mean a theme switch did not take effect. */
export const distinctTokenSets = (themes) =>
  new Set(Object.values(themes).map((t) => sha256(canonicalJson(t.values ?? {})))).size;

const check = (id, ok, detail) => ({ id, ok: Boolean(ok), ...(ok ? {} : { detail }) });

/** Checks for one observed window against the absorbed units and the reference rows. */
/**
 * The responsive tokens Studio applies at a width, read from its own source exactly as the root gate reads
 * them (scripts/ci/aft_checks/desktop_parity.py responsive_overlay): RESPONSIVE_PRESETS tokens in
 * themePresets.ts, chosen by computeResponsiveProfile in responsiveProfile.ts.
 */
export function responsiveOverlay(presetsText, profileText, widths = WIDTHS) {
  const tokens = {};
  const preset = /\{ id: '([\w-]+)', handle: H\('responsive'[^\n]*?tokens: \{([^}]*)\}/g;
  for (const [, id, body] of presetsText.matchAll(preset)) {
    tokens[id] = Object.fromEntries([...body.matchAll(/'(--mcard-[\w-]+)': '([^']*)'/g)].map(([, k, v]) => [k, v]));
  }
  const fn = /export function computeResponsiveProfile\(width: number\): ResponsiveId \{([\s\S]*?)\n\}/.exec(profileText);
  const body = fn?.[1] ?? '';
  const rules = [...body.matchAll(/if \(width >= (\d+)\) return '([\w-]+)';/g)]
    .map(([, w, id]) => [Number(w), id]).sort((a, b) => b[0] - a[0]);
  const fallback = /\n\s*return '([\w-]+)';\s*$/.exec(body)?.[1];
  if (!Object.keys(tokens).length || !rules.length || !fallback) throw new Error("Studio's responsive axis could not be read");
  const profile = (width) => rules.find(([w]) => width >= w)?.[1] ?? fallback;
  return Object.fromEntries(widths.map((width) => [width, tokens[profile(width)] ?? {}]));
}

export function windowChecks(label, observed, { units, rows, route = label, overlay = {} }) {
  const out = [];
  for (const width of WIDTHS) {
    const at = observed.widths?.[width];
    const id = `${label}/${width}`;
    if (!at) {
      out.push(check(`${id}/observed`, false, 'width not observed'));
      continue;
    }
    out.push(check(`${id}/width`, at.viewport?.width === width,
      { viewport: at.viewport, resize_error: at.topology?.resize_error ?? null }));
    const off = viewSignatures(at.census ?? {}).filter(([, s]) => canonicalJson(s) !== canonicalJson(SHELL_SIGNATURE));
    out.push(check(`${id}/topology`, off.length === 0, { views: Object.fromEntries(off) }));
    const census = censusSummary(at.census ?? {}, units);
    const missing = census.filter((c) => !c.present).map((c) => c.id);
    out.push(check(`${id}/census`, missing.length === 0, { missing }));
    for (const theme of THEMES) {
      const read = at.themes?.[theme];
      const expected = { ...rows[referenceKey(theme, route)], ...overlay[width] };
      const divergent = read ? compareComputedTokens(expected, read.values) : ['unread'];
      out.push(check(`${id}/tokens/${theme}`, read?.applied && divergent.length === 0,
        { divergent, responsive_only: responsiveOnly(divergent) }));
    }
    const applied = THEMES.every((t) => at.themes?.[t]?.applied);
    const distinct = distinctTokenSets(at.themes ?? {});
    out.push(check(`${id}/theme-switch`, applied && distinct === THEMES.length, { applied, distinct }));
  }
  return out;
}

export const CHECKS_PER_WIDTH = 4 + THEMES.length;
export const GLOBAL_CHECKS = Object.freeze(['flavour', 'frontend', 'isolation', 'handoff']);
export const expectedCheckCount = () => WINDOWS.length * WIDTHS.length * CHECKS_PER_WIDTH + GLOBAL_CHECKS.length;

/** Fold checks into the verdict the suite returns; `passed` becomes the harness test count. */
export function verdict(checks) {
  const failures = checks.filter((c) => !c.ok);
  return { checks: checks.length, passed: checks.length - failures.length, failures };
}

export function platformKey(platform, arch) {
  const key = PLATFORM_KEYS[`${platform}-${arch}`];
  if (!key) throw new Error(`no AFT-11 L5 row for ${platform}-${arch}`);
  return key;
}
