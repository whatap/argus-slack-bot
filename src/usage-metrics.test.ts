import assert from "node:assert/strict";
import test from "node:test";

import Database from "better-sqlite3";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  USAGE_COMMAND,
  USAGE_FORGET_COMMAND,
  USAGE_RETENTION_DAYS,
  UsageLog,
  addDays,
  discardUsageData,
  formatUsageReport,
  loadUsageSettings,
  localTime,
} from "./usage-metrics.js";

// 2026-12-17 12:00 KST
const NOON = Date.UTC(2026, 11, 17, 3, 0, 0);
const DAY = 86_400_000;

function clock(start = NOON) {
  let now = start;
  return { now: () => now, set: (ms: number) => { now = ms; }, days: (n: number) => { now += n * DAY; } };
}

test("localTime: 호스트가 아니라 정한 시간대로 날짜와 시를 센다", () => {
  assert.deepEqual(localTime(Date.UTC(2026, 11, 16, 15, 30), "Asia/Seoul"), { day: "2026-12-17", hour: 0 });
  assert.deepEqual(localTime(Date.UTC(2026, 11, 16, 15, 30), "UTC"), { day: "2026-12-16", hour: 15 });
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});

test("record: Slack 사용자 ID 를 남기지 않고 같은 사람은 같은 식별값이 된다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "nested", "usage.sqlite");
  const c = clock();
  const log = new UsageLog(path, { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "U1", "ask");
  log.record("T1", "U1", "ask");
  log.record("T2", "U1", "ask");
  // 모르는 종류와 빈 값은 남기지 않는다.
  log.record("T1", "", "ask");
  log.record("T1", "U2", "bogus" as never);
  const actor = log.actor("T1", "U1");
  log.close();

  const db = new Database(path, { readonly: true });
  t.after(() => db.close());
  const rows = db.prepare("SELECT * FROM usage_events").all() as { actor: string; team: string; day: string }[];
  assert.equal(rows.length, 3);
  assert.ok(!JSON.stringify(rows).includes("U1"));
  assert.equal(rows[0].actor, rows[1].actor);
  assert.notEqual(rows[0].actor, rows[2].actor);
  assert.equal(rows[0].day, "2026-12-17");

  // 다시 열어도 같은 비밀값으로 같은 식별값을 만든다.
  const again = new UsageLog(path, { now: c.now, timeZone: "Asia/Seoul" });
  assert.equal(again.actor("T1", "U1"), actor);
  again.close();
});

test("report: 하루·7일·30일 사용자, DAU/MAU, 다시 쓴 사람, 처음 쓴 사람을 센다", () => {
  const c = clock(NOON - 20 * DAY);
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  // 20일 전: A, B. 10일 전(그 전 7일 창): A, C. 3일 전: A, D. 어제(12-16): A 질문 두 번, E 규칙 저장.
  log.record("T1", "A", "ask"); log.record("T1", "B", "ask");
  c.days(10); log.record("T1", "A", "ask"); log.record("T2", "C", "alert_analysis");
  c.days(7); log.record("T1", "A", "rule_request"); log.record("T1", "D", "ask");
  c.days(2); log.record("T1", "A", "ask"); log.record("T1", "A", "ask"); log.record("T1", "E", "rule_saved");
  // 자동 분석만 받은 F 는 쓴 사람이 아니다.
  log.record("T1", "F", "auto_analysis", 24_000); log.record("T1", "F", "auto_analysis", 30_000); log.record("T1", "F", "auto_analysis", 18_000);
  c.days(1); // 오늘 12-17
  log.record("T1", "G", "ask");

  const r = log.report();
  assert.equal(r.day, "2026-12-16");
  assert.equal(r.dau, 2); // A, E
  assert.equal(r.wau, 3); // A, D, E
  assert.equal(r.prevWau, 2); // A, C (12-03~12-09)
  assert.equal(r.returned, 1); // A
  assert.equal(r.mau, 5); // A, B, C, D, E
  // 데이터가 20일치(11-27~12-16)라 30이 아니라 20으로 나눈다: (A,B)+(A,C)+(A,D)+(A,E) = 8
  assert.equal(r.avgDau, 8 / 20);
  assert.equal(r.newDay, 1); // E
  assert.equal(r.newWeek, 2); // D, E
  assert.deepEqual(r.counts.ask, { day: 2, week: 3 });
  assert.deepEqual(r.counts.rule_saved, { day: 1, week: 1 });
  assert.deepEqual(r.counts.auto_analysis, { day: 3, week: 3 });
  assert.equal(r.autoReceivers, 1);
  assert.equal(r.autoMedianMs, 24_000);
  assert.equal(r.workspaces, 1); // 최근 7일은 T1 만

  const now = log.reportNow();
  assert.equal(now.todaySoFar, 1);
  assert.equal(now.dau, 2);
  log.close();
});

