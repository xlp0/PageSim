/**
 * Playwright Test Suite: Multi-Dimensional Presentation Lattice & Faro Telemetry
 * 
 * Verifies:
 * 1. Initial mission control state & top control bar mounting
 * 2. Interactive theme switching (Dark -> Light -> High-Contrast -> Dark)
 * 3. Energy-saving low power mode (0ms animation duration, 0px blur)
 * 4. Grafana Faro Web SDK RUM telemetry and lattice coordinate decoration
 * 5. Responsive form-factor layout integrity (zero horizontal overflow)
 * 
 * Designed for headed execution with slow-motion visual observation.
 */

import { test, expect } from '@playwright/test';

test.describe('PageSim Presentation Lattice & Observability', () => {

  test.beforeEach(async ({ page }) => {
    // The portal lives at ?noredirect=1; bare "/" redirects to the Responsive UI Lab.
    await page.goto('/?noredirect=1');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('.top-controls', { state: 'visible', timeout: 10000 });

    // Wait for ES modules and presentation controller to hydrate
    await page.waitForFunction(() =>
      window.__presentation_controller !== undefined &&
      window.__faro_collector !== undefined &&
      window.__least_action_navigator !== undefined
    );

    // Initialize to canonical baseline: dark theme + balanced power mode
    await page.evaluate(() => {
      window.__presentation_controller.setTheme('dark', false);
      window.__presentation_controller.setPowerMode('balanced', false);
    });
    await page.waitForTimeout(200);
  });

  test('1. Page loads with mission control title and top controls', async ({ page }) => {
    // Verify title
    await expect(page).toHaveTitle(/GovTech Platform \| Mission Control/);

    // Verify top controls are mounted
    const themeBtn = page.locator('#theme-toggle-btn');
    const powerBtn = page.locator('#power-toggle-btn');
    const faroBadge = page.locator('#faro-status-badge');

    await expect(themeBtn).toBeVisible();
    await expect(powerBtn).toBeVisible();
    await expect(faroBadge).toBeVisible();

    // Verify initial labels
    await expect(themeBtn).toContainText('Dark');
    await expect(powerBtn).toContainText('Normal');
    await expect(faroBadge).toContainText('Faro RUM');
  });

  test('2. Interactive theme switching: Dark -> Light -> High-Contrast -> Dark', async ({ page }) => {
    const themeBtn = page.locator('#theme-toggle-btn');
    const html = page.locator('html');

    // Initial state: Dark
    console.log('[Test] Step 1: Initial dark theme verified');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(themeBtn).toContainText('Dark');
    await page.waitForTimeout(600);

    // Click 1: Switch to Light Theme
    console.log('[Test] Step 2: Toggling to Light theme');
    await themeBtn.click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(themeBtn).toContainText('Light');
    await expect(page.locator('#theme-icon')).toHaveAttribute('data-icon', 'sun');
    await expect(page.locator('#theme-icon svg')).toBeVisible();

    // Verify light background semantic token applied
    const lightBg = await page.evaluate(() => {
      return getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim();
    });
    console.log(`[Test] Light mode --color-bg token: ${lightBg}`);
    expect(lightBg).toBe('#f8fafc');
    await page.waitForTimeout(700);

    // Click 2: Switch to High-Contrast Theme
    console.log('[Test] Step 3: Toggling to High-Contrast theme');
    await themeBtn.click();
    await expect(html).toHaveAttribute('data-theme', 'high-contrast');
    await expect(themeBtn).toContainText('Contrast');
    await expect(page.locator('#theme-icon')).toHaveAttribute('data-icon', 'eye');
    await expect(page.locator('#theme-icon svg')).toBeVisible();

    // Verify high-contrast black background semantic token
    const contrastBg = await page.evaluate(() => {
      return getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim();
    });
    console.log(`[Test] High-contrast --color-bg token: ${contrastBg}`);
    expect(contrastBg).toBe('#000000');
    await page.waitForTimeout(700);

    // Click 3: Return to Dark Theme
    console.log('[Test] Step 4: Returning to Dark theme');
    await themeBtn.click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(themeBtn).toContainText('Dark');
    await expect(page.locator('#theme-icon')).toHaveAttribute('data-icon', 'moon');
    await expect(page.locator('#theme-icon svg')).toBeVisible();
    await page.waitForTimeout(500);
  });

  test('3. Energy-saving mode: enforces 0ms animations and eliminates blur', async ({ page }) => {
    const powerBtn = page.locator('#power-toggle-btn');
    const html = page.locator('html');

    // Verify initial normal mode
    console.log('[Test] Power step 1: Initial balanced power mode');
    await expect(powerBtn).toContainText('Normal');

    // Check normal animation duration (250ms)
    const normalDuration = await page.evaluate(() => {
      return getComputedStyle(document.documentElement).getPropertyValue('--motion-duration-normal').trim();
    });
    console.log(`[Test] Normal motion duration: ${normalDuration}`);
    expect(normalDuration).toBe('250ms');
    await page.waitForTimeout(500);

    // Click: Switch to Energy-Saving (Eco)
    console.log('[Test] Power step 2: Toggling to Energy-Saving (Eco) mode');
    await powerBtn.click();
    await expect(html).toHaveAttribute('data-power-mode', 'energy-saving');
    await expect(powerBtn).toContainText('Eco');
    await expect(page.locator('#power-icon')).toHaveAttribute('data-icon', 'battery');
    await expect(page.locator('#power-icon svg')).toBeVisible();

    // Verify zero motion duration in eco mode
    const ecoDuration = await page.evaluate(() => {
      return getComputedStyle(document.documentElement).getPropertyValue('--motion-duration-normal').trim();
    });
    console.log(`[Test] Eco motion duration: ${ecoDuration}`);
    expect(ecoDuration).toBe('0ms');

    // Verify blur is eliminated (0px)
    const ecoBlur = await page.evaluate(() => {
      return getComputedStyle(document.documentElement).getPropertyValue('--blur-surface').trim();
    });
    console.log(`[Test] Eco blur surface: ${ecoBlur}`);
    expect(ecoBlur).toBe('0px');
    await page.waitForTimeout(700);

    // Click: Return to Normal mode
    console.log('[Test] Power step 3: Returning to Normal power mode');
    await powerBtn.click();
    await expect(html).toHaveAttribute('data-power-mode', 'balanced');
    await expect(powerBtn).toContainText('Normal');
    await expect(page.locator('#power-icon')).toHaveAttribute('data-icon', 'zap');
    await expect(page.locator('#power-icon svg')).toBeVisible();
    await page.waitForTimeout(500);
  });

  test('4. Grafana Faro telemetry collector and lattice coordinate decoration', async ({ page }) => {
    // Verify telemetry collector is initialized in browser runtime
    const telemetryInfo = await page.evaluate(() => {
      const faro = window.__faro_collector;
      if (!faro) return { initialized: false };
      return {
        initialized: true,
        appName: faro.appName,
        appVersion: faro.appVersion,
        endpoint: faro.collectorUrl,
        coordinate: faro.getLatticeCoordinate()
      };
    });

    console.log('[Test] Telemetry info:', JSON.stringify(telemetryInfo, null, 2));
    expect(telemetryInfo.initialized).toBe(true);
    expect(telemetryInfo.appName).toBe('landing-page-deployment-unit');
    expect(telemetryInfo.coordinate).toHaveProperty('display_mode');
    expect(telemetryInfo.coordinate).toHaveProperty('power_mode');
    await page.waitForTimeout(500);
  });

  test('5. Responsive layout invariance across Type Lattice viewports', async ({ page }) => {
    const overflowOffenders = () =>
      page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        return Array.from(document.querySelectorAll('body *'))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && (r.left < -1 || r.right > vw + 1);
          })
          .slice(0, 6)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return `${el.tagName.toLowerCase()}#${el.id || '-'}.${(el.className || '-').toString().split(' ')[0]} left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`;
          });
      });

    // Narrow Mobile Viewport (358x800) - checks no header collision or min-height: 1180px void
    await page.setViewportSize({ width: 358, height: 800 });
    await page.waitForTimeout(600);
    const compactAudit = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const topControls = document.querySelector('.top-controls');
      const h1 = document.querySelector('h1');
      const container = document.querySelector('.container');
      const pill = document.querySelector('#mcard-sovereign-pill');
      const topRect = topControls?.getBoundingClientRect();
      const h1Rect = h1?.getBoundingClientRect();
      return {
        scrollOverflow: document.documentElement.scrollWidth > vw,
        containerMinHeight: container ? getComputedStyle(container).minHeight : null,
        pillDisplay: pill ? getComputedStyle(pill).display : null,
        headerOverlapsH1: Boolean(topRect && h1Rect && topRect.bottom > h1Rect.top + 1),
      };
    });
    expect(await overflowOffenders(), '358px viewport bidirectional overflow').toEqual([]);
    expect(compactAudit.scrollOverflow).toBe(false);
    expect(compactAudit.containerMinHeight).not.toBe('1180px');
    expect(compactAudit.headerOverlapsH1).toBe(false);

    // Mobile Viewport (iPhone 14)
    console.log('[Test] Responsive check: Mobile (390x844)');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(600);

    const mobileOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(await overflowOffenders(), 'mobile viewport overflow').toEqual([]);
    expect(mobileOverflow).toBe(false);

    // Tablet Viewport (iPad 768x1024 & 820x1180)
    for (const tabletSize of [
      { label: 'Tablet (768x1024)', width: 768, height: 1024 },
      { label: 'Tablet (820x1180)', width: 820, height: 1180 }
    ]) {
      console.log(`[Test] Responsive check: ${tabletSize.label}`);
      await page.setViewportSize({ width: tabletSize.width, height: tabletSize.height });
      await page.waitForTimeout(400);

      const tabletOverflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth;
      });
      expect(await overflowOffenders(), `${tabletSize.label} overflow`).toEqual([]);
      expect(tabletOverflow).toBe(false);
    }

    // Desktop Viewport (1440x900)
    console.log('[Test] Responsive check: Desktop (1440x900)');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(400);

    const desktopOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(await overflowOffenders(), 'desktop viewport overflow').toEqual([]);
    expect(desktopOverflow).toBe(false);
  });

  test('10. Responsive UI Lab: verify full-window workbench navigation from top control button and landing card link', async ({ page }) => {
    const labBtn = page.locator('#responsive-ui-lab-btn');
    const fullpageCardLink = page.locator('#responsive-ui-lab-fullpage-link');

    await expect(labBtn).toBeVisible();
    await expect(labBtn).toHaveAttribute('href', 'responsive-lab.html');
    await expect(fullpageCardLink).toBeVisible();
    await expect(fullpageCardLink).toHaveAttribute('href', 'responsive-lab.html');

    // Step 1: Navigate to Responsive UI Lab via top control button
    console.log('[Test] Step 1: Navigating to Responsive UI Lab full-window workbench via top button');
    await labBtn.click();
    await page.waitForLoadState('domcontentloaded');

    // Verify full-window workbench URL and header
    expect(page.url()).toContain('responsive-lab.html');
    await expect(page.locator('#lab-main-heading')).toContainText('Responsive UI Lab');

    // Step 2: Return to Portal via back button
    console.log('[Test] Step 2: Returning to GovTech OS Portal via back button');
    await page.locator('#btn-back-home').click();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('h1')).toContainText('GovTech OS');

    // Step 3: Navigate to Responsive UI Lab via landing card link
    console.log('[Test] Step 3: Navigating to Responsive UI Lab full-window workbench via card link');
    await page.locator('#responsive-ui-lab-fullpage-link').click();
    await page.waitForLoadState('domcontentloaded');
    expect(page.url()).toContain('responsive-lab.html');
    await expect(page.locator('#lab-main-heading')).toContainText('Responsive UI Lab');
  });

  test('11. Responsive UI Lab Viewport & Orientation Test Harness: full-window workbench orientation toggles, size presets, and iframe sandbox diagnostics', async ({ page }) => {
    // Navigate directly to responsive-lab.html
    console.log('[Test] Step 1: Loading Responsive UI Lab full-window workbench directly');
    await page.goto('/responsive-lab.html');
    await page.waitForLoadState('domcontentloaded');

    const workspaceContainer = page.locator('#lab-workspace-container');
    const controlledSizeController = page.locator('#controlled-size-controller');
    const controlledFrame = page.locator('#controlled-panel-frame');
    const controlledFrameDim = page.locator('#controlled-frame-dim');
    const controlledStatus = page.locator('#controlled-panel-status');
    const customWidthInput = page.locator('#controlled-width-input');
    const applyCustomWidthBtn = page.locator('#btn-apply-custom-dim');
    const customHeightInput = page.locator('#controlled-height-input');
    const btnRotate = page.locator('#btn-rotate-viewport');
    const iframe = page.locator('#mission-control-iframe');
    const btnOrientVertical = page.locator('#btn-orient-vertical');
    const btnOrientHorizontal = page.locator('#btn-orient-horizontal');
    const btnArrangeHorizontal = page.locator('#btn-arrange-horizontal');
    const btnArrangeVertical = page.locator('#btn-arrange-vertical');
    const siteSelector = page.locator('#public-site-selector');
    const loadIframeBtn = page.locator('#btn-load-in-iframe');
    const corsBlockAlert = page.locator('#cors-block-alert');
    const corsBlockReason = page.locator('#cors-block-reason');
    const corsStatusPill = page.locator('#cors-status-pill');

    // Step 1: Verify full-window stage container and 100% screen real-estate
    await expect(page.locator('.lab-stage-container')).toBeVisible();
    await expect(controlledSizeController).toBeVisible();
    await expect(iframe).toHaveAttribute('src', '/tests/fixtures/spa-test-target.html');
    await expect(corsStatusPill).toContainText('Controlled Viewport Active');

    // Step 2: Test Dual Workspace Arrangement (Side-by-Side Horizontal vs Stacked Vertical)
    console.log('[Test] Step 2a: Verifying default Horizontal (Side-by-Side) workspace arrangement');
    await expect(btnArrangeHorizontal).toHaveClass(/active/);
    await expect(workspaceContainer).toHaveClass(/arrangement-horizontal/);

    console.log('[Test] Step 2b: Switching to Vertical (Stacked) workspace arrangement');
    await btnArrangeVertical.click();
    await page.waitForTimeout(300);
    await expect(btnArrangeVertical).toHaveClass(/active/);
    await expect(workspaceContainer).toHaveClass(/arrangement-vertical/);

    console.log('[Test] Step 2c: Switching back to Horizontal (Side-by-Side) workspace arrangement');
    await btnArrangeHorizontal.click();
    await page.waitForTimeout(300);
    await expect(btnArrangeHorizontal).toHaveClass(/active/);
    await expect(workspaceContainer).toHaveClass(/arrangement-horizontal/);

    // Step 3: Verify Full (100%) starts Responsive with orientation controls disabled, then select Desktop
    await expect(btnOrientVertical).toBeDisabled();
    await expect(btnOrientHorizontal).toBeDisabled();
    await expect(btnRotate).toBeDisabled();
    await expect(controlledFrameDim).toContainText('Responsive');
    await expect(controlledStatus).toContainText('Responsive');

    // RVP-03: Desktop is MacBook Air 13" (1280px) and initializes Landscape automatically
    await page.locator('#btn-size-desktop').click();
    await page.waitForTimeout(500);
    await expect(page.locator('#btn-size-desktop')).toHaveClass(/active/);
    await expect(btnOrientHorizontal).toBeEnabled();
    await expect(btnOrientHorizontal).toHaveClass(/active/);
    await expect(controlledFrame).toHaveClass(/orientation-horizontal/);
    await expect(controlledFrameDim).toContainText('1280px');
    await expect(controlledFrameDim).toContainText('Landscape');
    await expect(controlledStatus).toContainText('Landscape');

    // Step 4: Test Portrait / Rotate orientation toggling on a rotatable preset
    await btnOrientVertical.click();
    await page.waitForTimeout(400);
    await expect(btnOrientVertical).toHaveClass(/active/);
    await expect(controlledFrame).toHaveClass(/orientation-vertical/);
    await expect(controlledFrameDim).toContainText('Portrait');

    await btnRotate.click();
    await page.waitForTimeout(400);
    await expect(btnOrientHorizontal).toHaveClass(/active/);
    await expect(controlledFrame).toHaveClass(/orientation-horizontal/);
    await expect(controlledFrameDim).toContainText('Landscape');

    // Step 5: Test size presets on the full-window stage (phone opens Portrait directly)
    await page.locator('#btn-size-mobile').click();
    await page.waitForTimeout(400);
    await expect(page.locator('#btn-size-mobile')).toHaveClass(/active/);
    await expect(iframe).toHaveCSS('width', '393px');
    await expect(controlledFrameDim).toContainText('393px');
    await expect(controlledFrameDim).toContainText('Portrait');

    await page.locator('#btn-size-tablet').click();
    await page.waitForTimeout(400);
    await expect(page.locator('#btn-size-tablet')).toHaveClass(/active/);
    await expect(iframe).toHaveCSS('width', '820px');
    await expect(controlledFrameDim).toContainText('820px');

    await page.locator('#btn-size-full').click();
    await page.waitForTimeout(400);
    await expect(page.locator('#btn-size-full')).toHaveClass(/active/);
    await expect(controlledFrameDim).toContainText('100%');
    await expect(controlledFrameDim).toContainText('Responsive');
    await expect(btnRotate).toBeDisabled();

    await customWidthInput.fill('850');
    await customHeightInput.fill('900');
    await expect(customWidthInput).toHaveValue('850');
    await applyCustomWidthBtn.click();
    await page.waitForTimeout(400);
    await expect(iframe).toHaveCSS('width', '850px');
    await expect(iframe).toHaveCSS('height', '900px');
    await expect(controlledFrameDim).toContainText('850px');
    await expect(btnRotate).toBeEnabled();

    await page.locator('#btn-size-full').click();
    await page.waitForTimeout(400);
    await expect(page.locator('#btn-size-full')).toHaveClass(/active/);
    await expect(controlledFrameDim).toContainText('100%');
    await expect(controlledFrameDim).toContainText('Responsive');

    // Step 6: Test browser security boundary on iframe-incompatible pages
    console.log('[Test] Step 6: Testing browser sandbox boundary with GitHub (X-Frame-Options: DENY)');
    await siteSelector.selectOption('https://github.com');
    await loadIframeBtn.click();
    await page.waitForTimeout(600);

    // Verify the browser security alert explains why capture is disabled
    await expect(corsBlockAlert).toBeVisible();
    await expect(corsBlockReason).toContainText('X-Frame-Options: DENY');
    await expect(corsBlockAlert).toContainText('Capture is disabled for blocked targets');
    await expect(corsStatusPill).toContainText('Iframe Blocked');
  });

});

