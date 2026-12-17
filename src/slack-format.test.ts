// src/slack-format.test.ts
//
// toSlackMrkdwn / splitForSlack 회귀 가드. argus 가 표준 Markdown 으로 응답하는데
// Slack 은 mrkdwn 만 지원해서 변환이 핵심. 표는 코드블록으로, [text](url) 은
// <url|text> 로, **bold** 는 *bold* 로, ## 헤딩은 *헤딩* 으로 등.

import assert from "node:assert/strict";
import { test } from "node:test";

import { plainInput, splitCode, splitForSections, splitForSlack, toPlainMrkdwn, toSlackMrkdwn } from "./slack-format.js";

test("**bold** → *bold*", () => {
  assert.equal(toSlackMrkdwn("**hello**"), "*hello*");
});

test("[text](url) → <url|text>", () => {
  assert.equal(
    toSlackMrkdwn("[프로젝트](https://example.com/pcode/3396)"),
    "<https://example.com/pcode/3396|프로젝트>",
  );
});

test("## H2 → *H2*", () => {
  assert.equal(toSlackMrkdwn("## 컨테이너 분석"), "*컨테이너 분석*");
});

test("### H3 도 → *H3*", () => {
  assert.equal(toSlackMrkdwn("### 세부 항목"), "*세부 항목*");
});

test("표 → 코드블록으로 자동 변환", () => {
  const md = [
    "| pcode | name |",
    "|-------|------|",
    "| 3396  | gpu  |",
    "",
  ].join("\n");
  const out = toSlackMrkdwn(md);
  assert.match(out, /^```/m, "코드블록 시작 마커가 있어야");
  assert.match(out, /pcode/, "표 내용은 보존");
  assert.match(out, /3396/);
});

test("inline `code` 는 그대로 보존", () => {
  assert.equal(toSlackMrkdwn("실행: `pnpm dev`"), "실행: `pnpm dev`");
});

test("코드 펜스 ```...``` 그대로 보존", () => {
  const md = "```\nconst x = 1;\n```";
  assert.equal(toSlackMrkdwn(md), md);
});

test("리스트 - item 그대로 보존", () => {
  const md = "- 첫째\n- 둘째\n- 셋째";
  assert.equal(toSlackMrkdwn(md), md);
});

test("복합 — 헤딩 + bold + link 한 번에", () => {
  const md = "## 결과\n\n**3개** 프로젝트, 자세히: [링크](https://x.com)";
  const out = toSlackMrkdwn(md);
  assert.match(out, /\*결과\*/);
  assert.match(out, /\*3개\*/);
  assert.match(out, /<https:\/\/x\.com\|링크>/);
});

test("역슬래시로 이스케이프한 별표·밑줄은 역슬래시 없이 바꾼다 (Slack 은 이스케이프를 모른다)", () => {
  // 실제 답에서 본 모양: 굵게 표시의 별표 일부가 \ 로 이스케이프돼 왔다.
  assert.equal(toSlackMrkdwn("\\**Node CPU** 규칙을 켜는 미리보기"), "*Node CPU* 규칙을 켜는 미리보기");
  assert.equal(toSlackMrkdwn("**📊 현재 상태\\**\n- \\**규칙 개수\\** — 5개"), "*📊 현재 상태*\n- *규칙 개수* — 5개");
  assert.equal(toSlackMrkdwn("cpu\\_usage 와 \\~ 표시"), "cpu_usage 와 ~ 표시");
});

test("코드 안의 역슬래시는 그대로 둔다", () => {
  assert.equal(toSlackMrkdwn("경로는 `C:\\*.log` 입니다"), "경로는 `C:\\*.log` 입니다");
  assert.equal(toSlackMrkdwn("```\ngrep 'a\\*b'\n```"), "```\ngrep 'a\\*b'\n```");
});

test("splitForSlack — 짧은 텍스트는 단일 chunk", () => {
  assert.deepEqual(splitForSlack("hello world"), ["hello world"]);
});

test("splitForSlack — 3500자 초과 시 분할", () => {
  const long = "가".repeat(4000);
  const chunks = splitForSlack(long);
  assert.ok(chunks.length > 1, "여러 chunk 로 분할되어야");
  for (const c of chunks) {
    assert.ok(c.length <= 3500, `각 chunk 는 3500 자 이하: actual ${c.length}`);
  }
  // 합치면 원본과 같아야 (newline 손실 가능, 여기선 newline 없는 입력)
  assert.equal(chunks.join(""), long);
});

test("splitForSlack — newline 경계 우선 분할", () => {
  // 3000자 + \n + 3000자 = 두 chunk 로 (newline 경계에서 잘림)
  const a = "a".repeat(3000);
  const b = "b".repeat(3000);
  const chunks = splitForSlack(`${a}\n${b}`);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0], a);
  assert.equal(chunks[1], b);
});

test("toPlainMrkdwn — 굵게·제목·목록은 살리고 링크와 멘션은 글자로 둔다", () => {
  assert.equal(toPlainMrkdwn("## 원인\n- **CPU** 요청 `8` > 할당 3.5\n* 둘째"), "*원인*\n• *CPU* 요청 `8` &gt; 할당 3.5\n• 둘째");
  assert.equal(toPlainMrkdwn("[문서](https://a.invalid) <!channel> <https://b.invalid|눌러> A&B"),
    "문서 (https://a.invalid) &lt;!channel&gt; &lt;https://b.invalid|눌러&gt; A&amp;B");
});

test("toPlainMrkdwn — 코드 안의 목록 기호와 대괄호는 그대로 둔다", () => {
  const code = "```\n- name: app\n  args: [a](b)\n---\n```";
  assert.equal(toPlainMrkdwn(`앞\n\n---\n\n${code}\n\`x[0](y)\``), `앞\n\n${code}\n\`x[0](y)\``);
});

