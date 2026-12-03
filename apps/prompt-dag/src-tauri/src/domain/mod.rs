use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const VERSION: u8 = 2;
const MAX_NODES: usize = 1000;
const MAX_EDGES: usize = 5000;
const MAX_TITLE_LENGTH: usize = 160;
const MAX_PROMPT_LENGTH: usize = 20_000;
const MAX_BLOCKS: usize = 200;
const MAX_NESTING: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Claude,
    Codex,
    Pi,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Dag {
    /// The name the user sees on the window and at the top of the editor.
    pub title: Option<String>,
    pub document_id: Option<String>,
    pub workspace: Option<Workspace>,
    pub version: u8,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub blocks: Vec<Block>,
    /// The highest number ever given out in a `T-n` node id, so a deleted node's id is never handed to another.
    pub serial: Option<u32>,
}

/// A coloured rectangle drawn behind the nodes to group them visually; it takes no part in the order.
#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    pub id: String,
    pub title: String,
    /// `#rrggbb`
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Holds the nodes on it: they move with the block and cannot be picked one by one.
    pub locked: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Task,
    Condition,
    Subdag,
    /// Guidance rather than a step; its lines mark the steps it is for.
    Context,
    /// A remark for whoever looks at the canvas: no lines, and nothing of it reaches the prompt.
    Note,
    /// Display text on the canvas (a heading, a paragraph, a warning): like a note, no lines and no prompt.
    Text,
}

