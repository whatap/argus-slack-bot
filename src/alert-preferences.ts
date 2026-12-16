import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChipAction } from "./claude-loop.js";

// archiveId identifies an occurrence, NOT a rule. Only use fields present in
// both the create input and the default Korean WhaTap notification template.
type Condition = { level: string; rule: string };
export type Scope = { pcode: number; title: string; kind: string; filter: string; conditions: Condition[] };
export type Consent = { subject: string; since: number };
export type Actor = { teamId: string; channel: string; userId: string; ts: string; subject?: string };
type Setting = { revision?: number; ambiguous?: boolean; scope: Scope; subject: string; ts: string; ticket?: Consent; id?: string; expires?: number };
const literal = (s: unknown): s is string => typeof s === "string" && !!s && s.length <= 300 &&
  s === s.trim() && !/[\r\n\x00-\x1f]|\$\{|&(?:gt|lt|amp);/.test(s);
const level = (v: unknown): v is string => v === "Warning" || v === "Critical" || v === "Info";
const decode = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const name = (s: string) => s.startsWith("[AI] ") ? s : `[AI] ${s}`;

export function metricScope(input: unknown): Scope | undefined {
  const { pcodes, rule: r } = (input ?? {}) as { pcodes?: unknown; rule?: Record<string, unknown> };
  if (!Array.isArray(pcodes) || pcodes.length !== 1 || !Number.isSafeInteger(pcodes[0]) || pcodes[0] <= 0 || pcodes[0] > 2147483647 ||
      !r || !literal(r.title) || (r.enabled !== undefined && r.enabled !== true) ||
      // Argus applyMetaDefaults fills an omitted category for a template. The
      // actual thresholds must still be explicit, not inferred from a metaId.
      !(r.category == null || r.category === "" ? literal(r.metaId) : literal(r.category)) ||
      (r.basic !== undefined && typeof r.basic !== "boolean") || !Array.isArray(r.conditions) || !r.conditions.length || r.conditions.length > 3) return;
  const filter = r.selectString ?? "";
  if (filter !== "" && !literal(filter)) return;
  const conditions: Condition[] = [];
  for (const c of r.conditions) {
    if (!level(c?.level) || !literal(c.rule) || (c.enabled !== undefined && c.enabled !== true)) return;
    conditions.push({ level: c.level, rule: c.rule });
  }
  return { pcode: pcodes[0], title: name(r.title), kind: r.basic ? "BASIC" : "METRICS", filter, conditions };
}

// No conversational text or Slack button value participates in the binding.
export function confirmedMetric(input: unknown, actions: ChipAction[] | undefined) {
  const scope = metricScope(input);
  if (!scope || actions?.length !== 2) return;
  const a = actions.find(c => c.type === "applyEventRules")?.payload;
  const b = actions.find(c => c.type === "cancelEventRules")?.payload;
  const { rule } = input as { rule: Record<string, unknown> };
  if (a?.action !== "create" || a.pcodeCount !== 1 || a.targetLabel !== rule.title || b?.targetLabel !== rule.title ||
      typeof a.confirmToken !== "string" || !a.confirmToken || a.confirmToken !== b?.confirmToken ||
      a.summary !== `${rule.title} · 1 create / 0 skip / 0 fail`) return;
  if ("preview" in a) {
    const p = a.preview as { action?: unknown; items?: unknown; truncated?: unknown; rule?: Record<string, unknown> } | null;
    if (p?.action !== "create" || (p.truncated !== undefined && p.truncated !== 0) || !Array.isArray(p.items) || p.items.length !== 1 ||
        p.items[0]?.pcode !== scope.pcode || p.items[0]?.action !== "create" || !p.rule ||
        (p.rule.title !== rule.title && p.rule.title !== scope.title) ||
        !isDeepStrictEqual({ silentMs: 0, ...p.rule, title: rule.title }, { silentMs: 0, ...rule })) return;
  }
  return scope;
}

export function receivedMetric(event: { pcode: number; title: string; level: string }, text: string): Scope | undefined {
  // readAlert already rejects duplicate keys. Decode Slack escaping once, not arbitrary HTML.
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(" : ");
    if (i > 0) fields.set(line.slice(0, i), decode(line.slice(i + 3)));
  }
  const kind = fields.get("알림 종류"), filter = fields.get("이벤트 대상 필터링") ?? "";
  const rule = fields.get("알림 조건"), title = decode(event.title);
  if ((kind !== "METRICS" && kind !== "BASIC") || !level(event.level) || !literal(rule) || !literal(title) || (filter && !literal(filter))) return;
  return { pcode: event.pcode, title, kind, filter, conditions: [{ level: event.level, rule }] };
}

