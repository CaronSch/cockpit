/**
 * The improvements Cockpit ships to every user (improvements.js starts each catalog from them). Agent
 * instructions, hooks and skills that paid off for someone working with agents every day,
 * written so an agent can fit each to another user's machine and habits.
 *
 * Each entry says when it fits (`fits`: what in a user's usage suggests it), what it is for
 * (`goal`), and how to set it up (`setup`), which `/improve <id>` hands the agent as its brief.
 * The small model that keeps the catalog reads `fits` against the user's usage, retires an entry
 * that clearly does not fit, and adds entries of its own in the same shape.
 */
/** @import { CatalogEntry } from './improvements.js' */

/** @type {readonly Omit<CatalogEntry, 'source' | 'added'>[]} */
export const SEED = [
  {
    id: 'cloud-read-only',
    title: 'Agents only read your cloud and clusters',
    goal: 'Agents run reads only against AWS and Kubernetes, enforced by hooks; a write is printed for the user to run themselves.',
    fits: 'Agents run aws, kubectl, helm, flux or oc.',
    setup:
      'Add a global agent instruction: cloud and cluster access is read-only, always, whatever the account, profile or urgency. Allowed: aws describe-*, list-*, get-*, head-*, s3 ls, wait, configure list|get; kubectl/helm/flux/oc get, describe, logs, top, events, diff, auth can-i. Never: every other verb, plus exec, attach, cp, debug, proxy, port-forward. When a task needs a write, print the command, say the user must run it (offer the `!` prefix), and carry on with the rest. ' +
      'Enforce it with pre-tool-use hooks on the shell tool, one per CLI, allowlist-based and failing closed: an unrecognised operation is denied. A block is final: never rephrase, wrap or route around it. Test each hook against an allowed read and a refused write.',
  },
  {
    id: 'away-aware-questions',
    title: 'Agents wait for you only while you are at your desk',
    goal: 'Before asking, an agent checks how long the machine has had no input: at the desk it asks and waits; away, it waits two minutes on a timer, then carries on with its recommended choice.',
    fits: 'Questions often wait a long time for an answer, or agents stall on questions while the user is away.',
    setup:
      'Add a global agent instruction. Before asking the user, read the seconds since their last keyboard or mouse input (macOS: `ioreg -c IOHIDSystem | awk \'/HIDIdleTime/{print int($NF/1e9); exit}\'`; on Linux use the desktop\'s idle query). 300 s or under: ask with no timeout. Over: ask in a plain message stating a 2-minute timeout, schedule a one-shot check with the schedule tool, and proceed with the recommended option if no reply came; the check reruns the idle test first, and waits for a reply if the user came back. A timeout never authorises destructive or hard-to-reverse actions.',
  },
  {
    id: 'away-aware-signed-commits',
    title: 'Signed commits to main while you are away',
    goal: 'In repositories whose main accepts only signed commits that need the user at the machine, an away user gets a branch and a pull request instead of a blocked commit.',
    fits: 'Commits are signed with a key that needs the user present (Touch ID, a hardware key), or pushes to main are refused for missing signatures.',
    setup:
      'Find the repositories with commit signing on main (git config includeIf / commit.gpgsign, branch protection). Add a global agent instruction naming them: before committing or pushing to main directly, run the idle check (see away-aware-questions); if the user is away, commit on a branch, push, open a pull request, ask them to squash-merge it, and schedule a check on `gh pr view <n> --json state,mergedAt` to carry on once merged.',
  },
  {
    id: 'reviewer-fallback',
    title: 'Reviews switch provider when a model is unavailable',
    goal: 'When a review step names a model that is not offered or fails to launch, swap to the other provider\'s equivalent instead of stopping, and say so in the review.',
    fits: 'The user runs reviews with named models from more than one provider, or reviews have failed for want of a model.',
    setup:
      'Add a global agent instruction pairing each review model with its equivalent at another provider, at the same effort. Unavailable means not offered or failing on the model itself (unknown, auth, quota, capacity); a reviewer that times out mid-review is restarted, not swapped. Every swap is named in the review\'s report and the pull request.',
  },
  {
    id: 'pre-pr-review',
    title: 'Agents review their own change before opening a pull request',
    goal: 'Before a pull request for a non-trivial change, independent reviewer subagents look for bugs, needless code and departures from the repository\'s conventions, and the agent fixes what they find.',
    fits: 'Agents open pull requests (gh pr create), and the user often asks for a review or fixes after review comments.',
    setup:
      'Install a review skill (or write one) that runs two or three reviewer subagents on different models over the branch\'s diff, then fixes and re-reviews until clean, skipping trivial config and docs changes. Add a global instruction to use it by default before opening a pull request, and to record in the pull request\'s description which reviews ran.',
  },
  {
    id: 'cheap-scouts',
    title: 'Search-only subagents run on a cheap, fast model',
    goal: 'Subagents that only find or list things (inventories, locating files, call sites) run on the smallest fast model; strong models are kept for judging, reviewing and writing code.',
    fits: 'Agents spawn many subagents, most of them exploring or searching.',
    setup:
      'Add a global agent instruction: subagents that only find or list run on the provider\'s smallest fast model, and their report is a lead to confirm in the code. Where the harness has a scout agent type, set its model accordingly.',
  },
  {
    id: 'keep-going',
    title: 'Agents keep going instead of stopping to check in',
    goal: 'Agents stop and ask only when they cannot continue without the user, or before destructive actions; status notes go in the same message as the next action.',
    fits: 'The user often sends "." or "continue", or prompts like "go on" and "yes do it".',
    setup:
      'Add a global agent instruction: keep going when a step does not need the user; put status notes in the same message as the next action; stop only when blocked or before destructive or hard-to-reverse actions the user did not ask for (merging, deploying, deleting data, force-pushing, changing things outside the repository). Optionally pair with away-aware-questions.',
  },
  {
    id: 'analysis-first',
    title: 'Plan a data analysis before the first query',
    goal: 'For a data question that needs more than one query, the agent writes down what it expects, the comparisons and breakdowns it needs and how it will test a finding before pulling data.',
    fits: 'The user asks data questions: SQL, notebooks, dashboards, charts, "how much", "why did", "compare".',
    setup:
      'Install or write a skill for data analysis (state the question and expected answer; pick the form of analysis; always compare against a baseline and break down by the obvious dimensions; test the finding; answer with what the asker did not already know). Add a global instruction to load it before any multi-query data question and before designing a chart or dashboard.',
  },
  {
    id: 'convention-review',
    title: 'Check a change follows how the repository already does things',
    goal: 'A review that lists the jobs a change takes on (config, persistence, scheduling, telemetry, UI wiring) and finds where it builds a parallel mechanism instead of using the existing one.',
    fits: 'The user works in large or shared codebases and asks agents to review changes, or asks "is there already a way to do this".',
    setup:
      'Install or write a convention-review skill: list the general jobs the diff does, send cheap scouts to find how the repository does each today, and report each place the change departs from it, with the existing mechanism to use. Mention it in the global instructions as the third reviewer beside a bug review.',
  },
  {
    id: 'simplicity-review',
    title: 'Ask whether every line of a change is needed',
    goal: 'A review that finds dead code, speculative options, helpers the standard library already has, single-use abstractions and near-copies, each explained in plain words.',
    fits: 'Agents write a lot of code for the user, or the user often asks to simplify, trim or clean up.',
    setup: 'Install or write a simplicity-review skill that reads the diff and the code it connects to, and reports each piece that should not exist or should be smaller, with the smaller version.',
  },
  {
    id: 'perf-review',
    title: 'Review hot paths for per-call cost',
    goal: 'A review that counts what each request or message costs on a hot path before and after a change (allocations, copies, locks, lookups, logging) and flags regressions.',
    fits: 'The user works on latency- or throughput-sensitive services (Go, Rust, C++) or asks about performance.',
    setup: 'Install or write a performance-review skill for the user\'s main language that walks the hot path of the diff and lists per-call costs added or removed, with numbers where a micro-benchmark can give them.',
  },
  {
    id: 'record-reviews-in-pr',
    title: 'Pull requests say which reviews they had',
    goal: 'After any review of the user\'s own pull request, its description records which reviews ran, with which models, and what they changed.',
    fits: 'The user reviews pull requests with agents and opens them from agent work.',
    setup: 'Add a global agent instruction: after reviewing a pull request the user or the agent wrote, add a "Reviewed with" line to its description naming the review, the models and the outcome.',
  },
];
