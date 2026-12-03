---
name: prompt-dag
description: Read and edit the work plan the user is drawing in the PromptDAG desktop app, with the prompt-dag MCP tools get_dag, set_dag, add_node, update_node, connect, update_edge and fit_view. Use when the prompt-dag MCP server is connected and the user asks to show, plan, design or update work as a DAG ("dag에 표시", "계획을 dag로", "prompt-dag에 추가"), or to carry out the plan that is on the canvas.
---

# PromptDAG

사용자는 PromptDAG 앱에서 작업 계획을 DAG로 그린다. 노드는 작업, 선은 "이 작업이 끝나야 저 작업을 시작한다"는 의존 관계다. 앱은 그 DAG에서 번호가 붙은 실행 프롬프트를 만든다. 에이전트는 MCP로 같은 DAG를 읽고 고친다.

## 복사한 문서의 고유번호로 연결한다

입력 첫 줄에 `PromptDAG documentId: <UUID>`가 있으면 현재 앱의 MCP에서 `get_instructions`와 `get_dag`에 그 `documentId`를 보낸다. 수정할 때마다 같은 번호와 최신 `get_dag` 응답의 최상위 `version`을 `expectedVersion`으로 보낸다. 충돌하면 문서를 다시 읽고 사용자의 변경을 반영한다. 창 ID는 다시 열 때 바뀐다. 같은 번호가 두 창에서 발견되면 사용자가 선택한 창의 `window`도 함께 지정한다. 문서가 닫혀 있으면 원래 파일을 열도록 안내한다.

## 먼저 내 창을 정한다

- 사용자의 기존 계획을 편집할 때는 `list_windows`에서 ID, 제목, 경로, 노드 수를 보고 지정한 창을 찾는다. 여러 창 중 어느 것인지 구별하기 어려우면 사용자에게 확인한다.
- 새 계획을 독립적으로 작업할 때는 `open_window`로 내 창을 열고 반환된 `id`를 사용한다.
- 내 창을 열었으면 곧바로 `set_workspace`로 내 작업 정보를 넘긴다. 그래야 사용자가 그 창의 에이전트 탭에서 나에게 바로 후속 요청을 보낼 수 있다.
  - `directory`: 내가 실행 중인 작업 디렉터리의 절대 경로(프로젝트 루트)
  - `agent`: 나의 종류. Claude Code면 `claude`, Codex면 `codex`, pi면 `pi`
  - `sessionId`: 지금 대화의 세션 UUID. Claude Code에서는 `${CLAUDE_SESSION_ID}`다. 모르면 빼고, 그러면 첫 요청이 새 세션으로 시작된다.
  - 사용자가 이미 다른 폴더를 정한 문서에는 거부된다. 그 설정은 사용자만 바꾼다.
- 특정 창을 앞에 보여 줄 때는 `focus_window`, 한 창을 닫을 때는 `close_window`에 대상 `window`와 알고 있는 `documentId`를 보낸다. `blocked`이면 반환된 이유를 확인한다. 미저장 변경이나 입력을 저장하거나, 사용자가 폐기 여부를 직접 선택하려면 같은 대상에 `confirm: true`를 보낸다. 진행 중인 에이전트 요청은 완료나 취소를 기다린다.
- `closing`은 닫기 시작, `confirmation_requested`는 사용자 선택 대기다. `list_windows`에서 대상 창이 사라졌을 때 닫힘으로 보고한다. 모든 창을 닫아 달라는 요청에만 `close_all_windows`를 쓴다.
- 이후 `get_instructions`, `get_dag`, `set_dag`와 부분 수정 도구를 부를 때마다 같은 ID를 인자에 넣는다(예: `{"window":"w-2"}`). 창이 하나일 때만 생략할 수 있다.

## 먼저 읽는다

