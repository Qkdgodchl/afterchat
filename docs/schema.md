# 데이터 스키마 (초안)

스키마 정의: [`server/prisma/schema.prisma`](../server/prisma/schema.prisma)
PostgreSQL + Prisma 6. pgvector 확장과 `vector(384)` 열은 의미 검색용으로 만들어 두었지만 **지금 코드는 쓰지 않습니다** (비교할 대화 쌍은 개념 겹침 점수로 고릅니다). 운영 DB는 관리형 Postgres(Neon)이고, 앱은 풀러 주소(`DATABASE_URL`), 마이그레이션은 직접 연결 주소(`DIRECT_URL`)를 씁니다.

## 층 구조

데이터는 아래에서 위로 쌓입니다. 아래 층은 위 층을 모르고, 위 층의 모든 내용은 아래 층의 원문까지 거슬러 올라갑니다.

| 층 | 모델 | 반영 방식 |
|---|---|---|
| 위키 | `WikiPage`, `WikiPageVersion`, `PageCitation`, `Proposal`, `ProposalClaim` | 사용자 승인 |
| 관계 | `LinkCandidate`, `ConversationRelation`, `RelationEvidence`, `Flow`, `FlowMember` | 자동 |
| 추출 | `Concept`, `ConceptMention`, `Claim`, `ClaimSource` | 자동 |
| 원문 | `Conversation`, `Message`, `ImportBatch` | 사용자가 저장을 요청할 때 |
| 운영 | `User`, `Workspace`, `Membership`, `Connection`, `Job` | |

```mermaid
erDiagram
    Conversation ||--o{ Message : has
    Conversation ||--o{ Claim : yields
    Conversation ||--o{ ConceptMention : mentions
    Concept ||--o{ ConceptMention : in
    Concept ||--o{ Concept : parent
    Claim ||--o{ ClaimSource : quotes
    Message ||--o{ ClaimSource : from
    Conversation ||--o{ ConversationRelation : from_to
    Claim ||--o{ ConversationRelation : from_to
    ConversationRelation ||--o{ RelationEvidence : quotes
    Flow ||--o{ FlowMember : groups
    Conversation ||--o{ FlowMember : in
    Flow ||--o{ WikiPage : basis
    WikiPage ||--o{ WikiPageVersion : versions
    WikiPageVersion ||--o{ PageCitation : cites
    Claim ||--o{ PageCitation : cited
    Proposal ||--o{ ProposalClaim : uses
    Proposal ||--o{ WikiPageVersion : creates
```

## 원문

- **`Conversation`**: 세션 하나, 또는 카카오톡 채팅방의 한 구간. `contentHash`가 작업 공간 안에서 유일해서 같은 대화를 다시 넣어도 저장되지 않습니다.
- **`Message`**: `seq`로 순서를 지킵니다. 단톡방처럼 사람이 여럿이면 `authorAlias`에 가명만 저장하고 실명은 저장하지 않습니다.
- **`ImportBatch`**: 내보내기 파일을 한 번 올린 단위. 가져온 대화 수와 중복으로 건너뛴 수를 기록합니다.
- **삭제**: 대화를 지우면(`forget_conversation`) 메시지, 주장, 개념 등장, 관계, 근거가 함께 지워집니다. 위키 문서의 인용(`PageCitation`)도 지워지므로, 근거를 잃은 문서는 다시 확인이 필요하다고 표시합니다.

## 추출

- **`Concept`** (개념 층): `type`은 고정 목록이 아니라 자동 유도된 문자열입니다. `parentId`로 상위 개념을 가리켜 "월 구독 → 가격 정책" 같은 계층을 만듭니다. 이 부분이 AutoSchemaKG식 스키마 유도를 담는 자리입니다.
- **`ConceptMention`**: 어떤 대화에 어떤 개념이 얼마나 비중 있게(`salience`) 나왔는지. 관계 후보를 고르는 재료입니다.
- **`Claim`**: 한 문장 단위 기록. 유형은 결정·아이디어·할 일·질문·사실 5가지로 고정합니다.
  - `status`는 관계 판정 결과로 바뀝니다. 다른 대화가 결정을 바꾸면 `SUPERSEDED`, 질문에 답이 나오면 `RESOLVED`.
  - `list_open_threads`는 `status = ACTIVE`인 할 일과 질문을 조회합니다.
