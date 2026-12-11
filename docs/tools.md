# MCP 도구 계약

정의: [`server/src/mcp/contracts.ts`](../server/src/mcp/contracts.ts). 이 문서와 코드는 항상 같이 고칩니다.

- 모든 도구는 연결 토큰으로 인증하고, 토큰이 속한 작업 공간의 데이터만 다룹니다.
- 근거(`Evidence`)는 `대화 id + 메시지 순번 + 역할 + 인용문`입니다. 모든 관계·주장·답변은 근거를 함께 돌려줍니다.
- 같은 입력에는 같은 출력을 돌려줍니다. LLM이 관여하는 결과는 캐시에서 나옵니다.

## 도구 성격과 두 가지 연결

| 성격 | 뜻 | 도구 |
|---|---|---|
| `read` | 보관함을 읽기만 함 | `get_analysis_status`, `get_conversation_map`, `trace_topic`, `find_related`, `ask_wiki`, `list_open_threads`, `list_schedule`, `catch_up`, `list_commitments`, `list_proposals`, `get_page` |
| `stateless` | 보관함을 쓰지 않고 입력만으로 답함 | `analyze_pasted_chats` |
| `write` | 보관함을 바꿈 | `capture_conversation`, `analyze_conversations`, `decide_proposal`, `forget_conversation` |

- **빌더 에이전트 (심사·시연용 운영 엔드포인트)**: `read` + `stateless` 도구만 붙이고, 토큰은 **읽기 전용 데모 보관함**에 묶습니다. 누가 몇 번 불러도 보관함이 바뀌지 않으므로 같은 질문에 같은 답이 나옵니다. 혹시 쓰기 도구가 불려도 서버가 거절하고 "대화를 붙여 넣으면 즉석 분석한다"는 안내(`READ_ONLY_MESSAGE`)를 돌려줍니다.
- **개인 연결 (실사용)**: Claude·ChatGPT 같은 AI 클라이언트에 MCP 서버로 붙여 모든 도구를 씁니다. 대화가 끝날 때마다 `capture_conversation`으로 쌓이고 관계도가 자랍니다.

## 구현 상태 (2026-12-04)

| 도구 | 상태 | 비고 |
|---|---|---|
| `analyze_pasted_chats` | ✅ | 카카오톡·JSON·일반 텍스트. 흐름마다 위키 초안(`wikiDrafts`)도 돌려준다. 단톡방 8일치(대화 8개) 첫 분석 약 25초 (추출 10 · 개념 묶기 5 · 판정 6 · 흐름 이름 5), 같은 입력 재요청은 캐시로 1초. 측정: `npm run time:paste -- <파일>` |
| `get_analysis_status`, `get_conversation_map`, `trace_topic`, `list_open_threads`, `list_schedule`, `catch_up`, `list_commitments` | ✅ | LLM 없음 (저장된 분석 결과만 읽음). `list_schedule`과 글자 그림(`mapText`, `timelineText`)은 서버 0.3.2부터, `catch_up`·`list_commitments`는 0.3.3부터 |
| `find_related`, `ask_wiki` | ✅ | 후보 찾기는 글자 겹침, 모순 판단·답변 문장만 LLM (캐시) |
| `capture_conversation`, `analyze_conversations`, `forget_conversation` | ✅ | 개인 연결용. 분석은 뒤에서 작업(jobs)으로 돌고 `get_analysis_status`로 확인. 읽기 전용 보관함에서는 `READ_ONLY_MESSAGE`로 거절. 확인: `npm run check:write` |
| `list_proposals`, `decide_proposal`, `get_page` | ✅ | 위키. 흐름 하나 = 문서 하나. 본문(유효한 결정·바뀐 이력·안 풀린 것·해결·모순·관련 대화)은 분석 결과로 코드가 만들고 문장마다 인용 [n], 개요는 흐름 요약(캐시). 분석이 끝나면 새 문서/갱신 제안이 올라오고 승인해야 반영. 데모 보관함은 시드할 때 흐름마다 올라온 제안을 모두 승인해 둔다 (그래서 데모에서 `list_proposals`는 보통 빈 목록이다). `get_page`는 제목 일부나 주제어("가격")로도 찾는다 |

