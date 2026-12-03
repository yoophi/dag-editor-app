# PromptDAG

에이전틱 코딩 프롬프트를 DAG로 그리고 고친 뒤, 실행용 프롬프트로 내보내는 데스크톱 앱이다. Tauri 2와 React Flow로 만들었다.

작업과 조건을 노드로 놓고 선으로 의존 관계를 이으면, 앱이 순서를 계산해 번호가 붙은 실행 프롬프트를 만든다. 코딩 에이전트는 MCP로 같은 DAG를 읽고 바꿀 수 있다.

```mermaid
flowchart LR
  U[사용자] -- "편집" --> C[React Flow 캔버스]
  C -- "편집할 때마다" --> L[LiveDag]
  A[코딩 에이전트] -- "MCP get_dag / set_dag" --> L
  L -- "에이전트가 바꾸면" --> C
  C --> P[실행 프롬프트]
  C -- "저장 · 열기" --> F[(.dag.yaml)]
```

## 실행

Node.js 22.12 이상, pnpm 9.10, Rust와 운영체제에 맞는 Tauri 빌드 환경이 필요하다.

```sh
git submodule update --init
pnpm install --frozen-lockfile
pnpm dev
```

## 버전 정책

PromptDAG 릴리스는 CalVer `YYYY.M.PATCH` 형식을 사용한다. `YYYY`는 릴리스 연도 네 자리, `M`은 앞에 0을 붙이지 않은 릴리스 월(1~12), `PATCH`는 같은 달에 릴리스할 때마다 증가하는 정수다. 예를 들어 `2026.11.2` 다음에 같은 달에 릴리스하면 `2026.11.3`이 된다.

## 조작

| 하려는 일 | 방법 |
|---|---|
| 노드 추가 | 머리글의 `작업 추가`, `조건 추가`, `컨텍스트 추가` |
| 연결 | 노드 오른쪽 점에서 다른 노드로 끌기. 조건은 오른쪽이 `참`, 아래가 `거짓` |
| 반복 | 조건의 출구를 앞쪽 노드에 잇기. 점선 `반복` 분기가 된다 |
| 여러 개 선택 | 빈 곳에서 끌기, Cmd/Ctrl+클릭, Cmd/Ctrl+A. Esc로 해제 |
| 화면 이동 | 스크롤(트랙패드 두 손가락), 가운데 버튼 끌기, Space + 끌기 |
| 노드 유형 바꾸기 | 노드 우클릭, 또는 인스펙터의 `유형` |
| 선 모양 · 끊기 | 선 우클릭: 곡선, 직선, 직각, 연결 끊기. 반복 분기는 최대 반복 횟수도 여기서 정한다 |
| 직접 연결된 작업 확인 | 작업에 마우스를 올리면 선행 노드는 파랑, 후속 노드는 주황, 양방향으로 이어진 노드는 보라로 표시된다 |
| 선 옮기기 | 선에 마우스를 올리면 나오는 손잡이 끌기. 더블클릭하면 원래대로 |
| 정렬 · 간격 | 캔버스 왼쪽 위 도구 모음. `스택으로 정리`는 선택한 노드를 세로로 쌓는다 |
| 묶기 | `배경 만들기`(색 블록, 잠그면 함께 이동), `서브 DAG로 묶기`(더블클릭해 안에서 편집) |
| 실행 취소 | Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z |
| 새 문서 창 | Window 메뉴의 `새 창` 또는 Cmd/Ctrl+N. 제목과 머리글에 창 ID가 표시되며, 창마다 문서와 실행 취소 기록이 따로 유지된다 |
| 저장 · 열기 | Cmd/Ctrl+S, Cmd/Ctrl+O |

서브 DAG와 스택은 입력과 출력이 하나씩일 때만 만들 수 있다. 조건에 맞지 않으면 이유가 토스트로 나온다.

오른쪽 사이드바에서 `인스펙터`로 노드를 고치고, `실행 프롬프트`에서 계획을 읽거나, `에이전트`에서 추가 요구사항을 보낸다. 실행 프롬프트는 Markdown, XML 태그, 체크리스트 형식으로 볼 수 있고, 세 형식 모두 단계와 순서는 같다.

## 템플릿

`템플릿에서 새로 만들기`의 목록은 YAML 파일에서 온다.

