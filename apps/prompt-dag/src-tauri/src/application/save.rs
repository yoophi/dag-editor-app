use super::{
    agent_requests::RequestPhase, next_document_version, DocumentWindows, LiveDag, WindowDocument,
};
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

    fn check_save(
        &self,
        state: &WindowDocument,
        origin: &SaveOrigin,
        fork: bool,
    ) -> Result<(), String> {
        if state.closed || state.location_epoch != origin.epoch || state.path != origin.path {
            return Err("파일을 선택하거나 저장하는 동안 문서가 바뀌었습니다. 현재 문서에서 다시 저장하세요.".into());
        }
        if state.publishing_save {
            return Err("다른 저장이 진행 중입니다.".into());
        }
        if fork
            && self
                .requests
                .status()
                .is_some_and(|s| matches!(s.state, RequestPhase::Queued | RequestPhase::Running))
        {
            return Err(
                "다른 이름으로 저장하기 전에 에이전트 요청을 완료하거나 취소하세요.".into(),
            );
        }
        Ok(())
    }
}

impl DocumentWindows {
    /// Stage the snapshot without holding either the live state or window registry. Only
    /// the final rename reserves the window's file binding. Edits can continue in both phases.
    pub fn save_selected<F: FnOnce() -> Result<(), String>>(
        &self,
        target: (&str, &str),
        origin: &SaveOrigin,
        path: &Path,
        fork_id: &str,
        stage: impl FnOnce(&Dag) -> Result<F, String>,
    ) -> Result<SavedDocument, String> {
        let live = self.with_target(Some(target.0), Some(target.1), |_, live| Ok(live.clone()))?;
        let fork = origin
            .path
            .as_deref()
            .is_some_and(|old| !same_destination(Path::new(old), path));
        let mut disk = live.read(|state| {
            live.check_save(state, origin, fork)?;
            Ok::<_, String>(state.dag.clone())
        })?;
        if fork {
            uuid::Uuid::parse_str(fork_id).map_err(|_| "새 문서 고유번호가 필요합니다.")?;
            if disk.document_id.as_deref() == Some(fork_id) {
                return Err("원본과 다른 문서 고유번호가 필요합니다.".into());
            }
            fork_binding(&mut disk, fork_id);
        }
        disk.validate()?;
        let publish = stage(&disk)?;
        {
            let mut state = live.state.lock().unwrap();
            live.check_save(&state, origin, fork)?;
            state.publishing_save = true;
        }

        let result = publish();
        // Changing a UUID must be atomic with MCP's lookup-and-apply in with_target.
        let _registry = self.entries.lock().unwrap();
        let mut state = live.state.lock().unwrap();
        state.publishing_save = false;
        result?;
        if fork {
            live.requests.reset();
            fork_binding(&mut state.dag, fork_id);
            state.version = next_document_version();
            if state.run.active {
                state.run = Default::default();
                live.notifier.run_changed(&state.run);
            }
        }
        // Fence overlapping pickers, stale webview syncs and edits for the old path.
        state.location_epoch += 1;
        state.revision += 1;
        state.path = Some(path.to_string_lossy().into_owned());
        Ok(SavedDocument {
            disk: (disk != state.dag).then_some(disk),
            live: state.dag.clone(),
            revision: state.revision,
        })
    }
}

fn fork_binding(document: &mut Dag, id: &str) {
    document.document_id = Some(id.to_owned());
    if let Some(workspace) = &mut document.workspace {
        workspace.session_id = None;
    }
}

pub struct SavedDocument {
    pub live: Dag,
    /// Only sent separately when edits landed while the file was being written.
    pub disk: Option<Dag>,
    pub revision: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        application::{DagNotifier, DocumentStore, RunState},
        infrastructure::FileStore,
    };

    struct Quiet;
    impl DagNotifier for Quiet {
        fn replaced(&self, _: &Dag, _: u64) {}
        fn run_changed(&self, _: &RunState) {}
    }

    #[test]
    fn edits_during_staging_and_publish_survive_and_the_receipt_identifies_disk_contents() {
        let windows = DocumentWindows::default();
        let label = windows.register(|_| Box::new(Quiet));
        let live = windows.get(&label).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let source = folder.path().join("A.yaml");
        let copy = folder.path().join("B.json");
        let mut doc = Dag::empty();
        doc.ensure_document_id();
        let id = doc.document_id.clone().unwrap();
        let fork = uuid::Uuid::new_v4().to_string();
        live.sync(
            doc,
            Default::default(),
            Some(source.to_string_lossy().into()),
            0,
        )
        .unwrap();
        let store = FileStore::new(copy.clone());
        let edit = |serial| {
            assert!(windows.entries.try_lock().is_ok());
            assert!(live.state.try_lock().is_ok());
            windows
                .with_target(None, Some(&id), |_, live| {
                    live.edit_at(None, false, |current| {
                        let mut next = current.clone();
                        next.serial = Some(serial);
                        Ok(next)
                    })
                })
                .unwrap();
        };
        let receipt = windows
            .save_selected((&label, &id), &live.save_origin(), &copy, &fork, |disk| {
                let publish = store.stage(disk)?;
                edit(1);
                Ok(|| {
                    edit(2);
                    publish()
                })
            })
            .unwrap();
        let disk = store.read().unwrap();
        assert_eq!(disk.document_id.as_deref(), Some(fork.as_str()));
        assert_eq!(disk.serial, None);
        assert_eq!(receipt.disk, Some(disk));
        assert_eq!(receipt.live.serial, Some(2));
        assert_eq!(receipt.live.document_id.as_deref(), Some(fork.as_str()));
        assert_eq!(live.read(|state| state.dag.clone()), receipt.live);
        assert!(windows.with_target(None, Some(&id), |_, _| Ok(())).is_err());
    }

    #[test]
    fn failed_rename_releases_the_binding_and_a_closed_window_drops_its_staged_file() {
        let windows = DocumentWindows::default();
        let label = windows.register(|_| Box::new(Quiet));
        let live = windows.get(&label).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("save.yaml");
        let mut doc = Dag::empty();
        doc.ensure_document_id();
        let id = doc.document_id.clone().unwrap();
        live.sync(doc, Default::default(), None, 0).unwrap();
        let origin = live.save_origin();
        let target = (label.as_str(), id.as_str());
        let failed = windows.save_selected(target, &origin, &path, "", |_| {
            Ok(|| Err("rename failed".into()))
        });
        assert!(failed.is_err());
        assert!(!live.read(|s| s.publishing_save));
        assert_eq!(live.read(|s| s.path.clone()), None);
        let store = FileStore::new(path.clone());
        let closed = windows.save_selected(target, &origin, &path, "", |disk| {
            let publish = store.stage(disk)?;
            windows.remove(&label);
            Ok(publish)
        });
        assert!(closed.is_err());
        assert_eq!(folder.path().read_dir().unwrap().count(), 0);
    }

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
