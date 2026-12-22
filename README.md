# argus-slack-bot

Slack 워크스페이스에서 `@argus` 멘션으로 WhaTap 도메인 질의응답.

## 와탭 OAuth 및 HTTP 전환

사용자 로그인 모드: **Slack → 봇 → 사용자 토큰으로 front `/argus/v1/chat`(front가 토큰과 scope를 확인하고 그 계정의 짧은 세션으로 바꿈) → Argus(세션만 받음) → front(사용자 권한)**. 봇은 Argus를 직접 부르지 않는다. Argus는 토큰을 다루지 않는다.

- 알림 설정 변경은 미리보기의 [적용]으로만 일어나고, front가 `/argus/v1/event-rules/apply`에서 `whatap:write`를 확인한다. 허락이 없으면 나에게만 보이는 링크로 다시 허락받는다. [적용]·[취소]는 OPM 조치 버튼처럼 물어본 사람만 누를 수 있다 — 확인 토큰은 Slack 에 싣지 않고 봇 메모리에만 두며, 다른 사람이 누르면 아무것도 부르지 않고 그 사람에게만 알린다.

- `login`으로 와탭 계정 연결, `whoami`로 계정 확인, `logout`으로 연결 해제.
- 같은 명령을 슬래시 명령으로도 받는다: `/argus-login`, `/argus-whoami`, `/argus-logout`, `/argus-help`. 입력창에 `/`를 치면 목록에 뜨고, 답은 명령을 친 사람에게만 보인다. Slack은 스레드 안에서 슬래시 명령을 받지 않는다.
  - Slack 앱 설정에 네 명령과 `commands` 권한을 등록하고 앱을 다시 설치해야 목록에 뜬다(`slack-manifest.http.json`).
  - 슬래시 명령 이름은 앱끼리 구분되지 않아, 한 워크스페이스에 이 봇의 앱이 둘이면 나중에 설치한 앱이 받는다. 시험용 앱은 `SLACK_COMMAND_PREFIX`로 앞부분을 바꾼다(예: `argusdev` → `/argusdev-login`).
- `이용 기록 삭제`로 그 워크스페이스에 남은 본인 이용 기록을 지운다. 이용 지표를 켠 봇(기본)의 `help`에 나온다. 자세한 것은 [이용 지표](docs/usage-metrics.md).
- 채널에서 멘션으로 보낸 `login`, `whoami`, `logout`, `이용 기록 삭제`의 답은 보낸 사람에게만 보인다. 새 글에서 멘션했으면 채널에, 스레드 안에서 멘션했으면 그 스레드에 뜬다.
- 명령은 직접 입력한 글만 실행한다. 답변 아래 버튼(추천 후속 질문, 선택지)의 글이 명령이면 실행하지 않고 누른 사람에게만 알린다.
- 기본은 기존 Socket Mode. `SLACK_TRANSPORT=http`로 서명 검증 HTTP 수신을 선택할 수 있다.
- [HTTP 배포 준비](docs/http-rollout.md): 설정, 두 OAuth 콜백, 최소 권한, 삭제 처리, 전환 순서와 운영 전제.
- [실제 Slack DM E2E 기록](docs/e2e-2026-11-03.md): 로컬 사용자 로그인·CPU 답변·계정 확인. 운영 배포 완료를 의미하지 않는다.
- [HTTP 준비 코드 검증](docs/http-verification-2026-11-03.md): 최종 테스트·독립 리뷰·빌드 기동 결과와 현재 실행 버전, 미배포 범위.
- `slack-manifest.http.json`은 검토용 초안이다. `example.invalid`를 실제 승인 도메인으로 교체하고 배포를 검증한 뒤 적용한다. 현재 Slack 설정은 바꾸지 않았다.

## 기존 내부 MCP/쿠키 모드 (레거시 참고)

아래 설정은 사용자 OAuth를 사용하지 않는 기존 내부 경로용이다. Marketplace용 HTTP 다중 워크스페이스 모드는 이 공용 자격증명 경로로 기동하지 않는다.

내부 chain: **Slack → Claude API → whatap-open-mcp-aitf MCP → Argus**.

