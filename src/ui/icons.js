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

export const minusIcon = () => icon('M1.5 5h7', 10);

export const backIcon = () => icon('M10.5 3L5.5 8l5 5', 16);

export const moreIcon = () => icon('M2.25 8a.75.75 0 1 0 1.5 0a.75.75 0 1 0-1.5 0M7.25 8a.75.75 0 1 0 1.5 0a.75.75 0 1 0-1.5 0M12.25 8a.75.75 0 1 0 1.5 0a.75.75 0 1 0-1.5 0', 16);

export const gripIcon = () => icon('M3.75 2.5h0M6.25 2.5h0M3.75 5h0M6.25 5h0M3.75 7.5h0M6.25 7.5h0', 10);

export const archiveIcon = () => icon('M2.5 3h11v3h-11zM3.5 6v7h9V6M8 7.5v3.5M6.25 9.5L8 11.25 9.75 9.5', 16);

export const unarchiveIcon = () => icon('M2.5 3h11v3h-11zM3.5 6v7h9V6M8 11.25V7.75M6.25 9.25L8 7.5l1.75 1.75', 16);

export const mailIcon = () => icon('M2.5 4h11v8h-11zM2.75 4.5L8 8.5l5.25-4', 16);

export const mailOpenIcon = () => icon('M2.5 7L8 3l5.5 4v6h-11zM2.75 7.25L8 10.75l5.25-3.5', 16);

export const recapIcon = () => icon('M3.5 2.5h9v11h-9zM5.75 5.5h4.5M5.75 8h4.5M5.75 10.5h2.5', 16);

/** Angle brackets: code run in a kernel (omp's eval). */
export const codeIcon = () => icon('M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5', 16);

/** A speech bubble with a question mark: the agent asking the user. */
export const askIcon = () => icon('M3 3.5h10v7H8l-3 2.5v-2.5H3zM6.6 6a1.4 1.4 0 1 1 2 1.3c-.4.2-.6.45-.6.85M8 9.4h0', 16);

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

/** The clock for a 14px box with its hands on pixel centres, so a 1× screen shows it sharp. */
export const smallClockIcon = () => {
  const node = icon('M6.5 1.25a5.25 5.25 0 1 1 0 10.5a5.25 5.25 0 1 1 0-10.5zM6.5 3.5v3H9', 14);
  node.classList.add('small-clock');
  return node;
};

export const bellIcon = () => icon('M8 1.75v1.5M3 12.25h10M4.5 12.25V6.75a3.5 3.5 0 0 1 7 0v5.5M6.75 14.25h2.5', 16);

export const gearIcon = () =>
  icon('M12.9 6.7L14.5 7.1L14.5 8.9L12.9 9.3L12.4 10.5L13.3 12L12 13.3L10.6 12.4L9.3 12.9L8.9 14.5L7.1 14.5L6.7 12.9L5.5 12.4L4 13.3L2.7 12L3.6 10.5L3.1 9.3L1.5 8.9L1.5 7.1L3.1 6.7L3.6 5.4L2.7 4L4 2.7L5.4 3.6L6.7 3.1L7.1 1.5L8.9 1.5L9.3 3.1L10.6 3.6L12 2.7L13.3 4L12.4 5.4zM8 5.75a2.25 2.25 0 1 1 0 4.5a2.25 2.25 0 1 1 0-4.5z', 16);

export const searchIcon = () => icon('M7 2.75a4.25 4.25 0 1 1 0 8.5a4.25 4.25 0 1 1 0-8.5zM10.25 10.25l3.25 3.25', 16);

export const filterIcon = () => icon('M2.5 3.5h11L9.25 8.5v4L6.75 13.5v-5z', 16);

/** A slash in a rounded box: the commands a message can start with. */
export const commandIcon = () => icon('M4 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5zM9.5 5.25l-3 5.5', 16);

export const sortIcon = () => icon('M5 3v10M2.75 10.75L5 13l2.25-2.25M11 13V3M8.75 5.25L11 3l2.25 2.25', 16);

