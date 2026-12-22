// 이용 지표 — 사람들이 WhaTap AI 를 계속 쓰는지 숫자로 본다.
//
// 기능을 쓸 때마다 한 줄(언제, 어느 워크스페이스, 누가, 무엇을)을 남기고, 그 줄로 하루·7일·30일 사용자 수,
// DAU/MAU, 다시 쓴 비율, 기능별 횟수, 자동 분석이 걸린 시간을 센다. 질문 내용은 남기지 않는다.
// 사람은 Slack 사용자 ID 대신 이 DB 에 있는 비밀값으로 일방향 변환한 식별값(HMAC)으로 남긴다.
// 비밀값이 같은 DB 에 있어 이 파일만 있으면 Slack 사용자 ID 로 식별값을 다시 만들 수 있다. 그래서 가명정보가 아니라
// 개인정보로 다루고, 사용자가 본인 기록을 지울 수 있게 한다(forgetUser). 지울 때마다 시각과 건수를 로그로 남긴다.

import Database from "better-sqlite3";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/** 사람이 직접 쓴 기능. 이 가운데 하나라도 한 사람을 그날 쓴 사람으로 센다. */
export const ACTIVE_KINDS = ["ask", "rule_request", "rule_saved", "rule_undone", "alert_analysis", "analysis_setting"] as const;
/** 사람이 누르지 않아도 봇이 한 일. 받은 사람은 쓴 사람에 넣지 않는다. */
export const PASSIVE_KINDS = ["auto_analysis"] as const;
export type UsageKind = (typeof ACTIVE_KINDS)[number] | (typeof PASSIVE_KINDS)[number];

const KINDS = new Set<string>([...ACTIVE_KINDS, ...PASSIVE_KINDS]);
const ACTIVE_SQL = ACTIVE_KINDS.map((k) => `'${k}'`).join(",");

/** 지표의 시계와 매일 올리는 타이머. 테스트는 이것을 바꿔 끼운다. */
export const usageTimers = {
  now: (): number => Date.now(),
  setInterval: (fn: () => unknown, ms: number): unknown => setInterval(fn, ms),
};

/** 보관 기간. 개인정보 처리방침 4절과 같아야 한다. */
export const USAGE_RETENTION_DAYS = 180;

export interface UsageSettings {
  db: string;
  timeZone: string;
  /** 매일 지표를 올릴 곳과 시각(timeZone 기준 시). 없으면 올리지 않는다. */
  report?: { team: string; channel: string; hour: number };
  /** DM 에 `지표` 를 보내 지표를 볼 수 있는 사람. `팀ID:사용자ID`. */
  admins: Set<string>;
}

const list = (value: string | undefined) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** 꺼져 있으면 null. 값이 틀리면 시작하지 않는다(조용히 안 세는 것보다 낫다). */
export function loadUsageSettings(env: Record<string, string | undefined>): UsageSettings | null {
  const flag = (env.USAGE_METRICS ?? "").trim();
  if (flag === "0") return null;
  if (flag !== "" && flag !== "1") throw new Error(`USAGE_METRICS 는 1(켜기) 또는 0(끄기)이어야 해요: ${flag}`);
  const timeZone = (env.USAGE_TIME_ZONE ?? "").trim() || "Asia/Seoul";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
  } catch {
    throw new Error(`USAGE_TIME_ZONE 이 올바른 시간대가 아니에요: ${timeZone}`);
  }
  const target = (env.USAGE_REPORT_TARGET ?? "").trim();
  let report: UsageSettings["report"];
  if (target) {
    const m = /^(T[A-Z0-9]+):([CDG][A-Z0-9]+)$/.exec(target);
    if (!m) throw new Error(`USAGE_REPORT_TARGET 은 워크스페이스ID:채널ID 여야 해요: ${target}`);
    const rawHour = (env.USAGE_REPORT_HOUR ?? "").trim() || "9";
    if (!/^(?:[0-9]|1[0-9]|2[0-3])$/.test(rawHour)) throw new Error(`USAGE_REPORT_HOUR 는 0~23 사이 정수여야 해요: ${rawHour}`);
    report = { team: m[1], channel: m[2], hour: Number(rawHour) };
  }
  const admins = new Set<string>();
  for (const a of list(env.USAGE_ADMINS)) {
    if (!/^T[A-Z0-9]+:[UW][A-Z0-9]+$/.test(a)) throw new Error(`USAGE_ADMINS 는 워크스페이스ID:사용자ID 를 쉼표로 나눈 목록이어야 해요: ${a}`);
    admins.add(a);
  }
  return { db: (env.USAGE_METRICS_DB ?? "").trim() || besideTokens(env), timeZone, report, admins };
}

