/** Parsing Cursor Bugbot's reviews, kept free of I/O so it can be tested: which review answers a `bugbot go` comment, and its findings as one message to the agent, for the daemon's watcher (daemon/bugbot.js), which reads them from GitHub. */
import { readableBody } from './text.js';
import { defuseMentions } from '../omp/defuse-mentions.js';

export const BUGBOT_COMMAND = 'bugbot go';
const BUGBOT_LOGIN = 'cursor[bot]';

/** @typedef {{ id: number, author: string, body: string, submittedAt: string }} Review */
/** @typedef {{ body: string, path: string, line: number | null, startLine: number | null }} InlineComment */
/** @typedef {{ title: string, severity: string | null, description: string, locations: string[] }} Finding */

/** @param {readonly Review[]} reviews @param {string} since @returns {Review | null} */
export function bugbotReviewSince(reviews, since) {
  const after = Date.parse(since);
  return (
    reviews
      .filter((r) => r.author === BUGBOT_LOGIN && r.body.includes('<!-- BUGBOT_REVIEW -->') && !r.body.includes('BUGBOT_REVIEW_STALE') && Date.parse(r.submittedAt) >= after)
      .sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))[0] ?? null
  );
}

/** @param {string} body @param {RegExp} marker */
const between = (body, marker) => marker.exec(body)?.[1].trim() ?? null;

/** @param {InlineComment} comment @returns {Finding} */
function parseFinding(comment) {
  const { body } = comment;
  const title = /^#{1,6}\s+(.+)$/m.exec(body)?.[1].trim() ?? 'Finding';
  const severity = /\*\*([^*\n]*Severity)\*\*/.exec(body)?.[1].trim() ?? null;
  const described = between(body, /<!-- DESCRIPTION START -->([\s\S]*?)<!-- DESCRIPTION END -->/);
  const description = readableBody(described ?? body.replace(/^#{1,6}\s+.+$/m, '').replace(/\*\*[^*\n]*Severity\*\*/, ''));
  const listed = between(body, /<!-- LOCATIONS START([\s\S]*?)LOCATIONS END -->/);
  const own = comment.line === null ? comment.path : `${comment.path}#L${comment.startLine && comment.startLine !== comment.line ? `${comment.startLine}-L${comment.line}` : comment.line}`;
  const locations = listed ? listed.split('\n').map((l) => l.trim()).filter(Boolean) : [own];
  return { title, severity, description, locations };
}

/** @param {{ number: number, url: string, review: Review, comments: readonly InlineComment[] }} options */
export function bugbotMessage({ number, url, review, comments }) {
  const summary = readableBody(review.body).split('\n').find((line) => line.trim()) ?? 'Bugbot reviewed the changes.';
  const findings = comments.map(parseFinding);
  const parts = [`Cursor Bugbot reviewed PR #${number} (${url}): ${summary.trim()}`];
  findings.forEach((f, i) => {
    const where = f.locations.map((l) => `\`${l}\``).join(', ');
    parts.push(`${i + 1}. **${f.title}**${f.severity ? ` (${f.severity})` : ''}, ${where}\n\n${f.description}`);
  });
  return defuseMentions(parts.join('\n\n'));
}
