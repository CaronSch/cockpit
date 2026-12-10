/**
 * The top bar's risk notice: while a threshold in RISKS.md the daemon measures is crossed
 * (daemon/risks.js), a button names it (omp, Tailscale, default model…) and opens RISKS.md at its
 * section in the File window. A crossed threshold is the owner's to weigh before other work
 * (CLAUDE.md, "How we decide"), and nothing else would tell them: only agents read RISKS.md.
 */
import { button } from './dom.js';
/** @import { DaemonClient } from '../daemon/client.js' */

/** @param {{ daemon: DaemonClient, open: (path: string, line: number) => void }} options */
export function createRiskNotice({ daemon, open }) {
  // Shown only while a threshold is crossed (render), so there is a first one to open.
  const root = button('btn risk-notice', '', () => {
    const [first] = daemon.risks();
    open(first.file, first.at);
  });

  function render() {
    const crossed = daemon.risks();
    root.hidden = crossed.length === 0;
    root.textContent = `RISKS.md: ${crossed.map((r) => r.name).join(', ')}`;
    root.setAttribute('aria-label', `Crossed in RISKS.md: ${crossed.map((r) => r.line).join('; ')}. Opens RISKS.md.`);
  }
  daemon.onRisks(render);
  render();
  return { root };
}