- 엔드포인트: `POST /mcp` (Streamable HTTP, 상태 없음). 인증은 `Authorization: Bearer <토큰>` 또는 `x-api-key`.
- 시연 시나리오 확인: `npm run scenario -- --repeat=3` (기본 `http://localhost:3000/mcp`, `--url=`로 배포 주소). 시나리오 전체를 MCP 클라이언트로 부르고 응답이 회차마다 같은지 비교합니다.
- 다시 분석해도 기록·흐름 id는 유지된다 (기록 = 대화+순번+유형+문장, 흐름 = 가장 이른 대화에서 만든 고정 id). 그래서 승인된 문서의 인용이 끊기지 않고, 문장이 바뀐 기록만 인용에서 빠진다.
- 관계 판정은 대화 쌍마다 관계 유형 하나와 함께 **기록 단위 변화**(`claimUpdates`: 결정 변경, 질문 해결, 할 일 완료, 같은 질문 반복)를 따로 돌려준다. 관계가 "이어감"이어도 그 안에서 끝난 할 일·풀린 질문이 열린 목록에서 빠진다.
- 즉석 분석은 하루 LLM 사용액이 `LLM_DAILY_BUDGET_USD`(서버 0.2.0 기본 15달러, 이전 5달러)를 넘으면 멈추고 안내 문구를 돌려줍니다. 캐시에 있는 입력은 계속 됩니다. 보관함 질문의 답변 문장(`answer`, `find_conflicts`)은 호출 한 번짜리라 상한의 1.5배까지 답합니다 (0.2.0부터). 오늘 사용액은 `npm run budget:today`로 봅니다. 개발 중 평가·측정도 같은 합계에 잡히므로, 평가를 여러 번 돌린 날은 `LLM_DAILY_BUDGET_USD=7 npm run eval`처럼 그 실행에만 올립니다.

## 응답 형식 (압축 응답)

빌더 에이전트는 도구 응답의 앞부분(약 5천 자)만 모델에 넣는다 (12/5 Playground에서 확인. 에이전트 하네스의 "도구 결과 상한"을 6만으로 올려도 같았다). 그래서 서버는 기본으로 **4,500자 이내의 압축 텍스트**를 돌려준다 (`server/src/mcp/compact.ts`).

- 내부 id(흐름 id 제외), 확신도, ISO 시각, 출처 종류를 뺀다. 대화 참조는 "제목 (월/일)", 근거는 첫 인용 하나.
- 날짜는 한국 날짜(YYYY-MM-DD)로 줄인다 (서버 0.2.1. 이전에는 UTC 날짜를 잘라 한국 오전 9시 전 대화가 하루 앞당겨졌다).
- 도구마다 중요한 항목을 앞에 둔다. 넘치면 덜 중요한 목록의 뒤쪽부터 덜어 내고 개수를 `생략`에 남긴다.
  - 즉석 분석: 답 → 공지 초안 → 결정 → 열린 질문 → 모순 순으로 남기고, 관계 목록·대화 목록·해결된 항목부터 덜어 낸다. 위키 초안은 압축 응답에 넣지 않는다 (서버 0.2.0). 관계 유형별 개수는 `relationCounts`로 항상 남긴다.
  - 관계도: 결정 변경·모순·해결 관계를 같은 프로젝트 관계보다 먼저 남긴다.
  - 위키 문서: 본문 전체 + 남는 만큼 인용.
  - 글자 그림(`mapText`, `timelineText`)과 공지 초안(`notice`)은 그대로 옮겨 쓰는 글이라 자르지 않고 맨 앞쪽에 둔다 (서버 0.3.2).
- 결정적이라 재실행해도 같은 응답이다.
- 아래의 전체 출력(구조화 결과)은 요청 헤더 `x-afterchat-output: full`일 때 돌려준다 (시나리오·검증 스크립트가 쓴다).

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