const overlap = (a: Scope, b: Scope) => a.pcode === b.pcode && a.title === b.title && a.kind === b.kind && a.filter === b.filter &&
  a.conditions.some(x => b.conditions.some(y => x.level === y.level && x.rule === y.rule));
const key = () => randomBytes(18).toString("hex");
const section = (text: string) => ({ type: "section", text: { type: "plain_text", text, emoji: false } });
const describe = (s: Scope) => `${s.pcode} · ${s.title} · ${s.conditions.map(c => `${c.level}: ${c.rule}`).join(", ")} · ${s.filter || "전체 대상"}`;
// 질문과 상태는 봇이 쓴 글이라 mrkdwn 으로, 규칙 이름·조건·필터는 남이 쓴 글이라 plain_text 로 그린다.
// plain_text section 은 줄바꿈을 한 줄로 붙여 보여 주므로 블록을 나눈다.
function controls(k: string, setting: Setting) {
  if (setting.ambiguous) return [section(`${describe(setting.scope)}\n같은 조건의 규칙을 구분할 수 없어 자동 분석을 중지했습니다. 제목을 다르게 설정하세요.`)];
  const draft = setting.expires !== undefined;
  const on = !!setting.ticket;
  const status = `자동 분석${draft ? " 예약" : ""}: *${on ? "켜짐" : "꺼짐"}*${draft ? " · [적용]을 눌러야 시작해요." : ""}`;
  const button = (op: string, text: string, chosen: boolean) => ({ type: "button", action_id: `alert_analysis:${op}:${k}:${setting.revision ?? 0}`,
    text: { type: "plain_text", text }, ...(chosen ? { style: "primary" } : {}) });
  return [
    { type: "section", block_id: `analysis_text:${k}`, text: { type: "mrkdwn", text:
      `*AI 자동 분석* — 이 알림이 오면 원인과 조치 방안을 분석할까요?\n${status}\n내 와탭 권한으로 조회만 하고 알림의 스레드에 답해요. 자동 조치는 없어요.` } },
    { type: "context", block_id: `analysis_scope:${k}`, elements: [
      { type: "plain_text", text: `대상: ${describe(setting.scope)}`, emoji: false },
      { type: "mrkdwn", text: "바꾸려면 `알림 분석 설정` · 로그아웃·재로그인·봇 재시작 시 꺼져요." },
    ] },
    { type: "actions", block_id: `analysis_buttons:${k}`, elements: [button("on", "예, 자동 분석", on), button("off", "아니요, 분석 안 함", false)] },
  ];
}
export function replaceControls(blocks: unknown[], k: string, replacement: unknown[]) {
  return blocks.flatMap(b => {
    const id = (b as { block_id?: string })?.block_id;
    return id === `analysis_text:${k}` ? replacement : id === `analysis_scope:${k}` || id === `analysis_buttons:${k}` ? [] : [b];
  });
}

// Single DM pilot. Bound memory, no tokens, no Slack message bodies. Expired
// previews and all settings on identity changes are discarded, never restored.
export class RulePreferences {
  private settings = new Map<string, Setting>();
  private recent: Scope[] = [];
  constructor(private target: { team: string; owner: string; channel: string; pcode: number }) {}

