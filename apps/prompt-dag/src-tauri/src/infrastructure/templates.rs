//! Templates a new document can start from: YAML files shipped inside the app, then the user's own folder.

use super::DocumentData;
use crate::domain::Dag;
use std::path::Path;

const MAX_TEMPLATE_BYTES: u64 = 4 * 1024 * 1024;

const BUILT_IN: [&str; 10] = [
    include_str!("../../templates/01-feature.dag.yaml"),
    include_str!("../../templates/02-bugfix.dag.yaml"),
    include_str!("../../templates/03-implement-verify-loop.dag.yaml"),
    include_str!("../../templates/04-parallel-research.dag.yaml"),
    include_str!("../../templates/05-code-review.dag.yaml"),
    include_str!("../../templates/06-refactoring.dag.yaml"),
    include_str!("../../templates/07-ralph-loop.dag.yaml"),
    include_str!("../../templates/08-task-to-commit.dag.yaml"),
    include_str!("../../templates/09-pull-request-merge.dag.yaml"),
    include_str!("../../templates/10-spec-kit.dag.yaml"),
];

pub struct Template {
    pub name: String,
    pub document: Dag,
}

/// A template is a document whose first line may name it: `# 기능 구현`. Without one it goes by `fallback`.
fn parse(text: &str, fallback: &str) -> Result<Template, String> {
    let name = text
        .lines()
        .next()
        .and_then(|line| line.strip_prefix('#'))
        .map_or(fallback, str::trim);
    let data: DocumentData = serde_norway::from_str(text).map_err(|error| error.to_string())?;
    let document = Dag::from(data);
    document.validate()?;
    Ok(Template {
        name: name.to_owned(),
        document,
    })
}

pub fn built_in() -> Vec<Template> {
    // every file is checked by the test below, so a bad one cannot ship
    BUILT_IN
        .iter()
        .filter_map(|text| parse(text, "이름 없는 템플릿").ok())
        .collect()
}

/// The user's own templates: every `.yaml` or `.yml` file in `folder`, by file name.
/// A missing folder is no templates; a file that does not hold a valid DAG is left out.
pub fn from_folder(folder: &Path) -> Vec<Template> {
    let mut paths: Vec<_> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "yaml" || extension == "yml")
        })
        .collect();
    paths.sort();
    paths
        .iter()
        .filter(|path| std::fs::metadata(path).is_ok_and(|file| file.len() <= MAX_TEMPLATE_BYTES))
        .filter_map(|path| {
            let stem = path.file_stem()?.to_str()?.trim_end_matches(".dag");
            parse(&std::fs::read_to_string(path).ok()?, stem).ok()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_built_in_template_is_a_valid_dag_and_round_trips() {
        let names: Vec<String> = BUILT_IN
            .iter()
            .map(|text| {
                let template = parse(text, "").unwrap_or_else(|error| panic!("{error}\n{text}"));
                assert!(!template.name.is_empty() && !template.document.nodes.is_empty());
                let yaml =
                    serde_norway::to_string(&DocumentData::from(&template.document)).unwrap();
                assert_eq!(parse(&yaml, "").unwrap().document, template.document);
                template.name
            })
            .collect();
        let mut unique = names.clone();
        unique.dedup();
        assert_eq!(
            (names.len(), unique.len()),
            (BUILT_IN.len(), BUILT_IN.len())
        );
        assert_eq!(names[0], "기능 구현 (병렬 합류)");
    }

    #[test]
    fn the_plan_kept_in_the_repository_opens() {
        // written by tools rather than the app's own save, so it is checked here against the app's parser and rules
        let plan = parse(
            include_str!("../../../../../plans/improvement-plan.dag.yaml"),
            "",
        )
        .unwrap();
        assert_eq!(plan.name, "PromptDAG 개선 계획");
        assert!(
            plan.document
                .nodes
                .iter()
                .any(|node| node.status == crate::domain::Status::Done)
                && !plan.document.blocks.is_empty()
        );
    }

    #[test]
    fn the_users_folder_adds_templates_and_skips_what_is_not_a_dag() {
        let folder = tempfile::tempdir().unwrap();
        let write =
            |name: &str, text: &str| std::fs::write(folder.path().join(name), text).unwrap();
        write(
            "mine.dag.yaml",
            "nodes:\n  - {id: a, title: 내 작업, x: 0, y: 0}\nedges: []\n",
        );
        write("named.yml", "# 이름 붙인 템플릿\nnodes: []\nedges: []\n");
        write(
            "broken.yaml",
            "nodes: [{id: a, title: A, x: 0, y: 0}]\nedges: [{source: a, target: a}]\n",
        );
        write("notes.txt", "not a template");
        let names: Vec<String> = from_folder(folder.path())
            .into_iter()
            .map(|template| template.name)
            .collect();
        assert_eq!(names, ["mine", "이름 붙인 템플릿"]);
        assert!(from_folder(&folder.path().join("missing")).is_empty());
    }
}
