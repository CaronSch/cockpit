#!/usr/bin/env bun
/** Executable test fixture standing in for omp as a mirror runner: logs its arguments and stdin to `runs.jsonl` in its directory. */
import { appendFileSync } from 'node:fs';

const stdin = await new Response(Bun.stdin.stream()).text();
appendFileSync('runs.jsonl', `${JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd() })}\n`);