test("forgetTeam·purge: 앱을 지운 워크스페이스와 보관 기간이 지난 기록을 지운다", () => {
  const c = clock(NOON - (USAGE_RETENTION_DAYS + 1) * DAY);
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "A", "ask");
  c.set(NOON - 2 * DAY);
  log.record("T1", "A", "ask"); log.record("T2", "B", "ask");
  c.set(NOON);
  assert.equal(log.purge(), 1);
  assert.equal(log.forgetTeam("T2"), 1);
  const r = log.report();
  assert.equal(r.mau, 1);
  assert.equal(r.workspaces, 1);
  log.close();
});

test("purge: 기록한 시각부터 180일이 지난 것만 지우고 같은 날의 더 늦은 기록은 남긴다", (t) => {
  const c = clock(NOON);
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  t.after(() => log.close());
  const day = log.today();
  log.record("T1", "A", "ask");
  assert.equal(log.claim(day), true);
  c.set(NOON + 1);
  log.record("T2", "B", "ask");

  const expiry = NOON + 180 * DAY;
  c.set(expiry - 1);
  assert.equal(log.purge(), 0);
  assert.equal(log.claim(day), false);
  c.set(expiry);
  assert.equal(log.purge(), 1);
  assert.equal(log.claim(day), true);
  assert.equal(log.forgetTeam("T1"), 0);
  assert.equal(log.forgetTeam("T2"), 1);
});

test("보관 기간 중 봇이 멈춰 있어도 다시 열 때 만료된 이용 기록을 먼저 지운다", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "usage-expiry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const c = clock(NOON);
  const log = new UsageLog(path, { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "A", "ask");
  c.days(1);
  log.record("T2", "B", "ask");
  log.close();

  c.set(NOON + 180 * DAY + 1);
  const reopened = new UsageLog(path, { now: c.now, timeZone: "UTC" });
  t.after(() => reopened.close());
  assert.equal(reopened.forgetTeam("T1"), 0);
  assert.equal(reopened.forgetTeam("T2"), 1);
});

test("claim: 하루에 한 번만 올리고, 못 올렸으면 돌려놓는다", () => {
  const log = new UsageLog(":memory:", { now: () => NOON, timeZone: "Asia/Seoul" });
  assert.equal(log.claim("2026-12-17"), true);
  assert.equal(log.claim("2026-12-17"), false);
  log.release("2026-12-17");
  assert.equal(log.claim("2026-12-17"), true);
  log.close();
});

test("loadUsageSettings: 기본은 켜짐, 틀린 값이면 시작하지 않는다", () => {
  assert.deepEqual(loadUsageSettings({}), { db: "data/usage.sqlite", timeZone: "Asia/Seoul", report: undefined, admins: new Set() });
  // 따로 정하지 않으면 사용자 토큰 DB 옆에 둔다(운영은 작업 폴더가 배포마다 바뀐다).
  assert.equal(loadUsageSettings({ SLACK_USER_TOKENS_DB: "/data/whatap/plugin/argus-slack-bot/data/user_tokens.sqlite" })?.db,
    "/data/whatap/plugin/argus-slack-bot/data/usage.sqlite");
  assert.equal(loadUsageSettings({ SLACK_USER_TOKENS_DB: ":memory:" })?.db, ":memory:");
  assert.equal(loadUsageSettings({ USAGE_METRICS: "0", USAGE_REPORT_TARGET: "nonsense" }), null);
  const s = loadUsageSettings({ USAGE_METRICS_DB: "/data/u.sqlite", USAGE_REPORT_TARGET: "T1:C2", USAGE_REPORT_HOUR: "10", USAGE_ADMINS: "T1:U1, T1:U2", USAGE_TIME_ZONE: "UTC" });
  assert.deepEqual(s, { db: "/data/u.sqlite", timeZone: "UTC", report: { team: "T1", channel: "C2", hour: 10 }, admins: new Set(["T1:U1", "T1:U2"]) });
  assert.equal(loadUsageSettings({ USAGE_REPORT_TARGET: "T1:D9" })?.report?.hour, 9);
  for (const env of [
    { USAGE_METRICS: "yes" },
    { USAGE_TIME_ZONE: "Mars/Base" },
    { USAGE_REPORT_TARGET: "C2" },
    { USAGE_REPORT_TARGET: "T1:C2", USAGE_REPORT_HOUR: "24" },
    { USAGE_ADMINS: "U1" },
  ]) {
    assert.throws(() => loadUsageSettings(env), Error, JSON.stringify(env));
  }
});

