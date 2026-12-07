# fixtures

데모 계정에 미리 넣는 예시 대화와, 관계 엔진 평가(`scripts/eval.ts`)의 기준이 되는 정답표입니다.

```text
fixtures
├── README.md
├── check.mjs                    # 포맷·id 검사 (node fixtures/check.mjs)
└── demo
    ├── conversations/<id>.json  # 대화 30개
    └── expected.json            # 정답표
```

## 데모 세트 개요

한 사람(3년차 백엔드 개발자)이 2026년 9~11월에 AI와 나눈 대화 30개입니다.

| 묶음 | 대화 | 내용 |
|---|---|---|
| 독서 기록 앱 (사이드 프로젝트) | c01 c03 c05 c12 c13 c14 c22 c24 c26 c30 | 기획, 가격 정책, 결제, 출시 준비 |
| 이직 준비 | c02 c06 c07 c16 c19 c23 c29 | 이력서, 기술 블로그, 면접 |
| SQL 스터디 | c08 c11 c17 c27 | 스터디 운영 (c11은 단톡방) |
| 교토 여행 | c09 c18 c20 c28 | 일정, 숙소 (c20은 단톡방) |
| 무관 | c04 c10 c15 c21 c25 | 어떤 대화와도 관계가 없어야 함 |

id는 시간 순서입니다(`c01`이 가장 이르고 `c30`이 가장 늦음).

## 단톡방 데모 (`demo-kakao/`)

`demo-kakao/conversations/k01~k08.json`은 같은 가상 인물의 대학 동기 단톡방("컴공 17 동기방", 2026-11-04~11-30, 송년회 준비)입니다. 형식은 아래 대화 파일과 같고 모든 메시지가 `MEMBER`입니다. 가상 인물이라 `authorAlias`에 가상의 이름(지호, 수민, 태윤, 하린)을 씁니다.

- 데모 보관함에는 함께 들어가지만(`npm run seed:demo`), 평가(`scripts/eval.ts`)와 정답표에는 넣지 않습니다.
- 심어 둔 변화: 장소(연남 숯불 → 합정 달밤), 회비(4만 → 5만원), 선물 상한(2만 → 3만원), 인원(6 → 5명). 미정: 2차 장소, 드레스코드, 케이크 예약.

## 대화 파일

`demo/conversations/<id>.json` 하나가 대화 하나입니다. 파일 이름과 `id`가 같습니다.

```json
{
  "id": "c05",
  "source": "DEMO",
  "title": "구독료 얼마 받지",
  "startedAt": "2026-09-12T21:10:00+09:00",
  "messages": [
    { "role": "USER", "content": "...", "sentAt": "2026-09-12T21:10:00+09:00" },
    { "role": "ASSISTANT", "content": "..." }
  ]
}
```

| 필드 | 필수 | 설명 |
|---|---|---|
| `id` | O | 데모 세트 안에서 유일한 대화 id |
| `source` | O | 항상 `"DEMO"` (Prisma `SourceKind.DEMO`) |
| `title` | O | 대화 목록에 보이는 제목. 같은 프로젝트라도 제목은 제각각 |
| `startedAt` | O | ISO 8601, KST(`+09:00`) |
| `messages[].role` | O | `USER` \| `ASSISTANT` \| `MEMBER` (Prisma `MessageRole`) |
| `messages[].authorAlias` | MEMBER면 O | 단톡방 참여자 가명. 본인은 `나`, 다른 사람은 `참여자1`, `참여자2` … 실명은 넣지 않음 |
| `messages[].content` | O | 메시지 본문 |
| `messages[].sentAt` | - | ISO 8601. 없으면 `startedAt` 기준 순서만 씀 |

배열 순서가 곧 `Message.seq`(0부터)입니다. 단톡방 대화(`c11`, `c20`)는 모든 메시지가 `MEMBER`입니다.

## 정답표

`demo/expected.json`

```json
{
  "relations": [
    { "type": "SUPERSEDES", "from": "c05", "to": "c12",
      "fromClaim": "월 3,900원 구독, 처음부터 유료", "toClaim": "월 구독에 7일 무료 체험 추가",
      "note": "근거 설명" }
  ],
  "flows": [{ "title": "독서 기록 앱", "conversations": ["c01", "..."] }],
  "openQuestions": [{ "question": "...", "askedIn": ["c08", "c27"] }],
  "resolvedQuestions": [{ "question": "...", "askedIn": "c05", "resolvedIn": "c14", "answer": "..." }],
  "decisions": [{ "topic": "가격 정책", "history": [{ "conversation": "c05", "decision": "..." }] }],
  "unrelated": ["c04", "..."],
  "hardNegatives": [{ "a": "c16", "b": "c17", "note": "..." }]
}
```

| 필드 | 설명 |
|---|---|
| `relations[]` | 심어 둔 관계. `type`은 Prisma `RelationType`. `from`은 이전 대화, `to`는 이후 대화 |
| `relations[].fromClaim` / `toClaim` | 주장 단위 관계(SUPERSEDES·CONTRADICTS·RESOLVES·REFINES)에서 양쪽 주장의 요약 |
| `relations[].note` | 관계를 판정할 수 있는 본문 근거 |
| `flows[]` | 프로젝트 단위 묶음. 대화는 시간 순서 |
| `openQuestions[]` | 끝까지 답이 나오지 않은 질문. `askedIn`은 그 질문이 나온 대화들(다시 언급된 대화 포함) |
| `resolvedQuestions[]` | 나중 대화에서 답이 나온 질문. 각각 `relations`의 RESOLVES와 짝 |
| `decisions[]` | 주제별 결정 이력(시간 순). `trace_topic` 평가 기준 |
| `unrelated` | 어떤 대화와도 관계가 생기면 안 되는 대화(오탐 확인용) |
| `hardNegatives[]` | 개념이 겹치지만 관계가 없어야 하는 쌍(오탐 확인용, 선택 필드) |

### 채점 규칙 (eval 기준)

- **관계 쌍 비교**는 `(type, from, to)`로 합니다. 엔진이 방향을 시간 순서로 정한다는 전제입니다.
- **SAME_PROJECT**: `relations`에는 제목만 봐서는 같은 프로젝트인지 알 수 없는 대표 쌍만 적었습니다. 같은 `flow` 안의 두 대화 사이에 엔진이 SAME_PROJECT나 CONTINUES를 더 만들어도 오탐으로 세지 않습니다. 다른 `flow`에 속한 두 대화를 잇거나 `unrelated` 대화를 잇는 관계는 오탐입니다.
- **CONTINUES**: 사용자가 "어제 하던 거", "지난번 얘기 이어서"처럼 이어간다고 직접 말한 쌍만 적었습니다.
- **SUPERSEDES와 CONTRADICTS의 구분**: 바꾼다는 말("~로 바꾸자", "지난번엔 ~였는데")이 있으면 SUPERSEDES, 없이 서로 어긋나면 CONTRADICTS입니다.
- 같은 쌍에 여러 유형이 맞을 때는 더 구체적인 유형 하나만 적었습니다(SUPERSEDES·CONTRADICTS·RESOLVES·REFINES > CONTINUES > SAME_PROJECT).
