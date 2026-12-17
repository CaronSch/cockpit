/** A modal dialog in the shared `.dialog` frame (styles/controls.css): a head with its title, a status line and Close, over a body; Esc or a click on the backdrop closes it. */
import { button, el, iconButton } from './dom.js';
import { crossIcon } from './icons.js';

/** @param {string} title @param {{ className?: string, detail?: string }} [options] `className` sizes it */
export function dialogFrame(title, { className = '', detail = '' } = {}) {
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', `dialog ${className}`));
  dialog.setAttribute('aria-label', title);
  const heading = el('h2', 'dialog-title', title);
  if (detail) heading.append(el('span', 'dialog-detail', detail));
  const status = el('span', 'dialog-detail');
  status.setAttribute('aria-live', 'polite');
  const head = el('header', 'dialog-head');
  head.append(heading, status, iconButton(crossIcon(), 'Close', () => dialog.close()));
  const body = el('div', 'dialog-body');
  dialog.append(head, body);
  // A click on the backdrop lands on the dialog itself, outside its box.
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  return { dialog, status, body };
}

/** Asks `question` in a small dialog over the one open; resolves true only on `yes`. @param {string} question @param {string} yes @returns {Promise<boolean>} */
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