/** 기본 위치는 사용자 토큰 DB 와 같은 폴더다. 운영은 작업 폴더가 배포할 때마다 바뀌어 ./data 에 두면 기록을 잃는다. */
function besideTokens(env: Record<string, string | undefined>): string {
  const tokens = (env.SLACK_USER_TOKENS_DB ?? "").trim() || "./data/user_tokens.sqlite";
  return tokens === ":memory:" ? ":memory:" : join(dirname(tokens), "usage.sqlite");
}

const USAGE_TABLES = new Set(["usage_events", "usage_meta", "usage_reports"]);

/**
 * 이용 지표를 끈 채(USAGE_METRICS=0) 시작할 때 전에 남긴 지표 DB 를 지운다. 끈 동안에는 보관 기간 정리, 본인 삭제,
 * 앱 제거 삭제가 돌지 않아 그대로 두면 기한 없이 남는다. 지운 건수를 돌려주고 삭제 이력을 남긴다. 지울 파일이 없으면 null.
 * 지표 표만 있는 파일일 때만 지운다. 확인하거나 지우지 못하면 던져서 봇이 시작하지 않는다 — 기록이 남은 채로
 * 이용 기록을 남기지 않는다고 답하지 않게 한다. 표가 하나도 없는 파일은 지표 DB 가 아니라서 그대로 두고 null.
 */
