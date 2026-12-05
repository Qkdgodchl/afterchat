# Afterchat MCP 서버 — 빌더 "Git 소스 빌드"용 (저장소 맨 위를 빌드 위치로 쓴다).
# 컨테이너 포트 8000, 경로 /mcp (Streamable HTTP). 상태는 모두 외부 Postgres(DATABASE_URL)에 있다.
# 마이그레이션은 배포 전에 따로: cd server && npm run db:deploy
# 베이스는 Alpine: Debian 계열 slim 이미지는 zlib(CVE-2023-45853, Critical) 때문에 빌더 취약점 검사를 통과하지 못했다.
FROM node:24-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY server/package.json server/package-lock.json ./
COPY server/prisma ./prisma
RUN npm ci
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npx prisma generate && npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
# 실행에는 node만 필요하다. 검사 대상을 줄이려고 npm·yarn·corepack은 지운다.
RUN apk upgrade --no-cache && apk add --no-cache openssl \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production PORT=8000
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8000
CMD ["node", "dist/server.js"]
