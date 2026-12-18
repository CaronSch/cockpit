/**
 * Reads omp's launch approval policy (`tools.approvalMode` / `tools.approval`).
 *
 * Used by the freedom ceiling and parent permission approvals (daemon/agents.js):
 * - any per-tool rule in `tools.approval`, `always-ask…`, or an unreadable config → `ask` (user decides);
 * - `write` → `read` (`read` and `search` only);
 * - `yolo` (or unset, omp's default) → `yolo` (file and shell requests).
 */
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, extname, join } from 'node:path';
/** @import { FreedomPolicy } from '../src/acp/profile.js' */

/**
 * Parses one omp YAML or JSON config text; returns null on parse error or non-object root.
 * @param {string} text @param {string} file @returns {Record<string, any> | null}
 */
function parseConfig(text, file) {
  try {
    const ext = extname(file).toLowerCase();
    const parsed = ext === '.json' ? JSON.parse(text) : Bun.YAML.parse(text);
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return /** @type {Record<string, any>} */ (parsed);
  } catch {
    return null;
  }
}

/**
 * Reads `tools.approvalMode` and `tools.approval` from omp's config layers for `cwd`, plus
 * Cockpit's launch overlays. Fails safe (`'ask'`) if any existing config layer cannot be read or
 * parsed, or if any per-tool approval rule is present.
 * @param {{ cwd: string, agentDir: string, overlays?: ReadonlyArray<{ file: string, text: string }>, env?: Readonly<Record<string, string | undefined>> }} opts
 * @returns {FreedomPolicy}
 */
export function readOmpLaunchPolicy({ cwd, agentDir, overlays = [], env = process.env }) {
  /** @type {Array<{ file: string, text?: string }>} */
  const layers = [
    { file: join(agentDir, 'config.yml') },
    { file: join(agentDir, 'config.yaml') },
    { file: join(agentDir, 'settings.json') },
    { file: join(cwd, '.omp', 'config.yml') },
    { file: join(cwd, '.omp', 'config.yaml') },
    { file: join(cwd, '.omp', 'settings.json') },
  ];
  const extra = env.PI_CONFIG_FILES;
  if (typeof extra === 'string' && extra.trim()) {
    for (const part of extra.split(delimiter)) {
      const trimmed = part.trim();
      if (trimmed) layers.push({ file: trimmed });
    }
  }
  for (const overlay of overlays) layers.push(overlay);

  /** @type {string | null} */
  let approvalMode = null;
  /** @type {Record<string, unknown>} */
  let approvalRules = {};

  for (const layer of layers) {
    let text = layer.text;
    if (text === undefined) {
      if (!existsSync(layer.file)) continue;
      try {
        text = readFileSync(layer.file, 'utf8');
      } catch {
        return 'ask';
      }
    }
    const parsed = parseConfig(text, layer.file);
    if (!parsed) return 'ask';
    const tools = parsed.tools;
    if (tools !== undefined) {
      if (!tools || typeof tools !== 'object' || Array.isArray(tools)) return 'ask';
      if (tools.approvalMode !== undefined) {
        if (typeof tools.approvalMode !== 'string') return 'ask';
        approvalMode = tools.approvalMode;
      }
      if (tools.approval !== undefined) {
        if (!tools.approval || typeof tools.approval !== 'object' || Array.isArray(tools.approval)) return 'ask';
        approvalRules = { ...approvalRules, ...tools.approval };
      }
    }
    // Flat dotted keys in YAML/JSON overlays (`tools.approvalMode`, `tools.approval`).
    if (parsed['tools.approvalMode'] !== undefined) {
      if (typeof parsed['tools.approvalMode'] !== 'string') return 'ask';
      approvalMode = parsed['tools.approvalMode'];
    }
    if (parsed['tools.approval'] !== undefined) {
      if (!parsed['tools.approval'] || typeof parsed['tools.approval'] !== 'object' || Array.isArray(parsed['tools.approval'])) return 'ask';
      approvalRules = { ...approvalRules, ...parsed['tools.approval'] };
    }
  }

  if (Object.keys(approvalRules).length > 0) return 'ask';
  const mode = approvalMode ?? 'yolo';
  if (mode === 'yolo') return 'yolo';
  if (mode === 'write') return 'read';
  return 'ask';
}