/// How a text node is set: a heading, plain body text, or a highlighted warning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TextStyle {
    Title,
    Body,
    Caution,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Status {
    Todo,
    /// Under way: the prompt tells the agent to pick it up where it was left.
    Doing,
    /// Finished: the prompt tells the agent to skip it.
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Branch {
    Then,
    Else,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub id: String,
    pub kind: Kind,
    pub title: String,
    pub prompt: String,
    pub x: f64,
    pub y: f64,
    /// The nested DAG of a `Kind::Subdag` node, shown as one box.
    pub dag: Option<Dag>,
    /// What a sub DAG repeats over ("each open issue"): its steps run once for every item.
    pub each: Option<String>,
    /// How a text node is set.
    pub style: Option<TextStyle>,
    /// The node's own background, `#rrggbb`.
    pub color: Option<String>,
    /// A condition turned for a vertical stack: then leaves at the bottom, else on the right.
    pub then_down: bool,
    /// How far the step is.
    pub status: Status,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Edge {
    pub source: String,
    pub target: String,
    pub branch: Option<Branch>,
    /// A condition branch that returns to an earlier step: a loop, exempt from the cycle check.
    pub back: bool,
    /// Where the user dragged the line, as an (x, y) offset from the midpoint of its ends.
    pub bend: Option<(f64, f64)>,
    pub shape: Shape,
    pub source_side: Option<Side>,
    pub target_side: Option<Side>,
    /// How often a loop-back branch may be taken before the agent must stop and report.
    pub max_loops: Option<u32>,
}

/// An explicitly pinned endpoint. Unpinned ends follow the canvas layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

/// How a line is drawn. `Step` turns at right angles.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Curve,
    Straight,
    Step,
}

/// A colour ends up in a style attribute, so nothing but a plain hex value gets through.
fn is_hex_colour(colour: &str) -> bool {
    colour
        .strip_prefix('#')
        .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

impl Dag {
    pub fn empty() -> Self {
        Self {
            document_id: None,
            workspace: None,
            version: VERSION,
            nodes: Vec::new(),
            edges: Vec::new(),
            blocks: Vec::new(),
            title: None,
            serial: None,
        }
    }

    /// Called only on a root document, including on the first edit before its webview has started.
    pub fn ensure_document_id(&mut self) {
        self.document_id
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
    }

    /// During a run, the editor may update step statuses while the rest of the document is locked.
    pub fn permits_run_sync(&self, proposed: &Dag) -> bool {
        fn copy_editable_fields(target: &mut Dag, source: &Dag) {
            // The editor can discover a higher T-n while applying an agent document.
            if source.serial.unwrap_or_default() >= target.serial.unwrap_or_default() {
                target.serial = source.serial;
            }
            for (node, other) in target.nodes.iter_mut().zip(&source.nodes) {
                node.status = other.status;
                if let (Some(child), Some(other_child)) = (&mut node.dag, &other.dag) {
                    copy_editable_fields(child, other_child);
                }
            }
        }
        let mut permitted = self.clone();
        copy_editable_fields(&mut permitted, proposed);
        &permitted == proposed
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        self.validate_at(0)
    }

    fn validate_at(&self, depth: usize) -> Result<(), &'static str> {
        if depth != 0 && (self.document_id.is_some() || self.workspace.is_some()) {
            return Err("Document ID and workspace belong to the root document.");
        }
        if self
            .document_id
            .as_deref()
            .is_some_and(|s| uuid::Uuid::try_parse(s).is_err())
        {
            return Err("The document ID must be a UUID.");
        }
        if depth > MAX_NESTING {
            return Err("Sub DAGs can be nested at most 8 deep.");
        }
        if self.version != VERSION {
            return Err("Unsupported document version.");
        }
        if self.nodes.len() > MAX_NODES || self.edges.len() > MAX_EDGES {
            return Err("A document can hold at most 1,000 nodes and 5,000 edges.");
        }

        if self.blocks.len() > MAX_BLOCKS {
            return Err("A document can hold at most 200 background blocks.");
        }
        let mut block_ids = HashSet::new();
        for block in &self.blocks {
            if block.id.trim().is_empty()
                || block.id.len() > 128
                || !block_ids.insert(block.id.as_str())
            {
                return Err("The document contains an invalid or duplicate block ID.");
            }
            if !is_hex_colour(&block.color) {
                return Err("A colour must look like #rrggbb.");
            }
            if block.title.chars().count() > MAX_TITLE_LENGTH
                || !(block.width > 0.0 && block.height > 0.0)
            {
                return Err("A block needs a positive size and a title of at most 160 characters.");
            }
        }

        if self.title.as_deref().is_some_and(|title| {
            title.trim().is_empty() || title.chars().count() > MAX_TITLE_LENGTH
        }) {
            return Err("A document title holds 1 to 160 characters.");
        }
        let mut indegree = HashMap::<&str, usize>::new();
        let mut conditions = HashSet::new();
        let mut notes = HashSet::new();
        for node in &self.nodes {
            let id = node.id.as_str();
            if node.kind == Kind::Condition {
                conditions.insert(id);
            }
            if matches!(node.kind, Kind::Note | Kind::Text) {
                notes.insert(id);
            }
            if node.style.is_some() != (node.kind == Kind::Text) {
                return Err("A text node, and only that, has a style: title, body or caution.");
            }
            if node
                .color
                .as_deref()
                .is_some_and(|colour| !is_hex_colour(colour))
            {
                return Err("A colour must look like #rrggbb.");
            }
            if node.each.as_deref().is_some_and(|each| {
                node.kind != Kind::Subdag
                    || each.trim().is_empty()
                    || each.chars().count() > MAX_TITLE_LENGTH
            }) {
                return Err("Only a sub DAG repeats, over items named in at most 160 characters.");
            }
            match (&node.dag, node.kind == Kind::Subdag) {
                (Some(dag), true) => dag.validate_at(depth + 1)?,
                (None, false) => {}
                _ => return Err("A sub DAG node, and only that, carries a nested DAG."),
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
            if notes.contains(source) || notes.contains(target) {
                return Err("A note or text stands alone: no line may start or end at it.");
            }
            if edge.branch.is_some() != conditions.contains(source) {
                return Err("Only edges leaving a condition carry a branch, and they must.");
            }
            if edge.back && edge.branch.is_none() {
                return Err("Only a condition branch can loop back.");
            }
            if edge
                .max_loops
                .is_some_and(|count| !edge.back || !(1..=100).contains(&count))
            {
                return Err("Only a loop-back branch takes a cap, between 1 and 100.");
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
