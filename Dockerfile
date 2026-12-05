# Afterchat MCP 서버 — 빌더 "Git 소스 빌드"용 (저장소 맨 위를 빌드 위치로 쓴다).
# 컨테이너 포트 8000, 경로 /mcp (Streamable HTTP). 상태는 모두 외부 Postgres(DATABASE_URL)에 있다.
# 마이그레이션은 배포 전에 따로: cd server && npm run db:deploy
FROM node:24-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./
COPY server/prisma ./prisma
RUN npm ci
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npx prisma generate && npm run build && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=8000
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8000
CMD ["node", "dist/server.js"]
