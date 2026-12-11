# Afterchat MCP 서버 — 빌더 "Git 소스 빌드"용 (저장소 맨 위를 빌드 위치로 쓴다).
# 컨테이너 포트 8000, 경로 /mcp (Streamable HTTP).
# 번들 모드(기본): 외부 DB·외부 모델 API를 쓰지 않는다. 데모 보관함과 미리 분석한 결과는 server/data/bundle.json 하나에 들어 있다
# (개발 환경에서 `cd server && npm run bundle:build`로 만든다). 실행에 필요한 환경 변수·시크릿이 없다.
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
COPY server/data/bundle.json ./data/bundle.json
USER node
EXPOSE 8000
CMD ["node", "dist/server.js"]
