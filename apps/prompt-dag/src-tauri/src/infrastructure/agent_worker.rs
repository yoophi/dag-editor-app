//! A local child polls its owning window over inherited pipes. Only accepted requests
//! reach a coding CLI. Closing the parent writer also cancels an in-flight CLI.
use super::agent_cli::run_agent;
use crate::application::agent_requests::{AgentJob, AgentRequests, RequestError};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    io::{self, BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

const LONG_POLL: Duration = Duration::from_secs(30);
const CHECK_STOP: Duration = Duration::from_millis(75);

#[derive(Serialize, Deserialize)]
enum WorkerMessage {
    Poll {
        after: u64,
    },
    Claim {
        request_id: String,
    },
    Started {
        request_id: String,
        pid: u32,
    },
    Completed {
        request_id: String,
        session_id: String,
        text: String,
    },
    Failed {
        request_id: String,
        error: RequestError,
    },
}

#[derive(Serialize, Deserialize)]
enum AppMessage {
    Changes {
        cursor: u64,
        request_id: Option<String>,
    },
    Run(AgentJob),
}

fn send(writer: &mut impl Write, value: &impl Serialize) -> Result<(), String> {
    serde_json::to_writer(&mut *writer, value).map_err(|error| error.to_string())?;
    writer
        .write_all(b"\n")
        .and_then(|()| writer.flush())
        .map_err(|e| e.to_string())
}

fn receive<T: DeserializeOwned>(reader: impl BufRead, deliver: impl Fn(T) -> bool) {
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let Ok(message) = serde_json::from_str(&line) else {
            break;
        };
        if !deliver(message) {
            break;
        }
    }
}

/// Called before GUI initialization when the app starts this executable as a worker.
pub fn run_stdio() -> Result<(), String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let stop = Arc::clone(&cancelled);
    let (events, responses) = mpsc::channel();
    thread::spawn(move || {
        receive(io::stdin().lock(), |message| events.send(message).is_ok());
        stop.store(true, Ordering::Release);
    });
    let mut output = io::stdout().lock();
    let mut after = 0;
    while !cancelled.load(Ordering::Acquire) {
        send(&mut output, &WorkerMessage::Poll { after })?;
        match responses.recv() {
            Ok(AppMessage::Changes { cursor, request_id }) => {
                after = cursor;
                let Some(request_id) = request_id else {
                    continue;
                };
                send(
                    &mut output,
                    &WorkerMessage::Claim {
                        request_id: request_id.clone(),
                    },
                )?;
                let Ok(AppMessage::Run(job)) = responses.recv() else {
                    break;
                };
                if job.request_id != request_id {
                    return Err("워커 요청 ID가 일치하지 않습니다.".into());
                }
                if cancelled.load(Ordering::Acquire) {
                    break;
                }
                let reply = run_agent(
                    &job,
                    |pid| {
                        send(
                            &mut output,
                            &WorkerMessage::Started {
                                request_id: request_id.clone(),
                                pid,
                            },
                        )
                    },
                    || cancelled.load(Ordering::Acquire),
                );
                let message = match reply {
                    Ok(reply) => WorkerMessage::Completed {
                        request_id,
                        session_id: reply.session_id,
                        text: reply.text,
                    },
                    Err(error) => WorkerMessage::Failed { request_id, error },
                };
                send(&mut output, &message)?;
            }
            Err(_) => break,
            Ok(AppMessage::Run(_)) => return Err("워커 조회 응답을 읽을 수 없습니다.".into()),
        }
    }
    Ok(())
}

pub fn start(
    queue: Arc<AgentRequests>,
    generation: u64,
    on_session: impl Fn(u64, &AgentJob, &str) -> Result<(), String> + Send + 'static,
) {
    let worker_queue = Arc::clone(&queue);
    let spawn = thread::Builder::new()
        .name("document-agent".into())
        .spawn(move || {
            // A single reconnect covers a worker disappearing between polling and claiming.
            for attempt in 0..2 {
                if !worker_queue.is_current(generation) {
                    return;
                }
                let result = run_process(&worker_queue, generation, &on_session);
                let message = result
                    .err()
                    .unwrap_or_else(|| "워커가 종료되었습니다.".into());
                if !worker_queue.disconnected(generation, message, attempt == 0) {
                    return;
                }
            }
        });
    if let Err(error) = spawn {
        queue.disconnected(generation, error.to_string(), false);
    }
}

