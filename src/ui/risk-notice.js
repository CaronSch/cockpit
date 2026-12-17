/**
 * The top bar's risk notice: while a threshold in RISKS.md the daemon measures is crossed, a
 * button names it and opens RISKS.md there; its cross dismisses it until that moves on. Only with
 * Settings' *Risk notices* on, as only who develops Cockpit acts on it.
 */
import { button, el } from './dom.js';
import { crossIcon } from './icons.js';
/** @import { DaemonClient } from '../daemon/client.js' */

/** @param {{ daemon: DaemonClient, open: (path: string, line: number) => void }} options */
export function createRiskNotice({ daemon, open }) {
  const root = el('span', 'risk-notice');
  // Shown only while a threshold is crossed (render), so there is a first one to open.
  const show = button('btn risk-notice-open', '', () => {
    const [first] = daemon.risks();
    open(first.file, first.at);
  });
  const dismiss = button('btn risk-notice-dismiss', undefined, () => void daemon.dismissRisks());
  dismiss.append(crossIcon());
  root.append(show, dismiss);

  function render() {
    const crossed = daemon.settings()?.riskNotice ? daemon.risks() : [];
    root.hidden = crossed.length === 0;
    const names = crossed.map((r) => r.name).join(', ');
    show.textContent = `RISKS.md: ${names}`;
    show.setAttribute('aria-label', `Crossed in RISKS.md: ${crossed.map((r) => r.line).join('; ')}. Opens RISKS.md.`);
    dismiss.setAttribute('aria-label', `Dismiss ${names} until ${crossed.length === 1 ? 'it changes' : 'they change'}`);
  }
  daemon.onRisks(render);
  daemon.onSettings(render);
  render();
  return { root };
}
