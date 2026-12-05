import type { ClaimStatus, EngineResult, Relation } from "./types.js";

const CLAIM_LEVEL = new Set(["SUPERSEDES", "CONTRADICTS", "RESOLVES", "REFINES"]);

export interface ReconcileOptions {
  /** 기록 단위 관계(변경·모순·해결·구체화)를 유지할 최소 확신도. 미만이면 같은 프로젝트로 낮춘다. */
  minClaimLevelConfidence: number;
}

function weaken(r: Relation, note: string): Relation {
  return { ...r, type: "SAME_PROJECT", fromClaim: null, toClaim: null, rationale: `${r.rationale} (${note})` };
}

/**
 * 쌍 단위 판정은 두 대화만 보므로 시간축 전체에서 보면 어긋날 수 있다. 시간순으로 다시 맞춘다.
 *   - 확신이 낮은 기록 단위 관계는 같은 프로젝트로 낮춘다.
 *   - 이미 다른 대화에서 바뀐 결정·답이 난 질문을 다시 바꾸거나 푸는 관계는 같은 프로젝트로 낮춘다 (가장 먼저 한 대화만 남김).
 *   - 모순으로 판정됐어도 이전 결정이 그 사이 다른 대화에서 이미 바뀌었다면 모순이 아니다.
 * 기록 상태(바뀜·해결됨)도 여기서 정해진다.
 */
export function reconcile(
  relations: Relation[],
  claimIds: string[],
  order: Map<string, number>,
  opts: ReconcileOptions = { minClaimLevelConfidence: 0.7 },
): { relations: Relation[]; claimStatus: EngineResult["claimStatus"] } {
  const claimStatus: EngineResult["claimStatus"] = {};
  for (const id of claimIds) claimStatus[id] = { status: "ACTIVE", by: null };
  const convOf = (claimId: string) => claimId.slice(0, claimId.lastIndexOf("#"));
  const priority = (t: string) => (t === "SUPERSEDES" || t === "RESOLVES" ? 0 : 1);

  const sorted = [...relations].sort(
    (x, y) =>
      order.get(x.to)! - order.get(y.to)! ||
      priority(x.type) - priority(y.type) ||
      order.get(x.from)! - order.get(y.from)!,
  );

  const out: Relation[] = [];
  for (let r of sorted) {
    if (CLAIM_LEVEL.has(r.type) && r.confidence < opts.minClaimLevelConfidence) r = weaken(r, "확신 낮음");

    if ((r.type === "SUPERSEDES" || r.type === "RESOLVES") && r.fromClaim) {
      const cur = claimStatus[r.fromClaim];
      if (cur && cur.status !== "ACTIVE") {
        r = weaken(r, "이미 다른 대화에서 바뀌었거나 해결됨");
      } else {
        const status: ClaimStatus = r.type === "SUPERSEDES" ? "SUPERSEDED" : "RESOLVED";
        claimStatus[r.fromClaim] = { status, by: r.toClaim };
      }
    } else if (r.type === "CONTRADICTS" && r.fromClaim) {
      const cur = claimStatus[r.fromClaim];
      const changedBefore = cur?.status === "SUPERSEDED" && cur.by && order.get(convOf(cur.by))! < order.get(r.to)!;
      if (changedBefore) r = weaken(r, "이전 결정이 그 사이에 이미 바뀜");
    }
    out.push(r);

    // 관계 유형과 별개로 기록 단위 변화를 반영한다. 먼저 일어난 변화가 이긴다.
    for (const u of r.claimUpdates ?? []) {
      if (u.confidence < opts.minClaimLevelConfidence) continue;
      if (claimStatus[u.fromClaim]?.status !== "ACTIVE") continue;
      const status: ClaimStatus = u.kind === "ANSWERED" || u.kind === "DONE" ? "RESOLVED" : "SUPERSEDED";
      claimStatus[u.fromClaim] = { status, by: u.toClaim };
    }
  }

  out.sort((x, y) => order.get(x.from)! - order.get(y.from)! || order.get(x.to)! - order.get(y.to)!);
  return { relations: out, claimStatus };
}