/** The agent's mark: a filled four-point star, as the ✦ it replaced. */
export const sparkleIcon = () => {
  const node = icon('M8 1.25c.6 3.75 3 6.15 6.75 6.75-3.75.6-6.15 3-6.75 6.75-.6-3.75-3-6.15-6.75-6.75 3.75-.6 6.15-3 6.75-6.75z', 16);
  node.classList.add('fill-icon');
  return node;
};

export const listIcon = () => icon('M2.75 4h0M2.75 8h0M2.75 12h0M5.75 4h7.5M5.75 8h7.5M5.75 12h7.5', 16);

export const checklistIcon = () => icon('M2.25 4.25l1.25 1.25L5.75 3M2.25 11.25l1.25 1.25 2.25-2.5M8 4.5h5.5M8 11.5h5.5', 16);

export const noteIcon = () => icon('M7.5 2.5h-4v11h9V8.5M11.25 2.25l2.5 2.5L9 9.5H6.5V7z', 16);

export const historyIcon = () => icon('M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.75M2.5 2.75v3h3M8 5v3l2 1.5', 16);

export const checkCircleIcon = () => icon('M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11zM5.75 8.25l1.5 1.5 3-3.25', 16);

export const promptIcon = () => icon('M3 4.5L6.5 8 3 11.5M8.5 11.5h4.5', 16);

export const subagentIcon = () => icon('M4 2.5v5.5a2.5 2.5 0 0 0 2.5 2.5h6.5M10.25 7.75L13 10.5l-2.75 2.75', 16);

export const mirrorIcon = () => icon('M8 2v12M5.75 4.5L2.5 11.5h3.25zM10.25 4.5l3.25 7h-3.25z', 16);

export const wandIcon = () => icon('M2.5 13.5L9.5 6.5M8.5 5.5l2 2M12 1.75v2.5M10.75 3h2.5M13.5 7.25v1.5M12.75 8h1.5', 16);

export const terminalIcon = () => icon('M2 3h12v10H2zM4.75 6.25L6.5 8l-1.75 1.75M8 10h3', 16);

export const timelineIcon = () =>
  icon('M3 6.75a1.25 1.25 0 1 1 0 2.5a1.25 1.25 0 1 1 0-2.5zM8 6.75a1.25 1.25 0 1 1 0 2.5a1.25 1.25 0 1 1 0-2.5zM13 6.75a1.25 1.25 0 1 1 0 2.5a1.25 1.25 0 1 1 0-2.5zM4.25 8h2.5M9.25 8h2.5', 16);

export const backupIcon = () => icon('M2.5 3h11v3h-11zM3.5 6v7h9V6M6 12V8.5M5 9.5l1-1 1 1M10 8.5V12M9 11l1 1 1-1', 16);

export const copyIcon = () =>
  icon('M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2M6.5 6.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1z', 16);

export const checkIcon = () => icon('M3 8.5l3.25 3.25L13 5', 16);

export const openIcon = () => icon('M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4', 16);
export const expandIcon = () => icon('M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9.25 6.75M2.5 13.5l4.25-4.25', 16);

export const starIcon = () => icon('M8 2.7L9.59 6.42L13.61 6.78L10.57 9.43L11.47 13.37L8 11.3L4.53 13.37L5.43 9.43L2.39 6.78L6.41 6.42z', 16);

export const arrowUpIcon = () => icon('M8 13.5V2.5M3.75 6.75L8 2.5l4.25 4.25', 16);

export const arrowDownIcon = () => icon('M8 2.5v11M3.75 9.25L8 13.5l4.25-4.25', 16);

export const notesIcon = () => icon('M4 2.5h9v11H4zM2.5 5h3M2.5 8h3M2.5 11h3M8 5.5h3M8 8h3', 16);

export const campaignIcon = () => icon('M2.5 12.5L6.5 8.5L9.5 10.5L13.5 4.5M10.5 4.5h3v3', 16);