```
Slack workspace
  └─ user @argus 멘션 또는 DM
       ↓ Slack Events API (Socket Mode, websocket — public URL 불필요)
  argus-slack-bot (이 레포)
       ├─ Anthropic SDK (manual tool_use 루프)
       └─ MCP SDK ─stdio─→ whatap-open-mcp-aitf
                                   └─ argus (X-Argus-Token + JSESSIONID)
                                          └─ WhaTap (cookie / token)
```

이 레거시 경로에서 봇은 MCP 클라이언트를 spawn 한다. 새 OAuth 경로는 별도 Argus/front Bearer 지원을 필요로 한다.

## Quick start

### 1. Slack 앱 등록 (1회)

[https://api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → From scratch.

**Socket Mode** 활성:
- 좌측 메뉴 → Socket Mode → Enable
- App-Level Token 생성 (scope: `connections:write`) → `xapp-...` 토큰 받음

**OAuth & Permissions** → Bot Token Scopes 추가:
- `app_mentions:read` — 채널 멘션 수신
- `chat:write` — 답글
- `im:history`, `im:read`, `im:write` — DM 지원

**Event Subscriptions** → Enable Events → Subscribe to bot events:
- `app_mention`
- `message.im`

**Install App** → 워크스페이스 설치 → Bot User OAuth Token (`xoxb-...`) 받음

### 2. 환경 설정

```bash
cd /Users/jaeyoung/work/argus-slack-bot
cp .env.example .env
# .env 편집:
#   SLACK_BOT_TOKEN=xoxb-...
#   SLACK_APP_TOKEN=xapp-...
#   ANTHROPIC_API_KEY=sk-ant-...
#   WHATAP_MCP_PATH=/Users/jaeyoung/work/whatap-open-mcp-aitf/dist/cli.js
#   ARGUS_URL=http://localhost:8090
#   ARGUS_API_TOKEN=test-mcp-token-abc123
#   ARGUS_COOKIE=JSESSIONID=...
```

### 3. 의존성 + 빌드

```bash
pnpm install
pnpm build
```

### 4. argus + whatap-mcp 사전 준비

- argus 가 `localhost:8090` 에서 동작 중인지 확인 (`curl http://localhost:8090/health`)
- whatap-open-mcp-aitf 가 빌드돼 있어야 함 (`dist/cli.js` 존재)

```bash
ls /Users/jaeyoung/work/whatap-open-mcp-aitf/dist/cli.js
curl -s http://localhost:8090/health
```

### 5. 봇 기동

```bash
pnpm start    # 또는 dev: pnpm dev (watch + tsx)
```

성공 로그:
```
[argus-slack-bot] starting MCP client (whatap-mcp)...
[argus-slack-bot] MCP tools loaded (16): whatap_list_projects, ..., ask_whatap_expert
[argus-slack-bot] connected (Socket Mode). Mention me with @argus in any channel I'm invited to.
```

### 6. Slack 에서 시연

봇을 채널에 초대 → 멘션:
```
@argus pcode 12345 컨테이너맵 화면 설명해줘
@argus 그럼 GPU 사용률은?      ← 같은 thread 안 → 컨텍스트 유지
```

DM 도 가능:
```
(DM) pcode 12345 의 최근 알림 보여줘
```

## 동작 디테일

### 대화 연속성
- Slack thread 단위로 history 보관 (`ThreadHistory`, **SQLite 백킹** — 봇 재시작 후에도 thread 유지).
- thread 안의 첫 호출에서 `ask_whatap_expert` 가 argus conversationId 발급 → `ThreadHistory.setArgusConvId` 로 저장 → 같은 thread 의 follow-up turn 의 `cfg.argusConversationId` 로 자동 주입 (argus 측 같은 conversation 으로 이어받음).
- 30분 idle 시 자동 expire (메모리/디스크 누수 방지).
- **DM 본문(스레드 밖)은 DM 하나가 한 대화다** (`dmMainThreadKey`). 봇이 "어느 프로젝트요?" 라고 되물으면 `1234` 처럼 짧게 답해도 앞 질문을 안다. 30분 쉬면 새 대화로 시작한다. 답변 아래 버튼(후속 질문·선택지)도 같은 대화로 이어지고 답은 DM 본문에 온다. 봇이 적용 결과를 그 답변의 스레드에 단 뒤에도 같다 — 답글이 달린 본문 메시지의 버튼 클릭에는 Slack 이 `thread_ts`(자기 `ts` 와 같은 값)를 실어 보내므로, 스레드 "안" 의 메시지(`thread_ts` ≠ `ts`)만 스레드 대화로 본다.
- DM 본문 메시지 밑에 스레드를 열어 답하면(봇이 알림 적용 결과를 스레드에 단다) 그 스레드의 첫 메시지가 본문 대화를 이어받는다. 이미 자기 대화가 있는 스레드는 그대로 둔다.
- argus 가 저장해 둔 대화를 더는 모르면(스트림의 `error` 이벤트, 종류 `NOT_FOUND` — 다른 와탭 계정으로 다시 로그인했거나 대화가 지워진 경우) 그 대화를 버리고 새 대화로 한 번 다시 묻는다. 답변 앞에 앞 내용이 빠졌다는 안내가 붙는다. argus 는 대화를 읽기 전에 거절하므로 다시 물어도 같은 일이 두 번 실행되지 않는다.
- 같은 대화의 턴은 한 번에 하나씩 돈다 (`turn-queue.ts`). 답이 오기 전에 다음 메시지를 보내면 받았다는 표시만 먼저 뜨고, 앞 답이 끝난 뒤에 처리한다 — argus 가 같은 대화의 동시 턴을 막지 않기 때문이다. 앞 턴이 150초 넘게 끝나지 않으면 기다리지 않는다.

### 도구 호출 루프
- Anthropic Messages API 의 manual tool_use loop. `claude-loop.ts` 참고.
- 일반적으로 hop 1~2 (사용자 질문 → ask_whatap_expert → final text). argus 가 자체 내부 maxHops=8 으로 도구 루프 돌려서 외곽은 짧게 끝남.
- `MAX_TOOL_HOPS` (기본 3) 초과 시 강제 종료. 외곽 8 × 내부 8 = 최악 64 hop 비용 폭주 가드.
- system + tools prefix 에 `cache_control={type:"ephemeral"}` — 5분 TTL prompt caching. hop≥2 부터 토큰 절감.

### MCP keep-warm pool
- 사용자별 `WhatapMcpClient` 풀 (`mcp-pool.ts`). 매 메시지마다 stdio child spawn 하던 0.5-1s 오버헤드 제거.
- pool key = `slackUserId`. envHash (sha256 of sorted env) 로 cookie 갱신·register 자동 감지 → 옛 child close + new spawn.
- idle 5분 lazy gc + 1분 interval gc.

### Slack 메시지 포맷 변환
- argus 가 표준 Markdown 응답 → Slack mrkdwn 으로 변환 (`slack-format.ts`).
- 표는 코드블록으로 자동 감쌈 (Slack 표 미지원).
- 4000 자 초과 시 thread 안 여러 메시지로 분할.
- `[text](url)` → `<url|text>`, `**bold**` → `*bold*`, `## 헤딩` → `*헤딩*`.

### Chip actions (cross-repo contract)

argus 가 도구 응답에 `actions: [{type, label, payload}]` 박으면 봇이 Slack Block Kit button 으로 변환. **payload 의 `confirmToken` 유무가 분기점** — 이 규약은 argus / argus-slack-bot / whatap-front 셋이 공유.

- **`confirmToken` 있음** (`applyEventRules`, `cancelEventRules`) — 봇이 button 으로 표시. 클릭 시 `/v1/event-rules/{apply,cancel}` 호출. **cookie 필수** (`chat.CookieAuthMiddleware`) — cookie 미등록 사용자에겐 button 자체 안 보임 + 본문에 `cookie` 명령 안내.
- **`confirmToken` 없음** (`applyDashboard`, `addWidgets`, `addFlexboardWidgets`) — 브라우저 navigate 용. 봇은 **silently skip**.

정식 contract 와 새 chip type 추가 시 체크리스트:
👉 **[argus/internal/tools/CLAUDE.md → Chip `actions[]` 발급 규약](../argus/internal/tools/CLAUDE.md)** (또는 사내 argus 리포 같은 경로)

### 후속 질문 chip
- argus 가 답변 시 `recommendedQuestions` 3개 발급 → 봇이 Block Kit button row 로 표시. 클릭 시 같은 thread 의 새 turn 으로 자동 전송 (`followup_question:<index>` action handler).

### 선택지 버튼 (render_options)
- argus 는 사용자가 골라야 할 때 `render_options` 도구로 선택지를 보내고 답변에는 "위 버튼에서 선택해 주세요" 라고만 쓴다. 선택지는 SSE 의 `tool_use` 블록(`name: render_options`)과 그 `input_json_delta` 로 온다 (`argus-direct.ts`).
- 봇이 Block Kit button row 로 그린다 (`choose_option:<index>`). 누르면 그 값이 같은 대화의 다음 메시지로 간다.
- 위치는 답변이 가리키는 쪽이다: 선택지가 글보다 먼저 왔으면 글 위, 아니면 글 아래.
- 선택지가 있는 답변에는 고정 폴백 후속 질문을 붙이지 않는다 (argus 가 준 후속 질문은 붙인다).
- Slack 한도(버튼 25개·글자 75자·값 2000자)를 넘는 선택지는 버튼에서 빠지고, 빠진 개수를 안내한다.

### 에러 친절화
- argus / WhaTap / 네트워크 / Anthropic / MCP 8 가지 패턴 매칭 → 사용자에게 복구 액션 명시 (`humanize.ts`).
  예: argus 401 → "cookie 만료. DM 으로 `cookie <JSESSIONID=...>` 갱신".

### 보안
- Slack Socket Mode → public URL 없이 동작 (서명 검증 SDK 자동).
- secret 들은 `.env` 만 (gitignored). 운영 배포 시 secret manager 사용 권장.
- **사용자 토큰 AES-256-GCM** — `SLACK_TOKENS_ENCRYPTION_KEY` env 설정 시 새 write 부터 암호화 (`enc:` prefix). 미설정이면 plaintext (legacy / dev). 점진 전환 — 마이그레이션 함수 X.

## 알려진 제약 / 후속

아래 cookie 관련 항목은 레거시 모드에 한정된다. OAuth/HTTP의 미검증 배포 단계와 데이터 보관 경계는 [HTTP 배포 준비](docs/http-rollout.md)를 따른다.

- **`ARGUS_COOKIE` 만료**: cookie 기반이라 며칠~수주 단위 만료. 만료시 `.env` 갱신 + 재기동.
- **단일 cookie / 멀티 사용자**: 현재 모든 Slack 사용자가 봇의 `ARGUS_COOKIE` (한 사람 권한) 로 묶임. 사용자별 cookie 분리는 OAuth 설계 필요 (별 작업).
- **차트 미지원**: argus 가 Vega-Lite chart spec 반환해도 Slack 에선 렌더 불가 — 텍스트 요약만 표시.
- **호스팅**: 현재는 로컬 / dev 머신 가정. 운영 hostingm 후보:
  - argus 같은 front01/02 에 systemd 서비스 추가
  - fly.io / Railway / Render — Socket Mode 라 24/7 연결 유지 가능한 환경 필요
  - AWS Lambda — Socket Mode 부적합 (장시간 연결). HTTP Events API 모드로 전환 필요

## 파일 구조

| 파일 | 역할 |
|---|---|
| `src/index.ts` | 진입점 — Bolt App + Anthropic + MCP 와이어링 + 이벤트 핸들러 |
| `src/slack-app.ts` | Socket/HTTP 선택, 요청 서명 검증, Slack 설치 OAuth |
| `src/whatap-oauth.ts`, `src/oauth-http.ts` | 와탭 로그인·갱신·연결 해제 |
| `src/whatap-links.ts`, `src/installations.ts` | 사용자 연결 및 Slack 설치 정보 저장 |
| `src/onboarding.ts` | 계정 없는 사용자 안내와 Slack 도움말 |
| `src/mcp-client.ts` | whatap-mcp stdio child + listTools/callTool wrapper |
| `src/claude-loop.ts` | Anthropic Messages API + tool_use 수동 루프 |
| `src/conversation.ts` | thread → history Map + idle expire |
| `src/slack-format.ts` | Markdown → Slack mrkdwn + 길이 분할 |
