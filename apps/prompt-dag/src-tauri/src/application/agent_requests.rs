use crate::domain::AgentKind;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};

/// Sent only over the child's private stdin. User text is never an executable argument.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AgentJob {
    pub request_id: String,
    pub document_id: String,
    pub agent: AgentKind,
    pub directory: String,
    pub session_id: Option<String>,
    pub prompt: String,
    pub endpoint: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestPhase {
    Queued,
    Running,
    Done,
    Failed,
    Uncertain,
}

/// A worker may disappear or return a truncated stream after a tool already edited the DAG.
/// Only an explicit rejection can establish that retrying won't repeat such an edit.
#[derive(Debug, Deserialize, Serialize)]
pub enum RequestError {
    Failed(String),
    Uncertain(String),
}

impl RequestError {
    pub fn failed(message: impl ToString) -> Self {
        Self::Failed(message.to_string())
    }

    pub fn uncertain(message: impl ToString) -> Self {
        Self::Uncertain(message.to_string())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestStatus {
    pub document_id: String,
    pub request_id: String,
    pub state: RequestPhase,
    pub message: Option<String>,
}

/// All windows in one app share the set of CLI conversations currently in use.
#[derive(Default)]
pub(super) struct AgentSessions {
    active: Mutex<HashSet<(AgentKind, String)>>,
}

struct SessionLease {
    sessions: Arc<AgentSessions>,
    key: (AgentKind, String),
}

impl AgentSessions {
    fn reserve(self: &Arc<Self>, job: &AgentJob) -> Result<Option<SessionLease>, String> {
        let Some(id) = &job.session_id else {
            return Ok(None);
        };
        let id = uuid::Uuid::parse_str(id)
            .map(|uuid| uuid.to_string())
            .unwrap_or_else(|_| id.clone());
        let key = (job.agent, id);
        if !self.active.lock().unwrap().insert(key.clone()) {
            return Err("다른 창에서 이 에이전트 세션을 사용 중입니다. 이전 요청이 종료된 후 다시 보내세요.".into());
        }
        Ok(Some(SessionLease {
            sessions: self.clone(),
            key,
        }))
    }
}

impl Drop for SessionLease {
    fn drop(&mut self) {
        self.sessions.active.lock().unwrap().remove(&self.key);
    }
}

#[derive(Default, PartialEq, Eq)]
enum Worker {
    #[default]
    Idle,
    Active,
    /// The request has been fenced. The supervisor still owns the old worker/CLI.
    Stopping,
}

#[derive(Default)]
struct State {
    /// Each supervisor owns one generation until cleanup, including its reconnect attempt.
    generation: u64,
    worker: Worker,
    session: Option<SessionLease>,
    cursor: u64,
    job: Option<AgentJob>,
    status: Option<RequestStatus>,
    /// Keep only delivery receipts for older requests; prompts and replies can be large.
    seen: HashSet<(String, String)>,
}

/// One queue per live window. Only a direct submission can put work in this queue.
/// Canvas edits advance the cursor for the observer without creating a CLI job.
#[derive(Default)]
pub struct AgentRequests {
    sessions: Arc<AgentSessions>,
    state: Mutex<State>,
    changed: Condvar,
}

impl AgentRequests {
    pub(super) fn new(sessions: Arc<AgentSessions>) -> Self {
        Self {
            sessions,
            state: Mutex::default(),
            changed: Condvar::new(),
        }
    }

    pub fn submit(&self, job: AgentJob) -> Result<(RequestStatus, Option<u64>), String> {
        if job.request_id.is_empty() || job.prompt.trim().is_empty() {
            return Err("요청 ID와 입력 내용이 필요합니다.".into());
        }
        let mut state = self.state.lock().unwrap();
        if let Some(status) = &state.status {
            if status.document_id == job.document_id && status.request_id == job.request_id {
                return Ok((status.clone(), None));
            }
            if matches!(status.state, RequestPhase::Queued | RequestPhase::Running) {
                return Err("이 문서에서 이미 요청을 처리하고 있습니다.".into());
            }
        }
        if state.worker == Worker::Stopping {
            return Err("이전 에이전트를 종료하는 중입니다. 잠시 후 다시 보내세요.".into());
        }
        let receipt = (job.document_id.clone(), job.request_id.clone());
        if state.seen.contains(&receipt) {
            return Err("이미 처리한 요청 ID입니다.".into());
        }
        state.session = self.sessions.reserve(&job)?;
        state.seen.insert(receipt);
        let status = RequestStatus {
            request_id: job.request_id.clone(),
            document_id: job.document_id.clone(),
            state: RequestPhase::Queued,
            message: None,
        };
        state.status = Some(status.clone());
        state.job = Some(job);
        state.cursor += 1;
        let start = if state.worker == Worker::Active {
            None
        } else {
            state.worker = Worker::Active;
            state.generation += 1;
            Some(state.generation)
        };
        self.changed.notify_all();
        Ok((status, start))
    }

    pub fn status(&self) -> Option<RequestStatus> {
        self.state.lock().unwrap().status.clone()
    }

    pub fn document_changed(&self) {
        self.state.lock().unwrap().cursor += 1;
        self.changed.notify_all();
    }

    pub fn cancel(&self, request_id: &str) -> Result<RequestStatus, String> {
        let mut state = self.state.lock().unwrap();
        let status = state
            .status
            .as_mut()
            .filter(|s| s.request_id == request_id)
            .ok_or("취소할 요청을 찾을 수 없습니다.")?;
        let (phase, message) = match status.state {
            RequestPhase::Queued => (RequestPhase::Failed, "실행 전에 취소했습니다."),
            RequestPhase::Running => (
                RequestPhase::Uncertain,
                "실행을 취소했습니다. 이미 반영된 변경을 확인하세요.",
            ),
            _ => return Ok(status.clone()),
        };
        status.state = phase;
        status.message = Some(message.into());
        let result = status.clone();
        if state.worker == Worker::Active {
            state.worker = Worker::Stopping;
        }
        state.cursor += 1;
        state.job = None;
        self.changed.notify_all();
        Ok(result)
    }

    pub fn reset(&self) {
        let mut state = self.state.lock().unwrap();
        if state.worker == Worker::Active {
            state.worker = Worker::Stopping;
        }
        state.cursor += 1;
        state.job = None;
        state.status = None;
        self.changed.notify_all();
    }

    pub fn is_current(&self, generation: u64) -> bool {
        let state = self.state.lock().unwrap();
        state.worker == Worker::Active && state.generation == generation
    }

    pub fn is_running(&self, generation: u64, id: &str) -> bool {
        let state = self.state.lock().unwrap();
        state.worker == Worker::Active
            && state.generation == generation
            && state
                .status
                .as_ref()
                .is_some_and(|s| s.request_id == id && s.state == RequestPhase::Running)
    }

    /// Poll provides an offer; execution needs a second round trip to claim it.
    /// A disconnected worker can see the same queued request again without executing it twice.
    pub fn poll(
        &self,
        generation: u64,
        after: u64,
        wait: Duration,
    ) -> Option<(u64, Option<AgentJob>)> {
        let state = self.state.lock().unwrap();
        let (state, _) = self
            .changed
            .wait_timeout_while(state, wait, |s| {
                s.generation == generation
                    && s.worker == Worker::Active
                    && s.cursor == after
                    && s.status
                        .as_ref()
                        .is_none_or(|r| r.state != RequestPhase::Queued)
            })
            .unwrap();
        if state.generation != generation || state.worker != Worker::Active {
            return None;
        }
        let job = if state
            .status
            .as_ref()
            .is_some_and(|r| r.state == RequestPhase::Queued)
        {
            state.job.clone()
        } else {
            None
        };
        Some((state.cursor, job))
    }

    pub fn claim(&self, generation: u64, id: &str) -> Option<AgentJob> {
        let mut state = self.state.lock().unwrap();
        if state.generation != generation || state.worker != Worker::Active {
            return None;
        }
        let status = state.status.as_mut()?;
        if status.request_id != id || status.state != RequestPhase::Queued {
            return None;
        }
        status.state = RequestPhase::Running;
        state.cursor += 1;
        self.changed.notify_all();
        state.job.clone()
    }

    pub fn finish(&self, generation: u64, id: &str, result: Result<String, RequestError>) {
        let mut state = self.state.lock().unwrap();
        if state.generation != generation || state.worker != Worker::Active {
            return;
        }
        if let Some(status) = &mut state.status {
            if status.state != RequestPhase::Running || status.request_id != id {
                return;
            }
            let (phase, message) = match result {
                Ok(text) => (RequestPhase::Done, text),
                Err(RequestError::Failed(error)) => (RequestPhase::Failed, error),
                Err(RequestError::Uncertain(error)) => (RequestPhase::Uncertain, error),
            };
            status.state = phase;
            status.message = Some(message);
            state.job = None;
            state.session = None;
            state.cursor += 1;
            self.changed.notify_all();
        }
    }

    /// Only an unclaimed request can safely be retried by a replacement process.
    pub fn disconnected(&self, generation: u64, reason: String, allow_restart: bool) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.generation != generation || state.worker == Worker::Idle {
            return false;
        }
        if state.worker == Worker::Stopping {
            state.worker = Worker::Idle;
            state.session = None;
            self.changed.notify_all();
            return false;
        }
        if let Some(status) = &mut state.status {
            match status.state {
                RequestPhase::Queued if allow_restart => return true,
                RequestPhase::Queued => {
                    status.state = RequestPhase::Failed;
                    status.message = Some(reason);
                }
                RequestPhase::Running => {
                    status.state = RequestPhase::Uncertain;
                    status.message = Some(format!("워커 연결이 끊겨 실행 결과를 확인할 수 없습니다. 문서를 확인한 뒤 재시도하세요. {reason}"));
                }
                _ => {}
            }
        }
        state.job = None;
        state.worker = Worker::Idle;
        state.session = None;
        state.cursor += 1;
        self.changed.notify_all();
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::{mpsc, Arc},
        thread,
        time::Instant,
    };

    fn job(id: &str) -> AgentJob {
        AgentJob {
            request_id: id.into(),
            document_id: "doc-a".into(),
            prompt: "검증 노드를 추가해 줘".into(),
            agent: AgentKind::Claude,
            directory: "/temp/target".into(),
            session_id: None,
            endpoint: "http://127.0.0.1:7439/mcp".into(),
        }
    }

    #[test]
    fn cancellation_invalidates_only_the_requested_worker_generation() {
        let requests = AgentRequests::default();
        let (_, epoch) = requests.submit(job("queued")).unwrap();
        assert_eq!(
            requests.cancel("queued").unwrap().state,
            RequestPhase::Failed
        );
        assert!(requests.claim(epoch.unwrap(), "queued").is_none());
        assert!(requests.submit(job("running")).is_err());
        requests.disconnected(epoch.unwrap(), String::new(), false);
        let (_, epoch) = requests.submit(job("running")).unwrap();
        let epoch = epoch.unwrap();
        requests.claim(epoch, "running").unwrap();
        assert!(requests.cancel("queued").is_err());
        assert!(requests.is_running(epoch, "running"));
        assert_eq!(
            requests.cancel("running").unwrap().state,
            RequestPhase::Uncertain
        );
        requests.finish(epoch, "running", Ok("late".into()));
        assert_eq!(requests.status().unwrap().state, RequestPhase::Uncertain);
        let (receipt, launch) = requests.submit(job("running")).unwrap();
        assert_eq!(receipt.state, RequestPhase::Uncertain);
        assert!(launch.is_none());
        assert!(requests.submit(job("next")).is_err());
        assert!(!requests.disconnected(epoch, String::new(), true));
        let (_, next) = requests.submit(job("next")).unwrap();
        assert!(requests.claim(next.unwrap(), "next").is_some());
    }

    #[test]
    fn only_claimed_requests_run_and_lost_claims_are_uncertain() {
        let requests = AgentRequests::default();
        let (_, launch) = requests.submit(job("first")).unwrap();
        let lease = launch.unwrap();
        requests.document_changed();
        let (cursor, first) = requests.poll(lease, 0, Duration::ZERO).unwrap();
        assert_eq!(first.unwrap().request_id, "first");
        assert!(requests.disconnected(lease, "lost".into(), true));
        let (_, offered_again) = requests.poll(lease, cursor, Duration::ZERO).unwrap();
        assert_eq!(offered_again.unwrap().request_id, "first");
        assert!(requests.claim(lease, "first").is_some());
        assert!(requests.claim(lease, "first").is_none());
        assert!(requests.submit(job("second")).is_err());
        assert!(requests
            .poll(lease, cursor, Duration::ZERO)
            .unwrap()
            .1
            .is_none());
        assert!(!requests.disconnected(lease, "lost".into(), true));
        assert_eq!(requests.status().unwrap().state, RequestPhase::Uncertain);
        let (status, launch) = requests.submit(job("first")).unwrap();
        assert_eq!(status.state, RequestPhase::Uncertain);
        assert!(launch.is_none());
        let second_lease = requests.submit(job("retry")).unwrap().1.unwrap();
        assert_ne!(lease, second_lease);
        assert!(requests.claim(second_lease, "retry").is_some());
        requests.finish(second_lease, "retry", Ok("ok".into()));
        requests.document_changed();
        let (cursor, no_work) = requests.poll(second_lease, 0, Duration::ZERO).unwrap();
        assert!(no_work.is_none());
        assert!(requests
            .poll(second_lease, cursor, Duration::ZERO)
            .unwrap()
            .1
            .is_none());
        assert!(requests.submit(job("first")).is_err());
    }

    #[test]
    fn worker_failure_keeps_its_certainty_and_repeated_submission_does_not_execute_again() {
        for (error, phase) in [
            (
                RequestError::uncertain("missing completion"),
                RequestPhase::Uncertain,
            ),
            (
                RequestError::failed("missing session"),
                RequestPhase::Failed,
            ),
        ] {
            let queue = AgentRequests::default();
            let worker = queue.submit(job("cmd")).unwrap().1.unwrap();
            queue.claim(worker, "cmd").unwrap();
            queue.finish(worker, "cmd", Err(error));
            assert_eq!(queue.status().unwrap().state, phase);
            let (status, worker_to_start) = queue.submit(job("cmd")).unwrap();
            assert_eq!(status.state, phase);
            assert!(worker_to_start.is_none());
            assert!(queue.poll(worker, 0, Duration::ZERO).unwrap().1.is_none());
        }
    }

    #[test]
    fn invalidating_a_binding_wakes_poll_and_discards_late_results() {
        let requests = Arc::new(AgentRequests::default());
        let lease = requests.submit(job("old")).unwrap().1.unwrap();
        requests.claim(lease, "old").unwrap();
        let (cursor, _) = requests.poll(lease, 0, Duration::ZERO).unwrap();
        let clone = requests.clone();
        let blocked = thread::spawn(move || clone.poll(lease, cursor, Duration::from_secs(30)));
        requests.reset();
        assert!(blocked.join().unwrap().is_none());
        assert!(requests.submit(job("new")).is_err());
        requests.disconnected(lease, String::new(), false);
        let next = requests.submit(job("new")).unwrap().1.unwrap();
        // A duplicated acknowledgement from the previous supervisor cannot release its successor.
        requests.disconnected(lease, String::new(), false);
        assert!(requests.is_current(next));
        assert_ne!(lease, next);
        requests.finish(lease, "old", Ok("late reply".into()));
        assert!(!requests.is_running(lease, "old"));
        assert_eq!(requests.status().unwrap().request_id, "new");
        assert_eq!(requests.status().unwrap().state, RequestPhase::Queued);
    }

    #[test]
    fn a_cancelled_generation_that_never_spawned_is_released_by_the_supervisor() {
        let queue = Arc::new(AgentRequests::default());
        let generation = queue
            .submit(job("cancel-before-launch"))
            .unwrap()
            .1
            .unwrap();
        queue.cancel("cancel-before-launch").unwrap();
        assert!(queue.submit(job("retry")).is_err());

        crate::infrastructure::agent_worker::start(queue.clone(), generation, |_, _, _| {
            panic!("a cancelled request reached a coding agent")
        });
        let (state, timeout) = queue
            .changed
            .wait_timeout_while(queue.state.lock().unwrap(), Duration::from_secs(3), |s| {
                s.worker != Worker::Idle
            })
            .unwrap();
        assert!(
            !timeout.timed_out(),
            "pre-launch cancellation must acknowledge supervisor exit"
        );
        drop(state);
        assert!(queue.submit(job("retry")).unwrap().1.is_some());
    }

    #[test]
    fn closed_windows_hold_their_cli_session_until_cleanup_finishes() {
        use crate::application::{DagNotifier, DocumentWindows, RunState};
        use crate::domain::Dag;
        struct Quiet;
        impl DagNotifier for Quiet {
            fn replaced(&self, _: &Dag, _: u64) {}
            fn run_changed(&self, _: &RunState) {}
        }

        let windows = DocumentWindows::default();
        let first = windows.register(|_| Box::new(Quiet));
        let second = windows.register(|_| Box::new(Quiet));
        let independent = windows.register(|_| Box::new(Quiet));
        let first_queue = windows.get(&first).unwrap().requests.clone();
        let next_queue = windows.get(&second).unwrap().requests.clone();
        let conversation = uuid::Uuid::new_v4();
        let mut original = job("first");
        original.session_id = Some(conversation.to_string());
        let mut resume = job("resume");
        resume.session_id = Some(conversation.to_string().to_uppercase());
        let generation = first_queue.submit(original).unwrap().1.unwrap();
        // A replacement worker still owns the unclaimed job and its reservation.
        assert!(first_queue.disconnected(generation, "lost before claim".into(), true));
        assert!(next_queue.submit(resume.clone()).is_err());
        first_queue.claim(generation, "first").unwrap();
        assert!(next_queue.submit(resume.clone()).is_err());

        windows.remove(&first);
        assert!(!first_queue.is_running(generation, "first"));
        let mut other_provider = resume.clone();
        other_provider.agent = AgentKind::Pi;
        assert!(windows
            .get(&independent)
            .unwrap()
            .requests
            .submit(other_provider)
            .is_ok());
        assert!(next_queue.submit(resume.clone()).is_err());
        // Losing the retired worker's connection must not trigger its retry.
        assert!(!first_queue.disconnected(generation, String::new(), true));
        let next = next_queue.submit(resume.clone()).unwrap().1.unwrap();
        next_queue.claim(next, &resume.request_id).unwrap();
        next_queue.finish(next, &resume.request_id, Ok("done".into()));
        resume.request_id = "again".into();
        assert!(first_queue.submit(resume).is_ok());
    }

    #[test]
    fn compare_idle_fixed_and_long_poll_delivery() {
        fn measure(long: bool) -> (u32, Duration) {
            let queue = Arc::new(AgentRequests::default());
            let lease = queue.submit(job("setup")).unwrap().1.unwrap();
            queue.claim(lease, "setup").unwrap();
            queue.finish(lease, "setup", Ok("ok".into()));
            let (mut cursor, _) = queue.poll(lease, 0, Duration::ZERO).unwrap();
            let copy = queue.clone();
            let (ready, start) = mpsc::channel();
            let worker = thread::spawn(move || {
                let mut empty = 0;
                ready.send(()).unwrap();
                loop {
                    let wait = if long {
                        Duration::from_secs(3)
                    } else {
                        Duration::ZERO
                    };
                    let (next, offer) = copy.poll(lease, cursor, wait).unwrap();
                    cursor = next;
                    if offer.is_some() {
                        return (empty, Instant::now());
                    }
                    empty += 1;
                    if !long {
                        thread::sleep(Duration::from_millis(50));
                    }
                }
            });
            start.recv().unwrap();
            thread::sleep(Duration::from_millis(121));
            let submitted = Instant::now();
            queue.submit(job("deliver")).unwrap();
            let (empty, delivered) = worker.join().unwrap();
            (empty, delivered.duration_since(submitted))
        }
        let fixed = measure(false);
        let long = measure(true);
        eprintln!("121ms idle, 50ms fixed cadence: {} empty replies, {:?} delivery; long poll: {} empty replies, {:?} delivery", fixed.0, fixed.1, long.0, long.1);
        assert_eq!(long.0, 0);
    }
}