test("formatUsageReport: 숫자와 뜻을 같이 적고, 비율은 분모가 0 이면 '-'", () => {
  const c = clock(NOON - DAY);
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "A", "ask");
  log.record("T1", "F", "auto_analysis", 75_000);
  c.days(1);
  const text = formatUsageReport(log.report());
  assert.match(text, /12월 16일\(수\)까지/);
  assert.match(text, /하루 1명 · 7일 1명\(그 전 7일 0명\) · 30일 1명/);
  assert.match(text, /DAU\/MAU: 그날 100% · 30일 평균 100%/);
  assert.match(text, /그 전 7일에 쓴 0명 가운데 0명\(-\)/);
  assert.match(text, /질문 1 \/ 1/);
  assert.match(text, /자동 분석: 1 \/ 1건 · 받은 사람 7일 1명 · 알림 뒤 답까지 중앙값 1분 15초/);
  assert.ok(!text.includes("오늘 지금까지"));
  assert.match(formatUsageReport(log.reportNow()), /오늘 지금까지 쓴 사람: 0명/);
  const empty = new UsageLog(":memory:", { now: () => NOON, timeZone: "Asia/Seoul" });
  const none = formatUsageReport(empty.report());
  assert.match(none, /DAU\/MAU: 그날 - · 30일 평균 -/);
  // 식별값을 만드는 비밀값이 같은 DB 에 있어 가명정보가 아니다. 글에도 가명이라고 쓰지 않는다.
  assert.doesNotMatch(text, /가명/);
  assert.ok(!none.includes("중앙값"));
  log.close(); empty.close();
});

test("USAGE_COMMAND: 지표 요청 글", () => {
  for (const s of ["지표", "이용 지표", "사용지표"]) assert.match(s, USAGE_COMMAND);
  for (const s of ["지표 보여줘", "CPU 지표", "지표?"]) assert.doesNotMatch(s, USAGE_COMMAND);
});

test("USAGE_FORGET_COMMAND: 본인 이용 기록 삭제 요청 글", () => {
  for (const s of ["이용 기록 삭제", "이용기록 삭제", "이용기록삭제", "내 이용 기록 삭제", "이용 기록 삭제해줘", "이용 기록 삭제해 주세요"]) {
    assert.match(s, USAGE_FORGET_COMMAND, s);
  }
  // 조사, '지워', 끝의 문장부호가 붙어도 같은 요청이다.
  for (const s of ["이용 기록을 삭제해줘", "이용 기록 지워줘", "이용 기록을 지워 주세요", "내 이용 기록을 삭제해 주세요", "이용 기록 삭제.", "이용 기록 삭제해 주세요!",
    "이용 기록 지워줘~", "이용 기록 삭제해", "이용 기록을 지워", "제 이용 기록 삭제해 주세요.", "이용 기록 삭제해줘요", "이용 기록 지워 줘요"]) {
    assert.match(s, USAGE_FORGET_COMMAND, s);
  }
  for (const s of ["기록 삭제", "이용 기록", "알림 이용 기록 삭제", "이용 기록 삭제하면 어떻게 돼?", "로그 기록 삭제"]) {
    assert.doesNotMatch(s, USAGE_FORGET_COMMAND, s);
  }
  // 묻는 글, 다른 말이 이어지는 글, 남의 기록을 가리키는 글은 명령이 아니다.
  for (const s of ["이용 기록 삭제?", "이용 기록 삭제해줘?", "이용 기록 지워도 돼?", "이용 기록을 삭제하면 어떻게 돼", "이용 기록 삭제 방법 알려줘", "이용 기록 삭제했어",
    "이용 기록 삭제해줘 그리고 CPU 알려줘", "다른 사람 이용 기록 삭제", "이용 기록을 지워준 적 있어", "이용 기록 삭제.어떻게 해", "이용 기록을", "이용 기록 지워진 거야"]) {
    assert.doesNotMatch(s, USAGE_FORGET_COMMAND, s);
  }
});

