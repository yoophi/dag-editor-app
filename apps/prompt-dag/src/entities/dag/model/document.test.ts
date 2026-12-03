import { expect, test } from "vitest";
import { boundary, changedNodes, collapse, composePrompt, stackVertically, createsCycle, expand, fromDag, lastSerial, renameNode, starter, summarize, toDag, type Dag } from "./document";

const edges = [{ source: "a", target: "b" }, { source: "b", target: "c" }];

const node = (id: string, title: string, extra: object = {}) => ({ id, title, prompt: `${title}한다`, x: 0, y: 0, ...extra });
const loop: Dag = {
  version: 2,
  nodes: [
    node("plan", "변경 계획", { status: "done" }), node("implement", "구현·수정"), node("run", "테스트 실행"),
    node("passed", "모두 통과?", { kind: "condition" }), node("report", "결과 보고"),
  ],
  edges: [
    { source: "plan", target: "implement" }, { source: "implement", target: "run" }, { source: "run", target: "passed" },
    { source: "passed", target: "report", branch: "then" },
    { source: "passed", target: "implement", branch: "else", back: true, maxLoops: 3 },
  ],
};
// one of everything: a context note, a sub DAG with steps of its own, and the loop above
const samples: Dag[] = [starter, loop, {
  version: 2,
  nodes: [
    node("rule", "규칙", { kind: "context" }), node("a", "준비"),
    node("g", "묶음", { kind: "subdag", dag: loop }), node("z", "마무리"),
  ],
  edges: [{ source: "rule", target: "a" }, { source: "a", target: "g" }, { source: "g", target: "z" }],
}];

test("createsCycle rejects back edges and self loops only", () => {
  expect(createsCycle(edges, "c", "a")).toBe(true);
  expect(createsCycle(edges, "a", "a")).toBe(true);
  expect(createsCycle(edges, "a", "c")).toBe(false);
  expect(createsCycle(edges, "d", "a")).toBe(false);
});

test("composePrompt orders steps after their dependencies", () => {
  const dag: Dag = {
    version: 2,
    nodes: ["c", "b", "a"].map((id) => ({ id, title: id.toUpperCase(), prompt: `do ${id}`, x: 0, y: 0 })),
    edges: [...edges, { source: "a", target: "c" }],
  };
  const prompt = composePrompt(dag);
  expect(prompt.indexOf("## 1. [a] A")).toBeLessThan(prompt.indexOf("## 2. [b] B"));
  expect(prompt.indexOf("## 2. [b] B")).toBeLessThan(prompt.indexOf("## 3. [c] C"));
  expect(prompt).toContain("## 3. [c] C\n\n선행 작업: 1, 2\n\ndo c");
});

test("composePrompt spells out condition branches", () => {
  const step = (id: string, kind?: "condition") => ({ id, kind, title: id, prompt: "", x: 0, y: 0 });
  const prompt = composePrompt({
    version: 2,
    nodes: [step("ok?", "condition"), step("fallback"), step("go")],
    edges: [{ source: "ok?", target: "fallback", branch: "else" }, { source: "ok?", target: "go", branch: "then" }],
  });
  expect(prompt).toContain("## 1. [ok?] 조건: ok?\n\n- 참이면 3번 작업으로 진행\n- 거짓이면 2번 작업으로 진행");
  expect(prompt).toContain("## 2. [fallback] fallback\n\n선행 작업: 1(거짓일 때)");
  expect(prompt).toContain("선택되지 않은 분기");
});

test("a back edge loops without breaking the order", () => {
  const prompt = composePrompt(loop);
  expect(prompt).toContain("- 참이면 5번 작업으로 진행\n- 거짓이면 2번 작업으로 돌아가 그 뒤 단계를 다시 수행 (최대 3회. 넘으면 반복을 멈추고 남은 문제를 보고)");
  // the cap lives on the line now, not in the condition's wording
  expect(prompt).not.toContain("3회 반복해도");
  expect(fromDag(loop).edges.map((edge) => edge.label).filter(Boolean)).toEqual(["참", "거짓 · 반복 최대 3회"]);
  expect(prompt).toContain("## 2. [implement] 구현·수정\n\n선행 작업: 1\n\n");
});