- 앱에 든 템플릿: `apps/prompt-dag/src-tauri/templates/*.dag.yaml`. 빌드할 때 앱 안에 들어간다.
- 내 템플릿: 앱 설정 폴더의 `templates` 폴더(macOS는 `~/Library/Application Support/com.yoophi.prompt-dag/templates`)에 `.yaml`이나 `.yml` 파일을 넣으면 앱을 다시 켤 때 목록 뒤에 붙는다.

템플릿은 저장한 문서와 형식이 같다. 첫 줄을 `# 이름`으로 쓰면 그 이름으로, 아니면 파일 이름으로 목록에 나온다. 유효하지 않은 파일(순환, 분기 누락 등)은 목록에서 빠진다.

## 노드 종류

| 종류 | 모양 | 프롬프트에서 |
|---|---|---|
| 작업 | 사각형 | 번호가 붙은 단계 |
| 조건 | 마름모 | 단계 + `참이면 N번`, `거짓이면 M번` 안내 |
| 서브 DAG | 아이콘이 있는 상자 | 한 단계 + 안쪽 단계(`3.1`, `3.2`) |
| 컨텍스트 | 메모 | 단계가 아니다. 맨 위에 가이드로 실리고, 선으로 가리킨 단계에 `참고 컨텍스트`로 적힌다 |

작업마다 고유 ID가 있다. 새로 만든 노드는 `T-1`, `T-2`처럼 번호가 매겨지고, 지운 번호는 다시 쓰지 않는다. 노드 모서리와 프롬프트 단계 제목(`## 3. [T-7] 구현`)에 보이며, 인스펙터에서 바꾸거나 복사할 수 있다. 단계 번호는 순서이고 ID는 이름이다.

작업에는 상태가 있다: 할 일, 진행 중, 완료. 인스펙터의 `상태`나 노드 우클릭 메뉴에서 바꾸고, 에이전트는 MCP `update_node`의 `status`로 바꾼다. 진행 중은 파란 테두리, 완료는 체크로 보인다. 프롬프트에서 완료한 작업은 건너뛸 작업으로, 진행 중인 작업은 이어서 끝낼 작업으로 적힌다. 문서에는 `status: doing` / `status: done`으로 저장된다(예전의 `done: true`도 읽는다). 도구 모음의 `완료 작업` 선택으로 완료한 작업과 그 사이의 선을 보이거나, 반투명하게 하거나, 숨길 수 있다. 숨겨도 문서와 프롬프트에는 그대로 있다.

도구 모음의 `실행 보기`를 켜면 현재 창의 계획 구조가 잠긴다. 에이전트가 보고한 실패 사유는 해당 노드에서, 선택한 분기와 반복 횟수는 조건에서 나가는 선에서 확인한다. 실행 보기를 끝내면 이 보고는 지워진다. 작업의 진행 중·완료 상태는 문서에 유지된다.

서로 의존하지 않는 단계에는 `병렬 진행 가능`이 붙는다. 연결을 끊으면 순서대로 하던 작업이 병렬이 된다.

## 문서와 에이전트 세션

1. 사이드바의 **에이전트** 탭에서 작업 디렉터리와 로그인된 로컬 CLI(Claude, Codex, pi)를 선택한다.
2. **추가 요구사항**에 입력한 뒤 **직접 전송**을 누른다. 창에 답변이나 오류가 표시되고 에이전트가 MCP로 편집한 노드는 캔버스와 실행 프롬프트에 나타난다. 세션을 받은 뒤 문서를 저장하면 새 창에서도 후속 요청을 이어갈 수 있다. 파일에서 읽은 폴더는 직접 전송하기 전에 해당 창에서 확인한다. 경로를 직접 입력하면 Enter를 누르거나 입력란을 벗어날 때 적용된다.
3. 대화를 사람이 전달하려면 **컨텍스트와 함께 복사**를 누르고 해당 CLI 세션에 붙여넣는다. 첫 줄의 `PromptDAG documentId: <UUID>`와 MCP 주소로 현재 열린 문서를 찾는다. 작업 폴더, 파일 경로, 에이전트·세션, 선택한 노드와 입력 원문도 함께 복사된다. 복사만 하면 모델 호출은 발생하지 않는다.

