// src/screen-infer.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { inferCurrentUrl, namedPcode } from "./screen-infer.js";

test("gpu 트렌드 + pcode 명시 → gpu/trend URL", () => {
  const r = inferCurrentUrl("k8s-gpu (4321 프로젝트) gpu 트렌드 맵 기준 비용 최적화");
  assert.ok(r);
  assert.equal(r.product, "cpm");
  assert.equal(r.key, "gpu/trend");
  assert.equal(r.pcode, 4321);
  assert.equal(r.currentUrl, "/v2/project/cpm/4321/gpu/trend");
});

test("gpu/trend slash 형식도 매칭", () => {
  const r = inferCurrentUrl("pcode 4321 의 gpu/trend 화면 분석");
  assert.ok(r);
  assert.equal(r.key, "gpu/trend");
});

test("영어 'gpu trend' 매칭", () => {
  const r = inferCurrentUrl("show me GPU trend for project 4321");
  assert.ok(r);
  assert.equal(r.key, "gpu/trend");
});

test("gpu 워크로드 매칭", () => {
  const r = inferCurrentUrl("프로젝트 4321 gpu 워크로드 분포");
  assert.ok(r);
  assert.equal(r.key, "gpu/workload");
});

test("gpu 대시보드 매칭", () => {
  const r = inferCurrentUrl("4321 gpu 대시보드 보여줘");
  assert.ok(r);
  assert.equal(r.key, "gpu/dashboard");
});

test("컨테이너 맵 매칭", () => {
  const r = inferCurrentUrl("pcode 4321 컨테이너 맵");
  assert.ok(r);
  assert.equal(r.key, "containerMap");
});

test("pcode 없으면 undefined — 잘못된 화면 매칭 방지", () => {
  const r = inferCurrentUrl("gpu 트렌드 분석해줘");
  assert.equal(r, undefined);
});

test("화면 keyword 없으면 undefined — pcode 만으로는 매칭 X", () => {
  const r = inferCurrentUrl("프로젝트 4321 상태");
  assert.equal(r, undefined);
});

test("pcode=0 같은 잘못된 값 거부", () => {
  const r = inferCurrentUrl("gpu 트렌드 프로젝트 0");
  assert.equal(r, undefined);
});

test("우선순위: workload > dashboard (둘 다 매칭 가능한 키워드)", () => {
  // "gpu 워크로드" 가 "gpu 대시보드" 보다 위 — 워크로드가 매칭되어야
  const r = inferCurrentUrl("4321 gpu 워크로드 대시보드 비교");
  assert.ok(r);
  assert.equal(r.key, "gpu/workload");
});

test("pcode 다양한 형식 모두 매칭 — '(4321 프로젝트)' 패턴", () => {
  const r = inferCurrentUrl("k8s-gpu (4321 프로젝트) gpu 트렌드");
  assert.ok(r);
  assert.equal(r.pcode, 4321);
});

test("pcode 'pcode=4321' 형식 매칭", () => {
  const r = inferCurrentUrl("pcode=4321 gpu 트렌드 알려줘");
  assert.ok(r);
  assert.equal(r.pcode, 4321);
});

test("pcode 6자리 (예: 100000) 도 매칭", () => {
  const r = inferCurrentUrl("프로젝트 123456 의 gpu 트렌드");
  assert.ok(r);
  assert.equal(r.pcode, 123456);
});

// namedPcode — 화면 낱말 없이 글이 프로젝트 번호 하나를 분명히 댄 경우만 그 번호.

test("namedPcode: 화면 낱말 없이 번호만 댄 알림 요청도 그 프로젝트", () => {
  assert.equal(namedPcode("4321 프로젝트에 알림 설정해보고싶어 cpu 알림"), 4321);
});

test("namedPcode: 번호를 대는 여러 형식", () => {
  assert.equal(namedPcode("프로젝트 4321 상태"), 4321);
  assert.equal(namedPcode("프로젝트 번호 4321 알림 규칙 보여줘"), 4321);
  assert.equal(namedPcode("pcode=4321 노드 CPU 알림"), 4321);
  assert.equal(namedPcode("4321번 프로젝트 알림"), 4321);
  assert.equal(namedPcode("show alert rules for project 4321"), 4321);
  assert.equal(namedPcode("K8s-GPU(4321) 에 Node CPU 95% 이상 Warning 미리보기"), 4321);
});

test("namedPcode: 같은 번호를 두 번 대도 그 번호", () => {
  assert.equal(namedPcode("4321 프로젝트 알림, pcode 4321 기준으로"), 4321);
});

test("namedPcode: 번호를 대지 않은 글은 넘기지 않는다", () => {
  assert.equal(namedPcode("알림 설정 해줄수있어?"), undefined);
  assert.equal(namedPcode("내 프로젝트 리스트 보여줘"), undefined);
  assert.equal(namedPcode("CPU 90% 넘는 노드 알려줘"), undefined);
  assert.equal(namedPcode("프로젝트 21개 중 쿠버네티스는 몇 개야?"), undefined);
  assert.equal(namedPcode("프로젝트 100개 넘으면 어떻게 돼?"), undefined);
  assert.equal(namedPcode("프로젝트 2026년 계획 알려줘"), undefined);
  // 연도처럼 읽히는 수가 «프로젝트» 앞에 그냥 놓인 글은 번호로 보지 않는다. «번»을 붙이면 번호다.
  assert.equal(namedPcode("2026 프로젝트 계획 알려줘"), undefined);
  assert.equal(namedPcode("2026번 프로젝트 알림"), 2026);
});

test("namedPcode: 서로 다른 번호가 둘이면 넘기지 않는다 (비교 질문을 한 프로젝트로 묶지 않는다)", () => {
  assert.equal(namedPcode("프로젝트 4321 과 프로젝트 8765 알림 비교"), undefined);
  assert.equal(namedPcode("4321 프로젝트랑 8765 비교해줘"), undefined);
});

test("namedPcode: 다른 큰 수가 섞이면 넘기지 않는다 (번호인지 값인지 가리지 않는다)", () => {
  assert.equal(namedPcode("프로젝트 4321 응답 1000ms 넘는 트랜잭션"), undefined);
  assert.equal(namedPcode("4321 프로젝트 2026년 12월 알림 이력"), undefined);
});
