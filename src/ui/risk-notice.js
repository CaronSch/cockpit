/**
 * The top bar's risk notice: while a threshold in RISKS.md the daemon measures is crossed
 * (daemon/risks.js), a button names it (omp, Tailscale, default model…) and opens RISKS.md at its
 * section in the File window. A crossed threshold is the owner's to weigh before other work
 * (CLAUDE.md, "How we decide"), and nothing else would tell them: only agents read RISKS.md.
 * Shown only to who develops Cockpit (Config's *Risk notices*); the cross beside it dismisses
 * what it names until that moves on, for a version judged safe without editing RISKS.md.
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
    // Only while Config's Risk notices is on: only who develops Cockpit can act on one.
    const crossed = daemon.settings()?.riskNotice ? daemon.risks() : [];
    root.hidden = crossed.length === 0;
    const names = crossed.map((r) => r.name).join(', ');
    show.textContent = `RISKS.md: ${names}`;
    show.setAttribute('aria-label', `Crossed in RISKS.md: ${crossed.map((r) => r.line).join('; ')}. Opens RISKS.md.`);
    dismiss.setAttribute('aria-label', `Dismiss ${names} until they change`);
  }
  daemon.onRisks(render);
  daemon.onSettings(render);
  render();
  return { root };
}
