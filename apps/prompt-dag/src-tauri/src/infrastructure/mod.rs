pub mod agent_cli;
pub mod agent_worker;
mod document_data;
pub mod templates;
pub use document_data::DocumentData;

use crate::{
    application::{DagNotifier, DocumentStore, PublishFile, RunState},
    domain::Dag,
};
use std::{
    fs::File,
    io::{BufWriter, Read, Write},
    path::PathBuf,
};
use tauri::{AppHandle, Emitter};

const MAX_DOCUMENT_BYTES: u64 = 4 * 1024 * 1024;

// outbound: push an agent's replacement to the webview
pub struct TauriNotifier {
    pub app: AppHandle,
    pub window: String,
}

#[derive(serde::Serialize)]
pub struct AgentDocument {
    pub document: DocumentData,
    pub revision: u64,
}

impl DagNotifier for TauriNotifier {
    fn run_changed(&self, run: &RunState) {
        let _ = self.app.emit_to(
            tauri::EventTarget::webview_window(self.window.clone()),
            "run-state",
            run,
        );
    }

    fn replaced(&self, document: &Dag, revision: u64) {
        let _ = self.app.emit_to(
            tauri::EventTarget::webview_window(self.window.clone()),
            "dag",
            &AgentDocument {
                document: DocumentData::from(document),
                revision,
            },
        );
    }
}

/// Reads and writes a document as YAML, or as JSON when the file is named `.json`.
/// YAML is the default because it keeps a multi-line prompt readable as a block instead of one escaped line.
pub struct FileStore {
    path: PathBuf,
}

impl FileStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn is_json(&self) -> bool {
        self.path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
    }
}

/// Writes the coordinate key as `"y"`. The YAML 1.1 specification lists a bare `y` among the booleans; PyYAML does
/// not follow it there and reads the key as text either way, but a reader that does would turn every position into
/// `{x: 0, true: 28}`, and the quotes cost nothing. Only a line that is exactly the key and a number is touched,
/// and never inside a block scalar, so a prompt that happens to contain "y: 5" stays as written.
fn quote_y_keys(yaml: &str) -> String {
    let mut block: Option<usize> = None;
    let mut out = String::with_capacity(yaml.len() + 64);
    for line in yaml.lines() {
        let indent = line.len() - line.trim_start().len();
        if block.is_some_and(|key| line.trim().is_empty() || indent > key) {
            out.push_str(line);
        } else {
            block = None;
            let (key, value) = line.trim_start().split_once(": ").unwrap_or(("", ""));
            if key == "y" && value.parse::<f64>().is_ok() {
                out.push_str(&format!("{}\"y\": {value}", &line[..indent]));
            } else {
                // `key: |-` (or `>`) opens a block that runs while lines stay indented deeper than the key
                if value.starts_with('|') || value.starts_with('>') {
                    block = Some(indent);
                }
                out.push_str(line);
            }
        }
        out.push('\n');
    }
    out
}

impl DocumentStore for FileStore {
    fn read(&self) -> Result<Dag, String> {
        let file =
            File::open(&self.path).map_err(|error| format!("Could not open the file: {error}"))?;
        let mut contents = Vec::new();
        file.take(MAX_DOCUMENT_BYTES + 1)
            .read_to_end(&mut contents)
            .map_err(|error| format!("Could not read the file: {error}"))?;
        if contents.len() as u64 > MAX_DOCUMENT_BYTES {
            return Err("The document exceeds the 4 MiB file limit.".into());
        }
        let data: Result<DocumentData, String> = if self.is_json() {
            serde_json::from_slice(&contents).map_err(|error| error.to_string())
        } else {
            serde_norway::from_slice(&contents).map_err(|error| error.to_string())
        };
        data.map(Into::into)
            .map_err(|error| format!("The file is not a valid DAG document: {error}"))
    }

