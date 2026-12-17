// src/slack-format.ts
//
// argus 가 표준 Markdown 으로 응답하는데 Slack 은 mrkdwn (변형) 만 지원.
// 차이점:
//   - **bold** → *bold*
//   - *italic* → _italic_
//   - [text](url) → <url|text>
//   - 표 (| col | col |) → 코드블록으로 변환 (Slack mrkdwn 표 미지원)
//   - 헤딩 (## H2) → *H2*\n
//   - 그 외 (`code`, ```fence```, - list) 는 거의 그대로 호환
//
// 4000 자 / 50 blocks 제한 대응:
//   - 본문 길면 thread 안 여러 메시지로 분할 (splitForSlack)
//   - 단일 메시지 limit 살짝 여유 두고 3500 자.

const SLACK_MSG_MAX = 3500;

export function toSlackMrkdwn(md: string, links = true): string {
  let out = md;

  // 0) HTML inline tag → mrkdwn. LLM (특히 claude / qwen) 이 강조용으로 markdown
  //    대신 HTML 박는 케이스 — 그대로 두면 사용자가 `<strong>14개</strong>` raw 노출.
  //    nested 없는 단순 태그만 매칭 — 복잡한 HTML 은 argus 측 system prompt 로 회피.
  out = out.replace(/<\s*strong\s*>([^<]+)<\s*\/\s*strong\s*>/gi, "*$1*");
  out = out.replace(/<\s*b\s*>([^<]+)<\s*\/\s*b\s*>/gi, "*$1*");
  out = out.replace(/<\s*em\s*>([^<]+)<\s*\/\s*em\s*>/gi, "_$1_");
  out = out.replace(/<\s*i\s*>([^<]+)<\s*\/\s*i\s*>/gi, "_$1_");
  out = out.replace(/<\s*code\s*>([^<]+)<\s*\/\s*code\s*>/gi, "`$1`");
  out = out.replace(/<\s*br\s*\/?\s*>/gi, "\n");

  // 0.5) Markdown 이스케이프(\* \_ \~) → 글자 그대로. Slack mrkdwn 은 이스케이프가 없어
  //      역슬래시가 화면에 남는다. 답이 굵게 표시의 별표 일부를 \** 처럼 이스케이프해 오는
  //      경우가 있어, 역슬래시를 지우면 아래 3) 에서 굵게로 바뀐다. 코드 안은 건드리지 않는다.
  out = out
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\\([*_~])/g, "$1")))
    .join("");

  // 1) 표 → 코드블록.
  //    | a | b | c |
  //    |---|---|---|
  //    | 1 | 2 | 3 |
  //    같은 패턴을 통째로 ```...``` 로 감쌈.
  out = out.replace(/(^\|[^\n]+\|\n\|[\s\-:|]+\|\n(?:\|[^\n]+\|\n?)+)/gm, (table) => {
    return "```\n" + table.trim() + "\n```\n";
  });

  // 2) 헤딩 → *bold* 한 줄. ## H2 → *H2*.
  out = out.replace(/^#{1,6}\s+(.+)$/gm, "*$1*");

  // 3) **bold** → *bold*. (** 가 두 개 연속이라 단순 치환 안전)
  //    Slack 에선 *...* 가 bold. 본 markdown 의 *italic* 은 _italic_ 으로 미루지만
  //    argus 답변에선 italic 거의 안 쓰니 단순화.
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");

  // 4) [text](url) → <url|text>. argus 가 자주 쓰는 패턴 (프로젝트 링크 등).
  if (links) out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "<$2|$1>");

  return out;
}

/**
 * 알림 자동 분석 답처럼 남이 쓴 글이 섞일 수 있는 답에 쓴다. 굵게·목록·코드는 살리고 링크와 멘션은 만들지 않는다.
 * 받는 쪽은 mrkdwn 의 verbatim 을 켜서 주소가 저절로 링크가 되지 않게 한다.
 */
export function toPlainMrkdwn(md: string): string {
  const escaped = md.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 목록 기호와 가로줄은 Slack 이 그대로 글자로 보여 준다. 코드 안은 건드리지 않는다.
  const tidy = escaped
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => (i % 2 === 1 ? part : part
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
      .replace(/^[ \t]*-{3,}[ \t]*$/gm, "")
      .replace(/^([ \t]*)[-*][ \t]+/gm, "$1• ")))
    .join("");
  return toSlackMrkdwn(tidy, false).replace(/\n{3,}/g, "\n\n");
}

/**
 * 사람이 보낸 글 전체를 감싼 코드 표시를 벗긴다. 안내 카드나 문서에서 문장을 복사해 붙이면 Slack 이 글을
 * 코드로 보낸다(```글```, `글`). 그대로 두면 명령과 알림 요청을 알아보지 못해 엉뚱한 답이 나간다.
 */
export function plainInput(text: string): string {
  const t = text.trim();
  const m = /^```(?:[a-z]*\n)?([\s\S]*?)\n?```$/.exec(t) ?? /^`([^`\n]+)`$/.exec(t);
  return m && !m[1].includes("```") && m[1].trim() ? m[1].trim() : t;
}

/** 답을 글과 코드블록으로 나눈다. 코드는 글과 떨어진 블록으로 그려 복사하기 쉽게 한다. */
export function splitCode(md: string): Array<{ text?: string; code?: string }> {
  const parts: Array<{ text?: string; code?: string }> = [];
  let last = 0;
  for (const m of md.matchAll(/^```[^\n]*\n([\s\S]*?)\n?```[ \t]*$/gm)) {
    const before = md.slice(last, m.index).trim();
    if (before) parts.push({ text: before });
    if (m[1].trim()) parts.push({ code: m[1] });
    last = m.index + m[0].length;
  }
  const rest = md.slice(last).trim();
  if (rest) parts.push({ text: rest });
  return parts;
}

/** section 블록 하나에 들어가는 크기로 줄 경계에서 나눈다. 코드블록 안에서 나뉘면 닫고 다시 연다. */
export function splitForSections(text: string, max = 2800): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 0;
  let fenced = false;
  const flush = () => {
    if (!current.length) return;
    chunks.push(current.join("\n") + (fenced ? "\n```" : ""));
    current = fenced ? ["```"] : [];
    size = fenced ? 4 : 0;
  };
  for (const raw of text.split("\n")) {
    // 한 줄이 통째로 넘치면 글자 수로 자른다(표·긴 JSON).
    for (let line = raw; ; line = line.slice(max - 8)) {
      const piece = line.slice(0, max - 8);
      if (size + piece.length + 1 > max - 4) flush();
      current.push(piece);
      size += piece.length + 1;
      if (line.length <= max - 8) break;
    }
    if (/^\s*```/.test(raw)) fenced = !fenced;
  }
  fenced = false;
  flush();
  return chunks;
}

/** 한 메시지가 너무 길면 SLACK_MSG_MAX 글자씩 분할. 코드블록 경계 고려. */
export function splitForSlack(text: string): string[] {
  if (text.length <= SLACK_MSG_MAX) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= SLACK_MSG_MAX) {
      chunks.push(remaining);
      break;
    }
    // 가능하면 newline 경계에서 자르기 (cut 위치 < SLACK_MSG_MAX 중 가장 큰 \n).
    let cut = remaining.lastIndexOf("\n", SLACK_MSG_MAX);
    if (cut < SLACK_MSG_MAX / 2) cut = SLACK_MSG_MAX; // newline 너무 일찍 나오면 강제 cut.
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, "");
  }
  return chunks;
}
