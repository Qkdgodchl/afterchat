-- 기록을 바꾸거나 푼 기록 id (SUPERSEDED·RESOLVED일 때)
ALTER TABLE "claims" ADD COLUMN "statusById" TEXT;