직접 전송을 받은 로컬 프로세스는 마지막으로 확인한 변경 번호를 보내고 새 요청을 기다린다. 앱이 요청을 등록하면 기다리던 조회에 바로 응답한다. 대기 중이거나 실행 중인 요청은 창에서 취소할 수 있다. CLI 실행이 30분을 넘으면 앱이 해당 프로세스를 종료한다. 취소한 CLI가 종료된 뒤 같은 세션으로 다시 보낼 수 있다. 실행 중에 중단한 경우에는 캔버스나 파일에 이미 반영된 변경을 확인한 뒤 재시도한다.

루트 문서의 `documentId`는 UUID다. `workspace`에 작업 폴더(`directory`), 에이전트 종류(`agent`, claude·codex·pi), 선택한 에이전트가 발급한 `sessionId`를 보관한다.

| 동작 | 문서 고유번호 | 폴더·에이전트·세션 |
|---|---|---|
| 새 문서 또는 템플릿으로 시작 | 새 번호 발급 | 미할당 |
| 고유번호 없는 기존 파일 열기 | 열 때 발급, 다음 저장에 기록 | 기존 설정 복원 |
| 저장한 문서 다시 열기 또는 이동 | 파일의 번호 유지 | 저장한 설정 복원 |
| 기존 파일을 다른 이름으로 저장 | 사본에 새 번호 발급 | 폴더와 에이전트 유지, 사본의 세션 ID 초기화 |
| 폴더나 에이전트 변경 | 유지 | 세션 초기화 |
| 새 세션 시작 | 유지 | 폴더와 에이전트 유지, 세션 ID 초기화 |
| 첫 요청에 에이전트가 응답 | 유지 | 에이전트가 발급한 세션 ID 기록 |
| 다른 창에서 같은 문서를 열기 | 유지 | 현재 창 ID는 실행 중인 창을 선택할 때만 사용 |

## 에이전트 연결 (MCP)

앱이 켜져 있는 동안 MCP 서버가 도구와 사용 지침을 제공한다. 배포 앱은 `127.0.0.1:7438`, `pnpm dev`로 실행한 개발 앱은 `127.0.0.1:7440`을 기본으로 사용하므로 두 앱을 동시에 실행할 수 있다. `PROMPT_DAG_MCP_ADDR`로 주소를 지정하면 해당 주소를 사용한다.

복사문에 문서 고유번호가 있으면 `get_dag`에 `documentId`를 보내고, 수정 호출에는 같은 번호와 응답 최상위의 `version`을 `expectedVersion`으로 보낸다. 고유번호가 같은 창이 여러 개면 사용자가 확인한 `window`도 지정한다. 창 ID만 아는 기존 호출도 지원한다.

창을 직접 선택할 때는 `list_windows`에서 창을 찾고, 독립된 계획을 만들 때는 `open_window`로 새 창을 연다. 이후 모든 문서 도구와 `get_instructions`에 같은 `window` ID를 보낸다. 창이 하나일 때만 ID를 생략할 수 있다.

### Claude Code

플러그인 하나로 MCP 서버와 스킬이 같이 설치된다.

```sh
claude plugin marketplace add yoophi/prompt-dag
claude plugin install prompt-dag@prompt-dag --scope user
```

이 저장소 안에서는 설치하지 않아도 된다. `.mcp.json`은 개발 앱의 `7440` 포트에 연결하며, `.claude/skills/prompt-dag`가 이미 들어 있다.

### Codex

PromptDAG 앱을 실행한 뒤 Codex CLI에서 플러그인을 설치한다.

```sh
codex plugin marketplace add yoophi/prompt-dag
codex plugin add prompt-dag@prompt-dag
```

새 Codex 세션에서 “PromptDAG의 현재 계획을 읽어 줘”라고 하면 서버 지침에 따라 `get_instructions`와 `get_dag`를 호출한다.

### MCP 직접 연결

Codex에서 MCP 서버를 직접 등록하려면 다음 설정을 사용한다. 플러그인 설치와 직접 등록 중 하나를 고른다.

아래 예시는 배포 앱에 연결한다. 개발 앱에 직접 연결할 때는 URL의 포트를 `7440`으로 바꾼다.

```toml
# ~/.codex/config.toml
[mcp_servers.prompt_dag]
url = "http://127.0.0.1:7438/mcp"
```

```sh
# Claude Code에서 플러그인 없이 연결할 때
claude mcp add --transport http prompt-dag http://127.0.0.1:7438/mcp
```

### 지침이 전달되는 방식