  clear() { this.settings.clear(); this.recent = []; }
  private prune() {
    for (const [id, s] of this.settings) if (s.expires && s.expires <= Date.now()) this.settings.delete(id);
  }
  owns(a: Actor) {
    return !!a.subject && !!a.ts && this.target.team === a.teamId && this.target.channel === a.channel && this.target.owner === a.userId;
  }
  private get(k: string, actor: Actor) {
    const s = this.settings.get(k);
    if (s && this.owns(actor) && s.subject === actor.subject && s.ts === actor.ts && (!s.expires || s.expires > Date.now())) return s;
  }
  offer(k: string, actor: Actor, scope?: Scope) {
    if (!scope || !this.owns(actor) || scope.pcode !== this.target.pcode) return [];
    this.prune();
    if (this.settings.size >= 20) return [section("자동 분석 설정 한도에 도달했습니다. 자동 분석은 시작하지 않습니다.")];
    const s = { subject: actor.subject!, ts: actor.ts, scope, expires: Date.now() + 300_000 };
    this.settings.set(k, s);
    return controls(k, s);
  }
  existing(actor: Actor, scope?: Scope) {
    if (!scope || !this.owns(actor) || scope.pcode !== this.target.pcode) return [];
    this.prune();
    const prior = [...this.settings].find(([, s]) => !s.expires && overlap(s.scope, scope));
    if (prior && (!isDeepStrictEqual(prior[1].scope, scope) || prior[1].subject !== actor.subject)) return [];
    if (!prior && this.settings.size >= 20) return [section("자동 분석 설정 한도에 도달했습니다.")];
    const s = prior?.[1] ?? { scope, subject: actor.subject!, ts: actor.ts };
    if (prior) this.settings.delete(prior[0]);
    s.ts = actor.ts;
    const id = key();
    this.settings.set(id, s);
    return controls(id, s);
  }
  decide(k: string, actor: Actor, on: boolean, revision: number) {
    const s = this.get(k, actor);
    if (!s || s.ambiguous || (s.revision ?? 0) !== revision) return;
    s.revision = revision + 1;
    s.ticket = on ? { subject: s.subject, since: Date.now() / 1000 } : undefined;
    return controls(k, s);
  }
  finish(k: string, actor: Actor, id?: string) {
    const s = this.get(k, actor);
    if (!s?.expires) return [];
    this.settings.delete(k);
    if (!id) return [];
    for (const [other, prev] of this.settings) {
      if (prev.expires || !overlap(prev.scope, s.scope)) continue;
      if (prev.ambiguous || (prev.id && prev.id !== id)) {
        prev.ticket = undefined;
        prev.ambiguous = true;
        return controls(other, prev);
      }
      this.settings.delete(other);
    }
    delete s.expires;
    s.id = id;
    if (s.ticket) s.ticket.since = Date.now() / 1000;
    const saved = key();
    this.settings.set(saved, s);
    return controls(saved, s);
  }
  remove(id: string) {
    for (const [k, s] of this.settings) if (s.id === id) this.settings.delete(k);
  }
  pendingEnabled(subject?: string) {
    return !!subject && [...this.settings.values()].some(s => !s.expires && s.ticket?.subject === subject && s.scope.title.startsWith("[AI] Slack Pending Pod"));
  }
  stopPending() {
    for (const s of this.settings.values()) if (s.scope.title.startsWith("[AI] Slack Pending Pod")) {
      s.ticket = undefined;
      s.revision = (s.revision ?? 0) + 1;
    }
  }
  current(ticket: Consent) { return [...this.settings.values()].some(s => !s.expires && s.ticket === ticket); }
  hasTitle(title: string) { return [...this.settings.values()].some(s => !s.expires && s.scope.title === title); }
  lookup(scope: Scope) {
    const matches = [...this.settings.values()].filter(s => !s.expires && overlap(s.scope, scope));
    if (matches.length === 1) return matches[0];
    if (!matches.length) this.recent = [scope, ...this.recent.filter(other => !overlap(scope, other))].slice(0, 8);
    return undefined;
  }
  menu(actor: Actor) {
    if (!this.owns(actor)) return [];
    this.prune();
    for (const scope of this.recent) {
      if (this.settings.size >= 20) break;
      if (![...this.settings.values()].some(s => !s.expires && overlap(scope, s.scope))) {
        this.settings.set(key(), { scope, subject: actor.subject!, ts: actor.ts });
      }
    }
    this.recent = [];
    const choices = [...this.settings].filter(([, s]) => !s.expires && s.subject === actor.subject);
    const blocks = [];
    for (const [k, s] of choices) {
      this.settings.delete(k);
      s.ts = actor.ts;
      const id = key();
      this.settings.set(id, s);
      blocks.push(...controls(id, s));
    }
    return blocks;
  }
}
