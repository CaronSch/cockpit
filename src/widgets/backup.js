/**
 * Backup & Restore: download an encrypted snapshot, or verify one on this Mac and review what restoring it would change.
 * Only the encrypted file crosses the browser in chunks. The daemon keeps the temporary archive and the verified files;
 * the passphrase, file selection and restore decisions never go into a window’s saved settings.
 */
import { categories, review, row, size, warnings } from '../backup/contents.js';
import { getDaemon } from '../daemon/client.js';
import { button, carriesFiles, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { readPref, writePref } from '../ui/prefs.js';
/** @import { BackupPreview } from '../../daemon/backup.js' */
/** @import { PreviewOptions } from '../backup/contents.js' */
/** @import { BrowserData, RestorePlan } from '../daemon/client.js' */
/** @import { WidgetContext } from './registry.js' */

// The HTTPS listener is Phone access; the daemon accepts backups only over loopback.
export const backupAvailable = globalThis.location?.protocol !== 'https:';
const CHUNK = 8 * 1024 * 1024;
const LAST_EXPORT = 'cockpit.backup.lastExport';
const ROLLBACK = 'cockpit.backup.rollback';

/** @param {string} key */
const included = (key) => key.startsWith('cockpit.') && !key.startsWith('cockpit.backup.');

/** @returns {BrowserData} */
function browserData() {
  /** @type {BrowserData} */
  const data = {};
  for (const key of Object.keys(localStorage)) {
    if (!included(key)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) data[key] = value;
  }
  return data;
}

/** Free space before writing, and put the old values back if the new ones do not fit. @param {BrowserData} next */
function restoreBrowser(next) {
  const before = browserData();
  const changed = Object.keys(before).filter((key) => before[key] !== next[key]);
  const incoming = Object.keys(next).filter((key) => included(key) && next[key] !== before[key]);
  try {
    for (const key of changed) localStorage.removeItem(key);
    for (const key of incoming) localStorage.setItem(key, next[key]);
  } catch (err) {
    for (const key of incoming) localStorage.removeItem(key);
    for (const key of changed) localStorage.setItem(key, before[key]);
    throw err;
  }
}

/** No form submission, even on Enter: only the explicit action sends the secret, in a POST body. @param {boolean} creating */
function passphrase(creating) {
  const root = el('div', 'backup-stack');
  const input = el('input', 'omp-field');
  const repeat = el('input', 'omp-field');
  for (const field of [input, repeat]) {
    field.type = 'password';
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.placeholder = field === repeat ? 'Confirm passphrase' : 'Passphrase';
    field.setAttribute('aria-label', field.placeholder);
  }
  const show = button('btn', 'Show', () => {
    const reveal = input.type === 'password';
    input.type = repeat.type = reveal ? 'text' : 'password';
    show.textContent = reveal ? 'Hide' : 'Show';
  });
  const actions = row(input, show);
  root.append(actions);
  if (creating) {
    const copy = button('btn', 'Copy', async () => {
      try {
        await navigator.clipboard.writeText(input.value);
        copy.textContent = 'Copied';
      } catch {
        input.select();
        copy.textContent = 'Copy manually';
      }
    });
    copy.disabled = true;
    function changed() {
      copy.disabled = !input.value;
      copy.textContent = 'Copy';
    }
    input.oninput = changed;
    actions.append(button('btn', 'Generate', () => {
      input.value = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
      repeat.value = '';
      changed();
      repeat.focus();
    }), copy);
    root.append(repeat, el('p', 'backup-muted', 'Use at least 12 characters. Save your passphrase separately and enter it again to confirm. Cockpit cannot recover it.'));
  }
  return {
    root,
    read() {
      const problem = !input.value ? 'Enter your passphrase.' : creating && input.value.length < 12 ? 'Use at least 12 characters.' : '';
      input.setCustomValidity(problem);
      repeat.setCustomValidity(input.value !== repeat.value ? 'The passphrases do not match.' : '');
      if (!input.reportValidity() || (creating && !repeat.reportValidity())) return null;
      return input.value;
    },
    clear() { input.value = repeat.value = ''; },
  };
}

export default {
  type: 'backup',
  title: 'Backup & Restore',
  glyph: '⇅',
  description: 'Download an encrypted backup or verify and restore one on this Mac',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    const daemon = getDaemon();
    const root = el('div', 'backup backup-stack');
    const panel = el('div', 'backup-stack');
    const status = el('p', 'backup-status');
    status.setAttribute('role', 'status');
    const backUp = button('btn', 'Back up', () => {
      if (!id || window.confirm('Discard this upload and any restore choices?')) open(false);
    });
    const restore = button('btn', 'Restore', () => open(true));
    const tabs = row(backUp, restore);
    root.append(tabs, status, panel);
    body.append(root);
    let started = false;
    let destroyed = false;
    let busy = false;
    /** The temporary download or upload this window holds. @type {string | null} */
    let id = null;
    /** @type {string[] | undefined} */
    let includedGroups;

    function discard() {
      if (id === null) return;
      // A restart or expiry also removes the temporary files.
      void daemon.discardBackup(id).catch(() => {});
      id = null;
    }

    /** @param {string} text @param {boolean} [failed] */
    function message(text, failed = false) {
      status.textContent = text;
      status.classList.toggle('omp-error', failed);
      if (failed) status.scrollIntoView({ block: 'nearest' });
      status.hidden = !text;
    }

    /** @param {string} title @param {() => Promise<void>} task */
    async function run(title, task) {
      if (busy) return;
      busy = tabs.inert = panel.inert = true;
      ctx.setActivity('working');
      message(title);
      try {
        await task();
        message('');
      } catch (err) {
        message(errorMessage(err), true);
      } finally {
        busy = tabs.inert = panel.inert = false;
        if (destroyed) discard();
        else ctx.setActivity(null);
      }
    }

    /** @param {boolean} restoring */
    function open(restoring) {
      discard();
      body.scrollTop = 0;
      message('');
      panel.replaceChildren();
      backUp.setAttribute('aria-pressed', String(!restoring));
      restore.setAttribute('aria-pressed', String(restoring));
      backUp.disabled = !restoring;
      restore.disabled = restoring;
      if (restoring) chooseFile();
      else inventory();
      const rollback = readPref(ROLLBACK);
      if (rollback) panel.append(el('p', 'backup-muted', `Last restore · rollback copy: ${rollback}`));
    }

    function inventory() {
      const last = readPref(LAST_EXPORT);
      const retry = button('btn', 'Recount', () => open(false));
      panel.replaceChildren(row(el('span', 'backup-muted', last ? `Last export here: ${new Date(last).toLocaleString()}` : 'No export recorded in this browser.'), retry));
      void run('Counting files on this Mac…', async () => {
        const info = await daemon.backupInventory(browserData());
        if (destroyed) return;
        const groups = categories(info.groups, includedGroups);
        const phrase = passphrase(true);
        const create = button('btn btn-accent', 'Encrypt & download backup', () => {
          const secret = phrase.read();
          if (secret) void run('Compressing and encrypting on this Mac…', () => download(secret));
        });
        create.disabled = includedGroups?.length === 0;
        groups.root.addEventListener('change', () => {
          includedGroups = groups.selected().map(g => g.id);
          create.disabled = !includedGroups.length;
        });
        /** @param {string} secret */
        async function download(secret) {
          const result = await daemon.exportBackup(browserData(), groups.selected().map(g => g.id), secret);
          phrase.clear();
          id = result.id;
          if (destroyed) return;
          writePref(LAST_EXPORT, new Date().toISOString());
          const link = el('a', 'btn btn-accent', 'Download backup');
          link.href = `/api/backup/download/${encodeURIComponent(id)}`;
          link.download = '';
          panel.replaceChildren(el('strong', 'backup-ok', 'Encrypted backup ready'), warnings(result.warnings),
            el('p', '', 'Check your downloads. If the download didn’t start, use the link below. Keep this window open until it finishes.'),
            row(link, button('btn', 'Done', () => open(false))));
          // Let run() release the inert panel first; keep a real link if the browser blocks it.
          requestAnimationFrame(() => { if (link.isConnected) link.click(); });
        }
        panel.append(el('h3', '', 'What to include'), groups.root, warnings(info.warnings),
          el('p', 'backup-muted', 'Repositories and account sign-ins are not backed up. Transcripts and configuration can still contain secrets. If agents are writing, you may need to retry.'),
          el('h3', '', 'Encryption · age'), phrase.root, row(create));
      });
    }

    function chooseFile() {
      const picker = el('input');
      picker.type = 'file';
      picker.accept = '.age';
      picker.hidden = true;
      const selected = el('span', 'backup-muted', 'Drop your .tar.gz.age backup here');
      const drop = el('div', 'backup-drop');
      drop.append(selected, picker, button('btn', 'Choose a file', () => picker.click()));
      const phrase = passphrase(false);
      /** @type {File | null} */
      let file = null;
      /** @param {FileList | null} files */
      function pick(files) {
        if (!files?.length) return;
        discard();
        file = files.length === 1 ? files[0] : null;
        selected.textContent = file ? `${file.name} · ${size(file.size)}` : 'Choose one backup at a time.';
        message('');
      }
      picker.onchange = () => {
        pick(picker.files);
        picker.value = ''; // Picking the same file again starts a fresh upload after an expiry.
      };
      drop.ondragover = (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        drop.classList.add('is-over');
      };
      drop.ondragleave = () => drop.classList.remove('is-over');
      drop.ondrop = (event) => {
        event.preventDefault();
        drop.classList.remove('is-over');
        pick(event.dataTransfer?.files ?? null);
      };
      /** A failed passphrase can be tried again without sending the whole file again. @param {string} secret */
      async function unlock(secret) {
        if (!file?.size) throw new Error('Choose a non-empty backup.');
        if (!id) {
          id = (await daemon.startBackupUpload()).id;
          try {
            for (let offset = 0; offset < file.size; offset += CHUNK) {
              if (destroyed) return;
              message(`Reading on this Mac · ${size(offset)} of ${size(file.size)}`);
              await daemon.uploadBackupPart(id, offset, file.slice(offset, offset + CHUNK, 'application/octet-stream'));
            }
          } catch (err) {
            discard();
            throw err;
          }
        }
        if (destroyed) return;
        message('Unlocking and verifying every file…');
        phrase.clear();
        const preview = await daemon.inspectBackup(id, secret, browserData());
        if (!destroyed) showPreview(preview, { remap: {} });
      }
      panel.append(drop, phrase.root, row(button('btn btn-accent', 'Unlock & inspect', () => {
        const secret = phrase.read();
        if (secret) void run('Opening backup…', () => unlock(secret));
      })),
        el('p', 'backup-muted', 'To verify only, stop at the preview. Nothing is restored until you confirm. The file stays on this Mac.'));
    }

    /** @param {BackupPreview} preview @param {PreviewOptions} options */
    function showPreview(preview, options) {
      panel.replaceChildren(review(preview, options, {
        done: () => open(true),
        refresh: (next) => void run('Checking paths and changes…', async () => {
          const updated = await daemon.previewBackup(preview.id, browserData(), next.remap);
          if (!destroyed) showPreview(updated, next);
        }),
        restore: (plan) => void run('Saving a rollback copy and restoring…', () => apply(preview.id, plan)),
      }));
    }

    /** The restored workspace may no longer contain this window. The reload belongs to the page, even if the window closes. @param {string} archive @param {RestorePlan} plan */
    async function apply(archive, plan) {
      const result = await daemon.restoreBackup(archive, browserData(), plan);
      if (result.restarting) id = null; // Shutdown discards all transfers.
      else discard();
      tabs.hidden = true;
      panel.replaceChildren(el('strong', 'backup-ok', result.restarting ? 'Restored · Restarting Cockpit…' : 'Restoring browser preferences…'), el('p', '', `Rollback copy: ${result.rollback}`));
      writePref(ROLLBACK, result.rollback);
      try {
        if (plan.groups.includes('browser')) restoreBrowser(result.browser);
      } catch (err) {
        panel.append(el('p', 'omp-error', `${result.restarting ? 'Files restored. ' : ''}Browser data could not be applied: ${errorMessage(err)}. Reload Cockpit.`));
        return;
      }
      if (!result.restarting) return location.replace(location.pathname);
      const off = daemon.onReset(() => {
        off();
        // Open the restored browser’s last workspace, not the one named by this page’s old URL.
        location.replace(location.pathname);
      });
    }

    function start() {
      if (started || !ctx.shown) return;
      started = true;
      open(ctx.params.restore === true);
    }
    /** @param {PageTransitionEvent} event */
    function leaving(event) {
      if (!event.persisted) discard();
    }
    const reset = daemon.onReset(() => {
      if (!id) return;
      id = null;
      open(true);
      message('Cockpit restarted. Choose the backup again.', true);
    });
    window.addEventListener('pagehide', leaving);
    start();
    return {
      shownChanged: start,
      destroy() {
        destroyed = true;
        reset();
        if (!busy) discard();
        window.removeEventListener('pagehide', leaving);
        root.remove();
      },
    };
  },
};
