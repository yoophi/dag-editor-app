use crate::domain::{Branch, Dag, Edge, Kind, Node, Shape};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub struct DocumentData {
    version: u8,
    nodes: Vec<NodeData>,
    edges: Vec<EdgeData>,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Kind", rename_all = "lowercase")]
enum KindData {
    Task,
    Condition,
}

#[derive(Deserialize, Serialize)]
#[serde(remote = "Branch", rename_all = "lowercase")]
enum BranchData {
    Yes,
    No,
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
    #[serde(with = "ShapeData", default = "curve", skip_serializing_if = "is_curve")]
    shape: Shape,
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
            version: data.version,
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
                })
                .collect(),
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
                })
                .collect(),
        }
    }
}