test("unconnected steps are offered as parallel work, a condition's two exits are not", () => {
  const step = (id: string, kind?: "condition") => ({ id, kind, title: id, prompt: "", x: 0, y: 0 });
  const cut = composePrompt({ version: 2, nodes: [step("a"), step("b"), step("c")], edges: [{ source: "a", target: "c" }] });
  expect(cut).toContain("병렬로 진행합니다");
  expect(cut).toContain("## 1. [a] a\n\n병렬 진행 가능: 2");
  expect(cut).toContain("## 3. [c] c\n\n선행 작업: 1");
  expect(cut).not.toContain("병렬 진행 가능: 3");

  // a lone step runs alongside every step of a chain, not only the first
  const lone = composePrompt({
    version: 2,
    nodes: [step("a"), step("b"), step("c"), step("x")],
    edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }],
  });
  expect(lone).toContain("## 2. [b] b\n\n선행 작업: 1\n\n병렬 진행 가능: 4");
  expect(lone).toContain("## 3. [c] c\n\n선행 작업: 2\n\n병렬 진행 가능: 4");
  expect(lone).toContain("## 4. [x] x\n\n병렬 진행 가능: 1, 2, 3");

  // a thousand steps in ten chains still compose quickly enough to do on every edit
  const big: Dag = {
    version: 2,
    nodes: Array.from({ length: 1000 }, (_, index) => step(`n${index}`)),
    edges: Array.from({ length: 990 }, (_, index) => ({ source: `n${index}`, target: `n${index + 10}` })),
  };
  const started = performance.now();
  const bigPrompt = composePrompt(big);
  expect(performance.now() - started).toBeLessThan(3000);
  // each step names a handful of the others and counts the rest
  expect(bigPrompt).toContain("## 1. [n0] n0\n\n병렬 진행 가능: 2, 3, 4, 5, 6, 7, 8, 9 외 892개");

  const branched = composePrompt({
    version: 2,
    nodes: [step("ok?", "condition"), step("yes"), step("no")],
    edges: [{ source: "ok?", target: "yes", branch: "then" }, { source: "ok?", target: "no", branch: "else" }],
  });
  expect(branched).toContain("번호 순서대로");
  expect(branched).not.toContain("병렬 진행 가능");
});

test("background blocks round-trip and stay out of the prompt", () => {
  const dag: Dag = {
    version: 2,
    nodes: [{ id: "a", title: "A", prompt: "", x: 0, y: 0 }],
    edges: [],
    blocks: [{ id: "g", title: "그룹", color: "#aabbcc", x: -20, y: -40, width: 300, height: 160 }],
  };
  const flow = fromDag(dag);
  expect(flow.nodes.map((node) => node.type)).toEqual(["block", "task"]);
  expect(toDag(flow.nodes, flow.edges)).toEqual(dag);
  expect(composePrompt(dag)).not.toContain("그룹");

  // locking the block holds the node on it; the lock is saved, the hold is worked out again on load
  const locked: Dag = { ...dag, nodes: [...dag.nodes, { id: "far", title: "밖", prompt: "", x: 900, y: 0 }], blocks: [{ ...dag.blocks![0], locked: true }] };
  const held = fromDag(locked);
  expect(held.nodes.map((node) => [node.id, node.selectable, node.className])).toEqual([
    ["g", undefined, undefined], ["a", false, "locked-member"], ["far", undefined, undefined],
  ]);
  expect(toDag(held.nodes, held.edges)).toEqual(locked);
});

