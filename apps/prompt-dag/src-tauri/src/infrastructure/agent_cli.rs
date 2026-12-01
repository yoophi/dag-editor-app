use crate::{
    application::agent_requests::{AgentJob, RequestError},
    domain::AgentKind,
};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus},
    thread,
    time::{Duration, Instant},
};

#[derive(Debug)]
pub struct AgentReply {
    pub session_id: String,
    pub text: String,
}

// The desktop app can inherit a much smaller PATH than the user's interactive shell.
fn cli_search_path() -> Result<std::ffi::OsString, String> {
    let mut dirs: Vec<PathBuf> = env::var_os("PATH")
        .iter()
        .flat_map(|path| env::split_paths(path).collect::<Vec<_>>())
        .filter(|path| path.is_absolute())
        .collect();
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        dirs.extend(
            [".local/bin", ".cargo/bin", ".bun/bin", "Library/pnpm"].map(|dir| home.join(dir)),
        );
    }
    #[cfg(unix)]
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    env::join_paths(dirs).map_err(|e| e.to_string())
}

// Grant non-interactive agents access to the document tools they need. Window management is
// deliberately left out. These are scoped per launch and never written to the user's CLI config.
const DOCUMENT_TOOLS: &[&str] = &[
    "get_instructions",
    "get_dag",
    "add_node",
    "update_node",
    "update_edge",
    "fit_view",
    "connect",
    "remove",
    "set_dag",
    "report_run",
    "set_run_mode",
];

const SERVER: &str = "promptdag_document";
const CLI_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_OUTPUT: u64 = 64 * 1024 * 1024;

fn cli_command(
    agent: AgentKind,
    existing_session: Option<&str>,
    endpoint: &str,
    temp: &Path,
) -> Result<Command, String> {
    let executable = match agent {
        AgentKind::Claude => "claude",
        AgentKind::Codex => "codex",
        AgentKind::Pi => "pi",
    };
    let mut command = Command::new(executable);
    command.env("PATH", cli_search_path()?);
    if let Some(id) = existing_session {
        // These CLIs issue UUIDs for new sessions. A document must never supply a CLI flag, a
        // partial match, or a path to an unrelated transcript as a resume target.
        uuid::Uuid::parse_str(id)
            .map_err(|_| "저장된 세션 ID가 올바르지 않습니다. 새 세션을 선택하세요.")?;
    }
    match agent {
        AgentKind::Claude => {
            let config = json!({"mcpServers":{(SERVER):{"type":"http","url":endpoint}}});
            command
                .args(["--print", "--output-format", "json", "--mcp-config"])
                .arg(config.to_string())
                .arg("--allowedTools")
                .args(DOCUMENT_TOOLS.iter().map(|t| format!("mcp__{SERVER}__{t}")));
            if let Some(id) = existing_session {
                command.args(["--resume", id]);
            }
        }
        AgentKind::Codex => {
            command
                .args(["exec", "--json", "--skip-git-repo-check"])
                .arg("-c")
                .arg(format!("mcp_servers.{SERVER}.url={}", json!(endpoint)))
                .arg("-c")
                .arg(format!(
                    "mcp_servers.{SERVER}.enabled_tools={}",
                    json!(DOCUMENT_TOOLS)
                ))
                .arg("-c")
                .arg(format!(
                    "mcp_servers.{SERVER}.default_tools_approval_mode=\"approve\""
                ));
            if let Some(id) = existing_session {
                command.args(["resume", id]);
            }
            command.arg("-");
        }
        AgentKind::Pi => {
            // Pi registers per-session servers through its public extension API. This keeps
            // project/global mcp.json and the user's normal auth and session directories intact.
            let extension = temp.join("promptdag.mjs");
            fs::write(&extension, "export default function(pi) { pi.registerMcpServer('promptdag_document', {url: process.env.PROMPTDAG_ENDPOINT, exposure:'direct'}); }\n")
                .map_err(|e| e.to_string())?;
            command
                .env("PROMPTDAG_ENDPOINT", endpoint)
                .args(["--print", "--mode", "json", "--extension"])
                .arg(extension);
            if let Some(id) = existing_session {
                command.args(["--session", id]);
            }
        }
    }
    Ok(command)
}

/// The supervisor owns the worker PID and retains it until the worker and its CLI group
/// are cleaned up. Standalone adapter tests instead use the unreaped CLI as group owner.
struct CliChild {
    child: Child,
    #[cfg(unix)]
    group_id: u32,
    cleaned: bool,
}