test("forgetUser: 그 워크스페이스의 그 사람 기록만 지우고, 지운 시각과 건수를 사람 식별 없이 남긴다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const c = clock();
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "U1", "ask");
  log.record("T1", "U1", "rule_request");
  log.record("T1", "U2", "ask");
  log.record("T2", "U1", "ask");
  const actor = log.actor("T1", "U1");
  assert.equal(log.forgetUser("T1", "U1"), 2);
  // 지운 뒤 같은 요청은 0건이어도 요청을 받은 기록을 남긴다.
  c.set(NOON + 60_000);
  assert.equal(log.forgetUser("T1", "U1"), 0);
  const r = log.report(log.today());
  assert.equal(r.dau, 2);
  assert.equal(r.workspaces, 2);
  assert.deepEqual(logs, [
    `[usage] deleted reason=user team=T1 count=2 at=${new Date(NOON).toISOString()}`,
    `[usage] deleted reason=user team=T1 count=0 at=${new Date(NOON + 60_000).toISOString()}`,
  ]);
  assert.ok(!logs.join("\n").includes(actor));
  log.close();
});

test("purge·forgetTeam: 지운 시각과 건수를 남기고, 지울 것이 없는 정기 삭제는 남기지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const c = clock(NOON - (USAGE_RETENTION_DAYS + 1) * DAY);
  const log = new UsageLog(":memory:", { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "A", "ask");
  c.set(NOON - 2 * DAY);
  log.record("T1", "A", "ask"); log.record("T2", "B", "ask"); log.record("T2", "C", "ask");
  c.set(NOON);
  assert.equal(log.purge(), 1);
  assert.equal(log.purge(), 0);
  assert.equal(log.forgetTeam("T2"), 2);
  assert.equal(log.forgetTeam("T2"), 0);
  const at = new Date(NOON).toISOString();
  assert.deepEqual(logs, [
    `[usage] deleted reason=retention count=1 at=${at}`,
    `[usage] deleted reason=uninstall team=T2 count=2 at=${at}`,
    `[usage] deleted reason=uninstall team=T2 count=0 at=${at}`,
  ]);
  log.close();
});

