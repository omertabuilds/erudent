"""
Local Python runner for the code-problem validator and the local dev judge.

NOT A SANDBOX. It runs the given file in this Python process with full access to the machine.
Use it only on code we wrote (reference / brute / generator files) or, through the local dev
judge, on your own code on your own computer. Untrusted player code goes to the real judge
sandbox (T-59), never here.

Protocol: one JSON object on stdin, one JSON object on stdout.

  {"op": "run", "file": "/abs/solution.py", "entrypoint": "solve", "cases": [{"args": [...]}, ...]}
    -> {"status": "ok", "results": [{"ok": true, "value": ..., "ms": 1.23} | {"ok": false, "error": "..."}]}
    -> {"status": "load_error", "error": "..."}   (syntax error, missing entrypoint, ...)

  {"op": "generate", "file": "/abs/gen.py", "items": [{"seed": 1, "size": "small"}, ...]}
    -> {"status": "ok", "results": [{"ok": true, "value": [args...]}, ...]}

Anything the code prints goes to stderr, so it can't corrupt the reply.
"""

import copy
import importlib.util
import json
import random
import sys
import time
import traceback


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def plain(value):
    """Tuples become lists so outputs compare like JSON. Anything JSON can't hold is an error."""
    if isinstance(value, tuple):
        return [plain(v) for v in value]
    if isinstance(value, list):
        return [plain(v) for v in value]
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    raise TypeError("return value of type %s is not JSON (use lists, numbers, strings, bools)" % type(value).__name__)


def short_error(exc):
    tb = traceback.extract_tb(exc.__traceback__)
    where = ""
    for frame in reversed(tb):
        if frame.filename != __file__:
            where = " (line %d)" % frame.lineno
            break
    return "%s: %s%s" % (type(exc).__name__, exc, where)


def run(req):
    try:
        module = load(req["file"], "solution")
        fn = getattr(module, req["entrypoint"])
    except BaseException as exc:  # noqa: BLE001 - report anything, including SystemExit
        return {"status": "load_error", "error": short_error(exc)}
    results = []
    for case in req["cases"]:
        args = copy.deepcopy(case["args"])
        try:
            start = time.perf_counter()
            value = fn(*args)
            ms = (time.perf_counter() - start) * 1000
            results.append({"ok": True, "value": plain(value), "ms": round(ms, 3)})
        except BaseException as exc:  # noqa: BLE001
            results.append({"ok": False, "error": short_error(exc)})
    return {"status": "ok", "results": results}


def generate(req):
    try:
        module = load(req["file"], "gen")
    except BaseException as exc:  # noqa: BLE001
        return {"status": "load_error", "error": short_error(exc)}
    results = []
    for item in req["items"]:
        try:
            args = module.generate(random.Random(item["seed"]), item["size"])
            results.append({"ok": True, "value": plain(list(args))})
        except BaseException as exc:  # noqa: BLE001
            results.append({"ok": False, "error": short_error(exc)})
    return {"status": "ok", "results": results}


def main():
    sys.setrecursionlimit(10000)
    req = json.load(sys.stdin)
    real_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        reply = run(req) if req["op"] == "run" else generate(req)
    finally:
        sys.stdout = real_stdout
    json.dump(reply, real_stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
