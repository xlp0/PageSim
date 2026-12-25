/**
 * A terminal probe PageSim installs itself, for pages that do not carry mcard-studio's
 * `installTerminalProbe`: the production app pages. It reports the same readings on the same
 * attributes, marked the same way, so the terminal lens reads every page alike and the lens laws hold
 * both probes to one contract. It runs as a Playwright init script, before the page's own scripts.
 */

/**
 * Runs in the page: marks the document element and keeps its terminal readings current. Chromium and
 * WebKit run init scripts before the document element exists, so the probe waits for it there.
 */
export function installInjectedProbe() {
  if (!document.documentElement) {
    document.addEventListener('readystatechange', installInjectedProbe, { once: true });
    return;
  }
  const root = document.documentElement;
  const spell = (values) => (values.every((value) => typeof value === 'number') ? values.join(',') : null);
  const write = (key, value) => { if (value !== null) root.dataset[key] = value; };
  // Each reading as data: attribute, refreshing events, whether it is read at install, how it reads.
  // Screen readings refresh on load too: Firefox can run the probe before the viewport settles.
  const readings = [
    { key: 'viewport', events: ['resize', 'load'], atInstall: true, read: () => `${innerWidth}x${innerHeight}` },
    { key: 'orientation', events: ['resize', 'load'], atInstall: true, read: () => (matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait') },
    { key: 'pointer', events: ['resize', 'load'], atInstall: true, read: () => (matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine') },
    { key: 'motion', events: ['devicemotion'], atInstall: false, read: (e) => (e?.accelerationIncludingGravity ? spell([e.accelerationIncludingGravity.x, e.accelerationIncludingGravity.y, e.accelerationIncludingGravity.z]) : null) },
    { key: 'tilt', events: ['deviceorientation'], atInstall: false, read: (e) => (e ? spell([e.alpha, e.beta, e.gamma]) : null) },
  ];
  root.setAttribute('data-terminal-probe', '');
  for (const reading of readings) {
    if (reading.atInstall) write(reading.key, reading.read());
    for (const type of reading.events) addEventListener(type, (event) => write(reading.key, reading.read(event)));
  }
  navigator.geolocation?.getCurrentPosition(
    (fix) => write('position', `${fix.coords.latitude},${fix.coords.longitude}`),
    (error) => write('position', `error:${error.code}`),
  );
}

/**
 * The page's fit to its terminal: whether it scrolls sideways, and which visible elements reach past
 * the left or right edge and are cut off: no sideways-scrolling container lets the user reach them.
 */
export async function fit(page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = [...document.querySelectorAll('body *')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return box.width > 0 && box.height > 0 && (box.right > width + 1 || box.left < -1) && style.visibility !== 'hidden' && style.position !== 'fixed';
      })
      // Content inside a sideways-scrolling container is reachable, and content inside a visually hidden
      // container (the 1 px screen-reader pattern) is not shown at all, so neither is cut off.
      .filter((element) => {
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const box = parent.getBoundingClientRect();
          if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && parent.scrollWidth > parent.clientWidth) return false;
          if (style.overflow === 'hidden' && (box.width <= 1 || box.height <= 1)) return false;
        }
        return true;
      })
      .filter((element, _, all) => !all.some((other) => other !== element && other.contains(element)))
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        testid: element.getAttribute('data-testid'),
        text: (element.textContent || '').trim().slice(0, 40),
        left: Math.round(element.getBoundingClientRect().left),
        right: Math.round(element.getBoundingClientRect().right),
      }));
    return { width, scrollWidth: document.documentElement.scrollWidth, clipped };
  });
}