### `analyze_pasted_chats`
채팅에 붙여 넣은 대화들을 **원문 저장 없이** 그 자리에서 분석합니다. `text`에 **예시 단톡방 이름**(`sample:club-trip`, `sample:team-chat`)을 넣으면 서버에 들어 있는 예시 원문(`server/src/demo/samples.ts`, `fixtures/paste`와 같음)을 분석합니다. 원문 대신 **공개 원문 파일 주소** 하나(`raw.githubusercontent.com`, `gist.githubusercontent.com`, `github.com/…/blob/…`)를 `text`에 넣으면 서버가 그 원문을 불러와 분석합니다 (서버 0.2.0부터, `server/src/capture/fetch-url.ts`). 에이전트가 긴 원문을 옮겨 적지 않아도 되고, 같은 주소는 늘 같은 원문이라 결과도 같습니다. https, 허용 호스트, 쿼리 없는 주소, 1MB(받는 도중 셈), 10초 제한이 있고 다른 곳으로 넘기는 응답은 거절합니다. 같은 주소는 10분(커밋 SHA로 고정된 주소는 계속) 메모리에 두고 다시 씁니다. 분석 결과(요약과 짧은 인용)는 같은 입력에 같은 답을 주기 위해 LLM 캐시에 `paste:` 구분으로 남고, 30일이 지나면 서버가 지웁니다 (시작할 때와 하루 한 번). 보관함이 없는 사람도, 심사위원도 자기 대화로 바로 써 볼 수 있는 경로입니다.

- 입력: `text`, `selfName`(카카오톡 본인 이름), `question`(대화에 대해 묻는 말. 선택)
- **기억 찾기**: `question`을 주면 `answer`에 답한다 (예: "회비 얼마로 하기로 했지?"). 정리된 기록과 질문에 겹치는 원문 메시지를 근거로 삼고, 그 결정이 나중에 바뀌었는지, 관련된 일이 아직 안 끝났는지도 함께 말한다. 기록에 없으면 없다고 답하고 `confident: false`.
- **긴 대화**: 원문은 200,000자까지 받는다. 분석은 본문 40,000자까지 한다.
  - 카카오톡: 넘으면 날짜가 오래된 쪽부터 빼고 최근 부분만 분석한다. 12번 넘게 나뉘면 이어 붙였을 때 가장 짧은 이웃끼리 묶어 12개로 만든다.
  - 직접 적은 대화·내보내기 JSON: 대화가 12개를 넘으면 앞의 12개만 쓰고, 그래도 40,000자를 넘으면 앞쪽 대화(하나뿐이면 앞쪽 메시지)부터 뺀다 (서버 0.2.0부터).
  - 무엇을 뺐는지는 `notes`에 적는다.
- **이름**: 카카오톡 내보내기의 참여자 표시 이름은 분석과 캐시에서 가명(참여자1…)으로 바꾸고, 결과를 돌려줄 때 원래 이름으로 되돌린다. 질문에 나온 이름("서진이가…")도 가명으로 바꿔 찾는다. 본문 속 줄임 이름이나 대화에 없는 사람 이름, 카카오톡이 아닌 형식의 이름은 바꾸지 않는다.
- **숫자**: 전화번호와 계좌·카드번호처럼 보이는 숫자(하이픈으로 이은 10~16자리 등)는 분석 전에 `[전화번호]`, `[계좌번호]`로 가리고 되돌리지 않는다.
- **비었거나 너무 긴 입력**: `text`는 스키마상 선택 항목이다 (필수로 두면 빌더가 서버에 오기 전에 검증 오류를 그대로 보여 준다). 비었거나 20만 자를 넘으면 서버가 "질문과 관련된 날짜 구간만 붙여 달라"는 안내를 돌려준다.
- 받는 형식: 카카오톡 대화 내보내기(모바일 txt, PC·Mac csv), ChatGPT·Claude 내보내기 JSON, 또는 아래처럼 직접 적은 대화. 한 번에 대화 12개까지(넘으면 앞의 12개와 안내).
  ```
  제목: 가격 정책 고민
  날짜: 2026-11-03
  나: 월 구독으로 갈까?
  AI: 월 구독이 무난합니다.
  ---
  나: 연 구독으로 바꾸자
  ```
