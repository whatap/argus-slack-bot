import assert from "node:assert/strict";
import { test } from "node:test";
import { landingPageHtml } from "./landing.js";
import { privacyPageHtml, supportPageHtml, termsPageHtml } from "./legal.js";

test("public landing explains user OAuth, account creation and AI limitations instead of token pasting", () => {
  const html = landingPageHtml();
  assert.match(html, /login/);
  assert.match(html, /계정이 없/);
  assert.match(html, /가입|초대/);
  assert.match(html, /부정확/);
  for (const route of ["/privacy", "/terms", "/support"]) assert.ok(html.includes(`href="${route}"`));
  assert.doesNotMatch(html, /register &lt;token&gt;|14개|opus 4\.7|LLM 백엔드.*선택/);
});

test("public landing leads with alert triage and alert rule changes gated by a button press, and promises no server action", () => {
  const html = landingPageHtml();
  for (const pillar of ["알림 확인", "알림 설정"]) assert.ok(html.includes(pillar), `핵심 기능 누락: ${pillar}`);
  assert.match(html, /<title>[^<]*확인부터 설정까지<\/title>/);
  assert.match(html, /\[적용\]/);
  assert.match(html, /버튼을 눌러야/);
  // 공개 범위는 조회와 알림 설정이다. 서버 조치 실행(OPM)과 조치를 실행하는 알림 채널 자동 대응은 싣지 않는다.
  assert.doesNotMatch(html, /조치|OPM|자동 대응/);
});

test("public landing labels its sample conversation and ships no internal sample data or external assets", () => {
  const html = landingPageHtml();
  assert.ok(html.includes('href="/slack/install"'));
  assert.match(html, /예시 화면/);
  assert.match(html, /채널.*모든 사람/);
  // 예시 대화는 합성 데이터만 쓴다. 실제 프로젝트 번호·파드 이름 모양을 다시 싣지 않는다.
  assert.doesNotMatch(html, /pcode:?\s*\d+|\d{4,}\s*프로젝트|inference-[0-9a-f]+|변수 치환/);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=|<link\b[^>]*stylesheet|@import|fonts\.googleapis/);
});

test("privacy page only describes usage metrics when collection is enabled", () => {
  const off = privacyPageHtml({ usageEnabled: false });
  assert.doesNotMatch(off, /이용 기록|가명|식별값|180일|기능별 이용 횟수/);
  for (const part of ["refresh token", "스레드 대화 기록", "365일", "Anthropic", "OpenAI", "백업"]) {
    assert.ok(off.includes(part), part);
  }
  const on = privacyPageHtml({ usageEnabled: true });
  assert.equal(on, privacyPageHtml());
  // 식별값을 만드는 비밀값이 이용 기록과 같은 파일에 있어 가명정보라고 쓰지 않는다(개인정보로 보호한다).
  assert.doesNotMatch(on, /가명/);
  assert.match(on, /이용 기록.*사용자 식별값: Slack 사용자 ID를 일방향으로 변환한 값이며, 다른 정보와 결합하면 사용자를 알아볼 수 있어 개인정보로 보호합니다\./);
  assert.match(on, /서비스 개선.*기능별 이용 횟수/);
  assert.match(on, /봇의 이용 기록.*180일.*앱을 제거하면.*<code>이용 기록 삭제<\/code>.*삭제 일시와 건수를 기록합니다.*백업하지 않습니다/);
  // 4절: 본인 삭제는 명령을 보낸 워크스페이스의 기록만 지운다.
  assert.match(on, /<code>이용 기록 삭제<\/code> 를 보내면 명령을 보낸 워크스페이스에 있는 그 사용자의 기록을 바로 삭제합니다\./);
  // 5절: 사용자가 봇 DM 에서 본인 이용 기록을 지운다.
  assert.match(on, /봇 DM 에서 <code>이용 기록 삭제<\/code> — 명령을 보낸 워크스페이스의 본인 이용 기록 삭제</);
});

test("privacy page documents OAuth tokens and separates local deletion from upstream retention", () => {
  const html = privacyPageHtml();
  assert.match(html, /refresh token/);
  assert.doesNotMatch(html, /초안|개인정보 보호 검토를 마친 뒤 공개/);
  assert.match(html, /WhaTap AI 서버.*보관/);
  assert.doesNotMatch(html, /register &lt;token&gt;|cookie &lt;JSESSIONID/);
  assert.match(termsPageHtml(), /정확성/);
});

