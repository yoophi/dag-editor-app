//! Inbound adapter: MCP (JSON-RPC over HTTP POST) for coding agents.
// shortcut: hand-rolled MCP (tools only, no SSE, no sessions); switch to the rmcp crate when resources/prompts/streaming are needed

use std::sync::Arc;

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};

use crate::{application::LiveDag, domain::Dag, infrastructure::DocumentData};

const FORMATS: [&str; 3] = ["markdown", "xml", "checklist"];

fn tools() -> Value {
    json!([
        {
            "name": "get_dag",
            "description": "Read the DAG the user currently sees in the PromptDAG desktop app, including their latest edits, \
    together with `prompt`: the execution prompt the app composed from it (steps numbered in dependency order). \
    Call this before changing the DAG and whenever you need the user's current version. \
    `prompt` is empty for a moment right after `set_dag`; read again if you need it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "format": { "enum": FORMATS, "description": "Notation of `prompt`: markdown headings (default), xml tags, or a checklist. The steps and their order are the same in all three." }
                }
            }
        },
        {
            "name": "set_dag",
            "description": "Replace the whole DAG shown in the PromptDAG desktop app; the canvas updates immediately and the user can keep editing it. \
    To change part of a DAG, call `get_dag`, edit the result and send all of it back. \
    A node is a task, a condition (`kind: \"condition\"`, drawn as a diamond), or a sub DAG (`kind: \"subdag\"` with a nested `dag` of its own nodes and edges, drawn as one box and run as one step). \
    A context node (`kind: \"context\"`) is not a step but guidance text in `prompt`; a line from it to a step marks that step as one it applies to, and with no lines it applies to everything. Every edge leaving a condition needs `branch`: \"then\" or \"else\". \
    The graph must be acyclic, except that a condition branch may return to an earlier node with `back: true` to form a loop. \
    `blocks` are optional coloured rectangles drawn behind nodes to group them visually; they do not affect the order. \
    Lay nodes out left to right: about 240 apart on x, about 120 apart on y for parallel nodes. Write titles and prompts in the user's language.",
            "inputSchema": {
                "type": "object",
                "required": ["nodes", "edges"],
                "properties": {
                    "nodes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["id", "title", "x", "y"],
                            "properties": {
                                "id": { "type": "string", "description": "Unique within the DAG." },
                                "kind": { "enum": ["task", "condition", "subdag", "context"], "description": "Defaults to task." },
                                "dag": { "type": "object", "description": "subdag only: the nested DAG, an object with its own `nodes` and `edges` in this same shape. Inner positions are relative to this node." },
                                "title": { "type": "string", "description": "Short name of the step, at most 160 characters." },
                                "prompt": { "type": "string", "description": "What the agent should do in this step; for a condition, how to decide." },
                                "color": { "type": "string", "description": "The node's own background, #rrggbb. Omit for the default." },
                                "thenDown": { "type": "boolean", "description": "condition only: true when the nodes are stacked top to bottom, so `then` leaves at the bottom and `else` on the right. Keep it as read." },
                                "x": { "type": "number" },
                                "y": { "type": "number" }
                            }
                        }
                    },
                    "blocks": {
                        "type": "array",
                        "description": "Background rectangles. Keep them as read; size one to cover the nodes it groups with about 24 of padding.",
                        "items": {
                            "type": "object",
                            "required": ["id", "color", "x", "y", "width", "height"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string", "description": "Label shown in the block's corner." },
                                "color": { "type": "string", "description": "#rrggbb" },
                                "x": { "type": "number" },
                                "y": { "type": "number" },
                                "width": { "type": "number" },
                                "height": { "type": "number" },
                                "locked": { "type": "boolean", "description": "True when the user locked the block so the nodes on it move with it. Keep it as read." }
                            }
                        }
                    },
                    "edges": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["source", "target"],
                            "properties": {
                                "source": { "type": "string", "description": "Id of the node that must finish first." },
                                "target": { "type": "string" },
                                "branch": { "enum": ["then", "else"], "description": "The condition's exit: `then` when it holds, `else` when it does not. Required when source is a condition, forbidden otherwise." },
                                "back": { "type": "boolean", "description": "True for a condition branch that loops back to an earlier node." },
                                "maxLoops": { "type": "integer", "description": "back only: how often the loop may be taken (1 to 100) before the agent must stop and report. Prefer this to saying so in the prompt." },
                                "shape": { "enum": ["curve", "straight", "step"], "description": "How the line is drawn; `step` turns at right angles. Defaults to curve." },
                                "bend": {
                                    "type": "object",
                                    "description": "Where the user dragged this line (for `step`, its corner), as an offset from the midpoint of its ends. Keep it as read; omit for new edges.",
                                    "properties": { "x": { "type": "number" }, "y": { "type": "number" } }
                                }
                            }
                        }
                    }
                }
            }
        }
    ])
}

fn call(live: &LiveDag, params: &Value) -> Result<String, String> {
    match params["name"].as_str().unwrap_or("") {
        "get_dag" => {
            let format = params["arguments"]["format"].as_str().unwrap_or("markdown");
            if !FORMATS.contains(&format) {
                return Err(format!("unknown format: {format} (use one of {FORMATS:?})"));
            }
            Ok(live.read(|document, prompts| {
                let prompt = prompts.get(format).map_or("", String::as_str);
                json!({ "dag": DocumentData::from(document), "prompt": prompt }).to_string()
            }))
        }
        "set_dag" => {
            let document: DocumentData = serde_json::from_value(params["arguments"].clone())
                .map_err(|error| error.to_string())?;
            let document = Dag::from(document);
            let summary = format!(
                "ok: the editor now shows {} nodes and {} edges",
                document.nodes.len(),
                document.edges.len()
            );
            live.replace(document)?;
            Ok(summary)
        }
        name => Err(format!("unknown tool: {name}")),
    }
}

