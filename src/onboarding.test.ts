import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNT_SETUP_GUIDANCE, whatapLoginHelp } from "./onboarding.js";

const WHATAP_LOGIN_HELP = whatapLoginHelp("whatap");

test("Slack help and login guidance support users without a WhaTap account", () => {
  assert.match(ACCOUNT_SETUP_GUIDANCE, /계정이 없/);
  assert.match(ACCOUNT_SETUP_GUIDANCE, /가입.*초대/);
  assert.match(ACCOUNT_SETUP_GUIDANCE, /https:\/\/service\.whatap\.io/);
  assert.ok(WHATAP_LOGIN_HELP.includes(ACCOUNT_SETUP_GUIDANCE));
  for (const command of ["login", "whoami", "logout"]) assert.ok(WHATAP_LOGIN_HELP.includes(command));
  assert.doesNotMatch(WHATAP_LOGIN_HELP, /register <|JSESSIONID|API token/);
});

test("help 는 이용 기록을 지우는 명령을 알려 주고, 이용 지표를 끈 봇에서는 알려 주지 않는다", () => {
  assert.match(WHATAP_LOGIN_HELP, /\*이용 기록:\*\n• `이용 기록 삭제` .*내 이용 기록.*나에게만 보여요/);
  assert.match(whatapLoginHelp("whatap", 4321), /`이용 기록 삭제`/);
  const off = whatapLoginHelp("whatap", undefined, false);
  assert.doesNotMatch(off, /이용 기록/);
  // 그 안내 말고는 같은 글이다.
  assert.equal(off, WHATAP_LOGIN_HELP.replace(/\n\*이용 기록:\*\n[^\n]*\n/, ""));
});
