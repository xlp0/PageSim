// In-page probes for the AFT-11 parity suite. WebDriver `browser.execute` and Playwright
// `page.evaluate` both serialise these functions with toString(), so each one must stay
// self-contained: one plain-object argument, no imports, no references to module scope.

/** Raw facts about the PkcNodeWorkbenchShell landmarks; aft-parity.mjs turns them into a signature. */
export function readShell() {
  const visible = (el) => Boolean(el) && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const viewport = { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio };
  const shell = document.getElementById('kenotic-shell');
  if (!shell) return { present: false, viewport, title: document.title };
  const mains = Array.from(document.querySelectorAll('main, [role="main"]'));
  const rail = shell.querySelector('nav#activity-bar');
  const tablist = rail ? rail.querySelector('[role="tablist"]') : null;
  const tabs = tablist
    ? Array.from(tablist.querySelectorAll('[role="tab"]')).map((t) => ({
      id: t.id,
      selected: t.getAttribute('aria-selected') === 'true',
      controls: t.getAttribute('aria-controls'),
    }))
    : [];
  const panel = shell.querySelector('#workbench-primary-sidebar');
  const heading = panel ? panel.querySelector(':scope > h1, :scope > h2, :scope > h3') : null;
  const row = shell.querySelector(':scope > .studio-workbench-main');
  const token = (el) => el.id || (typeof el.className === 'string' && el.className.split(' ')[0]) || el.tagName.toLowerCase();
  const landmarks = Array.from(document.querySelectorAll(
    'main, [role="main"], nav, [role="navigation"], [role="tablist"], [role="tabpanel"], ' +
    'section[aria-label], [role="region"], [role="dialog"], [role="alertdialog"], footer, aside',
  )).slice(0, 80).map((el) => [
    el.getAttribute('role') || el.tagName.toLowerCase(),
    el.id ? '#' + el.id : '',
    el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : '',
  ].join(''));
  return {
    present: true,
    viewport,
    title: document.title,
    host: shell.dataset.host || null,
    state: shell.dataset.workbenchState || null,
    tier: shell.dataset.layoutTier || null,
    main_count: mains.length,
    shell_in_main: Boolean(shell.closest('main, [role="main"]')),
    rail: rail ? { label: rail.getAttribute('aria-label'), visible: visible(rail) } : null,
    tablist: tablist
      ? { label: tablist.getAttribute('aria-label'), orientation: tablist.getAttribute('aria-orientation') }
      : null,
    tabs,
    panel: panel
      ? {
        id: panel.id,
        labelledby: panel.getAttribute('aria-labelledby'),
        heading: heading ? heading.tagName.toLowerCase() : null,
        heading_text: heading ? heading.textContent.trim() : null,
        visible: visible(panel),
      }
      : null,
    parts: row ? Array.from(row.children).map(token) : [],
    editor: visible(shell.querySelector('.studio-editor-column')),
    landmarks,
  };
}

/**
 * Select one ActivityBar view through its own tab; the caller polls viewState(). Reselecting a
 * selected tab reopens a collapsed sidebar (ActivityBar onReselect), which narrow Web tiers need.
 */
export function selectView(spec) {
  const tab = document.getElementById('activity-bar-tab-' + spec.view);
  if (!tab) return { found: false };
  const open = Boolean(document.getElementById('workbench-primary-sidebar'));
  if (tab.getAttribute('aria-selected') !== 'true' || !open) tab.click();
  return { found: true };
}

export function viewState() {
  const tab = document.querySelector('#activity-bar [role="tab"][aria-selected="true"]');
  const panel = document.getElementById('workbench-primary-sidebar');
  return { selected: tab ? tab.id : null, labelledby: panel ? panel.getAttribute('aria-labelledby') : null };
}

/** Count each unit selector in the whole window, so shell-root overlays count too. */
export function censusView(spec) {
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const tab = document.querySelector('#activity-bar [role="tab"][aria-selected="true"]');
  const rows = spec.units.map((u) => ({
    id: u.id,
    hits: u.selectors
      .map((selector) => {
        const found = Array.from(document.querySelectorAll(selector));
        return { selector, count: found.length, visible: found.filter(visible).length };
      })
      .filter((hit) => hit.count > 0),
  }));
  return { selected: tab ? tab.id : null, rows };
}

export function themeState() {
  const root = document.documentElement;
  const stored = (key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  return {
    theme: root.getAttribute('data-theme'),
    density: root.getAttribute('data-density'),
    stored_theme: stored('mcard_theme'),
    stored_density: stored('mcard_density'),
  };
}

/**
 * The DOM effect of themeStore.ts ThemeService.applyHandle for a built-in CSS theme: the root
 * `data-theme` attribute plus the `mcard_theme` choice that ThemeScript.astro restores on load.
 * `stored_theme`/`stored_density` set to null remove the stored choice (used to restore).
 */
export function applyTheme(spec) {
  const root = document.documentElement;
  root.setAttribute('data-theme', spec.theme);
  if (spec.density) root.setAttribute('data-density', spec.density);
  const put = (key, value) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      return true;
    } catch { return false; }
  };
  const theme = 'stored_theme' in spec ? spec.stored_theme : 'mcard:ui/theme/' + spec.theme;
  const density = 'stored_density' in spec ? spec.stored_density : 'mcard:ui/density/' + spec.density;
  const persisted = put('mcard_theme', theme) && put('mcard_density', density);
  return { theme: root.getAttribute('data-theme'), density: root.getAttribute('data-density'), persisted };
}

/** Computed `--mcard-*` tokens on the root element, read the way the AFT-04D reference was. */
export function readTokens(spec) {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const enumerated = Array.from(style).filter((name) => name.startsWith('--mcard-'));
  const names = Array.from(new Set(enumerated.concat(spec.names || []))).sort();
  const values = {};
  for (const name of names) values[name] = style.getPropertyValue(name).trim();
  return {
    enumerated: enumerated.length,
    scheme: style.colorScheme,
    attrs: {
      theme: root.getAttribute('data-theme'),
      density: root.getAttribute('data-density'),
      environment: root.getAttribute('data-environment'),
      context: root.getAttribute('data-context'),
    },
    values,
  };
}

/** Callback form for WebDriver executeAsync: the assembled frontend's own window manifest. */
export function readFrontend(_spec, done) {
  fetch('/window-build.json', { cache: 'no-store' })
    .then((response) => response.text().then((text) => done({ status: response.status, url: response.url, text })))
    .catch((error) => done({ status: 0, error: String(error) }));
}