지침의 원문은 `plugins/claude/skills/prompt-dag/SKILL.md` 하나다. 두 길로 에이전트에 닿는다.

- **서버**: 연결할 때 MCP `instructions`로 창을 정하고 `get_instructions`를 부르도록 안내하고, `get_instructions` 도구가 전문을 돌려준다. 스킬 형식을 모르는 에이전트도 받는다. 앱에 들어 있어서 도구와 지침의 버전이 어긋나지 않는다.
- **Claude Code 스킬**: 플러그인에 같은 파일이 스킬로 들어 있어, 사용자가 "dag에 표시"처럼 말하면 자동으로 켜진다.

### 도구

| 도구 | 하는 일 |
|---|---|
| `list_windows` | 열린 창의 ID·제목·파일 경로·노드 수를 확인한다 |
| `open_window` | 새 문서 창을 열고 ID를 받는다 |
| `focus_window` | `window`로 지정한 창을 맨 앞으로 가져오고 포커스를 준다 |
| `set_zoom_mode` | `mode`가 `fit_view`이면 창 크기가 바뀌어도 모든 노드가 보이게 계속 맞추고, `free`이면 사용자에게 맡긴다. 사용자가 직접 확대·이동하면 `free`로 돌아간다 |
| `close_all_windows` | 열린 창을 모두 닫는다. 저장하지 않은 창은 사용자에게 먼저 묻고, 거절하면 남는다. macOS에서는 앱이 계속 실행된다 |
| `get_instructions` | 이 도구들을 쓰는 지침 전문 |
| `set_title` | 문서 이름을 바꾼다. 창 제목과 편집기 위쪽에 보인다 |
| `set_workspace` | 에이전트가 만든 문서에 자기 작업 디렉터리·에이전트 종류·세션 ID를 채운다. 확인된 폴더로 취급해 에이전트 탭에서 바로 보낼 수 있다. 사용자가 정한 다른 폴더는 바꾸지 못한다 |
| `get_dag` | 사용자가 지금 보는 DAG와 앱이 합성한 실행 프롬프트를 읽는다. `format`으로 `markdown`(기본), `xml`, `checklist`를 고른다 |
| `set_run_mode` | `active`로 현재 창의 실행 보기를 시작하거나 끝낸다 |
| `report_run` | 실행 중인 창에서 `node`와 실패 사유(`reason`) 또는 선택한 분기(`branch`, 반복 선이면 `iteration`)를 보고한다. `get_dag`의 `runState`에서 읽을 수 있다 |
| `set_dag` | DAG 전체를 바꾼다. 캔버스에 바로 반영되고 사용자는 Cmd+Z로 되돌릴 수 있다 |
| `add_node`, `update_node`, `connect`, `remove` | 일부만 고친다. 나머지 노드의 위치와 선 모양은 그대로 둔다 |
| `update_edge` | 기존 선의 모양·경유점과 두 끝의 접속 면을 바꾼다. 캔버스에서는 선을 선택하고 양 끝의 원을 원하는 면으로 끈다. 방향키로 면을 고르고 더블클릭하면 자동 배치로 돌아간다 |
| `close_window` | 지정한 창 하나를 닫는다. 미저장 변경이나 작성 중인 입력이 있으면 이유를 반환하고, `confirm: true`로 사용자에게 폐기 여부를 묻는다 |
| `fit_view` | 현재 문서의 노드와 연결선 전체를 캔버스에 맞춘다 |

브라우저 페이지가 쓰지 못하도록 `Origin` 헤더가 붙은 요청은 거부한다.

## 문서 형식

기본은 YAML(`.dag.yaml`)이고, 파일 이름이 `.json`이면 같은 구조를 JSON으로 읽고 쓴다.

```yaml
version: 2
nodes:
  - id: implement
    title: 구현
    prompt: |-
      계획대로 구현한다.
      되돌아온 경우에는 직전 실패의 원인만 고친다.
    x: 0
    "y": 28
  - id: passed
    kind: condition
    title: 모두 통과?
    prompt: 실패가 하나도 없는지 판단한다.
    x: 240
    "y": 0
edges:
  - source: implement
    target: passed
  - source: passed
    target: implement
    branch: else
    back: true
    maxLoops: 3
    shape: step
```