test("a sub DAG folds, numbers its own steps, and unfolds onto its first and last steps", () => {
  const step = (id: string, x: number) => ({ id, title: id, prompt: "", x, y: 10 });
  const dag: Dag = {
    version: 2,
    nodes: [step("a", 0), step("b", 100), step("c", 200), step("d", 300)],
    edges: [{ source: "a", target: "b" }, { source: "b", target: "c" }, { source: "c", target: "d" }],
  };
  // a and c without b are two separate starts: a sub DAG needs one way in and one way out
  expect(collapse(dag, new Set(["a", "c"]), "g")).toContain("시작 작업이 2개, 마지막 작업이 2개");
  // an outside line reaching the middle of the group is a second way in
  const sideDoor: Dag = { ...dag, edges: [...dag.edges, { source: "a", target: "c" }] };
  expect(collapse(sideDoor, new Set(["b", "c"]), "g")).toContain("선 1개가 첫 작업(b)이나 마지막 작업(c)이 아닌 곳");

  const folded = collapse(dag, new Set(["b", "c"]), "g") as Dag;
  expect(folded.nodes.map((node) => node.id)).toEqual(["a", "d", "g"]);
  expect(folded.edges).toEqual([{ source: "a", target: "g", bend: undefined }, { source: "g", target: "d", shape: undefined }]);
  const group = folded.nodes[2];
  expect([group.x, group.dag!.nodes[1].x, summarize(group.dag!)]).toEqual([100, 100, "2단계: b → c"]);

  const prompt = composePrompt(folded);
  expect(prompt).toContain("## 2. [g] 묶음: 서브 DAG\n\n선행 작업: 1\n\n### 2.1. [b] b\n\n### 2.2. [c] c\n\n선행 작업: 2.1");
  expect(prompt).toContain("## 3. [d] d\n\n선행 작업: 2");

  const flow = fromDag(folded);
  expect(toDag(flow.nodes, flow.edges)).toEqual(folded);

  // edited on its own, the sub DAG is framed by ghosts for what leads in and what follows; they are never saved
  const inner = fromDag(group.dag!);
  const around = boundary(folded, "g", group.dag!);
  expect(around.nodes.map((node) => node.data.label)).toEqual(["입력 ← a", "결과 → d"]);
  expect(around.edges.map((edge) => edge.id)).toEqual(["ghost:in->b", "c->ghost:out"]);
  expect(toDag([...inner.nodes, ...around.nodes], [...inner.edges, ...around.edges])).toEqual(group.dag);
  const unfolded = expand(folded, "g");
  expect(unfolded.nodes.map((node) => [node.id, node.x])).toEqual([["a", 0], ["d", 300], ["b", 100], ["c", 200]]);
  expect(unfolded.edges.map((edge) => `${edge.source}>${edge.target}`).sort()).toEqual(["a>b", "b>c", "c>d"]);
});

test("stackVertically runs a sequence straight down and sends extra lines to the right", () => {
  const step = (id: string, kind?: "condition") => ({ id, kind, title: id, prompt: "", x: 7, y: 7 });
  const dag: Dag = {
    version: 2,
    nodes: [step("a"), step("b"), step("c"), step("side"), step("ok?", "condition"), step("no"), step("yes"), step("end"), { ...step("out"), x: 900 }],
    edges: [
      { source: "a", target: "b", bend: { x: 5, y: 5 } }, { source: "b", target: "c" }, { source: "b", target: "side" },
      { source: "c", target: "ok?" }, { source: "ok?", target: "yes", branch: "then" }, { source: "ok?", target: "no", branch: "else" },
      { source: "ok?", target: "a", branch: "else", back: true }, { source: "end", target: "out", bend: { x: 1, y: 1 } },
      { source: "side", target: "c" }, { source: "no", target: "end" }, { source: "yes", target: "end" },
    ],
  };
  const chosen = new Set(dag.nodes.map((node) => node.id).filter((id) => id !== "out"));
  const stacked = stackVertically(dag, chosen) as Dag;
  const at = Object.fromEntries(stacked.nodes.map((node) => [node.id, [node.x, node.y]]));
  // the stack starts at the chosen nodes' top-left corner, (7, 7)
  expect([at.a, at.b, at.c]).toEqual([[42, 7], [42, 137], [42, 267]]);
  // the second line out of b starts a column to the right, level with b
  expect(at.side).toEqual([322, 137]);
  // the condition is centred on the same column and turned: 참 keeps going down, 거짓 goes right, level with it
  expect([at["ok?"], at.yes, at.no]).toEqual([[22, 397], [42, 527], [602, 397]]);
  expect(stacked.nodes.filter((node) => node.thenDown).map((node) => node.id)).toEqual(["ok?"]);
  // a context node pointing into the stack is set beside it instead of dragging steps out of their column
  const guided: Dag = { ...dag, nodes: [{ ...step("rule"), kind: "context" }, ...dag.nodes], edges: [...dag.edges, { source: "rule", target: "c" }] };
  const withGuide = stackVertically(guided, new Set([...chosen, "rule"])) as Dag;
  expect(withGuide.nodes.find((node) => node.id === "c")!.x).toBe(42);
  expect(withGuide.nodes.find((node) => node.id === "rule")!.y).toBe(7);
  expect(toDag(fromDag(stacked).nodes, fromDag(stacked).edges)).toEqual(stacked);
  // the two branches meet again one row below the lower of them
  expect(at.end).toEqual([42, 657]);
  // what was not chosen stays put, and so does the line that reaches it
  expect(at.out).toEqual([900, 7]);
  expect(stacked.edges.map((edge) => edge.bend)).toEqual([...Array(7).fill(undefined), { x: 1, y: 1 }, undefined, undefined, undefined]);
  // a selection that ends in two places has no single way out to stack towards
  chosen.delete("end");
  expect(stackVertically(dag, chosen)).toContain("마지막 작업이 2개");
});

