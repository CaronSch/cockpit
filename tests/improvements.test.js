// The improvement catalog's rules (daemon/improvements.js): a model's answer is untrusted, so it may
// only change the catalog within bounds, and the user's own answers are final.
import { expect, test } from 'bun:test';
import { applyAnswer, parseAnswer, withSeed } from '../daemon/improvements.js';
import { SEED } from '../daemon/improvement-seed.js';
import { programsOf } from '../daemon/stats-journals.js';
/** @import { CatalogEntry } from '../daemon/improvements.js' */

const NOW = 1_800_000_000_000;
/** @param {string} id @param {Partial<CatalogEntry>} [more] @returns {CatalogEntry} */
const entry = (id, more = {}) => ({ id, title: id, goal: 'g', fits: 'f', setup: 's', source: 'shipped', added: 0, ...more });
const empty = { add: [], retire: [], restore: [], hints: [] };

test('an answer is read from a fenced object, and malformed items are dropped', () => {
  const answer = parseAnswer(
    'Here you go:\n```json\n' +
      JSON.stringify({
        add: [
          { id: 'save-workspace', title: 'Keep your layout', goal: 'g', fits: 'f', setup: 's' },
          { id: 'Bad Id', title: 't', goal: 'g', fits: 'f', setup: 's' },
          { id: 'two-lines', title: 'a\nb', goal: 'g', fits: 'f', setup: 's' },
          { id: 'too-long', title: 't', goal: 'g', fits: 'f', setup: 'x'.repeat(5000) },
        ],
        retire: [{ id: 'cloud-read-only', reason: 'no cloud CLI run' }, { id: 'no-reason' }],
        hints: [{ id: 'keep-going', why: 'You sent "." 40 times.' }],
      }) +
      '\n```',
  );
  expect(answer.add.map((a) => a.id)).toEqual(['save-workspace']);
  expect(answer.retire).toEqual([{ id: 'cloud-read-only', reason: 'no cloud CLI run' }]);
  expect(answer.hints).toEqual([{ id: 'keep-going', why: 'You sent "." 40 times.' }]);
  expect(parseAnswer('no JSON at all')).toEqual(empty);
});

test("the model cannot undo the user's answers, and hints name only entries on offer", () => {
  const catalog = [
    entry('never', { retired: { at: 1, by: 'user', reason: 'The user chose Never.' } }),
    entry('taken', { taken: 1 }),
    entry('later', { later: NOW + 1 }),
    entry('model-retired', { retired: { at: 1, by: 'model', reason: 'r' } }),
    entry('active'),
  ];
  const next = applyAnswer(
    catalog,
    {
      add: [],
      retire: [{ id: 'taken', reason: 'r' }],
      restore: ['never', 'model-retired'],
      hints: ['never', 'taken', 'later', 'unknown', 'active', 'active', 'model-retired'].map((id) => ({ id, why: 'w' })),
    },
    NOW,
  );
  const byId = Object.fromEntries(next.catalog.map((e) => [e.id, e]));
  expect(byId.never.retired?.by).toBe('user');
  expect(byId.taken.retired).toBeUndefined();
  expect(byId['model-retired'].retired).toBeUndefined();
  expect(next.hints.map((h) => h.id)).toEqual(['active', 'model-retired']);
});

test('a run adds at most three entries, never over an existing id, and stays under the cap', () => {
  const adds = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, goal: 'g', fits: 'f', setup: 's' }));
  const grown = applyAnswer([entry('a', { title: 'kept' })], { ...empty, add: adds, hints: [{ id: 'd', why: 'w' }] }, NOW);
  expect(grown.catalog.map((e) => e.id)).toEqual(['a', 'b', 'c']);
  expect(grown.catalog[0].title).toBe('kept');
  expect(grown.hints).toEqual([]);
  // 39 active and one the model retired: one more fits, whether added or restored.
  const nearlyFull = [...Array.from({ length: 39 }, (_, i) => entry(`e${i}`)), entry('old', { retired: { at: 1, by: 'model', reason: 'r' } })];
  const after = applyAnswer(nearlyFull, { ...empty, add: adds.slice(1, 2), restore: ['old'] }, NOW);
  expect(after.catalog.filter((e) => !e.retired)).toHaveLength(40);
  // A retirement in the same run makes room.
  const swapped = applyAnswer(nearlyFull, { ...empty, retire: [{ id: 'e0', reason: 'r' }], add: adds.slice(1, 2), restore: ['old'] }, NOW);
  expect(swapped.catalog.filter((e) => !e.retired)).toHaveLength(40);
  expect(swapped.catalog.find((e) => e.id === 'old')?.retired).toBeUndefined();
});

test('the seed refreshes its own entries and keeps what happened to them', () => {
  const [first] = SEED;
  const kept = withSeed([entry(first.id, { title: 'old wording', taken: 5 }), entry('mine', { source: 'model' })], NOW);
  expect(kept.find((e) => e.id === first.id)).toMatchObject({ title: first.title, taken: 5 });
  expect(kept.find((e) => e.id === 'mine')).toBeDefined();
  expect(kept).toHaveLength(SEED.length + 1);
});

test('only program names are taken from a shell command', () => {
  expect(programsOf('cd /repo && AWS_PROFILE=prod aws s3 ls | grep x; sudo -E kubectl get pods\n/usr/local/bin/helm list')).toEqual(['cd', 'aws', 'grep', 'kubectl', 'helm']);
  expect(programsOf('timeout 5 gh pr view 12 && echo "$(git rev-parse HEAD)"')).toEqual(['gh', 'echo', 'git']);
  expect(programsOf('account="$(aws sts get-caller-identity)"')).toEqual(['aws']);
  expect(programsOf('git -C "$(git rev-parse --show-toplevel)" status --short; "$cli" private-client')).toEqual(['git']);
  expect(programsOf('./script.sh --flag')).toEqual(['script.sh']);
  // Quoted text and heredoc bodies are arguments, whatever they say.
  expect(programsOf("git grep -E 'aws |kubectl |helm '")).toEqual(['git']);
  expect(programsOf("cat <<'EOF' > run.py\nimport os\nkubectl apply\nEOF\npython3 run.py")).toEqual(['cat', 'python3']);
});