- 무엇을 하든 `get_dag`로 사용자가 지금 보는 화면을 먼저 읽는다. 사용자가 방금 고쳤을 수 있다.
- 돌아오는 `dag`가 계획이고 `prompt`가 그 계획의 실행 프롬프트다. `format`으로 `markdown`(기본), `xml`, `checklist`를 고른다.
- `set_dag` 직후에는 `prompt`가 잠깐 비어 있다. 앱이 다시 합성할 때까지 1초쯤 뒤에 다시 읽는다.

## 조금 고칠 때와 통째로 바꿀 때

| 하려는 일 | 도구 |
|---|---|
| 작업 하나 추가 | `add_node` (`after`에 앞 작업의 id를 주면 선까지 이어진다) |
| 제목·프롬프트·색·텍스트 스타일 수정 | `update_node` (준 필드만 바뀐다) |
| 문서 이름 바꾸기 | `set_title` (창 제목과 편집기 위쪽에 보인다. 빈 문자열이면 지운다) |
| 의존 관계 추가 | `connect` |
| 기존 선의 곡률·직각 경유점·양 끝의 접속 면 조정 | `update_edge` |
| 노드나 선 삭제 | `remove` |
| 새 계획을 처음부터 올리기, 서브 DAG 안쪽 수정 | `set_dag` |

작은 변경에 `set_dag`를 쓰지 않는다. 사용자가 손으로 맞춘 배치와 선 모양이 날아간다. 부분 수정 도구는 나머지를 그대로 둔다.

## 노드

| kind | 쓰는 때 | 프롬프트에서 |
|---|---|---|
| `task` (기본) | 할 일 하나 | 번호가 붙은 단계 |
| `condition` | 결과에 따라 갈라질 때. `title`은 예/아니오로 답할 질문, `prompt`는 판단 기준 | 단계 + "참이면 N번, 거짓이면 M번" |
| `context` | 단계가 아닌 지침(규칙, 배경). 선으로 가리킨 단계에 적용되고, 선이 없으면 전체에 적용 | 맨 위 가이드 + 가리킨 단계의 "참고 컨텍스트" |
| `note` | 사람이 캔버스에서 볼 메모(범례, 설명). 선을 잇지 못한다 | 나오지 않음 |
| `text` | 캔버스에 쓰는 표시용 글. `style`을 꼭 준다: `title`(큰 제목), `body`(본문), `caution`(주의 상자). `title`에 한 줄, 필요하면 `prompt`에 이어지는 글. 선을 잇지 못한다 | 나오지 않음 |
| `subdag` + `each` | 항목마다 같은 작업을 반복할 때. `each`에 반복 대상(예: "열린 이슈", 앞 단계 뒤라면 "가져온 이슈")을 쓰고 `dag`에 안쪽 작업·조건·컨텍스트를 넣는다. 캔버스에서는 배경색 그룹 안에 펼쳐 보인다 | 한 단계 + "각각에 대해 반복" + 안쪽 단계(3.1, 3.2) |
| `subdag` | 여러 작업을 한 상자로 묶을 때. `dag`에 안쪽 노드와 선을 넣는다 | 한 단계 + 안쪽 단계(3.1, 3.2) |

