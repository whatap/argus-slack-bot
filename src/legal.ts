// src/legal.ts
//
// Privacy Policy + Terms of Service 페이지 HTML — Slack App Directory submit
// 시 필수. landing.ts 와 같은 흰 바탕·파랑 링크 색을 쓴다.

const PRIVACY_UPDATED = "2026-12-21";
const TERMS_UPDATED = "2026-12-14";
const SUPPORT_UPDATED = "2026-12-14";
const SUPPORT_EMAIL = "support@whatap.io";

function legalShell(title: string, updated: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — WhaTap AI</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --bg: #ffffff;
      --surface: #f6f8fc;
      --link: #296cf2;
      --ink: #0f172a;
      --ink-2: #3b4557;
      --muted: #667085;
      --line: #e6e9f0;
    }
    html, body {
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro KR", "Apple SD Gothic Neo",
                   "Pretendard", "Noto Sans KR", sans-serif;
      line-height: 1.7;
      word-break: keep-all;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--link); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .container { max-width: 800px; margin: 0 auto; padding: 64px 24px 96px; }
    header { border-bottom: 1px solid var(--line); padding-bottom: 24px; margin-bottom: 40px; }
    h1 { font-size: 36px; font-weight: 800; letter-spacing: -0.8px; margin-bottom: 8px; }
    .last-updated { font-size: 13px; color: var(--muted); }
    h2 { font-size: 22px; font-weight: 700; margin: 40px 0 12px; letter-spacing: -0.3px; }
    h3 { font-size: 17px; font-weight: 600; margin: 24px 0 8px; }
    p { font-size: 15px; color: var(--ink-2); margin-bottom: 12px; }
    ul { margin: 8px 0 16px 24px; }
    li { font-size: 15px; color: var(--ink-2); margin-bottom: 6px; }
    code { background: var(--surface); border: 1px solid var(--line); padding: 1px 6px; border-radius: 4px; font-size: 13px; }
    .footer { margin-top: 64px; padding-top: 24px; border-top: 1px solid var(--line); font-size: 13px; color: var(--muted); }
    .footer a { margin-right: 16px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>${title}</h1>
      <div class="last-updated">최종 업데이트 / Last updated: ${updated}</div>
    </header>
    ${body}
    <div class="footer">
      <a href="/">홈</a>
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>
    </div>
  </div>
</body>
</html>`;
}

export function supportPageHtml(): string {
  return legalShell("지원", SUPPORT_UPDATED, `
    <p>설치, 계정 연결 및 데이터 열람·삭제 문의는 <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> 로 보내 주세요. 문의를 위해 별도 계정을 만들 필요는 없습니다.</p>
    <p>워크스페이스 이름, 발생 시각, 오류 문구를 알려 주세요. 비밀번호, 토큰, 로그인 링크는 보내지 마세요.</p>
    <h2>처음 사용하기</h2>
    <p>봇 DM 에서 <code>login</code> 을 보내고 브라우저에서 와탭 계정을 연결하세요. 계정이 없으면 <a href="https://service.whatap.io">와탭 콘솔</a> 에서 가입하거나 조직 관리자에게 초대와 프로젝트 접근 권한을 요청하세요.</p>
    <p><code>whoami</code> 는 연결 계정 확인, <code>logout</code> 은 연결 해제, <code>help</code> 는 사용법 안내입니다.</p>
  `);
}

export function privacyPageHtml({ usageEnabled = true }: { usageEnabled?: boolean } = {}): string {
  const body = `
    <p><strong>WhaTap AI Slack App</strong> ("서비스") 는 WhaTap Labs Inc. 가 제공하는 Slack 봇 통합입니다. 본 정책은 사용자가 본 서비스를 사용할 때 수집·처리되는 데이터를 설명합니다.</p>

    <h2>1. 수집 데이터</h2>
    <ul>
      <li>Slack 사용자 ID, 워크스페이스 ID, 채널/스레드 ID</li>
      <li>WhaTap OAuth access token·refresh token, 사용자 식별자와 이메일 — 브라우저에서 로그인·동의 후 연결</li>
      <li>스레드 대화 기록 — 동일 스레드 내 최근 메시지 (컨텍스트 유지용)</li>
      <li>워크스페이스 OAuth 토큰 — 봇이 메시지 송수신용</li>
      ${usageEnabled ? "<li>이용 기록 — 기능을 쓴 시각과 종류(질문, 알림 규칙, 알림 분석), 워크스페이스 ID, 사용자 식별값. 사용자 식별값: Slack 사용자 ID를 일방향으로 변환한 값이며, 다른 정보와 결합하면 사용자를 알아볼 수 있어 개인정보로 보호합니다. 질문 내용은 기록하지 않습니다.</li>" : ""}
    </ul>

    <h2>2. 사용 목적</h2>
    <ul>
      <li>사용자 메시지를 WhaTap 모니터링 백엔드 및 LLM 제공자에 전달하여 응답 생성</li>
      <li>동일 스레드 내 멀티턴 대화 컨텍스트 유지</li>
      <li>사용자 권한 내 프로젝트·지표 조회와 질문에 대한 설명 제공</li>
      <li>응답 품질 점검과 개선 — WhaTap AI 서버가 질문과 답변의 처리 기록을 보관해 답변 품질을 점검합니다(보관 기간은 4절 참고).</li>
      ${usageEnabled ? "<li>서비스 개선 — 이용 기록으로 사용자 수, 다시 쓰는 비율, 기능별 이용 횟수 같은 통계를 내어 기능을 고칩니다.</li>" : ""}
    </ul>

    <h2>3. 처리 위탁과 국외 이전</h2>
    <p>서비스는 응답을 만들기 위해 개인정보 처리 업무를 아래와 같이 위탁합니다. 질문·대화 문맥·조회 결과는 WhaTap AI 서버를 거쳐 LLM 제공자(Anthropic 또는 OpenAI)에 전달되며, 이 과정에서 국외로 이전됩니다.</p>
    <h3>국외 이전 — LLM 제공자</h3>
    <ul>
      <li><strong>이전받는 자와 연락처</strong> — Anthropic PBC (<a href="mailto:privacy@anthropic.com">privacy@anthropic.com</a>) 또는 OpenAI OpCo, LLC (<a href="mailto:dsar@openai.com">dsar@openai.com</a>)</li>
      <li><strong>이전되는 국가</strong> — 미국</li>
      <li><strong>이전 시기와 방법</strong> — 사용자가 봇에 질문할 때마다 암호화된 네트워크로 전송</li>
      <li><strong>이전 항목</strong> — 사용자가 보낸 질문, 같은 스레드의 대화 문맥, 질문에 답하기 위해 조회한 WhaTap 데이터</li>
      <li><strong>이용 목적</strong> — 질문에 대한 응답 생성. LLM 제공자는 이 데이터를 모델 학습에 사용하지 않습니다.</li>
      <li><strong>보유·이용 기간</strong> — Anthropic API 는 30일 안에 삭제하고, OpenAI API 는 남용 감시 기록을 최대 30일 보관합니다(4절 참고).</li>
      <li><strong>거부 방법과 효과</strong> — 봇에 질문을 보내지 않으면 이전되지 않습니다. 봇 DM 의 <code>logout</code> 으로 계정 연결을 끊거나 워크스페이스에서 앱을 제거해 이용을 중단할 수 있으며, 이전을 거부하면 봇의 응답 기능을 사용할 수 없습니다.</li>
      <li><strong>법적 근거</strong> — 「개인정보 보호법」 제28조의8제1항제3호(계약 이행을 위한 처리 위탁·보관)</li>
    </ul>
    <h3>그 밖의 처리 위탁</h3>
    <ul>
      <li><strong>Amazon Web Services</strong> — 봇 서버 운영과 백업 저장</li>
    </ul>
    <h3>제3자 공유</h3>
    <ul>
      <li><strong>WhaTap Labs</strong> — 사용자 WhaTap 계정 데이터 조회를 위해 WhaTap API 가 호출됩니다.</li>
      <li>광고 / 마케팅 / 분석 목적의 제3자 공유 없음.</li>
    </ul>

    <h2>4. 보관 기간</h2>
    <ul>
      <li>WhaTap OAuth 연결 — <code>logout</code>, 무효 refresh token 확인 또는 앱 삭제·봇 토큰 회수 이벤트 처리 시 로컬 연결 삭제</li>
      <li>봇의 스레드 대화 기록 — 봇은 30분간 활동이 없는 대화 기록을 다음 조회 때 삭제합니다. 앱을 제거한 경우 봇의 기록은 삭제되지만, Slack에 게시된 대화 기록은 고객 워크스페이스 정책에 따라 남을 수 있습니다.</li>
      <li>Slack 설치 토큰 — 앱 삭제 또는 해당 봇 토큰 회수 이벤트 처리 시 삭제</li>
      ${usageEnabled ? "<li>봇의 이용 기록 — 180일 보관한 뒤 자동으로 삭제합니다. 앱을 제거하면 그 워크스페이스의 기록을, 사용자가 봇 DM 에서 <code>이용 기록 삭제</code> 를 보내면 명령을 보낸 워크스페이스에 있는 그 사용자의 기록을 바로 삭제합니다. 삭제 일시와 건수를 기록합니다. 백업하지 않습니다.</li>" : ""}
      <li>WhaTap AI 서버의 대화 기록 — 대화 내용은 마지막 활동 뒤 3일 보관합니다. 응답 품질 점검에 쓰는 처리 기록(질문, 답변, 조회 결과, 사용자 식별자)은 365일 보관한 뒤 자동으로 삭제합니다. 이메일로 삭제를 요청하면 기간 전이라도 수동으로 삭제합니다.</li>
      <li>LLM 제공자 — Anthropic API 는 입력·출력을 받거나 생성한 때부터 30일 안에 자동 삭제합니다(<a href="https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data">Anthropic 보관 정책</a>). OpenAI API 는 남용 감시 기록을 최대 30일 보관합니다(<a href="https://developers.openai.com/api/docs/guides/your-data">OpenAI 보관 정책</a>). 두 회사 모두 법적 의무나 악용 대응에 필요하면 더 오래 보관할 수 있습니다.</li>
      <li>봇 로컬 삭제는 WhaTap AI 서버·LLM 제공자의 대화/로그 보관 데이터 삭제를 의미하지 않습니다.</li>
      <li>백업 — 봇의 Slack 설치 정보와 WhaTap OAuth 연결 정보만 하루 한 번 백업하며, 대화 기록은 백업하지 않습니다. 봇 서버에는 최근 7개(약 7일)를 두고, 별도 백업 저장소(AWS S3)에는 올라간 날부터 30일 보관한 뒤 자동으로 삭제합니다.</li>
      <li>연결 해제·앱 삭제 — 봇 서버 DB 의 해당 정보는 바로 삭제합니다. 다만 이미 만든 백업에는 최대 30일 남았다가 자동으로 삭제됩니다.</li>
      <li>파기 방법 — 서버 DB 의 기록은 삭제 사유가 생기면 바로 지우고, 백업 파일은 보관 기간이 지나면 자동으로 지웁니다.</li>
    </ul>

    <h2>5. 사용자 권리</h2>
    <ul>
      <li>봇 DM 에서 <code>logout</code> — 등록한 WhaTap 자격증명 삭제</li>
      ${usageEnabled ? "<li>봇 DM 에서 <code>이용 기록 삭제</code> — 명령을 보낸 워크스페이스의 본인 이용 기록 삭제</li>" : ""}
      <li>워크스페이스 admin 이 앱을 제거하면 해당 이벤트 수신 후 봇의 워크스페이스 설치 정보·OAuth 연결·워크스페이스별 대화 기록을 정리</li>
      <li>데이터 열람 / 삭제 요청 — <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> 로 이메일</li>
    </ul>

    <h2>6. 보안</h2>
    <ul>
      <li>전송 구간 — TLS 1.2+</li>
      <li>저장 구간 — 와탭 OAuth 토큰·이메일은 AES-256-GCM 암호화. 공개 HTTP 다중 워크스페이스 모드는 Slack 설치 토큰 저장에도 암호화 키를 요구</li>
      <li>내부 데이터베이스 외부 공개 접근 차단</li>
    </ul>

    <h2>7. 정책 변경</h2>
    <p>본 정책은 변경될 수 있으며, 중요한 변경 사항은 봇 DM 또는 본 페이지 공지로 안내됩니다.</p>

    <h2>8. 연락처</h2>
    <ul>
      <li>개인정보 보호책임자: 김성조(정보보호최고책임자 겸 개인정보보호책임자), 담당부서: DevSecOps팀, 연락처: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></li>
      <li>이메일: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></li>
      <li>WhaTap: <a href="https://whatap.io">https://whatap.io</a></li>
    </ul>
  `;
  return legalShell("Privacy Policy", PRIVACY_UPDATED, body);
}

export function termsPageHtml(): string {
  const body = `
    <p><strong>WhaTap AI Slack App</strong> ("서비스") 의 이용약관입니다. 본 서비스를 사용함으로써 사용자는 본 약관에 동의한 것으로 간주됩니다.</p>

    <h2>1. 서비스 정의</h2>
    <p>본 서비스는 사용자가 Slack 환경에서 WhaTap 모니터링 데이터를 자연어로 질의하고, 알림 분석·룰 등록 등 관찰성 작업을 수행할 수 있도록 하는 AI 어시스턴트 봇입니다. 서비스는 "있는 그대로 (as-is)" 제공되며 best-effort 가용성을 목표로 합니다.</p>

    <h2>2. 적법한 사용</h2>
    <ul>
      <li>사용자는 본 서비스를 자신이 정당하게 접근 권한을 가진 WhaTap 계정의 모니터링 / 관찰성 목적으로만 사용해야 합니다.</li>
      <li>서비스를 악용 (reverse-engineer, exploit, 과도한 요청 등) 하거나 LLM 을 통해 부적절한 콘텐츠를 생성·전파하는 행위는 금지됩니다.</li>
      <li>제3자 권리를 침해하는 사용은 금지됩니다.</li>
    </ul>

    <h2>3. 제한 / 보증 부인</h2>
    <ul>
      <li>본 서비스는 <strong>"AS IS"</strong> 로 제공되며, 명시적·묵시적 보증 (상품성, 특정 목적 적합성 등) 을 부인합니다.</li>
      <li>LLM 이 생성한 응답의 정확성을 보증하지 않으며, 사용자는 중요한 의사결정 전 응답을 독립적으로 검증해야 합니다.</li>
      <li>워크스페이스 / 사용자별 사용량 한도 (rate limit) 가 적용될 수 있습니다.</li>
    </ul>

    <h2>4. 종료</h2>
    <ul>
      <li>사용자는 언제든지 워크스페이스에서 봇을 uninstall 함으로써 서비스 이용을 중단할 수 있습니다.</li>
      <li>운영자는 약관 위반, 보안 위협, WhaTap 계정 정지 등 합리적 사유로 서비스 접근을 제한·종료할 수 있습니다.</li>
    </ul>

    <h2>5. 책임 제한</h2>
    <ul>
      <li>WhaTap Labs 의 본 서비스 관련 총 책임은 사용자가 직전 12개월 동안 본 서비스에 지불한 금액 (무료 사용자는 0) 으로 제한됩니다.</li>
      <li>간접 손해 / 결과적 손해 / 데이터 손실에 대한 책임은 부인됩니다.</li>
    </ul>

    <h2>6. 준거법 / 관할</h2>
    <p>본 약관은 대한민국 법률에 따라 해석·집행되며, 분쟁 발생 시 서울중앙지방법원을 1심 전속 관할 법원으로 합니다.</p>

    <h2>7. 약관 변경</h2>
    <p>운영자는 본 약관을 변경할 수 있으며, 중요한 변경은 봇 DM 또는 본 페이지로 공지합니다. 공지 후 사용자가 서비스를 계속 사용하는 것은 변경된 약관에 동의한 것으로 간주됩니다.</p>

    <h2>8. 연락처</h2>
    <ul>
      <li>이메일: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></li>
      <li>WhaTap: <a href="https://whatap.io">https://whatap.io</a></li>
    </ul>
  `;
  return legalShell("Terms of Service", TERMS_UPDATED, body);
}
