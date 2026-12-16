---
name: cockpit-memory-cleanup
description: "Consolidate a project's memory (the folder the system prompt names: MEMORY.md and its topic files) on a copy: merge duplicates, drop memories that no longer hold, rebuild the index well under what a session loads, then show the user the changes and swap only on their yes. Use when asked to clean up, prune, consolidate or shrink memory, or when told MEMORY.md is past what loads."
---
# Memory cleanup

A session loads only the first 200 lines (at most 25,000 bytes) of a project's `MEMORY.md`, and a topic file missing from the index is never read. You bring the index well under that by consolidating the memory on a copy, and hand the result to your user to approve.

## What holds throughout

- Never edit the live folder. You work in a copy; the live folder changes only by the swap at the end, after your user says yes, and the old one is kept beside it.
- A memory is dropped only for a reason you can name: a duplicate, a newer memory contradicts it, or what it names no longer exists (you checked). When you cannot check, keep it.
- Never merge across types: a `feedback` memory (how the user wants work done) stays apart from `project` and `reference` memories (what is true), even on the same subject.
- Never drop a `feedback` or `user` memory unless another memory says the same or a newer one of the same type overrides it.
- A memory holding a password, token or key: leave it as it is, and tell your user which file, never the value.

## 1. Orient

The folder is the one your system prompt names as "Memory dir for this project", unless your user names another. Call it `<mem>`, an absolute path without a trailing slash: the copy and its notes sit beside it, named after it. Measure and list, without changing anything:

- `MEMORY.md`: lines and bytes, and how many entries load.
- Topic files by type (`metadata.type` in each frontmatter, or `type` in older files).
- Orphans (a topic file no index line links to) and dead links (an index line whose file is missing).

Tell your user the numbers in two or three lines before going on.

## 2. Copy

If `<mem>.cleanup` exists, a cleanup was started and not finished: ask your user whether to discard that copy (`rm -r` it, `<mem>.cleanup.started` and `<mem>.cleanup.log`) or carry on with it as it is, and skip the rest of this step if carrying on. If `find <mem> -type l` lists anything, stop and tell your user which: a linked topic file would be changed through the copy.

Otherwise copy, note beside it which files the copy started from, and start its log:

```sh
mkdir <mem>.cleanup && (cd <mem> && find . -type f | sort) > <mem>.cleanup.started && cp -Rp <mem>/. <mem>.cleanup/ && : > <mem>.cleanup.log
```

From here on, edit only `<mem>.cleanup/`.

## 3. Consolidate

Go through the memories by subject (group them by their index hooks and file names), and in the copy:

1. **Merge** memories that say the same thing, or are parts of one subject, into one topic file of that type: keep every rule, figure, path and date, cut repetition, and keep the `**Why:**` and `**How to apply:**` of each rule. Merging is the main way the index shrinks: one entry per subject, not per fact.
2. **Resolve contradictions**: the newer memory wins if the code or the repository bears it out; drop the older one. If neither can be checked, keep both and list them for your user.
3. **Drop stale memories**: one that names a file, function, flag, endpoint, table, branch or pull request that no longer exists. Check before dropping (`git grep`, `ls`, `gh pr view`), in the repository the memory is about.
4. **Make dates absolute**: "yesterday" or "last week" becomes the date, from the file's own date if nothing else.
5. **Fix the index's links**: link each orphan worth keeping, drop each dead link.

As you go, append to `<mem>.cleanup.log` one line per change: each memory dropped and why, each group merged and into which file, each memory added and where it came from. Write it to the file, not only in your reply: a long cleanup outlasts your context, and the log is what your user reviews.

## 4. Rebuild the index

Rewrite `<mem>.cleanup/MEMORY.md`: one line per topic file, `- [Title](file.md) — <hook>`, the hook saying when the memory matters in at most about 150 characters. Feedback and user memories first, then project and reference ones. Aim for at most 150 lines and 20,000 bytes, so new memories have room. If it does not fit, merge further; do not cut entries from the index while keeping their files.

## 5. Show your user, then swap on their yes

Other sessions may write to the live folder meanwhile. This notes the live folder again, then lists what changed there since the last note, written or changed, then deleted, so a write that lands while you fold these in is listed next time (one may be listed twice; that is harmless):

```sh
(cd <mem> && find . -type f | sort) > <mem>.cleanup.next && find <mem> -type f -newer <mem>.cleanup.started; comm -13 <mem>.cleanup.next <mem>.cleanup.started; mv <mem>.cleanup.next <mem>.cleanup.started
```

Fold each change it lists into the copy as in step 3 (a memory deleted there is deleted from the copy too, with its index line). Run it again until it lists nothing.

Then show your user:

- Before and after: entries, topic files, index lines and bytes.
- From the log: what you dropped, and why; what you merged; what you added.
- What you could not decide, and any memory holding a secret.
- `diff -rq <mem> <mem>.cleanup` for the full picture, and offer to show any file.

Ask whether to swap. On a clear yes, swap with this one command, which moves nothing if the live folder changed since it was last noted, and keeps the log beside the old folder:

```sh
old="<mem>.before-cleanup-$(date +%Y-%m-%dT%H%M%S)"; if test -z "$(find <mem> -type f -newer <mem>.cleanup.started)" && test -z "$( (cd <mem> && find . -type f | sort) | comm -13 - <mem>.cleanup.started)"; then rm <mem>.cleanup.started && mv <mem> "$old" && mv <mem>.cleanup <mem> && mv <mem>.cleanup.log "$old.log" && echo swapped; else echo "moved nothing: the live folder changed"; fi
```

If it moved nothing, run the listing command above, fold in what came, tell your user what it was, and ask again.

Once it has swapped, tell your user where the old folder is: putting it back undoes the cleanup. On a no, leave both folders as they are and say so.