- 출력: `answer`(질문을 줬을 때), `conversations`, `flows`, `relations`, `decisions`(지금 유효한 결정과 대체된 이전 결정), `conflicts`, `open`, `resolved`, `notes`, `schedule`(대화에 나온 날짜, `list_schedule`과 같은 모양, 서버 0.3.2), `catchUp`(`since`·`days`를 줬을 때, 서버 0.3.3), `commitments`(`byPerson: true`일 때, 서버 0.3.3), `notice`, `wikiDrafts`, `stored: false`
- **공지 초안** (`notice`, 서버 0.2.0): 단톡방에 그대로 올릴 글. 제목 줄 + 정해진 것(바뀐 결정을 먼저, 날짜와 바로 앞 결정) + 확인이 필요한 것(모순) + 아직 안 정한 것(질문) + 맡은 일(할 일). LLM 없이 분석 결과로만 만들어(`server/src/views/notice.ts`) 같은 입력이면 같은 글이다. 최대 1,500자, 정리할 것이 없으면 null. 압축 응답에서는 `answer` 다음 맨 앞에 두고 자르지 않으며, 같은 내용의 긴 글인 `wikiDrafts`는 뺀다.
- 카카오톡 단톡방은 6시간 이상 끊기면 다른 대화로 나눠 관계를 찾습니다. 분석에는 `참여자N` 가명만 쓰고, 응답에서는 원래 이름으로 되돌립니다. 하루치 대화(나뉘지 않은 대화 하나)는 대화 사이 관계가 없으므로 결정·할 일·질문만 나옵니다.
- 같은 텍스트를 다시 보내면 캐시 덕에 같은 결과가 나옵니다.

## 관계

### `get_conversation_map`
관계도를 돌려줍니다. `flowId` 없이 부르면 흐름 목록과 전체 관계, 있으면 그 흐름 안의 대화와 관계만.

- 입력: `flowId`, `relationTypes`(필터)
- 출력: `mapText`, `flows`, `conversations`(소속 흐름 포함), `relations`, `unlinkedConversations`
- `mapText` (서버 0.3.2): 관계도를 글자로 그린 것. 흐름마다 대화 수·기간, 관계 수(결정 바뀜·어긋남·해결·구체화·이어짐), 안 풀린 것 수, 지금 결정 하나. `flowId`를 주면 그 흐름의 대화를 시간순으로 늘어놓고 앞 대화에서 들어오는 가장 중요한 관계를 붙인다. LLM 없이 만들어(`server/src/views/text-art.ts`) 같은 보관함이면 글자 하나까지 같다. 에이전트는 코드 블록에 그대로 옮긴다.
  ```
  관심 지도 · 대화 38개 · 흐름 5개
  나
  ├─ 책갈피 독서 앱 개발 · 대화 10 · 9/3~11/28
  │    결정 바뀜 2 · 어긋남 1 · 해결 1 · 구체화 1 · 안 풀린 것 11
  │    지금: 월 구독은 없애고 연 구독 29,000원 하나만 두기로 했다.
  ├─ 컴공 17 동기 송년회 · 대화 8 · 11/4~11/30
  …
  └─ 흐름에 묶이지 않은 대화 5개
  ```

### `trace_topic`
하나의 주제·결정이 여러 대화에 걸쳐 바뀐 흐름을 시간순으로 돌려줍니다.

- 입력: `topic`(예: "가격 정책")
- 출력: `current`(지금 유효한 결정), `timelineText`, `timeline`(시각, 주장, 이전 항목과의 관계, 바뀐 이유)
- `timelineText` (서버 0.3.2): 바뀐 순서를 글자로 그린 것. 바뀐 자리에 "↓ 결정 바뀜", 지금 결정에 "← 지금", 안 정한 질문에 "(아직 안 정함)".
  ```
  독서 앱 가격 정책 · 바뀐 순서
  9/12  수익 모델은 광고 대신 구독으로 하고 가격은 월 구독 3,900원, 무료 체험 없…
     ↓ 결정 바뀜
  10/3  월 3,900원은 그대로 두고 7일 무료 체험을 추가하기로 했다.
  11/8  본문에는 가격 대신 "7일 무료 체험 후 구독" 정도만 적기로 했다.
     ↓ 결정 바뀜
  11/20 월 구독은 없애고 연 구독 29,000원 하나만 두기로 했다.  ← 지금
  ```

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

### `list_schedule`
대화에 나온 약속·마감·출발일을 날짜순으로 돌려줍니다 (서버 0.3.2, `server/src/views/schedule.ts`). LLM을 부르지 않고 지금 유효한 기록 문장에서 날짜를 읽습니다.