test("privacy page states the Argus LLM providers, region, training use and retention", () => {
  const html = privacyPageHtml();
  // Argus 운영 담당 답(11-27): Anthropic 또는 OpenAI, 처리 지역 미국, 학습 사용 안 함. Argus 서버 보관 기간은 아래 따로 검사한다.
  assert.match(html, /Anthropic 또는 OpenAI/);
  assert.match(html, /<strong>이전되는 국가<\/strong> — 미국/);
  assert.match(html, /모델 학습에 사용하지 않/);
  // 공개 HTTP 모드에서는 봇이 LLM 을 직접 부르지 않는다(index.ts 와탭 OAuth 필수). Argus 를 거친다고 적는다.
  assert.match(html, /WhaTap AI 서버를 거쳐 LLM 제공자/);
  // 정해진 값은 "확정 후 명시" 문구에서 뺀다.
  assert.doesNotMatch(html, /실제 제공자, 모델, 데이터 보관 정책과 저장 지역/);
  assert.doesNotMatch(html, /운영 LLM 제공자·모델·저장 지역/);
  // 대화 기록은 백업하지 않는다(deploy/backup.sh).
  assert.match(html, /대화 기록은 백업하지 않/);
});

test("privacy page states each LLM provider's published API retention and manual deletion of Argus conversations on request", () => {
  const html = privacyPageHtml();
  // Argus 운영 담당 답(11-30): 각 사 API 를 직접 쓰고, Argus 대화 기록은 요청하면 수동으로 지울 수 있다.
  // 각 사 공개 정책: Anthropic API 는 입력·출력을 30일 안에 삭제, OpenAI API 는 남용 감시 기록을 최대 30일 보관.
  assert.match(html, /Anthropic API[^<]*30일 안에/);
  assert.match(html, /OpenAI API[^<]*최대 30일/);
  assert.ok(html.includes('href="https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data"'));
  assert.ok(html.includes('href="https://developers.openai.com/api/docs/guides/your-data"'));
  assert.match(html, /WhaTap AI 서버의 대화 기록[^<]*수동으로 삭제/);
});

test("privacy page states backup retention on the server and in backup storage, and how records are destroyed", () => {
  const html = privacyPageHtml();
  // 운영 담당 답: 백업은 하루 한 번, 서버에는 최근 7개(약 7일), 백업 저장소에는 올라간 날부터 30일 뒤 자동 삭제.
  assert.match(html, /백업[^<]*하루 한 번/);
  assert.match(html, /최근 7개\(약 7일\)/);
  assert.match(html, /올라간 날부터 30일[^<]*자동으로 삭제/);
  // 연결 해제·앱 삭제 때 서버 DB 는 바로 지우지만, 이미 만든 백업에는 최대 30일 남는다.
  assert.match(html, /서버 DB[^<]*바로 삭제[^<]*이미 만든 백업[^<]*최대 30일/);
  // 파기 방법: 서버 DB 는 삭제 사유가 생기면 바로, 백업 파일은 보관 기간이 지나면 자동으로.
  assert.match(html, /파기[^<]*바로[^<]*보관 기간이 지나면 자동으로/);
  assert.doesNotMatch(html, /백업 보관 기간은 운영 공개 전에 확정/);
});

test("privacy page says the bot deletes its own thread history while messages posted in Slack can remain under the workspace's policy", () => {
  const html = privacyPageHtml();
  // 개인정보 검토 의견: 앱을 지운 뒤에도 Slack 채널에는 대화가 남으니, 봇의 기록 삭제와 Slack 에 게시된 대화를 나눠 적는다.
  assert.match(html, /봇의 스레드 대화 기록[^<]*30분간 활동이 없는 대화 기록을 다음 조회 때 삭제합니다/);
  assert.match(html, /앱을 제거한 경우 봇의 기록은 삭제되지만, Slack ?에 게시된 대화 기록은 고객 워크스페이스 정책에 따라 남을 수 있습니다/);
  // 같은 절의 Argus 서버 기록은 따로 보관되므로, 앱을 제거하면 Argus 기록이 지워진다고 쓰지 않는다.
  assert.doesNotMatch(html, /WhaTap AI 서버 ?의 기록은 삭제/);
  assert.doesNotMatch(html, /다음 대화 조회 시 정리/);
});

