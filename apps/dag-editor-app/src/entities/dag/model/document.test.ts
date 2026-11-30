import { expect, test } from "vitest";
import { composePrompt, createsCycle, fromDag, templates, toDag, type Dag } from "./document";

const edges = [{ source: "a", target: "b" }, { source: "b", target: "c" }];

test("createsCycle rejects back edges and self loops only", () => {
  expect(createsCycle(edges, "c", "a")).toBe(true);
  expect(createsCycle(edges, "a", "a")).toBe(true);
  expect(createsCycle(edges, "a", "c")).toBe(false);
  expect(createsCycle(edges, "d", "a")).toBe(false);
});

test("composePrompt orders steps after their dependencies", () => {
  const dag: Dag = {
    version: 1,
    nodes: ["c", "b", "a"].map((id) => ({ id, title: id.toUpperCase(), prompt: `do ${id}`, x: 0, y: 0 })),
    edges: [...edges, { source: "a", target: "c" }],
  };
  const prompt = composePrompt(dag);
  expect(prompt.indexOf("## 1. A")).toBeLessThan(prompt.indexOf("## 2. B"));
  expect(prompt.indexOf("## 2. B")).toBeLessThan(prompt.indexOf("## 3. C"));
  expect(prompt).toContain("## 3. C\n\n선행 작업: 1, 2\n\ndo c");
});

test("composePrompt spells out condition branches", () => {
  const step = (id: string, kind?: "condition") => ({ id, kind, title: id, prompt: "", x: 0, y: 0 });
  const prompt = composePrompt({
    version: 1,
    nodes: [step("ok?", "condition"), step("fallback"), step("go")],
    edges: [{ source: "ok?", target: "fallback", branch: "no" }, { source: "ok?", target: "go", branch: "yes" }],
  });
  expect(prompt).toContain("## 1. 조건: ok?\n\n- 참이면 3번 작업으로 진행\n- 거짓이면 2번 작업으로 진행");
  expect(prompt).toContain("## 2. fallback\n\n선행 작업: 1(거짓일 때)");
  expect(prompt).toContain("선택되지 않은 분기");
});

test("a back edge loops without breaking the order", () => {
  const prompt = composePrompt(templates["구현-검증 반복 (루프)"]);
  expect(prompt).toContain("- 참이면 5번 작업으로 진행\n- 거짓이면 2번 작업으로 돌아가 그 뒤 단계를 다시 수행");
  expect(prompt).toContain("## 2. 구현·수정\n\n선행 작업: 1\n\n");
});

test("unconnected steps are offered as parallel work, a condition's two exits are not", () => {
  const step = (id: string, kind?: "condition") => ({ id, kind, title: id, prompt: "", x: 0, y: 0 });
  const cut = composePrompt({ version: 1, nodes: [step("a"), step("b"), step("c")], edges: [{ source: "a", target: "c" }] });
  expect(cut).toContain("병렬로 진행합니다");
  expect(cut).toContain("## 1. a\n\n병렬 진행 가능: 2");
  expect(cut).toContain("## 3. c\n\n선행 작업: 1");
  expect(cut).not.toContain("병렬 진행 가능: 3");

  const branched = composePrompt({
    version: 1,
    nodes: [step("ok?", "condition"), step("yes"), step("no")],
    edges: [{ source: "ok?", target: "yes", branch: "yes" }, { source: "ok?", target: "no", branch: "no" }],
  });
  expect(branched).toContain("번호 순서대로");
  expect(branched).not.toContain("병렬 진행 가능");
});

test("background blocks round-trip and stay out of the prompt", () => {
  const dag: Dag = {
    version: 1,
    nodes: [{ id: "a", title: "A", prompt: "", x: 0, y: 0 }],
    edges: [],
    blocks: [{ id: "g", title: "그룹", color: "#aabbcc", x: -20, y: -40, width: 300, height: 160 }],
  };
  const flow = fromDag(dag);
  expect(flow.nodes.map((node) => node.type)).toEqual(["block", undefined]);
  expect(toDag(flow.nodes, flow.edges)).toEqual(dag);
  expect(composePrompt(dag)).not.toContain("그룹");
});

test("templates are acyclic and survive the React Flow round trip", () => {
  for (const dag of Object.values(templates)) {
    expect(composePrompt(dag).match(/^## /gm) ?? []).toHaveLength(dag.nodes.length);
    const bent: Dag = { ...dag, edges: dag.edges.map((edge, index) => ({ ...edge, bend: { x: 12, y: -40 }, shape: ([undefined, "straight", "step"] as const)[index % 3] })) };
    const flow = fromDag(bent);
    expect(toDag(flow.nodes, flow.edges)).toEqual(bent);
  }
});