test("context nodes are guidance: out of the order, named on the steps they point at", () => {
  const dag: Dag = {
    version: 2,
    nodes: [
      { id: "rule", kind: "context", title: "코딩 규칙", prompt: "요청하지 않은 추상화는 넣지 않는다.", x: 0, y: 0 },
      { id: "a", title: "구현", prompt: "구현한다", x: 0, y: 0 },
      { id: "b", title: "검증", prompt: "", x: 0, y: 0 },
    ],
    edges: [{ source: "rule", target: "a" }, { source: "a", target: "b" }],
  };
  const prompt = composePrompt(dag);
  expect(prompt).toContain("## 컨텍스트: 코딩 규칙\n\n요청하지 않은 추상화는 넣지 않는다.\n\n## 1. [a] 구현\n\n참고 컨텍스트: 코딩 규칙\n\n구현한다\n\n## 2. [b] 검증\n\n선행 작업: 1");
  expect(prompt).toContain("번호 순서대로");
  // a context node inside a selection is not a second way in
  expect(typeof collapse(dag, new Set(["rule", "a", "b"]), "g")).toBe("object");
  expect(toDag(fromDag(dag).nodes, fromDag(dag).edges)).toEqual(dag);
});

test("a node's colour is saved and handed to the node that draws itself", () => {
  const dag: Dag = {
    version: 2,
    nodes: [
      { id: "a", title: "A", prompt: "", x: 0, y: 0, color: "#ffe08a" },
      { id: "c", kind: "condition", title: "C", prompt: "", x: 0, y: 0, color: "#c4e0ff" },
    ],
    edges: [],
  };
  const flow = fromDag(dag);
  expect(flow.nodes.map((node) => [node.type, node.data.color])).toEqual([["task", "#ffe08a"], ["condition", "#c4e0ff"]]);
  expect(toDag(flow.nodes, flow.edges)).toEqual(dag);
});

test("a step just added inside a sub DAG is not wired to the outside until it is connected", () => {
  const step = (id: string) => ({ id, title: id, prompt: "", x: 0, y: 0 });
  const parent: Dag = { version: 2, nodes: [step("before"), { ...step("g"), kind: "subdag" }], edges: [{ source: "before", target: "g" }] };
  const inner: Dag = { version: 2, nodes: [step("a"), step("b"), step("new")], edges: [{ source: "a", target: "b" }] };
  expect(boundary(parent, "g", inner).edges.map((edge) => edge.id)).toEqual(["ghost:in->a", "b->ghost:out"]);
  // with nothing connected yet, every step is a way in and out
  expect(boundary(parent, "g", { ...inner, edges: [] }).edges).toHaveLength(6);
});