test("privacy page publishes the transfer to the LLM provider as entrusted processing abroad, with every item the law asks a policy to disclose", () => {
  const html = privacyPageHtml();
  // 회사 개인정보처리방침과 같은 방식: 계약 이행을 위한 처리 위탁으로 적고, 별도 동의 대신 법이 정한 항목을 방침에 공개한다.
  assert.match(html, /<h2>3\. 처리 위탁과 국외 이전<\/h2>/);
  assert.doesNotMatch(html, /제3자 공유<\/h2>/);
  assert.match(html, /<strong>법적 근거<\/strong> — 「개인정보 보호법」 제28조의8제1항제3호/);
  // 같은 조 제2항의 다섯 가지: 항목 / 국가·시기·방법 / 이전받는 자와 연락처 / 이용 목적·보유 기간 / 거부 방법과 효과.
  for (const item of ["이전 항목", "이전되는 국가", "이전 시기와 방법", "이전받는 자와 연락처", "이용 목적", "보유·이용 기간", "거부 방법과 효과"]) {
    assert.ok(html.includes(`<strong>${item}</strong>`), item);
  }
  assert.match(html, /Anthropic PBC[^<]*<a href="mailto:privacy@anthropic\.com">/);
  assert.match(html, /OpenAI OpCo, LLC[^<]*<a href="mailto:dsar@openai\.com">/);
  assert.match(html, /<strong>거부 방법과 효과<\/strong>[^<]*질문을 보내지 않으면 이전되지 않습니다/);
  assert.match(html, /이전을 거부하면 봇의 응답 기능을 사용할 수 없습니다/);
  // 봇 서버와 백업 저장도 위탁으로 적는다.
  assert.match(html, /<strong>Amazon Web Services<\/strong> — 봇 서버 운영과 백업 저장/);
  // 동의를 받는다고 쓰지 않는다(동의 단계가 없다).
  assert.doesNotMatch(html, /국외 이전에 동의/);
});

test("privacy page states how long the Argus server really keeps conversations and processing records, and why", () => {
  const html = privacyPageHtml();
  // 운영 설정 확인 결과: 대화 내용은 3일, 응답 품질 점검용 처리 기록은 365일. 예전 문구(30일)는 실제보다 짧았다.
  assert.match(html, /WhaTap AI 서버의 대화 기록[^<]*대화 내용은[^<]*3일/);
  assert.match(html, /WhaTap AI 서버의 대화 기록[^<]*처리 기록\(질문, 답변, 조회 결과, 사용자 식별자\)[^<]*365일[^<]*자동으로 삭제/);
  assert.doesNotMatch(html, /WhaTap AI 서버의 대화 기록[^<]*30일/);
  // 1년 보관하는 까닭(응답 품질 점검)을 보관 기간 줄과 사용 목적 절 양쪽에 적는다.
  assert.match(html, /WhaTap AI 서버의 대화 기록[^<]*응답 품질 점검/);
  const purposes = html.slice(html.indexOf("<h2>2. 사용 목적</h2>"), html.indexOf("<h2>3. "));
  assert.match(purposes, /응답 품질 점검과 개선/);
  // 삭제 요청 안내는 그대로다.
  assert.match(html, /WhaTap AI 서버의 대화 기록[^<]*수동으로 삭제/);
});

test("support page gives the company support address and carries no draft notice", () => {
  const html = supportPageHtml();
  assert.ok(html.includes('href="mailto:support@whatap.io"'));
  assert.match(html, /별도 계정을 만들 필요/);
  assert.doesNotMatch(html, /초안|확정해야/);
});

test("public legal pages list only the company support address, never a personal one", () => {
  const addressesIn = (html: string) => [...new Set(html.match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])].sort();
  for (const html of [supportPageHtml(), termsPageHtml()]) assert.deepEqual(addressesIn(html), ["support@whatap.io"]);
  // 방침에는 국외로 이전받는 자의 연락처(각 사 개인정보처리방침에 공개된 주소)만 더 들어간다.
  assert.deepEqual(addressesIn(privacyPageHtml()), ["dsar@openai.com", "privacy@anthropic.com", "support@whatap.io"]);
  assert.doesNotMatch(privacyPageHtml(), /지원 창구를 확정/);
});

test("privacy page names the privacy officer and department from the company policy", () => {
  for (const html of [privacyPageHtml(), privacyPageHtml({ usageEnabled: false })]) {
    assert.match(html, /개인정보 보호책임자: 김성조\(정보보호최고책임자 겸 개인정보보호책임자\), 담당부서: DevSecOps팀, 연락처: <a href="mailto:support@whatap\.io">support@whatap\.io<\/a>/);
  }
});
