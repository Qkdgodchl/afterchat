# MCP 도구 계약

정의: [`server/src/mcp/contracts.ts`](../server/src/mcp/contracts.ts). 이 문서와 코드는 항상 같이 고칩니다.

- 모든 도구는 연결 토큰으로 인증하고, 토큰이 속한 작업 공간의 데이터만 다룹니다.
- 근거(`Evidence`)는 `대화 id + 메시지 순번 + 역할 + 인용문`입니다. 모든 관계·주장·답변은 근거를 함께 돌려줍니다.
- 같은 입력에는 같은 출력을 돌려줍니다. LLM이 관여하는 결과는 캐시에서 나옵니다.

## 공통 값

| 이름 | 값 |
|---|---|
| 관계 유형 | `CONTINUES` 이어감, `SUPERSEDES` 결정 변경, `CONTRADICTS` 모순, `RESOLVES` 해결, `REFINES` 구체화, `SAME_PROJECT` 같은 프로젝트 |
| 주장 유형 | `DECISION` 결정, `IDEA` 아이디어, `TODO` 할 일, `QUESTION` 질문, `FACT` 사실 |
| 주장 상태 | `ACTIVE` 유효·열림, `SUPERSEDED` 대체됨, `RESOLVED` 해결됨 |

## 수집

### `capture_conversation`
지금 대화를 보관함에 저장합니다. 대화가 끝날 때 AI 클라이언트가 호출합니다.

- 입력: `messages`(역할·내용, 필수), `title`, `externalId`, `analyze`(기본 true)
- 출력: `conversationId`, `duplicate`(이미 보관된 대화), `stored`(자동 보관이 꺼져 있으면 false), `jobId`

## 분석

### `analyze_conversations`
보관된 대화의 개념·주장 추출, 관계 판정, 흐름 묶기를 예약합니다.

- 입력: `conversationIds`(생략하면 아직 분석하지 않은 전체)
- 출력: `jobId`, `queuedConversations`, `alreadyAnalyzed`

### `get_analysis_status`
분석 진행 상황과, 끝났다면 결과 요약(흐름 수, 관계 유형별 수, 주장 유형별 수, 열린 질문 수)을 돌려줍니다.

- 입력: `jobId`(생략하면 작업 공간 전체)

## 관계

### `get_conversation_map`
관계도를 돌려줍니다. `flowId` 없이 부르면 흐름 목록과 전체 관계, 있으면 그 흐름 안의 대화와 관계만.

- 입력: `flowId`, `relationTypes`(필터)
- 출력: `flows`, `conversations`(소속 흐름 포함), `relations`, `unlinkedConversations`

### `trace_topic`
하나의 주제·결정이 여러 대화에 걸쳐 바뀐 흐름을 시간순으로 돌려줍니다.

- 입력: `topic`(예: "가격 정책")
- 출력: `current`(지금 유효한 결정), `timeline`(시각, 주장, 이전 항목과의 관계, 바뀐 이유)

### `find_related`
지금 대화 내용과 이어지는 과거 대화를 찾고, 과거의 유효한 결정과 어긋나면 알려 줍니다.

- 입력: `text`, `limit`(기본 5)
- 출력: `related`(대화, 이어지는 이유, 관련 주장), `conflicts`(어긋나는 결정과 설명)

## 활용

### `ask_wiki`
보관된 대화와 위키를 근거로 답합니다. 답변 안의 `[1]`, `[2]`가 `citations`와 대응합니다.

- 입력: `question`
- 출력: `answer`, `citations`, `confident`(근거가 부족하면 false)

### `list_open_threads`
아직 열려 있는 할 일·질문과, 최근 다른 대화에서 해결된 항목을 돌려줍니다.

- 입력: `types`(`TODO`, `QUESTION`), `flowId`
- 출력: `open`, `recentlyResolved`(해결된 주장과 해결한 주장)

## 위키

### `list_proposals`
위키 제안 목록. 제안은 사용자가 수락해야 문서에 반영됩니다.

- 입력: `status`(기본 `PENDING`), `limit`(기본 10)
- 출력: `proposals`(종류, 제목, 이유, 초안, 대상 문서, 근거)

### `decide_proposal`
제안을 수락하거나 기각합니다. 수락할 때 제목·본문을 고칠 수 있습니다. 제안 이후 대상 문서가 바뀌었으면 `STALE`이 되고 반영되지 않습니다.

- 입력: `proposalId`, `decision`(`accept` / `reject`), `edits`
- 출력: `status`, `pageId`, `pageVersion`

### `get_page`
위키 문서와 본문 인용(각 부분이 어느 주장에서 왔는지)을 돌려줍니다.

- 입력: `pageId` 또는 `title`

## 관리

### `forget_conversation`
보관된 대화를 지웁니다. 그 대화에서 나온 주장·관계·근거도 함께 지워지고, 근거를 잃은 위키 문서 목록을 돌려줍니다.

- 입력: `conversationId`
- 출력: `deleted`, `removedClaims`, `removedRelations`, `affectedPages`

## 시연 시나리오와 도구 호출 순서

1. "내 대화들 정리해줘" → `get_analysis_status` → `get_conversation_map`
2. "가격 정책 흐름 보여줘" → `trace_topic`
3. "아직 안 풀린 질문 있어?" → `list_open_threads`
4. 새 대화에서 가격 이야기 → `find_related` (어긋나면 `conflicts`)
5. "이 프로젝트 위키로 정리해줘" → `list_proposals` → `decide_proposal` → `get_page`
