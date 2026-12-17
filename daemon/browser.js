/**
 * Which browser agents drive (settings.js `browser`, picked in Setup or Settings): a separate one of
 * omp's own by default, so an agent testing a page never takes over the tab its user is reading.
 * A daemon started from a cmux terminal passes cmux's socket on to its omps, so without `PI_BROWSER_CMUX=0` they would open pages in that terminal's window.
 */

/** @typedef {'isolated' | 'relay' | 'omp'} BrowserChoice */

/** @type {readonly BrowserChoice[]} */
export const BROWSER_CHOICES = Object.freeze(['isolated', 'relay', 'omp']);

/** @type {Readonly<Record<BrowserChoice, Readonly<Record<string, string>>>>} */
const ENV = Object.freeze({
  isolated: Object.freeze({ PI_BROWSER_RELAY: '0', PI_BROWSER_CMUX: '0', PI_BROWSER_TERN: '0' }),
  relay: Object.freeze({ PI_BROWSER_RELAY: '1' }),
  omp: Object.freeze({}),
});

/** omp settings overridden by the env vars above (env wins over config). */
export const BROWSER_SETTINGS = Object.freeze(['browser.relay', 'browser.cmux', 'browser.tern']);

/** @param {BrowserChoice} choice */
export const browserEnv = (choice) => ENV[choice];
