import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return `ac_${randomBytes(24).toString("base64url")}`;
}

export interface Caller {
  connectionId: string;
  userId: string;
  workspaceId: string;
  readOnly: boolean;
  /** 꺼져 있으면 capture_conversation이 저장하지 않는다 */
  autoCapture: boolean;
}

/** `Authorization: Bearer <토큰>` 또는 `x-api-key: <토큰>` */
export function tokenFrom(headers: Record<string, string | string[] | undefined>): string | null {
  const auth = headers["authorization"];
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim() || null;
  const key = headers["x-api-key"];
  return typeof key === "string" && key.trim() ? key.trim() : null;
}

export async function authenticate(db: PrismaClient, token: string): Promise<Caller | null> {
  const conn = await db.connection.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { workspace: { select: { readOnly: true } } },
  });
  if (!conn || conn.revokedAt) return null;
  void db.connection.update({ where: { id: conn.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return { connectionId: conn.id, userId: conn.userId, workspaceId: conn.workspaceId, readOnly: conn.workspace.readOnly, autoCapture: conn.autoCapture };
}
