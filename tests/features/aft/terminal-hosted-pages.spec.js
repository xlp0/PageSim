// The page simulator drives Studio's server-rendered pages, served by the hosted Studio server
// (TKN_STUDIO_ORIGIN, started the way the AFT gate starts it), under every terminal condition of the
// default matrix in whichever engine the run uses. PageSim injects its probe; the checks are
// tests/fixtures/terminal-routes.js's. Evidence goes to aft-terminal-hosted-pages-<engine>.json.
// Studio's dev-only harnesses (parts-gallery, zen-harness, flux-panel) answer 404 in a production build
// and are not hosted pages.
import { test } from '@playwright/test';
import { simulateRoutes } from '../../fixtures/terminal-routes.js';

/** The hosted pages that render without a seeded workspace. */
export const HOSTED_PAGES = Object.freeze(['/catalog/', '/mcard-library/', '/navigate?scope=aft-spa', '/pcard/render/mermaid']);

test('every hosted Studio page observes each simulated terminal condition and fits it', async ({ browser, browserName }, info) => {
  const origin = process.env.TKN_STUDIO_ORIGIN;
  test.skip(!origin, 'needs a hosted Studio server (TKN_STUDIO_ORIGIN)');
  test.setTimeout(400_000);
  await simulateRoutes({
    browser, browserName, origin, routes: HOSTED_PAGES, inject: true, name: 'hosted-pages',
    dir: process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence'),
  });
});