test("지운 기록은 지표 DB 파일의 빈 자리에도 남지 않는다", (t) => {
  t.mock.method(console, "log", () => {});
  const dir = mkdtempSync(join(tmpdir(), "usage-erase-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const log = new UsageLog(path, { now: clock().now, timeZone: "Asia/Seoul" });
  log.record("T1", "U1", "ask");
  log.record("T1", "U2", "ask");
  const gone = log.actor("T1", "U1");
  const kept = log.actor("T1", "U2");
  assert.ok(readFileSync(path).includes(gone), "지우기 전에는 파일에 있다");
  assert.equal(log.forgetUser("T1", "U1"), 1);
  log.close();
  const bytes = readFileSync(path);
  assert.ok(bytes.includes(kept), "남은 사람의 기록은 그대로 있다");
  assert.ok(!bytes.includes(gone), "지운 사람의 식별값이 파일에 남아 있다");
});

test("다시 열 때 지운 만료 기록도 지표 DB 파일의 빈 자리에 남지 않는다", (t) => {
  t.mock.method(console, "log", () => {});
  const dir = mkdtempSync(join(tmpdir(), "usage-erase-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const c = clock();
  const log = new UsageLog(path, { now: c.now, timeZone: "Asia/Seoul" });
  log.record("T1", "U1", "ask");
  c.days(1);
  log.record("T1", "U2", "ask");
  const gone = log.actor("T1", "U1");
  const kept = log.actor("T1", "U2");
  log.close();
  assert.ok(readFileSync(path).includes(gone), "지우기 전에는 파일에 있다");
  // U1 의 기록만 보관 기간이 지났다. 생성자의 정리가 지운다.
  c.set(NOON + USAGE_RETENTION_DAYS * DAY + 1);
  const reopened = new UsageLog(path, { now: c.now, timeZone: "Asia/Seoul" });
  assert.equal(reopened.report(reopened.today()).mau, 0);
  reopened.close();
  const bytes = readFileSync(path);
  assert.ok(bytes.includes(kept), "남은 사람의 기록은 그대로 있다");
  assert.ok(!bytes.includes(gone), "지운 사람의 식별값이 파일에 남아 있다");
});

test("앱을 지운 워크스페이스의 기록도 지표 DB 파일의 빈 자리에 남지 않는다", (t) => {
  t.mock.method(console, "log", () => {});
  const dir = mkdtempSync(join(tmpdir(), "usage-erase-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const log = new UsageLog(path, { now: clock().now, timeZone: "Asia/Seoul" });
  log.record("T1", "U1", "ask");
  log.record("T2", "U2", "ask");
  const gone = log.actor("T1", "U1");
  const kept = log.actor("T2", "U2");
  assert.ok(readFileSync(path).includes(gone), "지우기 전에는 파일에 있다");
  assert.equal(log.forgetTeam("T1"), 1);
  log.close();
  const bytes = readFileSync(path);
  assert.ok(bytes.includes(kept), "남은 워크스페이스의 기록은 그대로 있다");
  assert.ok(!bytes.includes(gone), "지운 워크스페이스 사람의 식별값이 파일에 남아 있다");
});

test("많이 지워 페이지가 통째로 비어도 지운 기록이 지표 DB 파일에 남지 않는다", (t) => {
  t.mock.method(console, "log", () => {});
  const dir = mkdtempSync(join(tmpdir(), "usage-erase-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const log = new UsageLog(path, { now: clock().now, timeZone: "Asia/Seoul" });
  // 한두 줄만 지우면 그 줄이 있던 페이지가 계속 쓰여 secure_delete 가 약한 설정(FAST)이어도 덮인다.
  // 페이지 여러 장이 통째로 비어야 빈 페이지까지 덮는지 알 수 있다.
  const gone: string[] = [];
  for (let i = 0; i < 400; i++) {
    log.record("T1", `U${i}`, "ask");
    gone.push(log.actor("T1", `U${i}`));
  }
  log.record("T2", "U1", "ask");
  const kept = log.actor("T2", "U1");
  assert.equal(log.forgetTeam("T1"), 400);
  log.close();
  const bytes = readFileSync(path);
  assert.ok(bytes.includes(kept), "남은 워크스페이스의 기록은 그대로 있다");
  assert.equal(gone.filter((actor) => bytes.includes(actor)).length, 0, "지운 사람의 식별값이 빈 페이지에 남아 있다");
});

/** 기록 n 건이 든 지표 DB 파일을 만든다. */
function leftover(t: { after: (fn: () => void) => void }, n: number): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "usage-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "usage.sqlite");
  const log = new UsageLog(path, { now: clock().now, timeZone: "Asia/Seoul" });
  for (let i = 0; i < n; i++) log.record("T1", `U${i}`, "ask");
  log.close();
  return { dir, path };
}

test("discardUsageData: 이용 지표를 끈 채 시작하면 남은 지표 DB 를 지우고 지운 시각과 건수를 남긴다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const { path } = leftover(t, 3);
  // 저널 파일이 남아 있으면 같이 지운다.
  writeFileSync(`${path}-journal`, "");
  const env = { USAGE_METRICS: "0", USAGE_METRICS_DB: path };
  assert.equal(discardUsageData(env, clock().now), 3);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(`${path}-journal`), false);
  assert.deepEqual(logs, [`[usage] deleted reason=disabled count=3 at=${new Date(NOON).toISOString()}`]);
  // 지울 것이 없으면 아무것도 하지 않고 이력도 남기지 않는다.
  assert.equal(discardUsageData(env, clock().now), null);
  assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: ":memory:" }, clock().now), null);
  assert.equal(logs.length, 1);
});

test("discardUsageData: 따로 정하지 않았으면 사용자 토큰 DB 옆의 지표 DB 를 지운다", (t) => {
  t.mock.method(console, "log", () => {});
  const { dir, path } = leftover(t, 1);
  assert.equal(discardUsageData({ USAGE_METRICS: "0", SLACK_USER_TOKENS_DB: join(dir, "user_tokens.sqlite") }, clock().now), 1);
  assert.equal(existsSync(path), false);
});

test("discardUsageData: 이용 지표가 켜져 있으면 지우지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const { path } = leftover(t, 2);
  for (const flag of [undefined, "", "1"]) {
    assert.equal(discardUsageData({ USAGE_METRICS: flag, USAGE_METRICS_DB: path }, clock().now), null);
  }
  assert.equal(existsSync(path), true);
  assert.deepEqual(logs, []);
});

test("discardUsageData: 지표 DB 가 아닌 파일은 지우지 않고 봇을 시작하지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  // 지표 표와 다른 표가 같이 있는 파일(경로를 잘못 적어 다른 DB 를 가리킨 경우).
  const { dir, path } = leftover(t, 2);
  const db = new Database(path);
  db.exec("CREATE TABLE user_tokens (k TEXT PRIMARY KEY, v BLOB NOT NULL)");
  db.close();
  assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), /지표 DB 를 지우지 못했어요/);
  assert.equal(existsSync(path), true);
  // SQLite 파일이 아닌 것.
  const text = join(dir, "notes.txt");
  writeFileSync(text, "이 파일은 DB 가 아니다. ".repeat(200));
  assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: text }, clock().now), /지표 DB 를 지우지 못했어요/);
  assert.equal(existsSync(text), true);
  assert.deepEqual(logs, []);
});