- 입력: `flowId`(선택)
- 출력: `asOf`(기준 날짜 = 대화의 마지막 날짜), `upcoming`, `past`. 항목마다 `date`, `until`(기간 끝), `when`("12/19(토) 저녁 7시"), `claim`(기록과 근거), `flow`(흐름 제목), `overdue`(기준 날짜보다 앞선 할 일인데 끝났다는 기록이 없음)
- 읽는 규칙: "12월 19일", "12/15"처럼 달이 있는 날짜를 먼저 쓰고, "11월 27일부터 30일까지", "13일~14일"은 기간으로 읽는다. 달 없이 "13일 오전 7시", "12일에"만 쓴 날짜는 결정·할 일·질문에서만 읽고, 같은 흐름에 달과 함께 쓴 같은 날이 있으면 그 달로, 없으면 대화 날짜 이후 처음 오는 그날로 본다. "7일 무료 체험", "1박 2일", "12일, 19일 둘 다 가능"은 날짜로 읽지 않는다. 원문에 쓴 요일이 달력과 다르면 요일을 붙이지 않는다.
- **오늘이 아니라 대화의 마지막 날짜를 기준으로** 다가오는 것과 지난 것을 나눈다. 심사일이 달라도 같은 답이 나온다.

### `catch_up`
어떤 날짜 이후에 달라진 것만 모아 돌려줍니다 (서버 0.3.3, `server/src/views/catchup.ts`). "안 읽은 메시지 요약"이 아니라 그 사이 **바뀐 결정**을 찾는 도구입니다. LLM을 부르지 않습니다.

- 입력: `since`("11/20", "11월 20일", "2026-11-20"), `days`(since 대신 최근 N일), `topic`(주제 낱말로 흐름 하나만), `flowId`. 둘 다 없으면 마지막 대화 날짜까지 최근 7일.
- 출력: `since`, `asOf`, `conversationCount`, `changed`(전 → 지금. "전"은 그 날짜 전에 알던 결정 중 지금 결정과 가장 비슷한 것), `decided`(새로 정한 것), `resolved`(풀린 질문·끝난 할 일), `opened`(새로 생긴 질문·할 일), `conflicts`, `upcoming`(다가오는 일정 5개), `catchUpText`(답에 그대로 옮기는 글자 정리)
- 연도 없는 날짜는 대화의 마지막 날짜의 연도로 보고, 그보다 두 달 넘게 뒤면 전해로 본다. 기준은 오늘이 아니라 대화의 마지막 날짜다.

### `list_commitments`
사람별 약속 장부: 누가 무엇을 맡았고 끝냈는지 (서버 0.3.3, `server/src/views/commitments.ts`). LLM을 부르지 않습니다.

- 입력: `person`(한 사람만), `topic`(주제 낱말로 흐름 하나만), `flowId`
- 출력: `asOf`, `people`(사람마다 `open`·`overdue`·`done`과 항목: `task`, `state`(OPEN·OVERDUE·DONE), `saidAt`, `due`, `doneBy`(끝났다는 기록), `doneAt`), `ledgerText`(답에 그대로 옮기는 장부)
- 맡은 사람: 기록 문장이 대화에 나온 이름으로 시작하면("지호가 …", "참여자3: …") 그 사람, AI와 나눈 대화의 할 일은 "나", 그 밖에는 근거 메시지를 쓴 사람. 끝남은 분석에서 해결(RESOLVED)된 할 일이고, 기한(일정과 같은 규칙으로 읽음)이 지났는데 끝났다는 기록이 없으면 기한 지남. 더 새 기록으로 바뀐 할 일은 뺀다.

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

### 데이터 처리 (서버 안내문 `instructions`에도 같은 내용)

| 데이터 | 보관 기간 | 저장 위치 | 삭제 방법 |
|---|---|---|---|
| 붙여 넣은 대화 원문 | 저장 안 함 | - | - |
| 붙여 넣은 대화의 분석 결과 (요약, 짧은 인용) | 30일 | Neon PostgreSQL (싱가포르) `llm_cache` | 30일 뒤 자동 삭제 |
| 보관한 대화와 거기서 나온 기록·관계·위키 근거 | 사용자가 지울 때까지 | Neon PostgreSQL (싱가포르) | `forget_conversation` |
| 데모 보관함 | 고정 (가상 인물 예시) | Neon PostgreSQL | 읽기 전용 |