- 노드의 `id`가 그 작업의 이름이다. 화면의 노드 모서리와 프롬프트 단계 제목의 대괄호(`## 3. [T-7] 구현`)에 보이고, 모든 도구가 이 값으로 작업을 가리킨다. 단계 번호는 선이 바뀌면 달라지지만 `id`는 그대로다. `add_node`에서 `id`를 빼면 다음 `T-n`이 매겨져 돌아온다.
- 조건 노드에는 진행 상태를 표시하지 않는다. 실행 보기에서 조건을 평가하면 `report_run`의 `branch`에 결과를 보낸다.
- 작업과 서브 DAG의 진행은 `update_node`의 `status`로 알린다: 시작할 때 `doing`, 끝냈을 때 `done`. 사용자는 캔버스에서 파란 테두리(진행 중)와 체크(완료)로 진행을 따라간다. 계획을 실행하는 중이라면 단계마다 빠뜨리지 않고 바꾼다. 프롬프트에서 완료한 작업은 "건너뛴다", 진행 중이던 작업은 "이어서 끝낸다"로 나온다. 제목에 "(완료)"를 붙이거나 색으로 흉내 내지 않는다.
- `title`은 짧게(160자 이하), `prompt`에는 그 단계에서 할 일과 완료 조건을 사용자의 언어로 쓴다.
- 계획의 이름은 `set_title`로 문서 제목에 둔다. 캔버스 안에 보이는 큰 제목이나 설명, 주의사항이 필요하면 `text` 노드를 쓴다. 에이전트가 지켜야 할 규칙은 프롬프트에 들어가야 하므로 `text`가 아니라 `context`에 쓴다.
- 작업을 잘게 쪼개되, 한 노드는 한 번에 끝낼 수 있는 일이어야 한다.
- 반복 작업은 loop로 그린다. 여러 항목에 같은 작업을 하면(이슈마다, 파일마다) 항목 수만큼 노드를 복제하지 말고 foreach loop, 곧 `each`에 대상을 쓴 `subdag` 하나에 그 작업을 넣는다. 대상을 앞 단계에서 가져온다면 그 단계 뒤에 잇고 `each`에 "가져온 이슈"처럼 쓴다. "조건을 만족할 때까지 다시" 같은 재시도는 loop가 아니라 아래의 되돌아가는 조건 분기(`back`)로 그린다.

## 실행 보기

창을 정한 뒤 `set_run_mode`에 같은 `window`와 `active: true`를 보낸다. 실행 중에도 작업의 진행은 `update_node`의 `status`로 보고한다. 구조 편집은 실행 보기를 끝낸 뒤에 한다.

- 단계가 실패하면 `report_run`에 `window`, 최상위 노드 ID인 `node`, 구체적인 실패 사유인 `reason`을 보낸다.
- 조건을 평가한 뒤에는 조건 ID와 `branch: "then"` 또는 `"else"`를 보낸다. 되돌아가는 선을 탔으면 1부터 세는 `iteration`도 보낸다.
- 같은 창에서 `get_dag`의 `runState`로 보고를 확인한다. 재시도할 때 해당 노드의 보고를 지우려면 `report_run`에 `window`와 `node`만 보낸다. `set_run_mode`에 `active: false`를 보내면 그 창의 실행 보고가 모두 지워진다.

## 선

- `source`가 끝나야 `target`을 시작한다. 서로 이어지지 않은 작업은 프롬프트에 "병렬 진행 가능"으로 나온다. 순서가 필요 없으면 잇지 않는다.
- 조건에서 나가는 선에는 `branch`가 꼭 있어야 한다: 조건이 맞으면 `then`, 아니면 `else`.
- 순환은 거부된다. 반복이 필요하면 조건의 분기를 앞 단계로 돌려보내고 `back: true`를 준다. `maxLoops`(1~100)로 상한을 두면 프롬프트에 "최대 N회"가 적힌다. "3회 넘으면 멈춘다" 같은 말을 프롬프트 문장에 쓰지 말고 이 필드에 넣는다.
- 서브 DAG는 들어오는 곳과 나가는 곳이 하나씩이어야 한다: 안쪽의 첫 작업과 마지막 작업이 하나씩.

- 기존 선은 `source`와 `target` 노드 ID로 찾는다. `update_edge`에 바꿀 값만 보낸다. `sourceSide`와 `targetSide`는 각각 `top`, `right`, `bottom`, `left` 중 하나이고, `null`이면 그 끝만 자동 배치로 돌아간다. 새 선은 `connect`에 같은 모양 필드를 줄 수 있다.
- `bend`의 `x`, `y`는 양 끝점의 중점에서 잰 캔버스 좌표 차이다. 예를 들어 `{"source":"build","target":"test","shape":"curve","bend":{"x":0,"y":-80}}`은 곡선 중앙을 80만큼 올린다. 두 노드 위로 직각선을 우회시키려면 `{"source":"build","target":"test","shape":"step","sourceSide":"top","targetSide":"top","bend":{"x":0,"y":-80}}`을 쓴다. `bend: null`은 수동 경유점을 해제한다.