/** 설정한 경로 자체가 남아 있는지(가리키는 곳이 없는 링크도 남은 것으로 본다). */
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

test("discardUsageData: WAL 모드로 다른 연결이 연 지표 DB 도 본 파일과 -wal, -shm 을 모두 지운다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const { path } = leftover(t, 3);
  const other = new Database(path);
  t.after(() => other.close());
  other.pragma("journal_mode = WAL");
  other.prepare("INSERT INTO usage_events (at, day, team, actor, kind, ms) VALUES (?, ?, ?, ?, ?, ?)").run(NOON, "2026-12-17", "T1", "a".repeat(32), "ask", null);
  for (const suffix of ["", "-wal", "-shm"]) assert.equal(existsSync(`${path}${suffix}`), true, `지우기 전에는 ${suffix || "본 파일"}이 있다`);
  // -wal 에만 있는 줄도 센다.
  assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), 4);
  for (const suffix of ["", "-wal", "-shm"]) assert.equal(existsSync(`${path}${suffix}`), false, `${suffix || "본 파일"}이 남아 있다`);
  assert.deepEqual(logs, [`[usage] deleted reason=disabled count=4 at=${new Date(NOON).toISOString()}`]);
});

test("discardUsageData: 이름이 sqlite 로 시작해도 SQLite 내부 표가 아니면 다른 표로 보고 지우지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  for (const name of ["sqlite3_cache", "SQLITEX"]) {
    const dir = mkdtempSync(join(tmpdir(), "usage-off-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // 지표 표 옆에 있을 때와 그 표만 있을 때 모두.
    for (const path of [leftover(t, 2).path, join(dir, "usage.sqlite")]) {
      const db = new Database(path);
      db.exec(`CREATE TABLE ${name} (k TEXT PRIMARY KEY, v BLOB NOT NULL); INSERT INTO ${name} VALUES ('k', x'00')`);
      db.close();
      assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), /지표 DB 를 지우지 못했어요/, name);
      assert.equal(existsSync(path), true, name);
    }
  }
  assert.deepEqual(logs, []);
  // SQLite 가 스스로 만든 표(sqlite_stat1)는 다른 표가 아니다.
  const { path } = leftover(t, 2);
  const db = new Database(path);
  db.exec("ANALYZE");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sqlite_stat1'").get() as { n: number }).n, 1);
  db.close();
  assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), 2);
  assert.equal(existsSync(path), false);
});