/// One JSON-RPC message in, one out. `None` for notifications.
fn rpc(live: &LiveDag, req: &Value) -> Option<Value> {
    let id = req.get("id")?;
    let result = match req["method"].as_str().unwrap_or("") {
        "initialize" => json!({
            "protocolVersion": req["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "prompt-dag", "version": env!("CARGO_PKG_VERSION") }
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let (text, is_error) = match call(live, &req["params"]) {
                Ok(text) => (text, false),
                Err(text) => (text, true),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
        }
        method => {
            return Some(
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("method not found: {method}") } }),
            );
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

async fn mcp(
    State(live): State<Arc<LiveDag>>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Response {
    // browsers always send Origin on cross-site POSTs and agents never do: keeps web pages from writing here
    if headers.contains_key("origin") {
        return StatusCode::FORBIDDEN.into_response();
    }
    match rpc(&live, &req) {
        Some(res) => Json(res).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

pub fn router(live: Arc<LiveDag>) -> Router {
    Router::new().route("/mcp", post(mcp)).with_state(live)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::application::DagNotifier;

    static NOTIFIED: AtomicUsize = AtomicUsize::new(0);
    struct Count;
    impl DagNotifier for Count {
        fn replaced(&self, _: &Dag) {
            NOTIFIED.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn tool(live: &LiveDag, name: &str, arguments: Value) -> Value {
        let req = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": arguments } });
        rpc(live, &req).unwrap()["result"].clone()
    }

    fn read(live: &LiveDag) -> Value {
        let result = tool(live, "get_dag", json!({}));
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    #[test]
    fn mcp_flow() {
        let live = LiveDag::new(Box::new(Count));
        let init = rpc(&live, &json!({ "id": 0, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert!(rpc(&live, &json!({ "method": "notifications/initialized" })).is_none());
        assert_eq!(
            rpc(&live, &json!({ "id": 1, "method": "tools/list" })).unwrap()["result"]["tools"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            rpc(&live, &json!({ "id": 2, "method": "nope" })).unwrap()["error"]["code"],
            -32601
        );
        assert_eq!(
            read(&live),
            json!({ "dag": { "version": 2, "nodes": [], "edges": [] }, "prompt": "" })
        );

        let loop_dag = json!({
            "nodes": [
                { "id": "do", "title": "구현", "prompt": "구현한다", "x": 0, "y": 0 },
                { "id": "ok", "kind": "condition", "title": "통과?", "x": 240, "y": 0 }
            ],
            "edges": [
                { "source": "do", "target": "ok", "shape": "step" },
                { "source": "ok", "target": "do", "branch": "else", "back": true }
            ]
        });
        assert_eq!(tool(&live, "set_dag", loop_dag.clone())["isError"], false);
        assert_eq!(NOTIFIED.load(Ordering::SeqCst), 1);
        let shown = read(&live);
        assert_eq!(
            (
                shown["dag"]["nodes"][1]["kind"].as_str(),
                shown["dag"]["edges"][1]["back"].as_bool()
            ),
            (Some("condition"), Some(true))
        );
        // a curved line stays out of the output, any other shape is kept
        assert_eq!(
            (
                &shown["dag"]["edges"][0]["shape"],
                shown["dag"]["edges"][1].get("shape")
            ),
            (&json!("step"), None)
        );

        // the webview syncs the user's edit and the composed prompt back; agents then read both
        let mut edited: DocumentData = serde_json::from_value(shown["dag"].clone()).unwrap();
        edited = DocumentData::from(&{
            let mut dag = Dag::from(edited);
            dag.nodes[0].title = "사용자가 고친 제목".into();
            dag
        });
        let prompts = [
            ("markdown", "## 1. 사용자가 고친 제목"),
            ("xml", "<task id=1/>"),
        ]
        .map(|(format, text)| (format.to_owned(), text.to_owned()));
        live.sync(Dag::from(edited), prompts.into()).unwrap();
        // the prompt comes back in the notation asked for; one the webview did not send is empty, an unknown one an error
        let asked = |format: &str| tool(&live, "get_dag", json!({ "format": format }));
        let text = |result: Value| result["content"][0]["text"].as_str().unwrap().to_owned();
        assert!(text(asked("xml")).contains("<task id=1/>"));
        assert!(text(asked("checklist")).ends_with("\"prompt\":\"\"}"));
        assert_eq!(asked("yaml")["isError"], true);
        let shown = read(&live);
        assert_eq!(
            (
                shown["dag"]["nodes"][0]["title"].as_str(),
                shown["prompt"].as_str()
            ),
            (Some("사용자가 고친 제목"), Some("## 1. 사용자가 고친 제목"))
        );

        // rejected input changes nothing and notifies nobody
        let cyclic = json!({
            "nodes": [{ "id": "a", "title": "A", "x": 0, "y": 0 }, { "id": "b", "title": "B", "x": 0, "y": 0 }],
            "edges": [{ "source": "a", "target": "b" }, { "source": "b", "target": "a" }]
        });
        assert_eq!(tool(&live, "set_dag", cyclic)["isError"], true);
        assert_eq!(
            tool(&live, "set_dag", json!({ "nodes": "nope" }))["isError"],
            true
        );
        assert_eq!(tool(&live, "nope", json!({}))["isError"], true);
        assert_eq!(NOTIFIED.load(Ordering::SeqCst), 1);
        assert_eq!(
            read(&live)["dag"]["nodes"][0]["title"],
            "사용자가 고친 제목"
        );
    }
}
