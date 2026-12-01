//! A local child polls its owning window over inherited pipes. Only accepted requests
//! reach a coding CLI. Closing the parent writer also cancels an in-flight CLI.
use super::agent_cli::{child_exited, run_agent, CliOwner};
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
                let reply = run_agent(&job, CliOwner::Worker, || cancelled.load(Ordering::Acquire));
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
                    worker_queue.disconnected(
                        generation,
                        "워커 시작이 취소되었습니다.".into(),
                        false,
                    );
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
    // Inherit the desktop's group. The worker only enters its own group while spawning
    // a CLI, which leaves the desktop holding the group owner's unreaped Child.
    let mut worker = WorkerChild(
        Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
            .arg("--agent-worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("워커를 시작할 수 없습니다. {e}"))?,
    );
    let input = worker.0.stdin.take().expect("piped stdin");
    let output = worker.0.stdout.take().expect("piped stdout");
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("agent-worker-replies".into())
        .spawn(move || receive(BufReader::new(output), |msg| tx.send(msg).is_ok()))
        .map_err(|error| error.to_string())?;
    // serve drops stdin before WorkerChild finalizes the entire process group. Only
    // then may the caller acknowledge disconnection and admit another request.
    serve(queue, generation, on_session, input, &rx)
}

struct WorkerChild(Child);

impl Drop for WorkerChild {
    fn drop(&mut self) {
        let worker = &mut self.0;
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child_exited(worker, false) {
                Ok(true) => break,
                Ok(false) if Instant::now() < deadline => thread::sleep(CHECK_STOP),
                Err(_) => {
                    // Never signal a numeric group if ownership cannot be observed.
                    // Stdin has closed, so wait for cooperative shutdown before admitting another job.
                    let _ = worker.wait();
                    return;
                }
                Ok(false) => {
                    #[cfg(windows)]
                    super::agent_cli::kill_cli_group(worker.id());
                    let _ = worker.kill();
                    break;
                }
            }
        }
        #[cfg(unix)]
        super::agent_cli::clean_worker_group(worker);
        let _ = worker.wait();
    }
}

fn serve(
    queue: &AgentRequests,
    generation: u64,
    on_session: &impl Fn(u64, &AgentJob, &str) -> Result<(), String>,
    mut input: impl Write,
    rx: &mpsc::Receiver<WorkerMessage>,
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
            WorkerMessage::Completed {
                request_id,
                session_id,
                text,
            } => {
                let job = running
                    .take()
                    .filter(|job| job.request_id == request_id)
                    .ok_or_else(|| "알 수 없는 워커 응답입니다.".to_owned())?;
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
                queue.finish(generation, &request_id, Err(error));
            }
        }
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        io::Read,
        os::{
            fd::OwnedFd,
            unix::{
                net::{UnixListener, UnixStream},
                process::CommandExt,
            },
        },
        path::Path,
    };

    const CRASH_POINT: &str = "PROMPTDAG_TEST_WORKER_CRASH_POINT";

    // This runs in a fresh test process. The inherited socket stays open in the CLI,
    // so EOF proves cleanup even on systems that delay reaping orphaned zombies.
    fn crash_fixture(point: &str) {
        let mut socket = UnixStream::connect("s").unwrap();
        let mut cli = None;
        if point != "before-spawn" {
            let desktop_group = unsafe { libc::getpgrp() };
            assert_eq!(unsafe { libc::setpgid(0, 0) }, 0);
            cli = Some(
                Command::new("/bin/sleep")
                    .arg("60")
                    .stdout(Stdio::from(OwnedFd::from(socket.try_clone().unwrap())))
                    .spawn()
                    .unwrap(),
            );
            if point != "during-spawn" {
                assert_eq!(unsafe { libc::setpgid(0, desktop_group) }, 0);
            }
        }
        if point == "after-reap" {
            let mut cli = cli.take().unwrap();
            cli.kill().unwrap();
            cli.wait().unwrap();
        }
        socket.write_all(b"R").unwrap();
        thread::sleep(Duration::from_secs(60));
    }

    #[test]
    fn supervisor_kills_only_members_of_its_unreaped_workers_group() {
        if let Ok(point) = std::env::var(CRASH_POINT) {
            crash_fixture(&point);
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let listener = UnixListener::bind(temp.path().join("s")).unwrap();
        listener.set_nonblocking(true).unwrap();
        let name = concat!(
            module_path!(),
            "::supervisor_kills_only_members_of_its_unreaped_workers_group"
        );
        let test_name = name.split_once("::").unwrap().1;
        let mut unrelated = Command::new("/bin/sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap();
        for point in ["before-spawn", "during-spawn", "active", "after-reap"] {
            run_crash_case(&listener, temp.path(), test_name, point);
            assert!(unrelated.try_wait().unwrap().is_none(), "{point}");
        }
        unrelated.kill().unwrap();
        unrelated.wait().unwrap();
    }

    fn run_crash_case(listener: &UnixListener, directory: &Path, test_name: &str, point: &str) {
        let mut worker = WorkerChild(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", test_name])
                .current_dir(directory)
                .env(CRASH_POINT, point)
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut socket = loop {
            match listener.accept() {
                Ok((socket, _)) => break socket,
                Err(error)
                    if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(error) => panic!("worker fixture {point}: {error}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut byte = [0];
        socket.read_exact(&mut byte).unwrap();
        assert_eq!(byte, [b'R']);
        worker.0.kill().unwrap();
        drop(worker);
        assert_eq!(socket.read(&mut byte).unwrap(), 0, "{point}");
    }
}
