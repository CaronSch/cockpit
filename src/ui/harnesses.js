/**
 * Harnesses modal: built-in and user-defined ACP profiles, opened from Config (`harnesses.js`).
 *
 * Each user profile names a display label, an executable with an argument array (one argument per
 * line), and a base (`generic` for plain ACP, or `agy` for wrappers around Antigravity). Saving or
 * removing a profile updates `<state>/harnesses.json` and notifies every open page live; idle
 * sessions of an edited or removed profile sleep so they wake with the new setup, and past
 * conversations of a removed profile stay listed and readable.
 */
import { button, el, iconButton, switchRow } from './dom.js';
import { dialogFrame } from './dialog.js';
import { binIcon, pencilIcon } from './icons.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { HarnessInfo } from '../../daemon/harnesses.js' */
/** @import { AcpBase } from '../acp/profile.js' */

/** @type {HTMLDialogElement | null} */
let shown = null;

/** One-line summary for the Config menu row. @param {readonly HarnessInfo[]} harnesses */
export function harnessesSummary(harnesses) {
  const custom = harnesses.filter((h) => !h.builtin);
  const installed = harnesses.filter((h) => h.installed).map((h) => h.name);
  if (!installed.length) return 'omp';
  return custom.length ? `${installed.join(', ')} (${custom.length} custom)` : installed.join(', ');
}

