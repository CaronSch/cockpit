/** The small line icons buttons show in place of words. */
import { svg } from './dom.js';

/** @param {string} d @param {number} size */
function icon(d, size) {
  const node = svg('svg', { class: 'stroke-icon', viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' });
  node.append(svg('path', { d }));
  return node;
}

export const crossIcon = () => icon('M2 2l6 6M8 2l-6 6', 10);

export const plusIcon = () => icon('M5 1.5v7M1.5 5h7', 10);

export const gripIcon = () => icon('M3.75 2.5h0M6.25 2.5h0M3.75 5h0M6.25 5h0M3.75 7.5h0M6.25 7.5h0', 10);

export const archiveIcon = () => icon('M2.5 3h11v3h-11zM3.5 6v7h9V6M8 7.5v3.5M6.25 9.5L8 11.25 9.75 9.5', 16);

export const unarchiveIcon = () => icon('M2.5 3h11v3h-11zM3.5 6v7h9V6M8 11.25V7.75M6.25 9.25L8 7.5l1.75 1.75', 16);

export const mailIcon = () => icon('M2.5 4h11v8h-11zM2.75 4.5L8 8.5l5.25-4', 16);

export const mailOpenIcon = () => icon('M2.5 7L8 3l5.5 4v6h-11zM2.75 7.25L8 10.75l5.25-3.5', 16);

export const recapIcon = () => icon('M3.5 2.5h9v11h-9zM5.75 5.5h4.5M5.75 8h4.5M5.75 10.5h2.5', 16);

export const pencilIcon = () => icon('M10.5 2.5l3 3-7.5 7.5H3v-3zM9 4l3 3', 16);

export const binIcon = () => icon('M2.5 4.5h11M6 4.5V2.75h4V4.5M4 4.5l.75 9h6.5l.75-9M6.75 7v4M9.25 7v4', 16);

export const chevronIcon = () => icon('M2.5 4l2.5 2.5L7.5 4', 10);

export const folderIcon = () => icon('M2 4.5v8h12V6H7.5L6 4.5z', 16);

export const fileIcon = () => icon('M4 2h5.5L12.5 5v9H4zM9.5 2v3h3', 16);

/** A question mark on a faint disc: something not checked. */
export const guessIcon = () => {
  const node = svg('svg', { class: 'stroke-icon guess-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  node.append(svg('circle', { class: 'guess-disc', cx: '8', cy: '8', r: '7' }), svg('path', { d: 'M6.1 6.3a1.95 1.95 0 1 1 2.75 1.8c-.55.25-.85.65-.85 1.2v.45M8 11.6h0' }));
  return node;
};

export const pullIcon = () =>
  icon('M4.5 5.5v5M4.5 2.5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3zM4.5 10.5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3zM11.5 10.5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3zM11.5 10.5V6.5a2 2 0 0 0-2-2H7.5M9 3L7.5 4.5 9 6', 16);

export const statsIcon = () => icon('M3 13.5V9M6.5 13.5V3.5M10 13.5V7M13.5 13.5V5', 16);

export const personIcon = () => icon('M8 2.5a2.75 2.75 0 1 1 0 5.5a2.75 2.75 0 1 1 0-5.5zM2.75 13.5a5.25 5.25 0 0 1 10.5 0', 16);

export const plugIcon = () => icon('M6 2v3M10 2v3M4 5h8v2.5a4 4 0 0 1-8 0zM8 11.5V14', 16);

export const clockIcon = () => icon('M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11zM8 5v3h2.5', 16);

export const bellIcon = () => icon('M8 2v1.5M3 12.5h10M4.5 12.5V7a3.5 3.5 0 0 1 7 0v5.5M6.75 14.5h2.5', 16);

export const gearIcon = () =>
  icon('M12.9 6.7L14.5 7.1L14.5 8.9L12.9 9.3L12.4 10.5L13.3 12L12 13.3L10.6 12.4L9.3 12.9L8.9 14.5L7.1 14.5L6.7 12.9L5.5 12.4L4 13.3L2.7 12L3.6 10.5L3.1 9.3L1.5 8.9L1.5 7.1L3.1 6.7L3.6 5.4L2.7 4L4 2.7L5.4 3.6L6.7 3.1L7.1 1.5L8.9 1.5L9.3 3.1L10.6 3.6L12 2.7L13.3 4L12.4 5.4zM8 5.75a2.25 2.25 0 1 1 0 4.5a2.25 2.25 0 1 1 0-4.5z', 16);

export const searchIcon = () => icon('M7 2.75a4.25 4.25 0 1 1 0 8.5a4.25 4.25 0 1 1 0-8.5zM10.25 10.25l3.25 3.25', 16);

export const filterIcon = () => icon('M2.5 3.5h11L9.25 8.5v4L6.75 13.5v-5z', 16);

export const sortIcon = () => icon('M5 3v10M2.75 10.75L5 13l2.25-2.25M11 13V3M8.75 5.25L11 3l2.25 2.25', 16);

export const notesIcon = () => icon('M4 2.5h9v11H4zM2.5 5h3M2.5 8h3M2.5 11h3M8 5.5h3M8 8h3', 16);
