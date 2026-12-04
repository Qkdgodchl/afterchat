-- 분석 요약과 프로젝트 이름
-- (HNSW 인덱스는 Prisma 스키마 밖에서 관리하므로 diff가 제안하는 DROP INDEX는 넣지 않는다)
ALTER TABLE "conversations" ADD COLUMN "project" TEXT,
ADD COLUMN "summary" TEXT;
