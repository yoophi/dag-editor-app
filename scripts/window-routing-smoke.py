"""Verify two agents can immediately write to separate native windows over MCP."""

import concurrent.futures
import json
import os
import sys
import time
import urllib.request


def call(name, arguments=None, *, expect_error=False):
    message = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": name, "arguments": arguments or {}}}
    request = urllib.request.Request(sys.argv[1], json.dumps(message).encode(),
                                     {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        result = json.load(response)["result"]
    assert result["isError"] == expect_error, result
    return result["content"][0]["text"]


def write_and_read(window):
    node = {"id": "work", "title": f"plan for {window}", "x": 0, "y": 0}
    call("set_dag", {"window": window, "nodes": [node], "edges": []})
    # Only the target webview can compose and sync the corresponding prompt.
    for _ in range(60):
        result = json.loads(call("get_dag", {"window": window}))
        if node["title"] in result["prompt"]:
            assert [n["title"] for n in result["dag"]["nodes"]] == [node["title"]], result
            return
        time.sleep(0.5)
    raise RuntimeError(f"No matching prompt from {window}")


initial, = json.loads(call("list_windows"))
other = json.loads(call("open_window"))["id"]
ids = [initial["id"], other]
assert ids[0] != ids[1], ids
with concurrent.futures.ThreadPoolExecutor(2) as agents:
    list(agents.map(write_and_read, ids))
message = call("set_dag", {"nodes": [], "edges": []}, expect_error=True)
assert all(window in message for window in ids), message
windows = json.loads(call("list_windows"))
assert {w["id"] for w in windows} == set(ids), windows
for window in windows:
    assert window["id"] in window["title"] and window["path"] is None and window["nodeCount"] == 1, window
    result = json.loads(call("get_dag", {"window": window["id"]}))
    assert result["dag"]["nodes"][0]["title"] == f"plan for {window['id']}", result
print("Verified concurrent writes, per-window prompts and rejection of ambiguous edits")

# Both windows have a node called "work". A run and its structural lock belong to just one.
first, second = ({"window": window} for window in ids)
call("set_run_mode", {**first, "active": True})
call("report_run", {**first, "node": "work", "reason": "Build failed"})
failure = json.loads(call("get_dag", first))
assert failure["runState"]["failures"] == {"work": "Build failed"}, failure
assert "runState" not in failure["dag"] and "reason" not in failure["dag"]["nodes"][0]
call("remove", {**first, "node": "work"}, expect_error=True)
other_state = json.loads(call("get_dag", second))["runState"]
assert not other_state["active"] and not other_state["failures"], other_state
call("add_node", {**second, "id": "new", "title": "Another step"})
call("set_run_mode", {**first, "active": False})
after = json.loads(call("get_dag", first))
assert not after["runState"]["active"] and not after["runState"]["failures"], after
assert after["dag"] == failure["dag"]
print("Verified isolated run reports and structure locking")

call("focus_window", second)
call("fit_view", second)
call("fit_view", {"window": "w-999"}, expect_error=True)
call("set_zoom_mode", {**second, "mode": "fit_view"})
call("set_zoom_mode", {**second, "mode": "zoomed"}, expect_error=True)
call("set_title", {**second, "title": "smoke plan"})
call("set_workspace", {**second, "directory": os.getcwd(), "agent": "claude"})
assert json.loads(call("get_dag", second))["dag"]["workspace"] == {"directory": os.getcwd(), "agent": "claude"}
call("set_workspace", {**second, "directory": "/", "agent": "claude"}, expect_error=True)
assert any(w["title"] == f"smoke plan · {ids[1]}" for w in json.loads(call("list_windows"))), "title not shown"
call("focus_window", {"window": "w-999"}, expect_error=True)
# Neither window has unsaved changes, so both close without asking; on Linux this also quits the app.
assert json.loads(call("close_all_windows"))["closing"] == ids
print("Verified focusing a window and closing them all")
