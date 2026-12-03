use super::*;
use crate::{
    application::{open_document, save_document, DagNotifier, DocumentWindows, RunState},
    domain::{Dag, Workspace},
    inbound::mcp_http::{router, WindowShell},
    infrastructure::FileStore,
};
use std::{sync::Arc, time::Instant};

#[test]
fn providers_keep_the_final_answer_and_require_a_completed_turn() {
    let cases = [
        (
            AgentKind::Claude,
            vec![
                json!({"type":"result","session_id":"a","subtype":"success","is_error":false,"result":"answer"}),
            ],
        ),
        (
            AgentKind::Codex,
            vec![
                json!({"type":"thread.started","thread_id":"a"}),
                json!({"type":"item.completed","item":{"type":"agent_message","text":"progress"}}),
                json!({"type":"item.completed","item":{"type":"agent_message","text":"answer"}}),
                json!({"type":"turn.completed"}),
            ],
        ),
        (
            AgentKind::Pi,
            vec![
                json!({"type":"session","id":"a"}),
                json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"answer"}],"stopReason":"stop"}}),
            ],
        ),
    ];
    for (agent, events) in cases {
        let stream = events
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let out = parse_output(agent, stream.as_bytes()).unwrap();
        assert_eq!(out.session.as_deref(), Some("a"));
        assert_eq!(out.text, "answer");
        assert!(out.finished);
        assert!(out.error.is_none());
    }
    for (agent, event) in [
        (
            AgentKind::Claude,
            json!({"type":"result","subtype":"error_during_execution","errors":["No conversation found"]}),
        ),
        (
            AgentKind::Codex,
            json!({"type":"turn.failed","error":{"message":"session not found"}}),
        ),
        (
            AgentKind::Pi,
            json!({"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"No session found"}}),
        ),
    ] {
        let out = parse_output(agent, event.to_string().as_bytes()).unwrap();
        assert!(!out.finished);
        assert!(
            matches!(out.into_reply(Some("a"), None), Err(RequestError::Failed(message)) if message.contains("새 세션"))
        );
    }
    let interrupted = parse_output(
        AgentKind::Codex,
        br#"{"type":"thread.started","thread_id":"a"}"#.as_slice(),
    )
    .unwrap();
    assert!(!interrupted.finished);
}

#[test]
fn completion_uncertainty_survives_provider_output_and_worker_serialization() {
    let id = "01905f49-58ab-730a-b7c5-9482871a7792";
    for (agent, records, diagnostic) in [
        (AgentKind::Claude, vec!["truncated JSON".to_owned()], None),
        (
            AgentKind::Claude,
            vec![json!({"type":"result","subtype":"success","session_id":id}).to_string()],
            None,
        ),
        (
            AgentKind::Pi,
            vec![
                json!({"type":"session","id":id}).to_string(),
                json!({"type":"message_end","message":{"role":"assistant","stopReason":"aborted"}})
                    .to_string(),
            ],
            None,
        ),
        (
            AgentKind::Codex,
            vec![json!({"type":"thread.started","thread_id":id}).to_string()],
            Some("fatal internal error".to_owned()),
        ),
        (
            AgentKind::Codex,
            vec![
                json!({"type":"item.started","item":{"type":"mcp_tool_call"}}).to_string(),
                json!({"type":"turn.failed","error":{"message":"not logged in"}}).to_string(),
            ],
            None,
        ),
    ] {
        let output = parse_output(agent, records.join("\n").as_bytes()).unwrap();
        let error = output.into_reply(Some(id), diagnostic).unwrap_err();
        let roundtrip: RequestError =
            serde_json::from_str(&serde_json::to_string(&error).unwrap()).unwrap();
        assert!(matches!(roundtrip, RequestError::Uncertain(_)));
    }
    let output = Output::default();
    assert!(matches!(
        output.into_reply(Some(id), Some("No session found matching that ID".into())),
        Err(RequestError::Failed(_))
    ));
}

#[test]
fn resume_uses_the_exact_issued_session_and_rejects_option_like_values() {
    let temp = tempfile::tempdir().unwrap();
    let session = "01905f49-58ab-730a-b7c5-9482871a7792";
    let url = "http://127.0.0.1:9999/mcp";
    for agent in [AgentKind::Claude, AgentKind::Codex, AgentKind::Pi] {
        let cmd = cli_command(agent, Some(session), url, temp.path()).unwrap();
        let args: Vec<_> = cmd.get_args().filter_map(|a| a.to_str()).collect();
        assert!(args.contains(&session));
        assert!(!args.contains(&"--last") && !args.contains(&"--continue"));
        assert!(cli_command(agent, Some("--last"), url, temp.path()).is_err());
    }
}

#[cfg(unix)]
#[test]
fn cli_timeout_reaps_the_group_and_returns_the_reason_without_a_model_call() {
    assert_eq!(CLI_TIMEOUT, Duration::from_secs(30 * 60));
    let mut command = Command::new("/bin/sleep");
    command.arg("60");
    let cli = CliChild::spawn(&mut command, CliOwner::Standalone).unwrap();
    let pid = cli.child.id() as libc::pid_t;
    let result = cli.wait(Duration::from_millis(100), || Ok(0), || false);
    assert!(matches!(result, Err(RequestError::Uncertain(reason)) if reason.contains("제한 시간")));
    // SAFETY: signal 0 only checks whether this completed group still exists.
    assert_eq!(unsafe { libc::kill(-pid, 0) }, -1);
    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
}

struct Headless;
impl DagNotifier for Headless {
    fn replaced(&self, _: &Dag, _: u64) {}
    fn run_changed(&self, _: &RunState) {}
}
impl WindowShell for Headless {
    fn open(&self) -> Result<String, String> {
        Err("Use the assigned document".into())
    }
    fn close(&self, _: &str) -> Result<(), String> {
        Err("Use the assigned document".into())
    }
    fn close_one(&self, _: &str, _: &str, _: bool) -> Result<String, String> {
        Err("Use the assigned document".into())
    }
    fn fit(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn focus(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn zoom_mode(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
}

// Run explicitly with a signed-in local CLI. Each test owns its MCP listener and temp workspace.
// cargo test --locked real_provider_ -- --ignored --nocapture
fn real_roundtrip(agent: AgentKind) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let windows = Arc::new(DocumentWindows::default());
    let first_id = windows.register(|_| Box::new(Headless));
    let first = windows.get(&first_id).unwrap();
    first.replace(Dag::empty()).unwrap();
    let id = first.read(|s| s.dag.document_id.clone().unwrap());
    let listener = runtime
        .block_on(tokio::net::TcpListener::bind(("127.0.0.1", 0)))
        .unwrap();
    let endpoint = format!("http://{}/mcp", listener.local_addr().unwrap());
    let router = router(windows.clone(), Headless);
    let server = runtime.spawn(async move { axum::serve(listener, router).await.unwrap() });
    let turn = |prompt: &str, session: Option<&str>| {
        let start = Instant::now();
        let job = AgentJob {
            agent,
            directory: temp.path().to_string_lossy().into_owned(),
            session_id: session.map(str::to_owned),
            prompt: prompt.into(),
            endpoint: endpoint.clone(),
            document_id: id.clone(),
            request_id: uuid::Uuid::new_v4().to_string(),
        };
        run_agent(&job, CliOwner::Standalone, || {
            start.elapsed() > Duration::from_secs(200)
        })
        .unwrap()
    };

    let initial = turn("Use only the assigned PromptDAG MCP server in this isolated test. Add a single task with ID verification and title Verify. Return a brief answer.", None);
    let disk = FileStore::new(temp.path().join("a.dag.yaml"));
    let mut saved = first.read(|s| s.dag.clone());
    saved.workspace = Some(Workspace {
        directory: Some(temp.path().to_string_lossy().into_owned()),
        agent: Some(agent),
        session_id: Some(initial.session_id.clone()),
    });
    assert_eq!(saved.nodes.len(), 1);
    assert_eq!(saved.nodes[0].id, "verification");
    assert_eq!(saved.nodes[0].title, "Verify");
    save_document(&disk, &saved).unwrap();

    let mut other = Dag::empty();
    other.ensure_document_id();
    let original_revision = first.read(|s| s.revision);
    first
        .switch_document(
            &id,
            other.clone(),
            Default::default(),
            None,
            original_revision,
        )
        .unwrap();
    let reopened_window = windows.register(|_| Box::new(Headless));
    let reopened = windows.get(&reopened_window).unwrap();
    reopened
        .sync(
            open_document(&disk).unwrap(),
            Default::default(),
            Some(temp.path().join("a.dag.yaml").to_str().unwrap().to_string()),
            0,
        )
        .unwrap();

    let restored_session = reopened.read(|s| s.dag.workspace.as_ref().unwrap().session_id.clone());
    let followup = turn("Use only the assigned PromptDAG MCP server. Rename the node you just created in our previous turn to Checked. Keep its ID. Return a brief answer.", restored_session.as_deref());
    assert_eq!(followup.session_id, initial.session_id);
    assert!(!followup.text.is_empty());
    let updated = reopened.read(|s| s.dag.clone());
    assert_eq!(updated.nodes.len(), 1);
    assert_eq!(updated.nodes[0].id, "verification");
    assert_eq!(updated.nodes[0].title, "Checked");
    assert_eq!(updated.document_id.as_deref(), Some(id.as_str()));
    assert_eq!(first.read(|s| s.dag.clone()), other);
    save_document(&disk, &updated).unwrap();
    assert_eq!(open_document(&disk).unwrap(), updated);
    server.abort();
}

#[test]
#[ignore = "uses a signed-in Claude CLI for two real model turns"]
fn real_provider_claude() {
    real_roundtrip(AgentKind::Claude);
}
#[test]
#[ignore = "uses a signed-in Codex CLI for two real model turns"]
fn real_provider_codex() {
    real_roundtrip(AgentKind::Codex);
}
#[test]
#[ignore = "uses a signed-in pi CLI for two real model turns"]
fn real_provider_pi() {
    real_roundtrip(AgentKind::Pi);
}
