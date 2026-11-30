use std::collections::{HashMap, HashSet};

const VERSION: u8 = 1;
const MAX_NODES: usize = 1000;
const MAX_EDGES: usize = 5000;
const MAX_TITLE_LENGTH: usize = 160;
const MAX_PROMPT_LENGTH: usize = 20_000;

#[derive(Debug, PartialEq)]
pub struct Dag {
    pub version: u8,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Task,
    Condition,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Branch {
    Yes,
    No,
}

#[derive(Debug, PartialEq)]
pub struct Node {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    pub prompt: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, PartialEq)]
pub struct Edge {
    pub source: String,
    pub target: String,
    pub branch: Option<Branch>,
    /// A condition branch that returns to an earlier step: a loop, exempt from the cycle check.
    pub back: bool,
    /// Where the user dragged the line, as an (x, y) offset from the midpoint of its ends.
    pub bend: Option<(f64, f64)>,
    pub shape: Shape,
}

/// How a line is drawn. `Step` turns at right angles.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Curve,
    Straight,
    Step,
}

impl Dag {
    pub fn empty() -> Self {
        Self { version: VERSION, nodes: Vec::new(), edges: Vec::new() }
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        if self.version != VERSION {
            return Err("Unsupported document version.");
        }
        if self.nodes.len() > MAX_NODES || self.edges.len() > MAX_EDGES {
            return Err("A document can hold at most 1,000 nodes and 5,000 edges.");
        }

        let mut indegree = HashMap::<&str, usize>::new();
        let mut conditions = HashSet::new();
        for node in &self.nodes {
            let id = node.id.as_str();
            if node.kind == Kind::Condition {
                conditions.insert(id);
            }
            if id.trim().is_empty() || id.len() > 128 || indegree.insert(id, 0).is_some() {
                return Err("The document contains an invalid or duplicate node ID.");
            }
            if node.title.trim().is_empty() || node.title.chars().count() > MAX_TITLE_LENGTH {
                return Err("Every node needs a title of at most 160 characters.");
            }
            if node.prompt.chars().count() > MAX_PROMPT_LENGTH {
                return Err("A node prompt can hold at most 20,000 characters.");
            }
        }

        let mut seen = HashSet::new();
        let mut outgoing = HashMap::<&str, Vec<&str>>::new();
        for edge in &self.edges {
            let (source, target) = (edge.source.as_str(), edge.target.as_str());
            if !indegree.contains_key(source) || !seen.insert((source, target)) {
                return Err("The document contains a dangling or duplicate edge.");
            }
            if edge.branch.is_some() != conditions.contains(source) {
                return Err("Only edges leaving a condition carry a branch, and they must.");
            }
            if edge.back && edge.branch.is_none() {
                return Err("Only a condition branch can loop back.");
            }
            match indegree.get_mut(target) {
                Some(_) if edge.back => {}
                Some(count) => {
                    *count += 1;
                    outgoing.entry(source).or_default().push(target);
                }
                None => return Err("The document contains a dangling or duplicate edge."),
            }
        }

        // Kahn's algorithm: every node gets sorted only when there is no cycle.
        let mut ready: Vec<&str> = indegree
            .iter()
            .filter(|(_, count)| **count == 0)
            .map(|(id, _)| *id)
            .collect();
        let mut sorted = 0;
        while let Some(id) = ready.pop() {
            sorted += 1;
            for target in outgoing.get(id).into_iter().flatten() {
                if let Some(count) = indegree.get_mut(target) {
                    *count -= 1;
                    if *count == 0 {
                        ready.push(target);
                    }
                }
            }
        }
        if sorted != self.nodes.len() {
            return Err("The document contains a cycle.");
        }
        Ok(())
    }
}