export function discardUsageData(env: Record<string, string | undefined>, now: () => number = Date.now): number | null {
  if ((env.USAGE_METRICS ?? "").trim() !== "0") return null;
  const path = (env.USAGE_METRICS_DB ?? "").trim() || besideTokens(env);
  if (path === ":memory:" || !existsSync(path)) return null;
  let count = 0;
  try {
    // 경로가 심볼릭 링크면 원본을 확인하고 원본을 지운다. 링크만 지우면 기록이 남는다.
    const real = realpathSync(path);
    const db = new Database(real, { readonly: true, fileMustExist: true });
    try {
      // 표와 뷰를 모두 본다. SQLite 내부 표는 이름이 sqlite_ 로 시작한다. LIKE 의 _ 는 아무 한 글자라서 쓰지 않는다.
      const found = (db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view')").all() as { type: string; name: string }[])
        .filter((row) => !(row.type === "table" && row.name.toLowerCase().startsWith("sqlite_")));
      const other = found.filter((row) => row.type !== "table" || !USAGE_TABLES.has(row.name));
      if (other.length > 0) throw new Error(`지표 표가 아닌 표나 뷰가 있어요(${other.length}개)`);
      if (found.length === 0) return null;
      if (found.some((row) => row.name === "usage_events")) count = (db.prepare("SELECT COUNT(*) AS n FROM usage_events").get() as { n: number }).n;
    } finally {
      db.close();
    }
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${real}${suffix}`, { force: true });
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(path, { force: true });
  } catch (err) {
    throw new Error(`이용 지표를 껐지만 남은 지표 DB 를 지우지 못했어요(${path}): ${err instanceof Error ? err.message : String(err)}. 파일을 확인해 직접 지우거나 USAGE_METRICS_DB 를 고쳐 주세요.`);
  }
  console.log(`[usage] deleted reason=disabled count=${count} at=${new Date(now()).toISOString()}`);
  return count;
}

/** `YYYY-MM-DD` 에 n일을 더한다(달력 계산이라 시간대와 무관). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 그 시각이 timeZone 에서 무슨 날, 몇 시인지. 호스트 시간대는 쓰지 않는다. */
export function localTime(ms: number, timeZone: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(ms);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

export interface UsageReport {
  day: string;
  dau: number;
  wau: number;
  prevWau: number;
  mau: number;
  /** 30일(데이터가 30일보다 짧으면 그 날수) 동안 하루 사용자 수의 평균. */
  avgDau: number;
  /** 그 전 7일에 쓴 사람 가운데 최근 7일에 다시 쓴 사람. */
  returned: number;
  newDay: number;
  newWeek: number;
  counts: Record<UsageKind, { day: number; week: number }>;
  autoReceivers: number;
  /** 최근 7일 자동 분석이 알림 뒤 답을 올리기까지 걸린 시간의 중앙값(ms). 없으면 null. */
  autoMedianMs: number | null;
  workspaces: number;
  /** 지금 시각 기준 오늘 쓴 사람(요청해서 본 지표에만). */
  todaySoFar?: number;
}

export class UsageLog {
  private readonly db: Database.Database;
  private readonly salt: Buffer;
  private readonly now: () => number;
  readonly timeZone: string;

  constructor(path: string, opts: { now?: () => number; timeZone: string }) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    // 지운 줄이 파일의 빈 자리에 남지 않게 0 으로 덮는다(본인 삭제, 앱 제거, 보관 기간 정리 모두).
    this.db.pragma("secure_delete = ON");
    this.now = opts.now ?? Date.now;
    this.timeZone = opts.timeZone;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_events (
        at INTEGER NOT NULL, day TEXT NOT NULL, team TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS usage_events_day ON usage_events(day);
      CREATE INDEX IF NOT EXISTS usage_events_at ON usage_events(at);
      CREATE TABLE IF NOT EXISTS usage_meta (k TEXT PRIMARY KEY, v BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_reports (day TEXT PRIMARY KEY, at INTEGER NOT NULL);
    `);
    // 서버가 멈춘 사이 만료된 기록은 첫 집계 전에 지운다.
    this.purge();
    const row = this.db.prepare("SELECT v FROM usage_meta WHERE k = 'salt'").get() as { v: Buffer } | undefined;
    if (row) {
      this.salt = row.v;
    } else {
      this.salt = randomBytes(32);
      this.db.prepare("INSERT INTO usage_meta (k, v) VALUES ('salt', ?)").run(this.salt);
    }
  }

  today(): string {
    return localTime(this.now(), this.timeZone).day;
  }

  /** 같은 사람은 늘 같은 식별값이 된다. Slack 사용자 ID 는 DB 에 남지 않지만, 같은 DB 의 비밀값으로 다시 계산할 수 있다. */
  actor(teamId: string, userId: string): string {
    return createHmac("sha256", this.salt).update(`${teamId}\n${userId}`).digest("hex").slice(0, 32);
  }

  /** 기능을 한 번 썼다고 남긴다. 지표 때문에 답이 막히면 안 되므로 실패해도 던지지 않는다. */
  record(teamId: string, userId: string, kind: UsageKind, ms?: number): void {
    if (!teamId || !userId || !KINDS.has(kind)) return;
    try {
      const at = this.now();
      const duration = ms !== undefined && Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
      this.db.prepare("INSERT INTO usage_events (at, day, team, actor, kind, ms) VALUES (?, ?, ?, ?, ?, ?)")
        .run(at, localTime(at, this.timeZone).day, teamId, this.actor(teamId, userId), kind, duration);
    } catch (err) {
      console.warn(`[usage] record failed kind=${kind}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 앱을 지운 워크스페이스의 기록을 지운다. */
  forgetTeam(teamId: string): number {
    const count = this.db.prepare("DELETE FROM usage_events WHERE team = ?").run(teamId).changes;
    this.deleted("uninstall", count, teamId);
    return count;
  }

  /** 사용자가 요청하면 그 워크스페이스에서 그 사람의 기록을 지운다. */
  forgetUser(teamId: string, userId: string): number {
    const count = this.db.prepare("DELETE FROM usage_events WHERE team = ? AND actor = ?").run(teamId, this.actor(teamId, userId)).changes;
    this.deleted("user", count, teamId);
    return count;
  }

  /** 보관 기간이 지난 기록을 지운다. */
  purge(): number {
    // 집계 날짜가 아니라 기록한 시각으로 계산해야 다음 자정까지 더 보관하지 않는다.
    const cutoff = this.now() - USAGE_RETENTION_DAYS * 86_400_000;
    this.db.prepare("DELETE FROM usage_reports WHERE at <= ?").run(cutoff);
    const count = this.db.prepare("DELETE FROM usage_events WHERE at <= ?").run(cutoff).changes;
    // 5분마다 돌므로 지운 것이 있을 때만 남긴다.
    if (count > 0) this.deleted("retention", count);
    return count;
  }

  /** 삭제 이력 — 지운 사유, 시각, 건수. 누구의 기록인지(식별값)는 남기지 않는다. */
  private deleted(reason: "retention" | "uninstall" | "user", count: number, teamId?: string): void {
    console.log(`[usage] deleted reason=${reason}${teamId ? ` team=${teamId}` : ""} count=${count} at=${new Date(this.now()).toISOString()}`);
  }

  /** 그날 지표를 올릴 차례를 잡는다. 이미 올렸으면(재시작 뒤에도) false. */
  claim(day: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO usage_reports (day, at) VALUES (?, ?)").run(day, this.now()).changes === 1;
  }

  /** 올리지 못했을 때 차례를 돌려놓아 다음에 다시 올린다. */
  release(day: string): void {
    this.db.prepare("DELETE FROM usage_reports WHERE day = ?").run(day);
  }

  private distinct(from: string, to: string): number {
    return (this.db.prepare(`SELECT COUNT(DISTINCT actor) AS n FROM usage_events WHERE day BETWEEN ? AND ? AND kind IN (${ACTIVE_SQL})`)
      .get(from, to) as { n: number }).n;
  }

  /** day 까지(그날 포함)의 지표. 기본은 어제. */
  report(day = addDays(this.today(), -1)): UsageReport {
    const w0 = addDays(day, -6), p0 = addDays(day, -13), p1 = addDays(day, -7), m0 = addDays(day, -29);
    const first = (this.db.prepare(`SELECT MIN(day) AS d FROM usage_events WHERE kind IN (${ACTIVE_SQL})`).get() as { d: string | null }).d;
    const from = first && first > m0 ? first : m0;
    const span = first && first <= day ? Math.round((Date.parse(day) - Date.parse(from)) / 86_400_000) + 1 : 30;
    const activeDays = (this.db.prepare(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT day, actor FROM usage_events WHERE day BETWEEN ? AND ? AND kind IN (${ACTIVE_SQL}))`,
    ).get(m0, day) as { n: number }).n;
    const returned = (this.db.prepare(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT actor FROM usage_events WHERE day BETWEEN ? AND ? AND kind IN (${ACTIVE_SQL}))
       WHERE actor IN (SELECT actor FROM usage_events WHERE day BETWEEN ? AND ? AND kind IN (${ACTIVE_SQL}))`,
    ).get(p0, p1, w0, day) as { n: number }).n;
    const firstSeen = (a: string, b: string) => (this.db.prepare(
      `SELECT COUNT(*) AS n FROM (SELECT actor, MIN(day) AS d FROM usage_events WHERE kind IN (${ACTIVE_SQL}) GROUP BY actor) WHERE d BETWEEN ? AND ?`,
    ).get(a, b) as { n: number }).n;
    const counts = Object.fromEntries([...ACTIVE_KINDS, ...PASSIVE_KINDS].map((k) => [k, { day: 0, week: 0 }])) as UsageReport["counts"];
    for (const r of this.db.prepare(
      "SELECT kind, SUM(day = ?) AS d, COUNT(*) AS w FROM usage_events WHERE day BETWEEN ? AND ? GROUP BY kind",
    ).all(day, w0, day) as { kind: string; d: number; w: number }[]) {
      if (KINDS.has(r.kind)) counts[r.kind as UsageKind] = { day: r.d, week: r.w };
    }
    const ms = (this.db.prepare("SELECT ms FROM usage_events WHERE kind = 'auto_analysis' AND ms IS NOT NULL AND day BETWEEN ? AND ? ORDER BY ms")
      .all(w0, day) as { ms: number }[]).map((r) => r.ms);
    const median = ms.length ? (ms.length % 2 ? ms[(ms.length - 1) / 2] : (ms[ms.length / 2 - 1] + ms[ms.length / 2]) / 2) : null;
    return {
      day,
      dau: this.distinct(day, day),
      wau: this.distinct(w0, day),
      prevWau: this.distinct(p0, p1),
      mau: this.distinct(m0, day),
      avgDau: span > 0 ? activeDays / Math.min(30, span) : 0,
      returned,
      newDay: firstSeen(day, day),
      newWeek: firstSeen(w0, day),
      counts,
      autoReceivers: (this.db.prepare("SELECT COUNT(DISTINCT actor) AS n FROM usage_events WHERE kind = 'auto_analysis' AND day BETWEEN ? AND ?")
        .get(w0, day) as { n: number }).n,
      autoMedianMs: median,
      workspaces: (this.db.prepare(`SELECT COUNT(DISTINCT team) AS n FROM usage_events WHERE day BETWEEN ? AND ? AND kind IN (${ACTIVE_SQL})`)
        .get(w0, day) as { n: number }).n,
    };
  }

  /** 요청해서 보는 지표 — 어제까지의 지표에 오늘 지금까지 쓴 사람 수를 더한다. */
  reportNow(): UsageReport {
    const today = this.today();
    return { ...this.report(addDays(today, -1)), todaySoFar: this.distinct(today, today) };
  }

  close(): void {
    this.db.close();
  }
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "-");
const seconds = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}초` : `${Math.floor(ms / 60_000)}분 ${Math.round((ms % 60_000) / 1000)}초`);

/** Slack 에 올릴 글. 숫자와 그 뜻을 같이 적는다. */
export function formatUsageReport(r: UsageReport): string {
  const [y, m, d] = r.day.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const c = r.counts;
  const pair = (k: UsageKind) => `${c[k].day} / ${c[k].week}`;
  const lines = [
    `*WhaTap AI 이용 지표* · ${m}월 ${d}일(${weekday})까지`,
    ...(r.todaySoFar !== undefined ? [`• 오늘 지금까지 쓴 사람: ${r.todaySoFar}명`] : []),
    `• AI 기능을 쓴 사람: 하루 ${r.dau}명 · 7일 ${r.wau}명(그 전 7일 ${r.prevWau}명) · 30일 ${r.mau}명`,
    `• DAU/MAU: 그날 ${pct(r.dau, r.mau)} · 30일 평균 ${pct(r.avgDau, r.mau)}`,
    `• 다시 쓴 사람: 그 전 7일에 쓴 ${r.prevWau}명 가운데 ${r.returned}명(${pct(r.returned, r.prevWau)})`,
    `• 처음 쓴 사람: 하루 ${r.newDay}명 · 7일 ${r.newWeek}명`,
    `• 기능별 횟수(하루 / 7일): 질문 ${pair("ask")} · 알림 규칙 요청 ${pair("rule_request")} · 저장 ${pair("rule_saved")} · 되돌리기 ${pair("rule_undone")} · 알림 분석 ${pair("alert_analysis")} · 자동 분석 설정 ${pair("analysis_setting")}`,
    `• 자동 분석: ${pair("auto_analysis")}건 · 받은 사람 7일 ${r.autoReceivers}명` +
      (r.autoMedianMs !== null ? ` · 알림 뒤 답까지 중앙값 ${seconds(r.autoMedianMs)}` : ""),
    `• 쓴 워크스페이스: 7일 ${r.workspaces}곳`,
    "_쓴 사람은 질문, 알림 규칙, 알림 분석을 직접 한 사람이에요. 자동 분석만 받은 사람은 넣지 않아요. 사람은 Slack 사용자 ID 대신 변환한 식별값으로 셉니다._",
  ];
  return lines.join("\n");
}

export const USAGE_COMMAND = /^(?:이용\s*|사용\s*)?지표$/;

/**
 * 본인 이용 기록을 지우는 요청 글. 글 전체가 이것일 때만 명령으로 본다. 조사(`이용 기록을`), `지워`, 끝의 문장부호(. ! ~)는 받고,
 * 묻는 글(`?`)이나 다른 말이 이어지는 글은 받지 않는다 — 그런 글은 지우지 않고 평소 질문으로 간다.
 */
export const USAGE_FORGET_COMMAND = /^(?:(?:내|제)\s*)?이용\s*기록(?:을)?\s*(?:삭제(?:\s*해)?|지워)(?:\s*(?:줘|줘요|주세요))?\s*[.!~]*$/;
