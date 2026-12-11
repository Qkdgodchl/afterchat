# 결과 웹 화면

Afterchat이 예시 단톡방 2개와 데모 보관함을 분석한 결과를 원문과 나란히 보여 주는 정적 페이지입니다. 공모전 제출의 "외부 웹 화면 주소"(선택, 참고 자료)와 시연 영상에 씁니다. 심사와 실제 사용은 빌더 운영 엔드포인트로 합니다.

- 빌드 단계가 없습니다. `index.html`, `app.js`, `style.css`와 데이터 `data/afterchat.js`뿐입니다.
- 데이터의 문자열은 모두 `textContent`로만 넣고(innerHTML 없음), 외부로 요청을 보내지 않습니다 (CSP로 막아 둠).

## 데이터 넣기 (제출 전에 한 번)

배포된 MCP 서버를 구조화 출력으로 불러 받은 결과를 그대로 씁니다. 운영 엔드포인트와 같은 서버·같은 캐시의 결과라 화면과 엔드포인트가 어긋나지 않습니다.

```bash
cd server
npm run export:web -- --url=https://<MCP 서버 주소>/mcp   # → web/data/afterchat.js (source=real)
```

- 예시 단톡방은 시나리오 S7·S10를 이미 돌렸으면 캐시에 있어 비용이 0입니다. 데모 보관함은 LLM을 부르지 않습니다.
- 토큰 없이(데모 연결로) 부릅니다. 보관함 대화가 38개가 아니면(데모가 아닌 보관함) 멈춥니다. 예시 단톡방 근거가 이 저장소의 원문 메시지와 맞지 않아도 멈춥니다 (서버와 저장소의 예시 원문이 다를 때).
- 만든 `web/data/afterchat.js`를 커밋해 main에 넣으면 Pages 워크플로가 올립니다.
- **실제 데이터를 넣지 못했으면 제출의 외부 웹 화면 주소 칸은 비워 둡니다.** 데이터가 없으면 화면은 "아직 결과 데이터를 넣지 않았습니다"만 보여 줍니다.

## 로컬에서 보기

```bash
cd server && npm run export:web -- --dev      # 개발용 데이터 (가짜 LLM, web/data/afterchat.dev.js, 커밋하지 않음)
cd ../web && python3 -m http.server 8080      # http://localhost:8080/?dev
```

`?dev`로 열면 실제 데이터가 없을 때 개발용 데이터를 읽고, 맨 위에 "개발용 예시 데이터입니다"를 크게 띄웁니다.

## 올리기

`.github/workflows/pages.yml`이 main의 `web/**`이 바뀔 때 `web/`을 GitHub Pages로 올립니다. 저장소 Settings → Pages → Source를 "GitHub Actions"로 한 번 바꿔야 합니다. 주소는 `https://qkdgodchl.github.io/afterchat/`입니다.