test("the three prompt formats carry the same steps, in the same order, with the same branches", () => {
  const picks = {
    markdown: (text: string) => text.match(/^#+ [\d.]+\. .*$|^- (참|거짓)이면.*$/gm)?.map((line) => line.replace(/ \((완료|진행 중)\)$/, "")),
    checklist: (text: string) => text.match(/^ *- \[[ x]\] [\d.]+\. .*$|^ *- (참|거짓)이면.*$/gm),
    xml: (text: string) => text.match(/<task id="[^"]*" ref="[^"]*" title="[^"]*"|<branch>[^<]*/g),
  };
  const plain = (line: string) => line
    .replace(/^#+ |^ *- \[[ x]\] |^ *- /, "").replace(/ \(진행 중\)$/, "")
    .replace(/<task id="([^"]*)" ref="([^"]*)" title="([^"]*)"/, "$1. [$2] $3").replace("<branch>", "")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  for (const dag of samples) {
    const [markdown, checklist, xml] = (["markdown", "checklist", "xml"] as const).map((format) =>
      (picks[format](composePrompt(dag, format)) ?? []).map(plain));
    expect(checklist).toEqual(markdown);
    expect(xml).toEqual(markdown);
  }
  const xml = composePrompt({ version: 2, nodes: [{ id: "a", title: 'a < "b"', prompt: "x & y", x: 0, y: 0 }], edges: [] }, "xml");
  expect(xml).toContain('<task id="1" ref="a" title="a &lt; &quot;b&quot;">\n    x &amp; y\n  </task>');
});

test("changedNodes counts what an agent added, removed or altered", () => {
  const step = (id: string, title = id) => ({ id, title, prompt: "", x: 0, y: 0 });
  const before: Dag = { version: 2, nodes: [step("a"), step("b"), step("c")], edges: [] };
  const after: Dag = { version: 2, nodes: [step("a"), step("b", "새 제목"), step("d")], edges: [] };
  // b altered, d added, c removed
  expect(changedNodes(before, after)).toBe(3);
  expect(changedNodes(before, before)).toBe(0);
});

test("ids: new numbers never repeat, and a rename carries the lines along", () => {
  const step = (id: string, dag?: Dag) => ({ id, title: id, prompt: "", x: 0, y: 0, dag });
  const inner: Dag = { version: 2, nodes: [step("T-9")], edges: [] };
  // the highest number counts wherever it is, and a remembered serial outlives the step that had it
  expect(lastSerial({ version: 2, nodes: [step("T-2"), step("free-form"), step("g", inner)], edges: [] })).toBe(9);
  expect(lastSerial({ version: 2, nodes: [step("T-2")], edges: [], serial: 40 })).toBe(40);

  const dag: Dag = { version: 2, nodes: [step("a"), step("b")], edges: [{ source: "a", target: "b" }] };
  expect(renameNode(dag, "a", "T-1")).toEqual({ version: 2, nodes: [{ ...step("a"), id: "T-1" }, step("b")], edges: [{ source: "T-1", target: "b" }] });
  // an id that is empty or already another step's is refused
  expect([renameNode(dag, "a", "b"), renameNode(dag, "a", " "), renameNode(dag, "a", "ghost:in")]).toEqual([null, null, null]);
  expect(composePrompt(renameNode(dag, "a", "T-1")!)).toContain("## 1. [T-1] a");
});

test("a status is saved, and the prompt skips what is done and resumes what is under way", () => {
  const dag: Dag = {
    version: 2,
    nodes: [
      { id: "T-1", title: "설계", prompt: "설계한다", x: 0, y: 0, status: "done" },
      { id: "T-2", title: "구현", prompt: "구현한다", x: 0, y: 0 },
    ],
    edges: [{ source: "T-1", target: "T-2" }],
  };
  expect(toDag(fromDag(dag).nodes, fromDag(dag).edges)).toEqual(dag);
  // the finished step keeps its place and number, but its own instruction gives way to "skip"
  expect(composePrompt(dag)).toContain("## 1. [T-1] 설계 (완료)\n\n이미 끝난 작업이다. 건너뛴다.\n\n## 2. [T-2] 구현\n\n선행 작업: 1\n\n구현한다");
  expect(composePrompt(dag)).not.toContain("설계한다");
  expect(composePrompt(dag, "checklist")).toContain("- [x] 1. [T-1] 설계\n  이미 끝난 작업이다. 건너뛴다.\n- [ ] 2. [T-2] 구현");
  expect(composePrompt(dag, "xml")).toContain('<task id="1" ref="T-1" title="설계" status="done">');
  // a step under way says so and keeps its instruction
  const underway: Dag = { ...dag, nodes: [dag.nodes[0], { ...dag.nodes[1], status: "doing" }] };
  expect(composePrompt(underway)).toContain("## 2. [T-2] 구현 (진행 중)\n\n선행 작업: 1\n\n진행 중인 작업이다. 한 것을 확인하고 이어서 끝낸다.\n\n구현한다");
  expect(composePrompt(underway, "checklist")).toContain("- [ ] 2. [T-2] 구현 (진행 중)");
  expect(toDag(fromDag(underway).nodes, fromDag(underway).edges)).toEqual(underway);
});