- **`ClaimSource`**: 주장의 근거가 된 메시지와 그 안의 문자 위치, 인용문.

## 관계

- **`LinkCandidate`**: 판정 전 대화 쌍. 공유 개념 수와 의미 유사도로 점수를 매깁니다. 항상 `A < B` 순서로 저장해 쌍이 한 번만 생깁니다. `judgedVersion`이 현재 버전과 같으면 다시 판정하지 않습니다.
- **`ConversationRelation`** (대화 관계 층): 6가지 고정 유형입니다. 방향은 시간 순서(이전 → 이후)입니다.
  - 이어감·같은 프로젝트는 대화 단위, 결정 변경·모순·해결·구체화는 `fromClaimId`/`toClaimId`로 주장 단위까지 가리킵니다.
  - 자동으로 반영되고, 사용자가 틀렸다고 하면 지우지 않고 `DISMISSED`로 남깁니다. 다시 판정해도 같은 관계가 살아나지 않게 하기 위해서입니다.
- **`RelationEvidence`**: 관계 판정의 근거가 된 원문 구간.
- **`Flow`** (흐름): 관계를 따라 묶은 프로젝트·주제 단위. `FlowMember`로 대화를 담습니다.

## 위키

- **`WikiPage`** / **`WikiPageVersion`**: 문서와 버전. 버전마다 어떤 제안으로 만들어졌는지(`proposalId`) 남습니다.
- **`PageCitation`**: 본문의 어느 부분이 어떤 주장에서 왔는지. 주장 → 원문 구간으로 이어져, 문서의 모든 문장이 원문까지 거슬러 올라갑니다.
- **`Proposal`**: 문서 생성·갱신·병합·모순 확인 요청. `baseVersion`과 현재 문서 버전이 다르면 `STALE`로 바꿔 오래된 제안이 최신 문서를 덮어쓰지 않게 합니다.

## 재실행 일관성

심사에서 같은 입력에 같은 결과가 나와야 하므로 다음 장치를 둡니다.

| 장치 | 위치 |
|---|---|
| 같은 대화는 한 번만 저장 | `Conversation.contentHash` |
| 같은 버전으로는 다시 추출하지 않음 | `Claim.pipelineVersion` |
| 같은 쌍은 한 번만 판정 | `LinkCandidate.judgedVersion` |
| 같은 관계·제안·작업은 한 번만 생성 | `dedupeKey` (`ConversationRelation`, `Proposal`, `Job`) |

`pipelineVersion`은 모델 이름, 프롬프트 해시, 설정값을 묶은 문자열입니다. 모델이나 프롬프트를 바꾸면 버전이 바뀌어 다시 계산됩니다.

## 아직 정하지 않은 것

- **임베딩 차원 (예약, 아직 쓰지 않음)**: multilingual-e5-small 기준 `vector(384)`로 열만 만들어 두었다. HNSW 인덱스(cosine)는 Prisma가 직접 지원하지 않아 `prisma/migrations/0001_init/migration.sql` 끝에 직접 넣었습니다.
- **`ConceptMention`의 중복 방지**: `messageId`가 비어 있으면 PostgreSQL 복합 unique가 중복을 막지 못합니다. 대화 단위 등장은 애플리케이션에서 upsert로 처리하거나, 이후 `dedupeKey`로 바꿉니다.
- **`PageCitation.anchor` 형식**: 문단·문장 번호로 할지, 본문 안 인용 표시로 할지 웹 뷰어 렌더러와 함께 정합니다.
