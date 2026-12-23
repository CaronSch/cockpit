import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { formatDuration, formatGain, formatSignedLoc } from '../src/campaigns/charts.js';
import { climbPrompt } from '../src/omp/message.js';
import { agyRefusal, commandsFor } from '../src/omp/commands.js';
import {
  buildClimbPayload,
  catalogFromCapabilities,
  defaultRosterFromCatalog,
  hasTemplatePlaceholders,
  leadFirst,
  parseGlobList,
} from '../src/ui/climb-launcher.js';

describe('campaigns formatting helpers', () => {
  test('formats durations, gains, and signed LOC cleanly', () => {
    assert.equal(formatDuration(0), '0s');
    assert.equal(formatDuration(45), '45s');
    assert.equal(formatDuration(125), '2m 5s');
    assert.equal(formatDuration(7200), '2h');
    assert.equal(formatDuration(7320), '2h 2m');
    assert.equal(formatGain(18.426), '+18.43%');
    assert.equal(formatGain(-2.5), '-2.50%');
    assert.equal(formatGain(null), '—');
    assert.equal(formatSignedLoc(12), '+12 LOC');
    assert.equal(formatSignedLoc(-4), '-4 LOC');
    assert.equal(formatSignedLoc(0), '0 LOC');
  });
});

describe('/climb command and launcher payload', () => {
  test('climbPrompt parses /climb and commandsFor gates it on canClimb', () => {
    assert.equal(climbPrompt('/climb'), '');
    assert.equal(climbPrompt('/climb speed up parser'), 'speed up parser');
    assert.equal(climbPrompt('hello /climb'), null);
    assert.equal(commandsFor(false, [], false).some((c) => c.name === 'climb'), false);
    assert.equal(commandsFor(false, [], true).some((c) => c.name === 'climb'), true);
    assert.equal(commandsFor(true, [], true).some((c) => c.name === 'climb'), false);
    assert.match(agyRefusal('/climb fast', false, false) ?? '', /\/climb/);
  });

  test('catalogFromCapabilities, leadFirst, and buildClimbPayload handle live schemas and fast-path eval', () => {
    const info = {
      capabilities: {
        providers: [
          {
            providerInstanceId: 'providerA',
            driverKind: 'agentA',
            displayName: 'Alpha',
            models: [
              { id: 'alpha-1', label: 'Alpha 1', options: [{ id: 'effort', values: ['low', 'high'], default: 'high' }] },
              { id: 'alpha-old', label: 'Legacy', isLegacy: true },
            ],
            constraints: [],
          },
          {
            providerInstanceId: 'providerB',
            driverKind: 'agentB',
            displayName: 'Beta',
            models: [{ id: 'beta-fast', label: 'Beta Fast' }],
            constraints: ['One optional provider offline'],
          },
        ],
      },
    };
    const { entries, constraints } = catalogFromCapabilities(info);
    assert.equal(entries.length, 2);
    assert.deepEqual(constraints, ['One optional provider offline']);
    const roster = defaultRosterFromCatalog(entries);
    assert.ok(roster);
    assert.equal(roster.architects[0].model, 'alpha-1');
    assert.deepEqual(roster.architects[0].options, [{ id: 'effort', value: 'high' }]);
    assert.equal(roster.openers.length, 2);
    assert.equal(roster.swarm[0].model, 'beta-fast');

    assert.deepEqual(leadFirst(['a', 'b', 'c'], 2), ['c', 'a', 'b']);
    assert.equal(hasTemplatePlaceholders('bench <target workload>'), true);
    assert.equal(hasTemplatePlaceholders('cargo bench --bench hot'), false);
    assert.deepEqual(parseGlobList('src/**/*.js,\nlib/*.js'), ['src/**/*.js', 'lib/*.js']);

    // Placeholder commands omit evalConfig.
    const autoEval = buildClimbPayload({
      project: '',
      repoRoot: '/tmp/my-repo',
      goal: 'cut p99 latency',
      hours: 4,
      swarmWorkers: 8,
      evalCommand: 'bench <target>',
      correctnessCommand: 'bun test',
    });
    assert.equal(autoEval.project, 'my-repo');
    assert.equal(autoEval.timeCapSecs, 14400);
    assert.equal(autoEval.evalConfig, undefined);

    // Concrete commands populate evalConfig.
    const fastPath = buildClimbPayload({
      project: 'Demo',
      repoRoot: '/tmp/my-repo',
      baseRef: 'main',
      goal: 'cut p99 latency',
      hours: 9999,
      swarmWorkers: 12,
      roster,
      evalCommand: 'bun run bench',
      correctnessCommand: 'bun test',
      writableGlobs: 'src/*.js, lib/*.js',
      direction: 'minimize',
      measurementMode: 'paired',
    });
    assert.equal(fastPath.timeCapSecs, 720 * 3600);
    assert.equal(fastPath.baseRef, 'main');
    assert.deepEqual(fastPath.evalConfig, {
      repo_root: '/tmp/my-repo',
      eval_command: 'bun run bench',
      correctness_command: 'bun test',
      prepare_command: null,
      direction: 'minimize',
      measurement_mode: 'paired',
      writable_globs: ['src/*.js', 'lib/*.js'],
    });
  });
});
