/** Which browser agents drive: a separate one of omp's own by default, so an agent never takes over the user's tab. */

/** @typedef {'isolated' | 'relay' | 'omp'} BrowserChoice */

/** @type {readonly BrowserChoice[]} */
export const BROWSER_CHOICES = Object.freeze(['isolated', 'relay', 'omp']);

/** @type {Readonly<Record<BrowserChoice, Readonly<Record<string, string>>>>} */
const ENV = Object.freeze({
  isolated: Object.freeze({ PI_BROWSER_RELAY: '0', PI_BROWSER_CMUX: '0', PI_BROWSER_TERN: '0' }),
  relay: Object.freeze({ PI_BROWSER_RELAY: '1' }),
  omp: Object.freeze({}),
});

/** Env vars above override these omp settings. */
export const BROWSER_SETTINGS = Object.freeze(['browser.relay', 'browser.cmux', 'browser.tern']);

/** @param {BrowserChoice} choice */
export const browserEnv = (choice) => ENV[choice];