    /// Dropping the returned operation discards the private file without changing the destination.
    fn stage(&self, document: &Dag) -> Result<PublishFile, String> {
        let directory = self
            .path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or("The save path has no parent directory.")?;
        let mut temp = tempfile::NamedTempFile::new_in(directory)
            .map_err(|error| format!("Could not create the save file: {error}"))?;
        {
            let mut writer = BufWriter::new(temp.as_file_mut());
            let data = DocumentData::from(document);
            if self.is_json() {
                serde_json::to_writer_pretty(&mut writer, &data)
                    .map_err(|error| error.to_string())
                    .and_then(|()| writer.write_all(b"\n").map_err(|error| error.to_string()))
            } else {
                serde_norway::to_string(&data)
                    .map_err(|error| error.to_string())
                    .and_then(|yaml| {
                        writer
                            .write_all(quote_y_keys(&yaml).as_bytes())
                            .map_err(|error| error.to_string())
                    })
            }
            .map_err(|error| format!("Could not write the document: {error}"))?;
            writer
                .flush()
                .map_err(|error| format!("Could not flush the document: {error}"))?;
        }
        temp.as_file()
            .sync_all()
            .map_err(|error| format!("Could not sync the save file: {error}"))?;
        let destination = self.path.clone();
        Ok(Box::new(move || {
            temp.persist(destination)
                .map_err(|error| format!("Could not replace the save file: {error}"))?;
            Ok(())
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::{open_document, save_document};

    fn parse(json: &str) -> Dag {
        Dag::from(serde_json::from_str::<DocumentData>(json).unwrap())
    }

    #[test]
    fn root_binding_survives_json_and_yaml_without_entering_sub_dags() {
        let directory = tempfile::tempdir().unwrap();
        for extension in ["json", "yaml"] {
            let path = directory.path().join(format!("test.dag.{extension}"));
            let store = FileStore::new(path.clone());
            let mut document = parse(
                r#"{"version":1,"nodes":[{"id":"g","kind":"subdag","x":0,"y":0,"title":"nested","dag":{"nodes":[],"edges":[]}}],"edges":[]}"#,
            );
            document.ensure_document_id();
            let binding = document.document_id.clone();
            document.ensure_document_id();
            assert_eq!(document.document_id, binding);
            document.workspace = Some(crate::domain::Workspace {
                directory: Some("/my project".into()),
                agent: Some(crate::domain::AgentKind::Pi),
                session_id: Some("from-agent".into()),
            });
            save_document(&store, &document).unwrap();
            let text = std::fs::read_to_string(path).unwrap();
            assert_eq!(text.matches("documentId").count(), 1);
            assert!(text.contains("sessionId"));
            assert_eq!(open_document(&store).unwrap(), document);
            document.nodes[0].dag.as_mut().unwrap().document_id = binding;
            assert!(document.validate().is_err());
        }
    }

    #[test]
    fn round_trip_overwrite_preserves_unicode_and_graph() {
        let directory = tempfile::tempdir().unwrap();
        let store = FileStore::new(directory.path().join("test.dag.json"));
        let mut document = parse(
            r##"{"version":1,"nodes":[{"id":"a","title":"분석","prompt":"요구사항을 정리한다","x":0,"y":0},{"id":"b","kind":"condition","title":"통과?","x":240.5,"y":-10},{"id":"c","title":"보고","x":480,"y":0}],"edges":[{"source":"a","target":"b"},{"source":"b","target":"c","branch":"yes","shape":"step","sourceSide":"bottom","targetSide":"left"},{"source":"b","target":"a","branch":"no","back":true,"maxLoops":3,"bend":{"x":12.5,"y":-80}}],"blocks":[{"id":"g","title":"검증 구간","color":"#7c9cbf","x":-24,"y":-44,"width":400,"height":160,"locked":true}]}"##,
        );

        save_document(&store, &document).unwrap();
        assert_eq!(open_document(&store).unwrap(), document);
        document.nodes[1].title = "Updated".to_owned();
        document.edges[0].shape = crate::domain::Shape::Straight;
        save_document(&store, &document).unwrap();
        assert_eq!(open_document(&store).unwrap(), document);
        assert_eq!(directory.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn cyclic_graph_cannot_replace_a_saved_document() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("test.dag.json");
        let store = FileStore::new(path.clone());
        let mut document = parse(
            r#"{"version":1,"nodes":[{"id":"a","title":"A","x":0,"y":0},{"id":"b","title":"B","x":0,"y":0},{"id":"c","title":"C","x":0,"y":0}],"edges":[{"source":"a","target":"b"},{"source":"b","target":"c"}]}"#,
        );
        save_document(&store, &document).unwrap();
        document.edges.push(crate::domain::Edge {
            source: "c".into(),
            target: "a".into(),
            branch: None,
            back: false,
            bend: None,
            source_side: None,
            target_side: None,
            shape: crate::domain::Shape::Curve,
            max_loops: None,
        });

        assert!(save_document(&store, &document).is_err());
        assert_eq!(open_document(&store).unwrap().edges.len(), 2);
        std::fs::write(
            &path,
            serde_json::to_vec(&DocumentData::from(&document)).unwrap(),
        )
        .unwrap();
        assert!(open_document(&store).is_err());
    }

    #[test]
    fn rejects_blocks_with_unsafe_colours_or_no_size() {
        for block in [
            r##"{"id":"g","color":"red","x":0,"y":0,"width":10,"height":10}"##,
            r##"{"id":"g","color":"#12345;x","x":0,"y":0,"width":10,"height":10}"##,
            r##"{"id":"g","color":"#123456","x":0,"y":0,"width":0,"height":10}"##,
        ] {
            let node = parse(
                r#"{"nodes":[{"id":"a","title":"A","x":0,"y":0,"color":"url(x)"}],"edges":[]}"#,
            );
            assert!(node.validate().is_err());
            let document = parse(&format!(
                r##"{{"version":1,"nodes":[],"edges":[],"blocks":[{block}]}}"##
            ));
            assert!(document.validate().is_err(), "{block}");
        }
    }

    #[test]
    fn sub_dags_are_validated_all_the_way_down() {
        let nested = |inner: &str| {
            parse(&format!(
                r#"{{"nodes":[{{"id":"g","kind":"subdag","title":"묶음","x":0,"y":0,"dag":{{"nodes":[{{"id":"a","title":"A","x":0,"y":0}},{{"id":"b","title":"B","x":0,"y":0}}],"edges":{inner}}}}}],"edges":[]}}"#
            ))
        };
        let document = nested(r#"[{"source":"a","target":"b"}]"#);
        assert!(document.validate().is_ok());
        assert_eq!(Dag::from(DocumentData::from(&document)), document);
        assert!(
            nested(r#"[{"source":"a","target":"b"},{"source":"b","target":"a"}]"#)
                .validate()
                .is_err()
        );
        // a nested DAG on a plain task, or a sub DAG without one, is malformed
        assert!(parse(
            r#"{"nodes":[{"id":"g","kind":"subdag","title":"묶음","x":0,"y":0}],"edges":[]}"#
        )
        .validate()
        .is_err());
        assert!(parse(r#"{"nodes":[{"id":"t","title":"T","x":0,"y":0,"dag":{"nodes":[],"edges":[]}}],"edges":[]}"#).validate().is_err());
    }

    #[test]
    fn yaml_keeps_prompts_readable_and_round_trips() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("test.dag.yaml");
        let store = FileStore::new(path.clone());
        let document = parse(
            r##"{"version":1,"nodes":[{"id":"ok","kind":"condition","thenDown":true,"title":"모두 통과?","prompt":"실패가 없는지 판단한다.\n3회 반복해도 안 되면 멈춘다.","x":0,"y":0},{"id":"fix","title":"수정: 원인만","x":-240,"y":28,"color":"#ffe08a","status":"doing"},{"id":"rule","kind":"context","title":"규칙","prompt":"원인만 고친다","x":-480,"y":28},{"id":"g","kind":"subdag","title":"묶음","x":240,"y":0,"dag":{"nodes":[{"id":"in","title":"안쪽","x":0,"y":0}],"edges":[]}}],"edges":[{"source":"fix","target":"ok","shape":"step","sourceSide":"top","targetSide":"right"},{"source":"rule","target":"fix"},{"source":"ok","target":"fix","branch":"no","back":true,"bend":{"x":0,"y":90}},{"source":"ok","target":"g","branch":"yes"}],"blocks":[{"id":"b","title":"반복 구간","color":"#7c9cbf","x":-264,"y":-44,"width":480,"height":180,"locked":true}]}"##,
        );
        save_document(&store, &document).unwrap();
        assert_eq!(open_document(&store).unwrap(), document);

        let text = std::fs::read_to_string(&path).unwrap();
        // the prompt is a block, each line as written, not one escaped string
        assert!(
            text.contains(
                "prompt: |-\n    실패가 없는지 판단한다.\n    3회 반복해도 안 되면 멈춘다.\n"
            ),
            "{text}"
        );
        // a value another reader could take for a comment is quoted
        assert!(text.contains("color: '#7c9cbf'"), "{text}");
        // a hand-written file may leave out what has a default
        let store = FileStore::new(directory.path().join("hand.yml"));
        std::fs::write(
            &store.path,
            "nodes:\n  - {id: a, title: 직접 쓴 작업, x: 0, y: 0}\nedges: []\n",
        )
        .unwrap();
        assert_eq!(
            open_document(&store).unwrap().nodes[0].title,
            "직접 쓴 작업"
        );
    }

    #[test]
    fn version_1_documents_open_and_are_saved_as_version_2() {
        let directory = tempfile::tempdir().unwrap();
        for (name, old) in [
            ("old.dag.json", r#"{"version":1,"nodes":[{"id":"ok","kind":"condition","title":"통과?","x":0,"y":0},{"id":"a","title":"A","x":0,"y":0},{"id":"b","title":"B","x":0,"y":0}],"edges":[{"source":"ok","target":"b","branch":"yes"},{"source":"a","target":"ok"},{"source":"ok","target":"a","branch":"no","back":true}]}"#),
            ("old.dag.yaml", "version: 1\nnodes:\n  - {id: ok, kind: condition, title: 통과?, x: 0, y: 0}\n  - {id: a, title: A, x: 0, y: 0}\nedges:\n  - {source: ok, target: a, branch: yes}\n"),
        ] {
            let store = FileStore::new(directory.path().join(name));
            std::fs::write(&store.path, old).unwrap();
            let document = open_document(&store).unwrap();
            assert_eq!((document.version, document.edges[0].branch), (2, Some(crate::domain::Branch::Then)));
            save_document(&store, &document).unwrap();
            let text = std::fs::read_to_string(&store.path).unwrap();
            assert!(!text.contains("yes") && text.contains("then"), "{text}");
            assert_eq!(open_document(&store).unwrap(), document);
        }
        // a version from the future is still refused
        assert!(parse(r#"{"version":3,"nodes":[],"edges":[]}"#)
            .validate()
            .is_err());
    }

    #[test]
    fn yaml_quotes_the_y_key_but_leaves_prompts_alone() {
        let directory = tempfile::tempdir().unwrap();
        let store = FileStore::new(directory.path().join("keys.dag.yaml"));
        let document = parse(
            r#"{"nodes":[{"id":"a","title":"A","prompt":"좌표를 적는다:\ny: 5\n  y: 6","x":1.5,"y":-28},{"id":"b","title":"y: 7","x":0,"y":0}],"edges":[{"source":"a","target":"b","bend":{"x":3,"y":4}}]}"#,
        );
        save_document(&store, &document).unwrap();
        let text = std::fs::read_to_string(&store.path).unwrap();
        // every coordinate, of a node and of a line's bend, is written with a quoted key
        assert_eq!(text.matches("\"y\": ").count(), 3, "{text}");
        assert!(
            !text
                .lines()
                .any(|line| line.trim_start().starts_with("y: ") && !line.starts_with("    ")),
            "{text}"
        );
        // the prompt's own lines and a title that looks like the key are untouched
        assert!(
            text.contains("    y: 5\n      y: 6\n") && text.contains("title: 'y: 7'"),
            "{text}"
        );
        assert_eq!(open_document(&store).unwrap(), document);
    }

    #[test]
    fn a_step_written_as_done_reads_as_the_done_status() {
        let document = parse(
            r#"{"nodes":[{"id":"a","title":"A","x":0,"y":0,"done":true},{"id":"b","title":"B","x":0,"y":0,"status":"doing"},{"id":"c","title":"C","x":0,"y":0}],"edges":[]}"#,
        );
        use crate::domain::Status::{Doing, Done, Todo};
        assert_eq!(
            document
                .nodes
                .iter()
                .map(|node| node.status)
                .collect::<Vec<_>>(),
            [Done, Doing, Todo]
        );
        let json = serde_json::to_value(DocumentData::from(&document)).unwrap();
        // written back as a status, with nothing at all for a step still to do
        assert_eq!(
            (
                &json["nodes"][0]["status"],
                json["nodes"][0].get("done"),
                json["nodes"][2].get("status")
            ),
            (&serde_json::json!("done"), None, None)
        );
    }

    #[test]
    fn rejects_self_loops_dangling_and_duplicate_edges() {
        for edges in [
            r#"[{"source":"a","target":"a"}]"#,
            r#"[{"source":"a","target":"missing"}]"#,
            r#"[{"source":"a","target":"b"},{"source":"a","target":"b"}]"#,
            r#"[{"source":"a","target":"b","branch":"yes"}]"#,
            r#"[{"source":"c","target":"b"}]"#,
            r#"[{"source":"a","target":"b","maxLoops":3}]"#,
            r#"[{"source":"c","target":"a","branch":"no","back":true,"maxLoops":0}]"#,
            r#"[{"source":"a","target":"b"},{"source":"b","target":"a","back":true}]"#,
            r#"[{"source":"a","target":"c"},{"source":"c","target":"a","branch":"no"}]"#,
        ] {
            let document = parse(&format!(
                r#"{{"version":1,"nodes":[{{"id":"a","title":"A","x":0,"y":0}},{{"id":"b","title":"B","x":0,"y":0}},{{"id":"c","kind":"condition","title":"C","x":0,"y":0}}],"edges":{edges}}}"#
            ));
            assert!(document.validate().is_err(), "{edges}");
        }
    }

    #[test]
    fn only_a_sub_dag_repeats_over_items() {
        let looped = parse(
            r#"{"version":2,"nodes":[{"id":"g","kind":"subdag","each":"열린 이슈","title":"이슈마다","x":0,"y":0,"dag":{"nodes":[{"id":"a","title":"A","x":0,"y":0}],"edges":[]}}],"edges":[]}"#,
        );
        assert!(looped.validate().is_ok());
        assert!(serde_json::to_string(&DocumentData::from(&looped))
            .unwrap()
            .contains(r#""each":"열린 이슈""#));
        for node in [
            r#"{"id":"t","title":"T","each":"이슈","x":0,"y":0}"#,
            r#"{"id":"g","kind":"subdag","each":" ","title":"G","x":0,"y":0,"dag":{"nodes":[],"edges":[]}}"#,
        ] {
            assert!(
                parse(&format!(r#"{{"version":2,"nodes":[{node}],"edges":[]}}"#))
                    .validate()
                    .is_err(),
                "{node}"
            );
        }
    }

    #[test]
    fn a_text_node_needs_a_style_and_takes_no_lines() {
        let text = r#"{"id":"h","kind":"text","style":"caution","title":"주의","prompt":"되돌릴 수 없다","x":0,"y":0}"#;
        let titled = parse(&format!(
            r#"{{"version":2,"title":"배포 계획","nodes":[{text},{{"id":"a","title":"A","x":0,"y":0}}],"edges":[]}}"#
        ));
        assert!(titled.validate().is_ok());
        let saved = serde_json::to_string(&DocumentData::from(&titled)).unwrap();
        assert!(
            saved.contains(r#""title":"배포 계획""#) && saved.contains(r#""style":"caution""#),
            "{saved}"
        );
        for nodes in [
            r#"{"id":"h","kind":"text","title":"T","x":0,"y":0}"#,
            r#"{"id":"h","style":"title","title":"T","x":0,"y":0}"#,
        ] {
            assert!(
                parse(&format!(r#"{{"version":2,"nodes":[{nodes}],"edges":[]}}"#))
                    .validate()
                    .is_err(),
                "{nodes}"
            );
        }
        let joined = parse(&format!(
            r#"{{"version":2,"nodes":[{text},{{"id":"a","title":"A","x":0,"y":0}}],"edges":[{{"source":"h","target":"a"}}]}}"#
        ));
        assert!(joined.validate().is_err());
        assert!(parse(r#"{"version":2,"title":" ","nodes":[],"edges":[]}"#)
            .validate()
            .is_err());
    }

    #[test]
    fn a_note_round_trips_but_takes_no_lines() {
        let note = r#"{"id":"n","kind":"note","title":"메모","prompt":"사람용","x":0,"y":0}"#;
        let alone = parse(&format!(
            r#"{{"version":2,"nodes":[{note},{{"id":"a","title":"A","x":0,"y":0}}],"edges":[]}}"#
        ));
        assert!(alone.validate().is_ok());
        assert!(serde_json::to_string(&DocumentData::from(&alone))
            .unwrap()
            .contains(r#""kind":"note""#));
        for edges in [
            r#"[{"source":"n","target":"a"}]"#,
            r#"[{"source":"a","target":"n"}]"#,
        ] {
            let joined = parse(&format!(
                r#"{{"version":2,"nodes":[{note},{{"id":"a","title":"A","x":0,"y":0}}],"edges":{edges}}}"#
            ));
            assert!(joined.validate().is_err(), "{edges}");
        }
    }
}
