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

test("public landing leads with alert triage, alert rule changes and remediation, each gated by a button press", () => {
  const html = landingPageHtml();
  for (const pillar of ["알림 확인", "알림 설정", "조치"]) assert.ok(html.includes(pillar), `핵심 기능 누락: ${pillar}`);
  assert.match(html, /\[적용\]/);
  assert.match(html, /조치 실행/);
  assert.match(html, /버튼을 눌러야/);
  // 서버 조치는 OPM 이 연결된 환경에서만 된다. 조건 없이 약속하지 않는다.
  assert.match(html, /OPM/);
  // 알림 채널 자동 대응은 설치만으로 켜지지 않는다(전용 앱·서버 설정). 문의 기능으로 적는다.
  assert.match(html, /자동 대응[\s\S]*문의/);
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

test("privacy draft documents OAuth tokens and separates local deletion from upstream retention", () => {
  const html = privacyPageHtml();
  assert.match(html, /refresh token/);
  assert.match(html, /초안/);
  assert.match(html, /Argus.*보관/);
  assert.doesNotMatch(html, /register &lt;token&gt;|cookie &lt;JSESSIONID/);
  assert.match(termsPageHtml(), /정확성/);
});

test("privacy page states the Argus LLM providers, region, training use and retention, and its draft notice lists only open items", () => {
  const html = privacyPageHtml();
  // Argus 운영 담당 답(11-27): Anthropic 또는 OpenAI, 처리 지역 미국, 학습 사용 안 함, Argus 백엔드 대화 30일 보관.
  assert.match(html, /Anthropic 또는 OpenAI/);
  assert.match(html, /처리 지역은 미국/);
  assert.match(html, /모델 학습에 사용하지 않/);
  assert.match(html, /Argus 서버의 대화 기록[^<]*30일/);
  // 공개 HTTP 모드에서는 봇이 LLM 을 직접 부르지 않는다(index.ts 와탭 OAuth 필수). Argus 를 거친다고 적는다.
  assert.match(html, /Argus 를 거쳐 LLM 제공자/);
  // 정해진 값은 "확정 후 명시" 문구에서 뺀다.
  assert.doesNotMatch(html, /실제 제공자, 모델, 데이터 보관 정책과 저장 지역/);
  assert.doesNotMatch(html, /운영 LLM 제공자·모델·저장 지역/);
  // 초안 안내에는 아직 끝나지 않은 일(개인정보 보호 검토)만 남긴다. 백업 보관 기간은 정해졌다.
  const notice = html.match(/<strong>운영 공개 전 검토 초안:<\/strong>([^<]*)<\/p>/)?.[1] ?? "";
  assert.match(notice, /개인정보 보호 검토/);
  assert.doesNotMatch(notice, /백업 보관 기간|LLM 제공자 쪽 보관 기간|삭제 요청 처리/);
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
  assert.match(html, /Argus 서버의 대화 기록[^<]*수동으로 삭제/);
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
  // 같은 절의 Argus 서버 대화 기록은 30일 보관이라, 앱을 제거하면 Argus 기록이 지워진다고 쓰지 않는다.
  assert.doesNotMatch(html, /Argus ?의 기록은 삭제/);
  assert.doesNotMatch(html, /다음 대화 조회 시 정리/);
});

test("support page gives the company support address and carries no draft notice", () => {
  const html = supportPageHtml();
  assert.ok(html.includes('href="mailto:support@whatap.io"'));
  assert.match(html, /별도 계정을 만들 필요/);
  assert.doesNotMatch(html, /초안|확정해야/);
});

test("public legal pages list only the company support address, never a personal one", () => {
  for (const html of [supportPageHtml(), privacyPageHtml(), termsPageHtml()]) {
    const addresses = [...new Set(html.match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])];
    assert.deepEqual(addresses, ["support@whatap.io"]);
  }
  // 지원 창구는 정해졌다. 개인정보처리방침 초안 안내에는 아직 정해지지 않은 항목만 남긴다.
  assert.doesNotMatch(privacyPageHtml(), /지원 창구를 확정/);
});
