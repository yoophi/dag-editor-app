use crate::domain::{Branch, Dag, Kind};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Default, Serialize)]
pub struct RunState {
    pub active: bool,
    pub failures: BTreeMap<String, String>,
    pub branches: BTreeMap<String, TakenBranch>,
}

#[derive(Clone, Serialize)]
pub struct TakenBranch {
    branch: Branch,
    #[serde(skip_serializing_if = "Option::is_none")]
    iteration: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunReport {
    node: String,
    reason: Option<String>,
    branch: Option<Branch>,
    iteration: Option<u32>,
}

impl RunState {
    pub fn report(&mut self, dag: &Dag, report: RunReport) -> Result<(), String> {
        if !self.active {
            return Err("Start run mode before reporting a result.".into());
        }
        let node = dag
            .nodes
            .iter()
            .find(|n| n.id == report.node)
            .ok_or_else(|| format!("Unknown step: {}", report.node))?;
        if matches!(node.kind, Kind::Context | Kind::Note | Kind::Text) {
            return Err("A context, note or text is not an executable step.".into());
        }
        if let Some(reason) = &report.reason {
            if reason.trim().is_empty() {
                return Err(
                    "Provide a failure reason, or omit the reason to clear the report.".into(),
                );
            }
        }
        if report.iteration.is_some() && report.branch.is_none() {
            return Err("An iteration needs a loop-back branch.".into());
        }
        if let Some(branch) = report.branch {
            let mut edges = dag
                .edges
                .iter()
                .filter(|edge| edge.source == node.id && edge.branch == Some(branch))
                .peekable();
            if node.kind != Kind::Condition || edges.peek().is_none() {
                return Err("Choose an existing outgoing branch of a condition.".into());
            }
            if let Some(iteration) = report.iteration {
                if iteration == 0
                    || !edges
                        .any(|edge| edge.back && edge.max_loops.is_none_or(|cap| iteration <= cap))
                {
                    return Err(
                        "The iteration must be positive and within the chosen loop's maximum."
                            .into(),
                    );
                }
            }
            self.branches.insert(
                node.id.clone(),
                TakenBranch {
                    branch,
                    iteration: report.iteration,
                },
            );
        }
        if let Some(reason) = report.reason {
            self.failures.insert(node.id.clone(), reason);
        } else if report.branch.is_none() {
            self.failures.remove(&node.id);
            self.branches.remove(&node.id);
        }
        Ok(())
    }
}
