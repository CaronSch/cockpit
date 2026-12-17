/** A modal dialog in the shared `.dialog` frame (styles/controls.css). */
import { button, el, iconButton } from './dom.js';
import { crossIcon } from './icons.js';

/** @param {string} title @param {{ className?: string, detail?: string }} [options] */
export function dialogFrame(title, { className = '', detail = '' } = {}) {
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', `dialog ${className}`));
  dialog.setAttribute('aria-label', title);
  // Opening focuses the dialog itself, not its close button, so a click never opens it with a ring on ×.
  dialog.autofocus = true;
  const heading = el('h2', 'dialog-title', title);
  if (detail) heading.append(el('span', 'dialog-detail', detail));
  const status = el('span', 'dialog-detail');
  status.setAttribute('aria-live', 'polite');
  const head = el('header', 'dialog-head');
  head.append(heading, status, iconButton(crossIcon(), 'Close', () => dialog.close()));
  const body = el('div', 'dialog-body');
  dialog.append(head, body);
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  return { dialog, status, body };
}

/** @param {string} question @param {string} yes @returns {Promise<boolean>} */
export function askConfirm(question, yes) {
  const { dialog, body } = dialogFrame('Are you sure?', { className: 'dialog-confirm' });
  let answer = false;
  const actions = el('div', 'dialog-actions');
  actions.append(
    button('btn', 'Cancel', () => dialog.close()),
    button('btn btn-danger', yes, () => ((answer = true), dialog.close())),
  );
  body.append(...question.split('\n\n').map((text) => el('p', '', text)), actions);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => (dialog.remove(), resolve(answer))));
}
