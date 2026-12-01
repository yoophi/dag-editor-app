use super::{next_document_version, save_document, DocumentStore, LiveDag};
use crate::domain::Dag;
use std::path::Path;

pub struct SaveOrigin {
    epoch: u64,
    pub path: Option<String>,
}

// FileStore atomically replaces the selected directory entry. Resolve aliases of its
// parent; two different entries (including hard links) can become independent files.
fn same_destination(left: &Path, right: &Path) -> bool {
    fn entry(path: &Path) -> Option<std::path::PathBuf> {
        // Canonicalizing an existing ordinary file handles case-only aliases on macOS.
        // Replacing a symlink replaces the link itself, not the file it points to.
        if path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            path.canonicalize().ok()
        } else {
            Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?))
        }
    }
    left == right || entry(left).zip(entry(right)).is_some_and(|(a, b)| a == b)
}

impl LiveDag {
    pub fn save_origin(&self) -> SaveOrigin {
        self.read(|s| SaveOrigin {
            epoch: s.location_epoch,
            path: s.path.clone(),
        })
    }

    /// Save the content current when the picker returns. Change the live binding only
    /// after the file store has atomically committed that exact content.
    pub fn save_selected(
        &self,
        origin: &SaveOrigin,
        path: &Path,
        fork_id: &str,
        store: &impl DocumentStore,
    ) -> Result<(Dag, u64), String> {
        let mut state = self.state.lock().unwrap();
        if state.location_epoch != origin.epoch || state.path != origin.path {
            return Err(
                "파일을 선택하는 동안 문서가 바뀌었습니다. 현재 문서에서 다시 저장하세요.".into(),
            );
        }
        let fork = origin
            .path
            .as_deref()
            .is_some_and(|old| !same_destination(Path::new(old), path));
        let mut saved = state.dag.clone();
        if fork {
            if self.requests.status().is_some_and(|status| {
                matches!(
                    status.state,
                    super::agent_requests::RequestPhase::Queued
                        | super::agent_requests::RequestPhase::Running
                )
            }) {
                return Err(
                    "다른 이름으로 저장하기 전에 에이전트 요청을 완료하거나 취소하세요.".into(),
                );
            }
            uuid::Uuid::parse_str(fork_id).map_err(|_| "새 문서 고유번호가 필요합니다.")?;
            if saved.document_id.as_deref() == Some(fork_id) {
                return Err("원본과 다른 문서 고유번호가 필요합니다.".into());
            }
            saved.document_id = Some(fork_id.to_owned());
            if let Some(ws) = &mut saved.workspace {
                ws.session_id = None;
            }
        }
        save_document(store, &saved)?;
        if fork {
            self.requests.reset();
            state.dag = saved.clone();
            state.location_epoch += 1;
            state.version = next_document_version();
            if state.run.active {
                state.run = Default::default();
                self.notifier.run_changed(&state.run);
            }
        }
        // Fence a delayed webview sync carrying the old file path.
        state.revision += 1;
        state.path = Some(path.to_string_lossy().into_owned());
        Ok((saved, state.revision))
    }
}

#[cfg(test)]
mod tests {
    use super::same_destination;

    #[test]
    fn saving_through_a_directory_alias_picks_the_same_file() {
        let temp = tempfile::tempdir().unwrap();
        let original = temp.path().join("Plan.json");
        std::fs::write(&original, "{}").unwrap();
        assert!(same_destination(
            &original,
            &temp.path().join(".").join("Plan.json")
        ));
        let other_case = temp.path().join("plan.json");
        if other_case.exists() {
            assert!(same_destination(&original, &other_case));
        }
        assert!(!same_destination(&original, &temp.path().join("copy.json")));
        #[cfg(unix)]
        {
            let alias = temp.path().join("alias.json");
            std::os::unix::fs::symlink(&original, &alias).unwrap();
            assert!(!same_destination(&original, &alias));
        }
    }
}