- 좌표 키는 `"y"`처럼 따옴표를 쳐서 저장한다. YAML 1.1 명세가 따옴표 없는 `y`를 불리언으로 정의하기 때문이다(PyYAML은 그렇게 읽지 않지만 명세를 그대로 따르는 도구는 그럴 수 있다). 따옴표 없이 쓴 파일도 이 앱은 그대로 연다.
- 노드의 `kind`는 `task`(기본), `condition`, `subdag`(중첩 `dag`를 가진다), `context`, `note`(화면 메모, 선이 없고 프롬프트에 들어가지 않는다), `text`(`style`이 `title`·`body`·`caution`인 표시용 글, 역시 프롬프트에 들어가지 않는다)다. 문서 최상위 `title`은 문서 이름이다. `subdag`에 `each`(반복 대상)를 주면 안쪽 작업을 항목마다 반복하는 반복 묶음이 된다.
- 조건에서 나가는 선에는 `branch`(`then` 또는 `else`)가 있어야 한다. `back: true`는 앞 단계로 돌아가는 반복 분기이고, 그 밖의 순환은 거부된다. `maxLoops`로 반복 횟수 상한(1~100)을 둘 수 있고, 프롬프트에 '최대 N회'로 적힌다.
- 버전 1 파일(분기 값이 `yes`/`no`)도 그대로 열리고, 저장하면 버전 2가 된다.
- `shape`(`curve`, `straight`, `step`), `bend`, 노드의 `color`, 배경 `blocks`는 모양만 정하고 순서에는 영향이 없다.

## 개선 계획

이 프로젝트의 작업 계획은 `plans/improvement-plan.dag.yaml`에 DAG로 들어 있다. 앱의 `열기`로 열면 끝난 작업과 남은 작업, 그 의존 관계가 보인다.

## 구조

프런트엔드는 Feature-Sliced Design, 백엔드는 헥사고날 구조를 따른다.

- `apps/prompt-dag/src`: `app` → `pages/editor` → `features/edit-dag` → `entities/dag`(문서 모델, 프롬프트 합성, 노드·선 컴포넌트)
- `apps/prompt-dag/src-tauri/src`: `domain`(검증) · `application`(유스케이스와 포트) · `inbound`(Tauri 커맨드, MCP) · `infrastructure`(파일 저장, 웹뷰 알림)

## 검증

```sh
pnpm check-types
pnpm test     # vitest와 cargo test
pnpm build
```

Cargo 명령은 `cargo gc`로 실행한다(`cargo gc build`, `cargo gc test`, `cargo gc clippy` 등). 쓸 수 없게 된 빌드 산출물을 지워 `target/`이 커지지 않게 한다. `brew tap leostera/cargo-gc https://github.com/leostera/cargo-gc && brew install leostera/cargo-gc/cargo-gc` 또는 `cargo install cargo-gc --locked`로 설치한다.

`scripts/smoke.sh`는 앱을 실제로 빌드해 띄우고, MCP로 캔버스를 바꾼 뒤 창이 합성한 프롬프트가 돌아오는지 확인한다. 창이 뜨고, 변경을 받고, 프롬프트를 만드는 경로 전체를 본다. 다른 포트(`PROMPT_DAG_MCP_ADDR`, 기본 `127.0.0.1:7439`)를 쓰므로 앱이 켜져 있어도 돌릴 수 있다. Linux CI의 `scripts/window-clicks.py`는 가상 디스플레이에서 실제 창을 띄우고 `tauri-driver`로 노드 우클릭, 상태 변경, 드래그 선택을 확인한다. 저장 버튼으로 YAML을 쓴 뒤 빈 문서로 전환하고 다시 열어 노드와 선, 재저장한 파일까지 비교한다. 네이티브 파일 선택은 `window-e2e` 기능으로 빌드할 때만 환경변수 `PROMPT_DAG_E2E_DOCUMENT`의 임시 경로를 사용할 수 있다.

로컬에서 로그인된 세 CLI의 실제 세션 재개를 확인하려면 `cargo gc test --locked real_provider_ -- --ignored --nocapture`를 실행한다. 각 CLI가 임시 문서를 두 번 편집하므로 모델 사용량이 발생한다. 워커 연결 종료와 중복 처리 검사는 `python3 scripts/agent-worker-smoke.py target/debug/prompt-dag`로 실행한다.

CI는 PR마다 같은 명령과 `cargo fmt --check`, `cargo clippy -D warnings`, 스모크 테스트를 돌린다.