- 분석 내용은 Anthropic Claude API로 전송된다. 카카오톡 참여자 실명은 분석 전에 가명(참여자1, 참여자2…)으로 바뀌고, 결과를 사용자에게 돌려줄 때만 원래 이름으로 되돌린다 (이름 표는 저장하지 않는다). 전화번호·계좌번호처럼 보이는 숫자는 분석 전에 가린다.
- 도구 설명에는 기능과 사용 시점만 적는다. 다른 도구를 먼저 부르게 하거나 사용자 요청 없이 저장하게 하는 문구는 넣지 않는다 (`test/tool-descriptions.test.ts`가 숨김 문자·인코딩 문자열·유도 문구를 검사).

### `forget_conversation`
보관된 대화를 지웁니다. 그 대화에서 나온 주장·관계·근거도 함께 지워지고, 근거를 잃은 위키 문서 목록을 돌려줍니다.

- 입력: `conversationId`
- 출력: `deleted`, `removedClaims`, `removedRelations`, `affectedPages`

## 시연 시나리오와 도구 호출 순서

심사위원이 운영 엔드포인트로 그대로 따라 할 시나리오는 한곳에만 적는다: [`docs/contest/scenarios.json`](contest/scenarios.json). 기획서, 시연 영상, `npm run check:endpoint`가 모두 이 목록을 쓴다.

| 시나리오 | 입력 | 도구 (인자) |
|---|---|---|
| S1 | "요즘 내가 관심 가졌던 것들 한번 정리해줘" | `get_conversation_map` (인자 없음) |
| S2 | "한동안 관심 있다가 흐지부지된 거 있어?" | `list_open_threads` (인자 없음) |
| S3 | "독서 앱 가격 정책이 어떻게 바뀌었어?" | `trace_topic` (topic="독서 앱 가격 정책") |
| S4 | "독서 앱을 안드로이드부터 출시하려는데 괜찮을까?" | `find_related` (conflicts) |
| S5 | "동기 송년회 회비 얼마로 정했지?" | `ask_wiki` |
| S6 | AI 대화 원문(`fixtures/paste/ai-workout.txt`) + "운동 일정 지금 어떻게 돼?" | `analyze_pasted_chats` (text=원문, question) |
| S7 | "예시 동아리 단톡방에서 회비 얼마로 하기로 했어?" | `analyze_pasted_chats` (text=`sample:club-trip`, question=문장 전체) |
| S8 | 팀플 단톡방 원문(`fixtures/paste/team-chat.txt`) + "DB 뭐로 하기로 했지?" | `analyze_pasted_chats` (text=원문, question) |
| S9 | "예시 동아리 단톡방 내용으로 단톡방에 올릴 공지 써줘" | `analyze_pasted_chats` (text=`sample:club-trip`, question 없음) → `notice`를 그대로 |
| S10 | "예시 동아리 단톡방에서 정한 거, 바뀐 거, 아직 안 정한 거 정리해줘" | `analyze_pasted_chats` (text=`sample:club-trip`) |
| S12 | "다가오는 일정 있어?" | `list_schedule` (인자 없음, 서버 0.3.2) |
| S13 | "11/20 이후로 뭐 바뀌었어?" | `catch_up` (since="11/20", 서버 0.3.3) |
| S14 | "송년회에서 누가 뭐 하기로 했어?" | `list_commitments` (topic="송년회", 서버 0.3.3) |
| S11 | "안녕, 뭘 할 수 있어?" | 도구 없음 (고정 안내문) |

S7·S9·S10·S7-url은 서버 0.2.0 이상(예시 단톡방 이름, 공지 초안), S1·S6은 0.2.1(한국 날짜), S1·S2는 지시문 v2.2가 필요하다 (`scenarios.json`의 `needs`). 0.1.x로 제출하면 S7-paste(원문 붙여 넣기)를 쓴다. 모두 `read`/`stateless`라 몇 번을 반복해도 보관함이 바뀌지 않는다. 번호는 설계 0004에서 기획서 순서(관심 흐름 → 내 대화 → 단톡방)에 맞춰 새로 매겼다. 12/11 저녁 이전의 `endpoint-results` 파일은 옛 번호다.

위키 제안 **승인**(`decide_proposal`)과 대화 저장은 보관함을 바꾸므로 운영 엔드포인트에서 하지 않는다. 공모전 기획서와 시연 영상에도 넣지 않는다 (심사위원이 엔드포인트로 확인할 수 없는 기능은 "기획과 실행의 일치"에서 불리하다).
