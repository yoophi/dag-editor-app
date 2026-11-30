#!/bin/sh
# Smoke test of the real app: build it, start it, and check through MCP that its window loaded and answers.
# A canvas change sent over MCP only comes back with a prompt if the window received it, composed the prompt and
# reported back, so a prompt in the reply means the whole path works: MCP server, Rust state, webview, React app.
#
# shortcut: nothing here clicks in the window (save and open dialogs, the context menu, drag selection). macOS has no
# WebDriver for WKWebView, so those stay manual; move to tauri-driver on Linux if they must be automated.
set -eu
cd "$(dirname "$0")/.."

# its own port, so it can run next to an app that is already open
export PROMPT_DAG_MCP_ADDR="${PROMPT_DAG_MCP_ADDR:-127.0.0.1:7439}"
URL="http://$PROMPT_DAG_MCP_ADDR/mcp"

pnpm --filter @yoophi/prompt-dag tauri build --debug --no-bundle

target/debug/prompt-dag &
APP=$!
trap 'kill "$APP" 2>/dev/null || true' EXIT

call() {
  curl -sf -m 5 -X POST "$URL" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"
}
# the text a tool returned, or nothing while the app is not answering
text() { call "$1" "$2" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["content"][0]["text"])' 2>/dev/null || true; }
# waits until the prompt the window composed contains the given words
expect_prompt() {
  arguments=${2:-}
  [ -n "$arguments" ] || arguments='{}'
  for _ in $(seq 1 60); do
    case "$(text get_dag "$arguments")" in *"$1"*) return 0 ;; esac
    sleep 1
  done
  echo "FAILED: the prompt never contained: $1" >&2
  exit 1
}

echo "waiting for the app..."
for _ in $(seq 1 90); do
  [ -n "$(text get_dag '{}')" ] && break
  kill -0 "$APP" 2>/dev/null || { echo "FAILED: the app exited" >&2; exit 1; }
  sleep 1
done

echo "replacing the canvas over MCP..."
text set_dag '{"nodes":[{"id":"build","title":"smoke build","prompt":"build it","x":0,"y":28},{"id":"ok","kind":"condition","title":"smoke passed?","x":240,"y":0},{"id":"ship","title":"smoke ship","x":500,"y":28}],"edges":[{"source":"build","target":"ok"},{"source":"ok","target":"ship","branch":"then"},{"source":"ok","target":"build","branch":"else","back":true,"maxLoops":2}]}'
expect_prompt "## 3. [ship] smoke ship"
expect_prompt "(최대 2회."
# (the reply is JSON, so quotes inside the prompt arrive escaped: match around them)
expect_prompt "</tasks>" '{"format":"xml"}'

echo "editing part of it..."
text add_node '{"id":"notes","title":"smoke notes","after":"ship"}'
expect_prompt "## 4. [notes] smoke notes"
text remove '{"node":"notes"}'

python3 scripts/window-routing-smoke.py "$URL"

echo "smoke test passed: the window loaded, took changes over MCP and composed the prompt"
