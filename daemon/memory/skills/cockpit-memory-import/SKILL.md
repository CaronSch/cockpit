---
name: cockpit-memory-import
description: "Import what other coding tools remember (Claude Code, Codex, Gemini CLI, omp's memory backends; past conversations only when asked) into the memory Cockpit's agents keep, one folder per project, staged for the user to review before it goes live. Use when asked to import, bring over or migrate memories."
---
# Memory import

Your user wants what other tools remember about their projects in the memory Cockpit's agents keep. You find it, sort it by project, stage it beside each project's memory folder, and make it live only on their yes.

## What holds throughout

- Read other tools' files; never change them.
- Nothing goes live without your user's yes: each project is staged on a copy, as the cockpit-memory-cleanup skill does, and swapped in only then.
- Import memories, not instructions. `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` (but for its `## Gemini Added Memories` section), rules and skills already reach agents as instructions: leave them.
- Never copy a password, token or key: name the file to your user, and leave the value out.
- Each imported memory says where it came from: `source:` under `metadata:` in its frontmatter, the tool and the file.
- The cleanup skill's rules on merging and dropping hold here too.

## 1. Where memory goes

`echo "$COCKPIT_MEMORY"` says which store Cockpit's agents use:

- `cockpit`: Cockpit's own. Project P's folder is `${COCKPIT_STATE_DIR:-~/.cockpit}/memory/<key of P>`.
- `claude`: Claude Code's, shared live. Project P's folder is `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<key of P>/memory`, and Claude Code's memory is there already: it is not a source.
- Nothing: memory is off. Tell your user to pick a store under Memory in Config, and stop.

A project's key is its main checkout's absolute path (for a worktree, the repository's: `git -C <dir> rev-parse --path-format=absolute --git-common-dir`, less `/.git`; outside git, the folder itself) with every character but letters and digits made `-`.

## 2. Find what to import

Look in these places, then tell your user in a few lines what you found (tool, projects, how many memories) before reading further:

- Claude Code: `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/memory/`, an index (`MEMORY.md`) and a topic file per memory.
- Cockpit's own store, when the target is Claude Code's: `${COCKPIT_STATE_DIR:-~/.cockpit}/memory/*/`, leaving out the folders with a dot in their name (a cleanup's copies and old folders).
- Codex: `${CODEX_HOME:-~/.codex}/memories/` and `memories_v2/` (`memory_summary.md`, `MEMORY.md`): a model's summary across all projects. Hold it less certain than a memory someone wrote.
- Gemini CLI: the `## Gemini Added Memories` section of `~/.gemini/GEMINI.md`: preferences for every project.
- omp: `${PI_CODING_AGENT_DIR:-~/.omp/agent}/memories/` (a summary per project, `learned.md` lessons, sharpshooter's decision files).
- Any other coding tool's memory store you come across (Antigravity, Cursor, Windsurf…): look briefly in its home folder, tell your user what you saw, and skip what does not read as memories.

Only if your user's message asks for past conversations too, also read Claude Code's `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/*.jsonl`, Codex's `${CODEX_HOME:-~/.codex}/sessions/`, omp's `${COCKPIT_OMP_SESSIONS:-${PI_CODING_AGENT_DIR:-~/.omp/agent}/sessions}/` (a journal's `cwd` is in its `session` header, within its first two lines) and Antigravity's conversations under `~/.gemini/antigravity/`. Take from them only what a memory is for: corrections and preferences your user stated, verdicts of investigations, constraints that are not obvious. Work project by project, newest first, and stop a project once its conversations only repeat what you have.

## 3. Sort by project

A memory belongs to the project it is about:

- Claude Code's folders and Cockpit's are named by the key itself: keep it.
- A memory or conversation that names a path (Codex, journals): the project is that path's repository, keyed as in step 1, or the path itself when it is in none or no longer exists.
- omp names a project's memory folder `--<its absolute path, less the leading />--`, each `/` made `-`: undo that, checking with `ls` which reading of its dashes exists, then place that path as the bullet above says.

A memory you cannot place: leave it out and list it. A preference that holds for every project is not a project memory: keep it for step 5.

## 4. Stage each project

First, for every project to stage, look for `<mem>.cleanup` (a copy left by an earlier run) and run `find <mem> -type l`. Ask your user once about every project that has either, as the cleanup skill's step 2 says: a subagent cannot ask them.

Then stage each project with something to import in a subagent of its own (several may run at once; one with a handful of memories you may stage yourself). Subagents do not get your memory block, so give each one:

- Its project's memory folder, `<mem>`, as an absolute path from step 1, and the line `mkdir -p <mem>` to run first; where a copy was left, your user's answer: discard it (remove it, `<mem>.cleanup.started` and `<mem>.cleanup.log`) and copy afresh, or carry on with it and skip the copy.
- The cockpit-memory-cleanup skill's steps 2 to 4 and its rules (read `skill://cockpit-memory-cleanup` and pass them on), with the memories found for the project as the files to fold in: the copy gets them as topic files, in the format your system prompt gives, merged with what is there, each line of `<mem>.cleanup.log` written as it goes.
- The rules under "What holds throughout" above.
- What to answer: memories before and after, and the log's path. No showing or swapping.

## 5. Show your user, then make it live on their yes

Show one summary across projects, from each project's log:

- Per project: memories before and after, and from which tools.
- What each project would gain: each memory added, as its title and source. Every `feedback` and `user` memory in full: they steer every later agent there. For a project with many, the rest by its log's path.
- What was merged or dropped, and why.
- What you left out, and why (could not be placed, instructions, secrets).
- The preferences for every project, as lines for your user's global instructions file: `${PI_CODING_AGENT_DIR:-~/.omp/agent}/AGENTS.md`, or the file it names after `@`. Name the file, and write to it only if your user says yes to those lines.

Then for each project, follow the cleanup skill's step 5: run its listing until it lists nothing, and on your user's yes its swap command. They may say yes to some projects and not to others. Tell them where each project's old folder is.