test("sample DAGs are acyclic and survive the React Flow round trip", () => {
  for (const dag of samples) {
    expect(composePrompt(dag).match(/^## /gm) ?? []).toHaveLength(dag.nodes.length);
    const bent: Dag = { ...dag, edges: dag.edges.map((edge, index) => ({ ...edge, bend: { x: 12, y: -40 }, shape: ([undefined, "straight", "step"] as const)[index % 3] })) };
    const flow = fromDag(bent);
    expect(toDag(flow.nodes, flow.edges)).toEqual(bent);
  }
});

test("a note is for people only: the prompt, the canvas round trip and a stack leave it as it is", () => {
  const dag: Dag = {
    version: 2,
    nodes: [node("a", "첫 작업"), node("memo", "사람용 메모", { kind: "note" }), node("b", "둘째 작업")],
    edges: [{ source: "a", target: "b" }],
  };
  const withNote = composePrompt(dag);
  expect(withNote).toBe(composePrompt({ ...dag, nodes: dag.nodes.filter((step) => step.id !== "memo") }));
  expect(withNote).not.toContain("메모");
  expect(toDag(fromDag(dag).nodes, fromDag(dag).edges).nodes[1].kind).toBe("note");
  const stacked = stackVertically(dag, new Set(["a", "memo", "b"]));
  expect(typeof stacked).not.toBe("string");
  expect((stacked as Dag).nodes[1]).toEqual(dag.nodes[1]);
});

test("a sub DAG with each repeats its steps for every item, after the step that fetched them", () => {
  const dag: Dag = {
    version: 2,
    nodes: [
      node("fetch", "github issue 가져오기"),
      node("each", "이슈마다", {
        kind: "subdag", each: "가져온 이슈", prompt: "",
        dag: {
          version: 2,
          nodes: [node("changes", "open code review 결과가 request change인가?", { kind: "condition" }), node("comment", "댓글 달기")],
          edges: [{ source: "changes", target: "comment", branch: "then" }],
        },
      }),
    ],
    edges: [{ source: "fetch", target: "each" }],
  };
  const prompt = composePrompt(dag);
  expect(prompt).toContain("## 2. [each] 반복: 이슈마다");
  expect(prompt).toContain("가져온 이슈 각각에 대해 안쪽 작업(2.1부터)을 처음부터 끝까지 반복한다.");
  expect(prompt).toContain("### 2.2. [comment] 댓글 달기");
  expect(prompt).toContain("반복은 대상의 항목마다");
  expect(toDag(fromDag(dag).nodes, fromDag(dag).edges).nodes[1].each).toBe("가져온 이슈");
});

test("text nodes are display only: left out of the prompt, their style kept on the canvas", () => {
  const dag: Dag = {
    version: 2,
    nodes: [
      node("heading", "배포 계획", { kind: "text", style: "title" }),
      node("a", "빌드"),
      node("warn", "되돌릴 수 없음", { kind: "text", style: "caution" }),
    ],
    edges: [],
  };
  const prompt = composePrompt(dag);
  expect(prompt).not.toContain("배포 계획");
  expect(prompt).not.toContain("되돌릴 수 없음");
  const back = toDag(fromDag(dag).nodes, fromDag(dag).edges);
  expect(back.nodes.map((step) => step.style)).toEqual(["title", undefined, "caution"]);
});
