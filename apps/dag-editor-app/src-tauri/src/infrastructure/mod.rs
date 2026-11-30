mod document_data;
pub use document_data::DocumentData;

use crate::{
    application::{DagNotifier, DocumentStore},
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
pub struct TauriNotifier(pub AppHandle);

impl DagNotifier for TauriNotifier {
    fn replaced(&self, document: &Dag) {
        let _ = self.0.emit("dag", &DocumentData::from(document));
    }
}

/// Reads and writes a document as YAML, or as JSON when the file is named `.json`.
/// YAML is the default because it keeps a multi-line prompt readable as a block instead of one escaped line.
// shortcut: a branch is written as a bare `yes`/`no`, a string in YAML 1.2 but a boolean to YAML 1.1 readers such as
// PyYAML; rename the two values if these files ever need to be read by such tools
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

    fn write(&self, document: &Dag) -> Result<(), String> {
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
                serde_norway::to_writer(&mut writer, &data).map_err(|error| error.to_string())
            }
            .map_err(|error| format!("Could not write the document: {error}"))?;
            writer
                .flush()
                .map_err(|error| format!("Could not flush the document: {error}"))?;
        }
        temp.as_file()
            .sync_all()
            .map_err(|error| format!("Could not sync the save file: {error}"))?;
        temp.persist(&self.path)
            .map_err(|error| format!("Could not replace the save file: {error}"))?;
        Ok(())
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
    fn round_trip_overwrite_preserves_unicode_and_graph() {
        let directory = tempfile::tempdir().unwrap();
        let store = FileStore::new(directory.path().join("test.dag.json"));
        let mut document = parse(
            r##"{"version":1,"nodes":[{"id":"a","title":"분석","prompt":"요구사항을 정리한다","x":0,"y":0},{"id":"b","kind":"condition","title":"통과?","x":240.5,"y":-10},{"id":"c","title":"보고","x":480,"y":0}],"edges":[{"source":"a","target":"b"},{"source":"b","target":"c","branch":"yes","shape":"step"},{"source":"b","target":"a","branch":"no","back":true,"bend":{"x":12.5,"y":-80}}],"blocks":[{"id":"g","title":"검증 구간","color":"#7c9cbf","x":-24,"y":-44,"width":400,"height":160,"locked":true}]}"##,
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
            shape: crate::domain::Shape::Curve,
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
            r##"{"version":1,"nodes":[{"id":"ok","kind":"condition","title":"모두 통과?","prompt":"실패가 없는지 판단한다.\n3회 반복해도 안 되면 멈춘다.","x":0,"y":0},{"id":"fix","title":"수정: 원인만","x":-240,"y":28,"color":"#ffe08a"},{"id":"rule","kind":"context","title":"규칙","prompt":"원인만 고친다","x":-480,"y":28},{"id":"g","kind":"subdag","title":"묶음","x":240,"y":0,"dag":{"nodes":[{"id":"in","title":"안쪽","x":0,"y":0}],"edges":[]}}],"edges":[{"source":"fix","target":"ok","shape":"step"},{"source":"rule","target":"fix"},{"source":"ok","target":"fix","branch":"no","back":true,"bend":{"x":0,"y":90}},{"source":"ok","target":"g","branch":"yes"}],"blocks":[{"id":"b","title":"반복 구간","color":"#7c9cbf","x":-264,"y":-44,"width":480,"height":180,"locked":true}]}"##,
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
    fn rejects_self_loops_dangling_and_duplicate_edges() {
        for edges in [
            r#"[{"source":"a","target":"a"}]"#,
            r#"[{"source":"a","target":"missing"}]"#,
            r#"[{"source":"a","target":"b"},{"source":"a","target":"b"}]"#,
            r#"[{"source":"a","target":"b","branch":"yes"}]"#,
            r#"[{"source":"c","target":"b"}]"#,
            r#"[{"source":"a","target":"b"},{"source":"b","target":"a","back":true}]"#,
            r#"[{"source":"a","target":"c"},{"source":"c","target":"a","branch":"no"}]"#,
        ] {
            let document = parse(&format!(
                r#"{{"version":1,"nodes":[{{"id":"a","title":"A","x":0,"y":0}},{{"id":"b","title":"B","x":0,"y":0}},{{"id":"c","kind":"condition","title":"C","x":0,"y":0}}],"edges":{edges}}}"#
            ));
            assert!(document.validate().is_err(), "{edges}");
        }
    }
}
