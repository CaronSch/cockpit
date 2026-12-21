"""Runs GEPA on one prompt draft for daemon/prompt-optimizer.js, asking the daemon over stdin and stdout for every model call."""

import json
import sys

from gepa.optimize_anything import EngineConfig, GEPAConfig, ReflectionConfig, optimize_anything

protocol = sys.stdout
# GEPA logs its iterations with print; the daemon reads only the protocol's lines.
sys.stdout = sys.stderr


def ask(kind, text):
    protocol.write(json.dumps({"ask": kind, "text": text}) + "\n")
    protocol.flush()
    reply = json.loads(sys.stdin.readline())
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply


def evaluate(candidate):
    reply = ask("judge", candidate)
    return reply["score"], {"Feedback": reply["feedback"]}


def reflect(prompt):
    return ask("reflect", prompt if isinstance(prompt, str) else json.dumps(prompt))["text"]


job = json.loads(sys.stdin.readline())
result = optimize_anything(
    job["draft"],
    evaluator=evaluate,
    objective=job["objective"],
    background=job["background"],
    config=GEPAConfig(
        engine=EngineConfig(max_metric_calls=job["maxEvals"], parallel=False, display_progress_bar=False),
        reflection=ReflectionConfig(reflection_lm=reflect),
    ),
)
protocol.write(json.dumps({"done": result.best_candidate, "improved": result.best_idx != 0}) + "\n")
protocol.flush()
