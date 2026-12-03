use crate::domain::{
    Block, Branch, Dag, Edge, Kind, Node, Shape, Side, Status, TextStyle, Workspace,
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct DocumentData {
    // left out by agents and by nested sub DAGs; the domain still rejects any other number
    #[serde(default = "current")]
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(
        rename = "documentId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    document_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workspace: Option<Workspace>,
    nodes: Vec<NodeData>,
    edges: Vec<EdgeData>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    blocks: Vec<BlockData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    serial: Option<u32>,
}

#[derive(Deserialize, Serialize)]
struct BlockData {
    id: String,
    #[serde(default)]
    title: String,
    color: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    locked: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Kind", rename_all = "lowercase")]
enum KindData {
    Task,
    Condition,
    Subdag,
    Context,
    Note,
    Text,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "TextStyle", rename_all = "lowercase")]
enum TextStyleData {
    Title,
    Body,
    Caution,
}

// serde's `remote` cannot reach inside Option, so the optional style goes through this wrapper.
#[derive(Deserialize, Serialize)]
struct TextStyleValue(#[serde(with = "TextStyleData")] TextStyle);

fn current() -> u8 {
    2
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Branch", rename_all = "lowercase")]
enum BranchData {
    // version 1 wrote these as yes and no, which YAML 1.1 tools read as booleans
    #[serde(alias = "yes")]
    Then,
    #[serde(alias = "no")]
    Else,
}

// serde's `remote` cannot reach inside Option, so the optional branch goes through this wrapper.
#[derive(Deserialize, Serialize)]
struct BranchValue(#[serde(with = "BranchData")] Branch);

fn task() -> Kind {
    Kind::Task
}

#[derive(Deserialize, Serialize)]
struct NodeData {
    id: String,
    #[serde(with = "KindData", default = "task")]
    kind: Kind,
    title: String,
    #[serde(default)]
    prompt: String,
    x: f64,
    y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dag: Option<DocumentData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    each: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    style: Option<TextStyleValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(
        rename = "thenDown",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    then_down: bool,
    #[serde(with = "StatusData", default = "todo", skip_serializing_if = "is_todo")]
    status: Status,
    // how a finished step was written before there was a status; read, never written
    #[serde(default, skip_serializing)]
    done: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Status", rename_all = "lowercase")]
enum StatusData {
    Todo,
    Doing,
    Done,
}

fn todo() -> Status {
    Status::Todo
}

fn is_todo(status: &Status) -> bool {
    *status == Status::Todo
}

#[derive(Deserialize, Serialize)]
struct EdgeData {
    source: String,
    target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    branch: Option<BranchValue>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    back: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bend: Option<PointData>,
    #[serde(
        with = "ShapeData",
        default = "curve",
        skip_serializing_if = "is_curve"
    )]
    shape: Shape,
    #[serde(
        rename = "sourceSide",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    source_side: Option<Side>,
    #[serde(
        rename = "targetSide",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    target_side: Option<Side>,
    #[serde(rename = "maxLoops", default, skip_serializing_if = "Option::is_none")]
    max_loops: Option<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Shape", rename_all = "lowercase")]
enum ShapeData {
    Curve,
    Straight,
    Step,
}

fn curve() -> Shape {
    Shape::Curve
}

fn is_curve(shape: &Shape) -> bool {
    *shape == Shape::Curve
}

#[derive(Deserialize, Serialize)]
struct PointData {
    x: f64,
    y: f64,
}

impl From<DocumentData> for Dag {
    fn from(data: DocumentData) -> Self {
        Self {
            // a version 1 document differs only in its branch names, which the aliases above already read
            version: if data.version == 1 {
                current()
            } else {
                data.version
            },
            nodes: data
                .nodes
                .into_iter()
                .map(|node| Node {
                    id: node.id,
                    kind: node.kind,
                    title: node.title,
                    prompt: node.prompt,
                    x: node.x,
                    y: node.y,
                    dag: node.dag.map(Dag::from),
                    each: node.each,
                    style: node.style.map(|style| style.0),
                    color: node.color,
                    then_down: node.then_down,
                    status: if node.done { Status::Done } else { node.status },
                })
                .collect(),
            edges: data
                .edges
                .into_iter()
                .map(|edge| Edge {
                    source: edge.source,
                    target: edge.target,
                    branch: edge.branch.map(|branch| branch.0),
                    back: edge.back,
                    bend: edge.bend.map(|point| (point.x, point.y)),
                    shape: edge.shape,
                    source_side: edge.source_side,
                    target_side: edge.target_side,
                    max_loops: edge.max_loops,
                })
                .collect(),
            blocks: data
                .blocks
                .into_iter()
                .map(|block| Block {
                    id: block.id,
                    title: block.title,
                    color: block.color,
                    x: block.x,
                    y: block.y,
                    width: block.width,
                    height: block.height,
                    locked: block.locked,
                })
                .collect(),
            title: data.title,
            document_id: data.document_id,
            workspace: data.workspace,
            serial: data.serial,
        }
    }
}

impl From<&Dag> for DocumentData {
    fn from(document: &Dag) -> Self {
        Self {
            version: document.version,
            nodes: document
                .nodes
                .iter()
                .map(|node| NodeData {
                    id: node.id.clone(),
                    kind: node.kind,
                    title: node.title.clone(),
                    prompt: node.prompt.clone(),
                    x: node.x,
                    y: node.y,
                    dag: node.dag.as_ref().map(DocumentData::from),
                    each: node.each.clone(),
                    style: node.style.map(TextStyleValue),
                    color: node.color.clone(),
                    then_down: node.then_down,
                    status: node.status,
                    done: false,
                })
                .collect(),
            edges: document
                .edges
                .iter()
                .map(|edge| EdgeData {
                    source: edge.source.clone(),
                    target: edge.target.clone(),
                    branch: edge.branch.map(BranchValue),
                    back: edge.back,
                    bend: edge.bend.map(|(x, y)| PointData { x, y }),
                    shape: edge.shape,
                    source_side: edge.source_side,
                    target_side: edge.target_side,
                    max_loops: edge.max_loops,
                })
                .collect(),
            blocks: document
                .blocks
                .iter()
                .map(|block| BlockData {
                    id: block.id.clone(),
                    title: block.title.clone(),
                    color: block.color.clone(),
                    x: block.x,
                    y: block.y,
                    width: block.width,
                    height: block.height,
                    locked: block.locked,
                })
                .collect(),
            title: document.title.clone(),
            document_id: document.document_id.clone(),
            workspace: document.workspace.clone(),
            serial: document.serial,
        }
    }
}