fn run_process(
    queue: &AgentRequests,
    generation: u64,
    on_session: &impl Fn(u64, &AgentJob, &str) -> Result<(), String>,
) -> Result<(), String> {
    let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .arg("--agent-worker")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("워커를 시작할 수 없습니다. {e}"))?;
    let input = child.stdin.take().expect("piped stdin");
    let output = child.stdout.take().expect("piped stdout");
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || receive(BufReader::new(output), |msg| tx.send(msg).is_ok()));
    // Pump owns stdin so the child observes EOF before we wait for its cleanup.
    let mut active_cli = None;
    let result = serve(queue, generation, on_session, input, &rx, &mut active_cli);
    // serve dropped stdin. A healthy worker will cancel and reap the CLI itself.
    reap(&mut child, active_cli);
    result
}

fn reap(child: &mut Child, active_cli: Option<u32>) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() {
                if let Some(pid) = active_cli {
                    super::agent_cli::kill_cli_group(pid);
                }
            }
            return;
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(CHECK_STOP);
    }
    if let Some(pid) = active_cli {
        super::agent_cli::kill_cli_group(pid);
    }
    kill_worker_tree(child);
    let _ = child.wait();
}

fn kill_worker_tree(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    let _ = Command::new("taskkill")
        .args(["/PID", &child.id().to_string(), "/T", "/F"])
        .output();
    let _ = child.kill();
}

fn serve(
    queue: &AgentRequests,
    generation: u64,
    on_session: &impl Fn(u64, &AgentJob, &str) -> Result<(), String>,
    mut input: impl Write,
    rx: &mpsc::Receiver<WorkerMessage>,
    active_cli: &mut Option<u32>,
) -> Result<(), String> {
    let mut running: Option<AgentJob> = None;
    while queue.is_current(generation) {
        let msg = match rx.recv_timeout(CHECK_STOP) {
            Ok(message) => message,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return Err("워커 연결이 끊겼습니다.".into()),
        };
        match msg {
            WorkerMessage::Poll { after } => {
                let Some((cursor, offer)) = queue.poll(generation, after, LONG_POLL) else {
                    break;
                };
                send(
                    &mut input,
                    &AppMessage::Changes {
                        cursor,
                        request_id: offer.map(|job| job.request_id),
                    },
                )?;
            }
            WorkerMessage::Claim { request_id } => {
                let job = queue
                    .claim(generation, &request_id)
                    .ok_or_else(|| "워커 요청이 만료되었습니다.".to_owned())?;
                send(&mut input, &AppMessage::Run(job.clone()))?;
                running = Some(job);
            }
            WorkerMessage::Started { request_id, pid } => {
                if pid < 2
                    || active_cli.is_some()
                    || running
                        .as_ref()
                        .is_none_or(|job| job.request_id != request_id)
                {
                    return Err("알 수 없는 CLI 시작 알림입니다.".into());
                }
                *active_cli = Some(pid);
            }
            WorkerMessage::Completed {
                request_id,
                session_id,
                text,
            } => {
                let job = running
                    .take()
                    .filter(|job| job.request_id == request_id)
                    .ok_or_else(|| "알 수 없는 워커 응답입니다.".to_owned())?;
                *active_cli = None;
                let result = on_session(generation, &job, &session_id)
                    .map(|()| text)
                    .map_err(RequestError::uncertain);
                queue.finish(generation, &request_id, result);
            }
            WorkerMessage::Failed { request_id, error } => {
                if running
                    .take()
                    .is_none_or(|job| job.request_id != request_id)
                {
                    return Err("알 수 없는 워커 오류입니다.".into());
                }
                *active_cli = None;
                queue.finish(generation, &request_id, Err(error));
            }
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;

    #[test]
    fn reaps_registered_cli_when_the_worker_dies_abruptly() {
        let mut worker = Command::new("/bin/sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap();
        let mut cli = Command::new("/bin/sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap();
        worker.kill().unwrap();
        reap(&mut worker, Some(cli.id()));
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if let Some(status) = cli.try_wait().unwrap() {
                assert!(!status.success());
                break;
            }
            if Instant::now() >= deadline {
                let _ = cli.kill();
                let _ = cli.wait();
                panic!("the registered CLI survived worker death");
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}
