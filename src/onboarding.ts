import { SLACK_COMMAND_KINDS, slashCommandName } from "./slack-app.js";

// Slack 첫 연결과 help 에서 같은 계정 생성 안내를 사용한다.
export const ACCOUNT_SETUP_GUIDANCE =
  "와탭 계정이 없으면 <https://service.whatap.io|와탭 콘솔>에서 가입하거나 조직 관리자에게 초대를 요청하세요. 프로젝트 접근 권한도 필요해요.";

/** help 의 버튼이 보내는 글. 누르면 직접 입력한 것처럼 처리한다. */
export const HELP_QUESTION = "내 프로젝트 보여줘";
export const ANALYSIS_MENU = "알림 분석 설정";

/**
 * help 안내. commandPrefix 는 슬래시 명령 이름의 앞부분이다(`/<prefix>-login`).
 * analysisPcode 는 알림 자동 분석을 쓰는 DM 에서만 준다. 그 프로젝트 번호로 예문을 채우고 분석 안내를 더한다.
 * usageEnabled 는 봇이 이용 기록을 남기는지다. 남기지 않는 봇(USAGE_METRICS=0)은 지우는 명령을 안내하지 않는다.
 */
export function whatapLoginHelp(commandPrefix: string, analysisPcode?: number, usageEnabled = true): string {
  const slash = SLACK_COMMAND_KINDS.map((kind) => `\`${slashCommandName(commandPrefix, kind)}\``).join(" ");
  const project = analysisPcode ?? "<프로젝트 번호>";
  return [
    "*WhaTap AI로 할 수 있는 일*",
    "",
    "*조회* — 질문하면 내 와탭 권한으로 조회해 답해요.",
    `• \`${HELP_QUESTION}\``,
    `• \`${project} 프로젝트에 지금 Pending 파드 있어?\``,
    "",
    "*알림 만들기* — 문장으로 요청하면 미리보기를 보여 주고, [적용]을 눌러야 저장해요.",
    `• \`${project} 프로젝트에 <네임스페이스> 네임스페이스 Pending Pod 알림 설정해줘\` (봇과의 DM 본문에서)`,
    "• 만들 때 Slack 으로 받을지 같이 골라요. 방금 만든 규칙은 [되돌리기]로 지워요.",
    ...(analysisPcode === undefined ? [] : [
      "",
      "*알림 AI 분석* — 알림이 오면 원인과 조치 방안을 그 알림의 스레드에 답해요. 조회만 하고 조치는 실행하지 않아요.",
      `• 알림을 만들 때 켜거나, \`${ANALYSIS_MENU}\` 으로 알림마다 켜고 꺼요.`,
      "• 한 건만 볼 때는 알림 메시지의 ⋯ → `WhaTap AI로 분석`",
    ]),
    "",
    ACCOUNT_HEADING,
    "• `login` 와탭 계정으로 로그인해 봇과 연결해요. 링크는 나에게만 보여요.",
    "• `whoami` 연결된 와탭 계정을 확인해요.",
    "• `logout` 연결을 끊고 저장된 토큰을 지워요.",
    `• 입력창에 \`/${commandPrefix}-\` 를 치면 같은 명령이 목록에 떠요: ${slash}. 답은 나에게만 보여요. 스레드 안에서는 Slack 이 슬래시 명령을 받지 않아요.`,
    "",
    ACCOUNT_SETUP_GUIDANCE,
    ...(usageEnabled ? [
      "",
      "*이용 기록:*",
      "• `이용 기록 삭제` 이 워크스페이스에 남은 내 이용 기록(기능을 쓴 시각과 종류)을 지워요. 답은 나에게만 보여요.",
    ] : []),
    "",
    "*질문:*",
    "• DM 으로 묻거나 채널에서 `@WhaTap AI <질문>`",
    "• 답은 내 와탭 계정 권한으로 조회한 데이터예요. 채널에서 물으면 채널의 모든 사람이 답을 봐요.",
  ].join("\n");
}

const ACCOUNT_HEADING = "*와탭 계정 연결:*";

/**
 * DM 본문의 help 를 그리는 블록. 할 수 있는 일 바로 아래에 버튼을 두고 계정 안내는 그 뒤에 둔다.
 * blockId 는 DM 본문 대화를 잇는 표시로 끝나야 한다. help 는 whatapLoginHelp 가 만든 글이다.
 */
export function helpBlocks(help: string, blockId: string, analysis: boolean): unknown[] {
  const at = help.indexOf(`\n\n${ACCOUNT_HEADING}`);
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
  const button = (text: string, i: number) => ({
    type: "button", text: { type: "plain_text", text }, action_id: `followup_question:${i}`, value: text,
  });
  return [
    section(at < 0 ? help : help.slice(0, at)),
    { type: "actions", block_id: blockId, elements: [HELP_QUESTION, ...(analysis ? [ANALYSIS_MENU] : [])].map(button) },
    ...(at < 0 ? [] : [{ type: "divider" }, section(help.slice(at + 2))]),
  ];
}
