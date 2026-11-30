"""Run three independent Codex sessions against disposable PromptDAG app instances.

Build the debug desktop binary with scripts/smoke.sh first. Pass its path as
the only argument. Requires a signed-in Codex CLI with --ignore-user-config.
"""
import concurrent.futures
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


CASES = [
    "로그인 기능 계획을 DAG로 올려 줘. 보안 요구사항은 컨텍스트로, 승인 여부는 조건 분기로 표현해 줘.",
    "번역 품질 검토 계획을 가로로 그려 줘. 검토 실패 시 번역을 최대 세 번 다시 하고 통과하면 제출해.",
    "순차적인 데이터 이전 계획을 세로 한 열로 그려 줘. 백업, 복사, 검증, 인수인계를 포함해.",
]


def call(url, tool):
    payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
               "params": {"name": tool, "arguments": {"window": "w-1"}}}
    req = urllib.request.Request(url, json.dumps(payload).encode(),
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=3) as response:
        result = json.load(response)["result"]
    assert not result.get("isError"), result
    return json.loads(result["content"][0]["text"])


def check(index, dag):
    nodes, edges = dag["nodes"], dag["edges"]
    assert nodes and edges
    positions = {(n["x"], n["y"]) for n in nodes}
    assert len(positions) == len(nodes), "overlapping nodes"
    if index == 0:
        assert any(n["kind"] == "context" for n in nodes)
        assert {e.get("branch") for e in edges} >= {"then", "else"}
    elif index == 1:
        assert any(e.get("back") and e.get("maxLoops") == 3 for e in edges)
        assert {e.get("branch") for e in edges} >= {"then", "else"}
    else:
        tasks = [n for n in nodes if n["kind"] == "task"]
        assert len(tasks) >= 4 and len({n["x"] for n in tasks}) == 1
        heights = {n["id"]: n["y"] for n in tasks}
        assert all(heights[e["source"]] < heights[e["target"]] for e in edges
                   if e["source"] in heights and e["target"] in heights)


def trial(index, prompt, binary):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    address = f"127.0.0.1:{port}"
    url = f"http://{address}/mcp"
    with tempfile.TemporaryDirectory() as work:
        app = subprocess.Popen([binary], cwd=work, env={**os.environ, "PROMPT_DAG_MCP_ADDR": address})
        try:
            for _ in range(90):
                if app.poll() is not None:
                    raise RuntimeError("app exited")
                try:
                    if call(url, "get_dag")["prompt"]:
                        break
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(1)
            else:
                raise RuntimeError("webview did not sync")
            command = ["codex", "exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
                       "--sandbox", "read-only", "--json", "-c", f'mcp_servers.prompt-dag.url="{url}"',
                       "-c", 'mcp_servers.prompt-dag.default_tools_approval_mode="approve"',
                       "-c", 'model_reasoning_effort="low"',
                       "PromptDAG의 get_instructions 지침과 MCP 도구만 사용하세요. "
                       "이 시험의 창 ID는 w-1입니다. 이 창의 초기 내용은 새 계획으로 교체하세요. " + prompt]
            run = subprocess.run(command, cwd=work, capture_output=True, text=True, timeout=240)
            if run.returncode:
                raise RuntimeError(run.stderr[-2000:] + run.stdout[-1500:])
            calls = [e["item"] for line in run.stdout.splitlines() if (e := json.loads(line)).get("type")
                     == "item.completed" and e["item"]["type"] == "mcp_tool_call"]
            names = [c["tool"] for c in calls]
            assert all(tool in names for tool in ("get_instructions", "get_dag", "set_dag")), names
            assert names.index("get_instructions") < names.index("get_dag") < names.index("set_dag"), names
            assert names.count("set_dag") == 1, names
            for c in calls:
                assert c.get("status") == "completed" and not c.get("error"), c
                result = c["result"]
                assert not result.get("isError"), c
                if c["tool"] == "set_dag":
                    assert result["content"][0]["text"].startswith("ok:"), result
            dag = call(url, "get_dag")["dag"]
            check(index, dag)
            print(f"Case {index + 1}: {len(dag['nodes'])} nodes, {len(dag['edges'])} edges; {names}", flush=True)
        finally:
            app.terminate()
            app.wait(timeout=10)


if __name__ == "__main__":
    binary = str(Path(sys.argv[1]).resolve(strict=True))
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        futures = [pool.submit(trial, i, prompt, binary) for i, prompt in enumerate(CASES)]
        for future in futures:
            future.result()