test("discardUsageData: 뷰가 있는 파일은 지우지 않고 봇을 시작하지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  // 뷰만 있는 파일.
  const dir = mkdtempSync(join(tmpdir(), "usage-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const only = join(dir, "usage.sqlite");
  const db = new Database(only);
  db.exec("CREATE VIEW recent AS SELECT 1 AS n");
  db.close();
  assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: only }, clock().now), /지표 DB 를 지우지 못했어요/);
  assert.equal(existsSync(only), true);
  // 지표 표 옆에 뷰가 있는 파일. 뷰 이름이 지표 표 이름이어도 지표 표가 아니다.
  for (const sql of ["CREATE VIEW recent AS SELECT * FROM usage_events", "DROP TABLE usage_reports; CREATE VIEW usage_reports AS SELECT 1 AS day"]) {
    const { path } = leftover(t, 2);
    const mixed = new Database(path);
    mixed.exec(sql);
    mixed.close();
    assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), /지표 DB 를 지우지 못했어요/, sql);
    assert.equal(existsSync(path), true, sql);
  }
  assert.deepEqual(logs, []);
});

test("discardUsageData: 표가 하나도 없는 파일(0바이트 파일, 빈 DB)은 그대로 두고 이력도 남기지 않는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const dir = mkdtempSync(join(tmpdir(), "usage-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zero = join(dir, "zero.sqlite");
  writeFileSync(zero, "");
  // 표를 만들었다 지워 표는 없고 크기는 있는 DB.
  const empty = join(dir, "empty.sqlite");
  const db = new Database(empty);
  db.exec("CREATE TABLE gone (k TEXT); DROP TABLE gone");
  db.close();
  assert.ok(readFileSync(empty).length > 0);
  for (const path of [zero, empty]) {
    assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: path }, clock().now), null, path);
    assert.equal(existsSync(path), true, path);
  }
  assert.deepEqual(logs, []);
});

test("discardUsageData: 경로가 심볼릭 링크면 가리키는 원본 파일과 그 옆의 파일, 링크를 모두 지운다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const { dir, path } = leftover(t, 2);
  writeFileSync(`${path}-journal`, "");
  const link = join(dir, "link.sqlite");
  symlinkSync(path, link);
  assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: link }, clock().now), 2);
  assert.equal(existsSync(path), false, "원본 파일이 남아 있다");
  assert.equal(existsSync(`${path}-journal`), false, "원본 옆의 저널 파일이 남아 있다");
  assert.equal(present(link), false, "링크가 남아 있다");
  assert.deepEqual(logs, [`[usage] deleted reason=disabled count=2 at=${new Date(NOON).toISOString()}`]);
});

test("discardUsageData: 가리키는 곳이 없는 링크는 지울 것이 없는 것으로 본다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const dir = mkdtempSync(join(tmpdir(), "usage-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, "link.sqlite");
  symlinkSync(join(dir, "nowhere.sqlite"), link);
  assert.equal(discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: link }, clock().now), null);
  assert.deepEqual(logs, []);
});

test("discardUsageData: 링크가 가리키는 파일이 지표 DB 가 아니면 원본과 링크를 그대로 두고, 오류에는 설정한 경로를 적는다", (t) => {
  const logs: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  const { dir, path } = leftover(t, 2);
  const db = new Database(path);
  db.exec("CREATE TABLE user_tokens (k TEXT PRIMARY KEY, v BLOB NOT NULL)");
  db.close();
  const link = join(dir, "link.sqlite");
  symlinkSync(path, link);
  assert.throws(() => discardUsageData({ USAGE_METRICS: "0", USAGE_METRICS_DB: link }, clock().now),
    (err: Error) => err.message.includes("지표 DB 를 지우지 못했어요") && err.message.includes(`(${link})`));
  assert.equal(existsSync(path), true);
  assert.equal(present(link), true);
  assert.deepEqual(logs, []);
});