## 배치

`set_dag`와 `add_node`의 `x`, `y`는 노드 왼쪽 위 좌표다. 사용자가 읽기 좋게 놓는다.

- **가로 흐름**: 이어지는 작업을 x로 240씩 벌리고, 병렬 작업은 y로 120씩 벌린다. 조건 노드는 키가 커서 y를 28쯤 올려 놓는다.
- **세로 스택**: 차례로 하는 작업을 한 열에 y로 130씩 쌓고, 독립된 흐름은 x로 320 떨어진 다른 열에 둔다. 사용자가 "스택으로", "순차 작업은 세로로"라고 하면 이 방식이다.
- 선을 따라 출발점에서 화살표까지 읽을 수 있도록 노드 사이에 통로를 둔다. 긴 의존선과 되돌아가는 분기는 노드 묶음의 바깥으로 돌리고, 여러 선이 같은 구간을 공유하면 통로를 나눈다. 선이나 분기 이름이 중간 노드 뒤에 가려지면 접속 면과 경유점을 `update_edge`로 옮긴다.
- 계획을 사용자에게 보여 줄 때는 **전체 화면 맞춤을 기본값**으로 한다. 처음 표시하거나 노드·연결선 배치를 고친 뒤 대상 문서에 `fit_view`를 호출해 전체 그래프가 캔버스를 채우도록 한다. 사용자가 특정 부분을 확대해 보거나 현재 배율을 유지해 달라고 하면 그 요청을 따른다.
- 사용자가 전체를 계속 보고 싶어 하면 `set_zoom_mode`에 `window`와 `mode: "fit_view"`를 보낸다. 창 크기가 바뀌어도 맞춤이 유지되고, 사용자가 직접 확대·이동하면 풀린다.
- 관련된 노드 묶음에는 `blocks`로 배경을 깔 수 있다: 노드들을 24쯤 여유 있게 덮는 사각형에 `title`과 `color`(#rrggbb).
- 진행 상황을 보여 줄 때는 노드 `color`로 구분하고 범례를 `note` 노드에 적는다. 프롬프트에 섞이지 않는다.

## 읽어 온 값은 그대로 돌려준다

`get_dag`가 준 `title`, `style`, `sourceSide`, `targetSide`, `bend`, `shape`, `thenDown`, `locked`, `blocks`는 사용자가 화면에서 정한 모양이다. `set_dag`로 다시 보낼 때 빼거나 바꾸지 않는다.

## 지킬 것

- 사용자의 캔버스를 통째로 바꾸기 전에, 화면에 있던 것이 사용자의 작업이면 먼저 알린다. 앱에는 변경 알림과 되돌리기(Cmd+Z)가 있지만 놀라게 하지 않는 편이 낫다.
- 도구가 `isError`를 돌려주면 DAG는 바뀌지 않은 것이다. 메시지(순환, 분기 누락, 없는 노드)를 읽고 고쳐서 다시 보낸다.
- 도구가 없거나 연결이 실패하면 앱이 실행 중인지, MCP URL이 실행 중인 앱과 맞는지 확인한다. 배포 앱은 `http://127.0.0.1:7438/mcp`, 개발 앱은 `http://127.0.0.1:7440/mcp`를 기본으로 사용한다.

큰 문서를 도구 호출로 보내기 어려우면 연결된 앱의 엔드포인트에 JSON-RPC로 직접 POST한다. 아래 예시는 배포 앱에 연결한다. `Origin` 헤더가 붙으면 서버가 거부한다.

```sh
curl -s http://127.0.0.1:7438/mcp -H 'Content-Type: application/json' -d @request.json
# request.json: {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"set_dag","arguments":{"window":"w-2","nodes":[...],"edges":[...]}}}
```