test("splitForSections — 줄 경계에서 나누고 코드블록은 닫았다가 다시 연다", () => {
  assert.deepEqual(splitForSections("짧은 답"), ["짧은 답"]);
  const text = ["설명", "```", ...Array(50).fill("oc get pods -n demo"), "```", "끝"].join("\n");
  const chunks = splitForSections(text, 300);
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.length <= 300, `chunk ${c.length}`);
    assert.equal((c.match(/```/g) ?? []).length % 2, 0, "코드블록이 열린 채 끝나지 않는다");
  }
  assert.equal(chunks.join("\n").split("oc get pods -n demo").length - 1, 50);
  assert.ok(splitForSections("가".repeat(700), 300).every(c => c.length <= 300));
});

test("splitCode — 글과 코드블록을 순서대로 나누고 언어 표시는 뺀다", () => {
  assert.equal(JSON.stringify(splitCode("결론\n\n```bash\nNS=demo\noc get pods -n $NS\n```\n\n끝\n```\noc get nodes\n```")),
    JSON.stringify([{ text: "결론" }, { code: "NS=demo\noc get pods -n $NS" }, { text: "끝" }, { code: "oc get nodes" }]));
  assert.equal(JSON.stringify(splitCode("코드 없음 `a`")), JSON.stringify([{ text: "코드 없음 `a`" }]));
  assert.equal(JSON.stringify(splitCode("열림\n```bash\noc get pods")), JSON.stringify([{ text: "열림\n```bash\noc get pods" }]));
});

test("plainInput — 글 전체를 감싼 코드 표시만 벗긴다", () => {
  const ask = "3895 프로젝트에 demo 네임스페이스 Pending Pod 알림 설정해줘";
  for (const wrapped of ["```" + ask + "```", "```" + ask + "```\n", "```\n" + ask + "\n```", "```text\n" + ask + "\n```", "`" + ask + "`", "  " + ask + "\n"]) {
    assert.equal(plainInput(wrapped), ask, JSON.stringify(wrapped));
  }
  assert.equal(plainInput("`도움말`"), "도움말");
  assert.equal(plainInput("```oc get pods```"), "oc get pods");
  // 글 일부만 코드이거나 블록이 둘이면 그대로 둔다. 빈 코드도 그대로다.
  for (const same of ["`web-1` 파드 왜 죽었어?", "이 로그 봐 줘\n```\nERROR\n```", "```a```\n```b```", "``` ```", "`a` 와 `b`", "평범한 질문"]) {
    assert.equal(plainInput(same), same, same);
  }
});