#[derive(Clone, Copy)]
pub(super) enum CliOwner {
    Worker,
    #[cfg(test)]
    Standalone,
}

#[cfg(unix)]
fn join_group(pgid: libc::pid_t) -> io::Result<()> {
    // SAFETY: pid zero changes only this process's membership within its session.
    if unsafe { libc::setpgid(0, pgid) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

impl CliChild {
    fn spawn(command: &mut Command, owner: CliOwner) -> io::Result<Self> {
        #[cfg(unix)]
        let (child, group_id) = match owner {
            CliOwner::Worker => {
                // The worker is single-job and inherits the desktop's group. Its CLI
                // inherits a group named by the worker PID; the worker then moves back
                // before polling, so it can send the completion or cancellation reply.
                let desktop_group = unsafe { libc::getpgrp() };
                let worker_pid = std::process::id();
                if desktop_group == worker_pid as libc::pid_t {
                    return Err(io::Error::other(
                        "agent worker must inherit the desktop process group",
                    ));
                }
                join_group(0)?;
                let child = command.spawn();
                if let Err(error) = join_group(desktop_group) {
                    // If the desktop and its group vanished during spawn, this worker
                    // still owns its group. Terminate it with any CLI it just started.
                    signal_cli_group(worker_pid);
                    return Err(error);
                }
                (child?, worker_pid)
            }
            #[cfg(test)]
            CliOwner::Standalone => {
                use std::os::unix::process::CommandExt;
                let child = command.process_group(0).spawn()?;
                let id = child.id();
                (child, id)
            }
        };
        #[cfg(not(unix))]
        let child = {
            let _ = owner;
            command.spawn()?
        };
        Ok(Self {
            child,
            #[cfg(unix)]
            group_id,
            cleaned: false,
        })
    }

    fn wait(
        mut self,
        timeout: Duration,
        output_size: impl Fn() -> io::Result<u64>,
        cancelled: impl Fn() -> bool,
    ) -> Result<ExitStatus, RequestError> {
        let started = Instant::now();
        loop {
            if cancelled() {
                return Err(RequestError::uncertain(
                    "에이전트 실행이 중단되었습니다. 다시 실행하기 전에 문서를 확인하세요.",
                ));
            }
            if output_size().map_err(RequestError::uncertain)? > MAX_OUTPUT {
                return Err(RequestError::uncertain(
                    "에이전트 출력 한도를 초과했습니다. 문서의 실행 결과를 확인하세요.",
                ));
            }
            if child_exited(&mut self.child, false).map_err(RequestError::uncertain)? {
                return self.reap().map_err(RequestError::uncertain);
            }
            if started.elapsed() >= timeout {
                return Err(RequestError::uncertain(format!("에이전트 실행 제한 시간({}초)을 초과했습니다. 문서를 확인한 뒤 다시 전송하세요.", timeout.as_secs_f64())));
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn reap(&mut self) -> io::Result<ExitStatus> {
        self.cleaned = true;
        #[cfg(unix)]
        {
            // An unexpected ECHILD means this Child can no longer prove ownership.
            // In particular, never kill an already-reaped standalone test CLI's PGID.
            child_exited(&mut self.child, false)?;
            signal_cli_group(self.group_id);
        }
        #[cfg(windows)]
        if self.child.try_wait().is_ok_and(|status| status.is_none()) {
            kill_cli_group(self.child.id());
        }
        // Child::kill is a no-op if Windows already reaped a normally exited child.
        let _ = self.child.kill();
        self.child.wait()
    }
}

/// On Unix observe our child's exit without surrendering the PID reservation.
#[cfg(unix)]
pub(super) fn child_exited(child: &mut Child, block: bool) -> io::Result<bool> {
    let flags = libc::WEXITED | libc::WNOWAIT | if block { 0 } else { libc::WNOHANG };
    loop {
        // SAFETY: waitid initializes siginfo, observes only our unreaped child and
        // leaves si_pid zero when a nonblocking call has no exit event.
        unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            if libc::waitid(libc::P_PID, child.id() as libc::id_t, &mut info, flags) == 0 {
                return Ok(info.si_pid() != 0);
            }
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(not(unix))]
pub(super) fn child_exited(child: &mut Child, block: bool) -> io::Result<bool> {
    if block {
        child.wait().map(|_| true)
    } else {
        child.try_wait().map(|status| status.is_some())
    }
}

#[cfg(unix)]
fn signal_cli_group(pid: u32) {
    if let Ok(pgid @ 2..) = libc::pid_t::try_from(pid) {
        // SAFETY: callers own the group number via their live PID or a Child handle
        // observed with WNOWAIT. No post-reap numeric identifiers reach this call.
        unsafe {
            libc::kill(-pgid, libc::SIGKILL);
        }
    }
}

/// An exited but unreaped worker can no longer start a CLI. Its PID still pins
/// the only group into which it was allowed to launch CLIs.
#[cfg(unix)]
pub(super) fn clean_worker_group(worker: &mut Child) {
    if child_exited(worker, true).is_ok_and(|exited| exited) {
        signal_cli_group(worker.id());
    }
}

#[cfg(windows)]
pub(super) fn kill_cli_group(pid: u32) {
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID"])
        .arg(pid.to_string())
        .output();
}

impl Drop for CliChild {
    fn drop(&mut self) {
        if !self.cleaned {
            let _ = self.reap();
        }
    }
}

pub(super) fn run_agent(
    job: &AgentJob,
    owner: CliOwner,
    cancelled: impl Fn() -> bool,
) -> Result<AgentReply, RequestError> {
    let agent = job.agent;
    let directory = Path::new(&job.directory);
    let existing_session = job.session_id.as_deref();
    let endpoint = &job.endpoint;
    let document_id = &job.document_id;
    let prompt = &job.prompt;
    if !directory.is_absolute() || !directory.is_dir() {
        return Err(RequestError::failed(
            "작업 폴더를 찾을 수 없습니다. 작업 폴더를 다시 선택하세요.",
        ));
    }
    let temp = tempfile::tempdir().map_err(RequestError::failed)?;
    let mut command = cli_command(agent, existing_session, endpoint, temp.path())
        .map_err(RequestError::failed)?;
    let input = format!(
        "PromptDAG documentId: {document_id}\nMCP server: {SERVER} ({endpoint})\n\
         For work on this DAG use only this server. Call get_instructions, then get_dag, \
         supplying documentId to both. Address all reads and edits with this documentId. \
         On every edit pass the latest document version from get_dag as expectedVersion. \
         If it conflicts, read again before applying. Never edit another window or a file in place \
         to change this DAG. Answer questions without editing unless an edit is requested.\n\n{prompt}"
    );
    // Unlinked temp files work across stdout formats and avoid pipe deadlocks on large requests.
    let mut stdin = tempfile::tempfile().map_err(RequestError::failed)?;
    stdin
        .write_all(input.as_bytes())
        .and_then(|_| stdin.rewind())
        .map_err(RequestError::failed)?;
    let mut stdout = tempfile::tempfile().map_err(RequestError::failed)?;
    let mut stderr = tempfile::tempfile().map_err(RequestError::failed)?;
    command
        .current_dir(directory)
        .stdin(stdin)
        .stdout(stdout.try_clone().map_err(RequestError::failed)?)
        .stderr(stderr.try_clone().map_err(RequestError::failed)?);
    if cancelled() {
        return Err(RequestError::failed(
            "대상 문서가 변경되어 요청을 취소했습니다.",
        ));
    }
    let child = CliChild::spawn(&mut command, owner)
        .map_err(|e| RequestError::failed(format!("{agent:?} 실행 실패: {e}")))?;
    let status = child.wait(
        CLI_TIMEOUT,
        || {
            Ok(stdout
                .metadata()?
                .len()
                .saturating_add(stderr.metadata()?.len()))
        },
        cancelled,
    )?;
    if status.code().is_none() {
        return Err(RequestError::uncertain(format!(
            "{agent:?} 실행이 중단되었습니다 ({status}). 문서를 확인하세요."
        )));
    }
    stdout.rewind().map_err(RequestError::uncertain)?;
    let output = parse_output(agent, BufReader::new(stdout)).map_err(RequestError::uncertain)?;
    let diagnostic = if !status.success() {
        // stderr may hold CLI diagnostics from earlier in the same run. Show only the tail.
        let len = stderr.metadata().map_err(RequestError::uncertain)?.len();
        stderr
            .seek(SeekFrom::Start(len.saturating_sub(1600)))
            .map_err(RequestError::uncertain)?;
        let mut bytes = Vec::new();
        stderr
            .read_to_end(&mut bytes)
            .map_err(RequestError::uncertain)?;
        Some(format!(
            "{agent:?} {status}: {}",
            String::from_utf8_lossy(&bytes).trim()
        ))
    } else {
        None
    };
    output.into_reply(existing_session, diagnostic)
}

fn provider_error(session: Option<&str>, message: &str) -> RequestError {
    let lower = message.to_lowercase();
    let missing = [
        "no session found",
        "no conversation found",
        "session not found",
        "thread not found",
        "no rollout found",
        "unknown session",
    ];
    if session.is_some() && missing.iter().any(|part| lower.contains(part)) {
        return RequestError::failed(format!(
            "저장된 세션을 찾을 수 없습니다. 새 세션을 선택하세요. {message}"
        ));
    }
    if [
        "not logged in",
        "please log in",
        "no api key found",
        "unknown option",
        "unexpected argument",
    ]
    .iter()
    .any(|part| lower.contains(part))
    {
        return RequestError::failed(message);
    }
    RequestError::uncertain(message)
}

#[derive(Default)]
struct Output {
    session: Option<String>,
    text: String,
    finished: bool,
    error: Option<String>,
    may_have_acted: bool,
}

impl Output {
    fn into_reply(
        self,
        existing_session: Option<&str>,
        diagnostic: Option<String>,
    ) -> Result<AgentReply, RequestError> {
        if let Some(error) = self.error.or(diagnostic) {
            return Err(if self.may_have_acted {
                RequestError::uncertain(error)
            } else {
                provider_error(existing_session, &error)
            });
        }
        let valid_session = self.session.filter(|id| uuid::Uuid::parse_str(id).is_ok());
        let session = valid_session.ok_or_else(|| {
            RequestError::uncertain("에이전트의 세션 ID를 확인할 수 없습니다. 문서를 확인하세요.")
        })?;
        if existing_session.is_some_and(|id| id != session) {
            return Err(RequestError::uncertain(
                "에이전트가 다른 세션을 반환했습니다. 원래 세션과 문서를 확인하세요.",
            ));
        }
        if !self.finished || self.text.trim().is_empty() {
            return Err(RequestError::uncertain(
                "에이전트의 완료 응답을 확인할 수 없습니다. 문서를 확인한 뒤 재시도하세요.",
            ));
        }
        Ok(AgentReply {
            session_id: session,
            text: self.text,
        })
    }
}

fn parse_output(agent: AgentKind, stdout: impl BufRead) -> Result<Output, String> {
    let mut out = Output::default();
    for line in stdout.lines() {
        let line = line.map_err(|e: io::Error| e.to_string())?;
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let tag = event["type"].as_str().unwrap_or("");
        match (agent, tag) {
            (AgentKind::Claude, "result") => {
                out.may_have_acted = event["num_turns"].as_u64().is_some_and(|n| n > 1);
                out.session = event["session_id"].as_str().map(str::to_owned);
                out.text = event["result"].as_str().unwrap_or_default().to_owned();
                out.finished = event["subtype"] == "success" && event["is_error"] != true;
                if !out.finished {
                    let messages = event["errors"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\n");
                    out.error = Some(if messages.is_empty() {
                        format!("Claude {} {}", event["subtype"], out.text)
                    } else {
                        messages
                    });
                }
            }
            (AgentKind::Codex, "thread.started") => {
                out.session = event["thread_id"].as_str().map(str::to_owned)
            }
            (AgentKind::Codex, "item.completed") if event["item"]["type"] == "agent_message" => {
                out.text = event["item"]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
            }
            (AgentKind::Codex, "item.started" | "item.completed")
                if matches!(
                    event["item"]["type"].as_str(),
                    Some("mcp_tool_call" | "command_execution" | "file_change")
                ) =>
            {
                out.may_have_acted = true;
            }
            (AgentKind::Codex, "turn.completed") => out.finished = true,
            (AgentKind::Codex, "turn.failed") => {
                out.error = Some(
                    event["error"]["message"]
                        .as_str()
                        .unwrap_or("Codex 실행 실패")
                        .to_owned(),
                )
            }
            (AgentKind::Pi, "session") => out.session = event["id"].as_str().map(str::to_owned),
            (AgentKind::Pi, "tool_execution_start") => out.may_have_acted = true,
            (AgentKind::Pi, "message_end") if event["message"]["role"] == "assistant" => {
                let message = &event["message"];
                if matches!(message["stopReason"].as_str(), Some("error" | "aborted")) {
                    out.may_have_acted |= message["stopReason"] == "aborted";
                    out.error = Some(
                        message["errorMessage"]
                            .as_str()
                            .unwrap_or("pi 실행 중단")
                            .to_owned(),
                    );
                } else if message["stopReason"] == "stop" {
                    out.text = message["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|b| b["type"] == "text")
                        .filter_map(|b| b["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    out.finished = true;
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
