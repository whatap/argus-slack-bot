// src/humanize.test.ts
//
// humanizeError 의 패턴 매칭 회귀 가드. 새 에러 패턴 추가 시 여기에도 case 추가.

import assert from "node:assert/strict";
import { test } from "node:test";

import { humanizeError } from "./humanize.js";
import { ArgusStreamError, ArgusTimeoutError } from "./argus-direct.js";

test("argus 401 → cookie 갱신 안내", () => {
  const msg = humanizeError(new Error("argus /v1/chat error (401): unauthorized"));
  assert.match(msg, /cookie 만료\/미등록/);
  assert.match(msg, /DM 으로 `cookie/);
});

test("argus 403 → 권한 안내", () => {
  const msg = humanizeError(new Error("argus /v1/chat error (403): forbidden"));
  assert.match(msg, /권한 없음/);
});

test("argus 5xx → 일시 장애 안내", () => {
  const msg = humanizeError(new Error("argus /v1/chat error (503): unavailable"));
  assert.match(msg, /서버 에러 \(503\)/);
});

test("와탭 로그인 모드의 argus 401 → cookie 가 아니라 login 을 안내", () => {
  const msg = humanizeError(new Error("argus /v1/chat error (401): "), { whatapLogin: true });
  assert.match(msg, /401/);
  assert.match(msg, /`login`/);
  assert.doesNotMatch(msg, /cookie/);
});

test("와탭 로그인 모드의 argus 403 → 내 계정 권한 안내", () => {
  const msg = humanizeError(new Error("argus /v1/chat error (403): forbidden"), { whatapLogin: true });
  assert.match(msg, /권한/);
  assert.doesNotMatch(msg, /cookie/);
});

test("WhaTap API token 무효 → register 재안내", () => {
  const msg = humanizeError(new Error("[F] Invalid token: xxx"));
  assert.match(msg, /WhaTap API token/);
  assert.match(msg, /register <new-token>/);
});

test("WhaTap API token (대소문자/공백 변형) 매칭", () => {
  const msg = humanizeError(new Error("Invalid WhaTap API token provided"));
  assert.match(msg, /WhaTap API token/);
});

test("ECONNREFUSED → 도달 불가 안내", () => {
  const msg = humanizeError(new Error("fetch failed: ECONNREFUSED 127.0.0.1:8090"));
  assert.match(msg, /도달 불가/);
});

test("ETIMEDOUT → 도달 불가 안내", () => {
  const msg = humanizeError(new Error("connect ETIMEDOUT 1.2.3.4:443"));
  assert.match(msg, /도달 불가/);
});

test("MCP stdio 에러 → 자식 프로세스 안내", () => {
  const msg = humanizeError(new Error("MCP stdio transport closed unexpectedly"));
  assert.match(msg, /whatap-mcp 자식 프로세스/);
});

test("Anthropic rate limit → 재시도 안내", () => {
  const msg = humanizeError(new Error("429: rate_limit_error"));
  assert.match(msg, /Anthropic API 부하/);
});

test("Anthropic overloaded → 재시도 안내", () => {
  const msg = humanizeError(new Error("Anthropic API: overloaded"));
  assert.match(msg, /Anthropic API 부하/);
});

// argus 가 SSE 로 알려 준 오류. 어느 모델을 쓰는지는 argus 만 알고, argus 는 429·rate limit 과 함께
// 모델 계정의 한도·잔액 소진(quota)도 RATE_LIMITED 로 보낸다. 시험 환경에서 Anthropic 이 아닌 모델의
// 계정 한도 소진이 Slack 에 "Anthropic API 부하 — 잠시 후 재시도"로 보인 적이 있다. 문구는 argus 가 보내는 그대로다.
test("argus RATE_LIMITED → 모델 제공자를 단정하지 않고, 계속되면 운영자에게 알리라고 안내", () => {
  const msg = humanizeError(
    new ArgusStreamError("RATE_LIMITED", "현재 AI 답변 요청이 많아 응답이 지연되고 있습니다. 잠시 후 다시 시도해 주세요."),
    { whatapLogin: true },
  );
  assert.doesNotMatch(msg, /Anthropic/i);
  assert.match(msg, /RATE_LIMITED/);
  assert.match(msg, /잠시 후 다시 질문해 주세요/);
  assert.match(msg, /사용 한도/);
  assert.match(msg, /운영자에게 알려 주세요/);
});

test("argus OVERLOADED → 모델 제공자를 단정하지 않고 재시도 안내", () => {
  const msg = humanizeError(
    new ArgusStreamError("OVERLOADED", "AI 답변 서비스가 일시적으로 혼잡합니다. 잠시 후 다시 시도해 주세요."),
    { whatapLogin: true },
  );
  assert.doesNotMatch(msg, /Anthropic/i);
  assert.match(msg, /OVERLOADED/);
  assert.match(msg, /혼잡/);
  assert.match(msg, /잠시 후 다시 질문해 주세요/);
});

test("argus 답이 전체 상한 안에 끝나지 않음 → 몇 분 기다렸는지와 다시 묻는 법을 안내", () => {
  const msg = humanizeError(new ArgusTimeoutError("total", 600), { whatapLogin: true });
  assert.match(msg, /10분 안에 끝나지 않아/);
  assert.match(msg, /다시 질문해 주세요/);
  assert.doesNotMatch(msg, /aborted|AbortError|WhaTap AI 호출 실패/);
});

test("argus 가 조용해져서 끊음 → 응답이 없었다고 안내하고, 계속되면 운영자에게 알리라고 한다", () => {
  const msg = humanizeError(new ArgusTimeoutError("idle", 180));
  assert.match(msg, /3분 동안 응답이 없어/);
  assert.match(msg, /운영자에게 알려 주세요/);
  assert.doesNotMatch(msg, /aborted|AbortError|WhaTap AI 호출 실패/);
});

test("1분이 안 되는 제한은 초로 적는다", () => {
  assert.match(humanizeError(new ArgusTimeoutError("idle", 45)), /45초 동안 응답이 없어/);
});

test("매칭 안 됨 → :warning: fallback + raw msg 보존", () => {
  const msg = humanizeError(new Error("something completely unexpected"));
  assert.match(msg, /:warning:/);
  assert.match(msg, /something completely unexpected/);
});

test("Error 가 아닌 throw 도 안전 처리", () => {
  const msg = humanizeError("plain string error");
  assert.match(msg, /:warning:/);
  assert.match(msg, /plain string error/);
});

test("null/undefined 도 crash 없이 처리", () => {
  const msg = humanizeError(null);
  assert.match(msg, /:warning:/);
});

test("순서 우선순위: HTTP status 가 다른 패턴보다 우선", () => {
  // 메시지에 'fetch failed' 가 있어도 HTTP 401 매칭이 먼저.
  const msg = humanizeError(
    new Error("argus /v1/chat error (401): fetch failed somewhere"),
  );
  assert.match(msg, /WhaTap AI 인증 실패/);
  assert.doesNotMatch(msg, /도달 불가/);
});