/** Opens the Harnesses window, unless it is open already. @param {DaemonClient} daemon */
export function openHarnesses(daemon) {
  if (shown) return;
  const { dialog, status, body } = dialogFrame('Harnesses', { className: 'harnesses', detail: 'ACP agent profiles Cockpit can run' });
  const note = el(
    'p',
    'connectors-note',
    'Each profile runs an ACP command as you. Keep API keys and proxy tokens inside a wrapper script, never in profile arguments. Removing a profile keeps its past conversations readable.',
  );
  const listWrap = el('div', 'harnesses-list');
  const formWrap = el('section', 'harnesses-form-card');
  body.append(listWrap, formWrap);
  body.before(note);

  /** Profile id currently being edited, or null when adding a new profile. @type {string | null} */
  let editingId = null;
  /** Whether the add/edit form is open. */
  let formOpen = false;
  let saving = false;

  // ── Add / edit form ──
  const form = el('form', 'harnesses-form');
  const formTitle = el('h3', 'harnesses-section-title', 'Add an ACP profile');
  const nameInput = el('input', 'harnesses-input');
  nameInput.type = 'text';
  nameInput.required = true;
  nameInput.maxLength = 60;
  nameInput.placeholder = 'Gemini 4 Neon';
  const binInput = el('input', 'harnesses-input harnesses-mono');
  binInput.type = 'text';
  binInput.required = true;
  binInput.spellcheck = false;
  binInput.placeholder = '/usr/local/bin/my-acp-agent';
  const argsInput = el('textarea', 'harnesses-textarea harnesses-mono');
  argsInput.rows = 3;
  argsInput.spellcheck = false;
  argsInput.placeholder = 'acp\n--flag';

  const baseName = `harness-base-${Math.random().toString(36).slice(2)}`;
  const genericRadio = el('input');
  genericRadio.type = 'radio';
  genericRadio.name = baseName;
  genericRadio.value = 'generic';
  genericRadio.checked = true;
  const agyRadio = el('input');
  agyRadio.type = 'radio';
  agyRadio.name = baseName;
  agyRadio.value = 'agy';

  const baseGroup = el('fieldset', 'harnesses-bases');
  baseGroup.append(el('legend', 'harnesses-label', 'Profile base'));
  const baseRow = (/** @type {HTMLInputElement} */ radio, /** @type {string} */ title, /** @type {string} */ detail) => {
    const row = el('label', 'harnesses-base-option');
    const copy = el('span', 'harnesses-base-copy');
    copy.append(el('span', 'harnesses-base-name', title), el('span', 'harnesses-quiet', detail));
    row.append(radio, copy);
    return row;
  };
  baseGroup.append(
    baseRow(genericRadio, 'Generic ACP', 'Plain Agent Client Protocol, no harness-specific quirks'),
    baseRow(agyRadio, 'Antigravity (agy)', 'Wrapper around agy: keeps Antigravity’s tool cards, step ids and Google provider'),
  );

  const preview = el('p', 'harnesses-preview harnesses-mono');
  const formError = el('p', 'harnesses-error');
  formError.hidden = true;
  const submitBtn = el('button', 'btn btn-accent', 'Save profile');
  submitBtn.type = 'submit';
  const cancelBtn = button('btn', 'Cancel', () => {
    formOpen = false;
    editingId = null;
    renderForm();
  });
  const formActions = el('div', 'harnesses-form-actions');
  formActions.append(submitBtn, cancelBtn);

  /** @returns {string[]} */
  function readCommand() {
    const bin = binInput.value.trim();
    const args = argsInput.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return bin ? [bin, ...args] : [];
  }

  function updatePreview() {
    const cmd = readCommand();
    preview.textContent = cmd.length ? `Command array: ${JSON.stringify(cmd)}` : 'Command array: —';
  }
  binInput.addEventListener('input', updatePreview);
  argsInput.addEventListener('input', updatePreview);

  const field = (/** @type {string} */ labelText, /** @type {HTMLElement} */ control, /** @type {string} */ hint = '') => {
    const wrap = el('label', 'harnesses-field');
    wrap.append(el('span', 'harnesses-label', labelText), control, ...(hint ? [el('span', 'harnesses-quiet', hint)] : []));
    return wrap;
  };

  form.append(
    formTitle,
    field('Name', nameInput, 'Shown on the Agent start screen and toolbar'),
    field('Command', binInput, 'Executable on PATH or absolute / ~/ path'),
    field('Arguments (optional, one per line)', argsInput, 'Passed verbatim as argv — no shell expansion'),
    preview,
    baseGroup,
    formError,
    formActions,
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    const name = nameInput.value.trim();
    const command = readCommand();
    const base = /** @type {AcpBase} */ (agyRadio.checked ? 'agy' : 'generic');
    if (!name || !command.length) {
      formError.textContent = 'Name and command are required.';
      formError.hidden = false;
      return;
    }
    saving = true;
    submitBtn.disabled = true;
    formError.hidden = true;
    try {
      if (editingId) {
        await daemon.updateHarness(editingId, { name, command, base });
        status.textContent = `Updated ${name}.`;
      } else {
        await daemon.addHarness({ name, command, base });
        status.textContent = `Added ${name}.`;
      }
      formOpen = false;
      editingId = null;
      render();
    } catch (err) {
      formError.textContent = errorMessage(err);
      formError.hidden = false;
    } finally {
      saving = false;
      submitBtn.disabled = false;
    }
  });

  /** Opens the add/edit form, optionally seeded with `profile`. @param {HarnessInfo | null} profile */
  function openForm(profile) {
    formOpen = true;
    editingId = profile?.id ?? null;
    formTitle.textContent = profile ? `Edit ${profile.name}` : 'Add an ACP profile';
    nameInput.value = profile?.name ?? '';
    binInput.value = profile?.command[0] ?? '';
    argsInput.value = profile ? profile.command.slice(1).join('\n') : '';
    agyRadio.checked = profile?.base === 'agy';
    genericRadio.checked = !agyRadio.checked;
    formError.hidden = true;
    updatePreview();
    renderForm();
    nameInput.focus();
  }

  function renderForm() {
    if (formOpen) {
      formWrap.replaceChildren(form);
    } else {
      const addLine = el('div', 'harnesses-add-line');
      addLine.append(
        button('btn btn-accent', 'Add ACP profile', () => openForm(null)),
        el('span', 'harnesses-quiet', 'Run any ACP-compatible agent CLI or wrapper alongside omp and Antigravity.'),
      );
      formWrap.replaceChildren(addLine);
    }
  }

  /** Renders one harness row. @param {HarnessInfo} h */
  function renderRow(h) {
    const row = el('div', 'harnesses-row');
    const main = el('div', 'harnesses-row-main');
    const titleLine = el('div', 'harnesses-row-title');
    titleLine.append(el('span', 'harnesses-name', h.name));
    if (h.builtin) titleLine.append(el('span', 'harnesses-chip', 'built-in'));
    else if (h.base) titleLine.append(el('span', 'harnesses-chip', `base: ${h.base}`));
    titleLine.append(el('span', `harnesses-chip ${h.installed ? 'is-ok' : 'is-missing'}`, h.installed ? 'installed' : 'not found'));
    main.append(titleLine);
    const detail = h.kind === 'omp' ? 'Built-in rpc-ui harness (required)' : h.command.length ? h.command.join(' ') : 'Not found on PATH or ~/.local/bin/agy';
    main.append(el('div', `harnesses-cmd${h.command.length ? ' harnesses-mono' : ''}`, detail));
    // Per-harness *May lead* switch (gives user-started conversations Cockpit's MCP tools and lists models in the model menu).
    if (h.kind === 'acp') {
      const mayLeadMap = daemon.settings()?.harnessMayLead ?? {};
      const mayLeadOn = Boolean(mayLeadMap[h.id]);
      const { row: leadRow } = switchRow(
        'May lead',
        'Exposes Cockpit’s tools (agents, ask, schedule, plan, report_problem, telegram) to user-started conversations of this profile over local MCP, and lists its models in the Agent model menu.',
        mayLeadOn,
        (on, box) => {
          const next = { ...(daemon.settings()?.harnessMayLead ?? {}), [h.id]: on };
          daemon
            .changeSettings({ harnessMayLead: next })
            .then(() => render())
            .catch(() => (box.checked = !on));
        },
      );
      leadRow.classList.add('harnesses-switch');
      main.append(leadRow);

      // Per-harness instruction & project memory switch (native channel, or MCP instructions when May lead is on).
      if (h.instructionChannel || mayLeadOn) {
        const currentMap = daemon.settings()?.harnessInstructions ?? {};
        const enabled = Boolean(currentMap[h.id]);
        const { row: swRow } = switchRow(
          'Cockpit instructions & project memory',
          'Sends Cockpit’s worker instructions and project memory index (read only for workers by default) to this harness. Prompts and memory text cross to this provider, and omp helpers read its conversations.',
          enabled,
          (on, box) => {
            const next = { ...(daemon.settings()?.harnessInstructions ?? {}), [h.id]: on };
            daemon.changeSettings({ harnessInstructions: next }).catch(() => (box.checked = !on));
          },
        );
        swRow.classList.add('harnesses-switch');
        main.append(swRow);
      }
    }
    row.append(main);
    if (!h.builtin) {
      const actions = el('div', 'harnesses-row-actions');
      const editBtn = iconButton(pencilIcon(), `Edit ${h.name}`, () => openForm(h));
      const removeBtn = iconButton(binIcon(), `Remove ${h.name}`, async () => {
        status.textContent = '';
        try {
          await daemon.removeHarness(h.id);
          if (editingId === h.id) {
            formOpen = false;
            editingId = null;
          }
          status.textContent = `Removed ${h.name}.`;
          render();
        } catch (err) {
          status.textContent = errorMessage(err);
        }
      });
      actions.append(editBtn, removeBtn);
      row.append(actions);
    }
    return row;
  }

  function render() {
    const all = daemon.harnesses();
    const builtins = all.filter((h) => h.builtin);
    const custom = all.filter((h) => !h.builtin);
    const builtinCard = el('section', 'harnesses-card');
    builtinCard.append(el('h3', 'harnesses-section-title', 'Built-in'), ...builtins.map(renderRow));
    const customCard = el('section', 'harnesses-card');
    customCard.append(
      el('h3', 'harnesses-section-title', 'Custom ACP profiles'),
      ...(custom.length ? custom.map(renderRow) : [el('p', 'harnesses-quiet', 'No custom profiles yet. Add one below to run any ACP CLI or wrapper.')]),
    );
    listWrap.replaceChildren(builtinCard, customCard);
    renderForm();
  }

  const off = daemon.onHarnesses(() => render());
  const offSettings = daemon.onSettings(() => render());
  dialog.addEventListener('close', () => {
    off();
    offSettings();
    shown = null;
    dialog.remove();
  });

  document.body.append(dialog);
  shown = dialog;
  render();
  dialog.showModal();
}
