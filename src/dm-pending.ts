import { selectedEvent } from "./alert-shortcut.js";
import { RulePreferences, receivedMetric, type Consent } from "./alert-preferences.js";

// One opt-in pilot destination. Operator policy alone never gives consent. No shared
// channel, on-call ownership, escalation, write actions or conversation history.
type Message = Record<string, unknown>;
type Envelope = { team_id?: string; authorizations?: unknown; is_ext_shared_channel?: boolean };


export function pendingTarget(value: string | undefined) {
  const m = /^(T[A-Z0-9]+):(D[A-Z0-9]+):(U[A-Z0-9]+):(B[A-Z0-9]+):([1-9]\d{0,9})$/.exec(value ?? "");
  if (!m || +m[5] > 2147483647) return;
  return { team: m[1], channel: m[2], owner: m[3], sender: m[4], pcode: +m[5] };
}

export function pendingControl(text: string) {
  const m = /^([1-9]\d{0,9})\s+Pending\s+자동\s*분석\s*(켜기|끄기|상태)$/i.exec(text.trim());
  return m && { pcode: +m[1], op: m[2] };
}

export class DmPending {
  private consent?: Consent;
  private lastChange = 0;
  private readonly seen = new Map<string, number>();

  readonly rules: RulePreferences;
  constructor(readonly target: NonNullable<ReturnType<typeof pendingTarget>>) {
    this.rules = new RulePreferences(target);
  }

  matches(m: Message, body: Envelope, contextTeam?: string) {
    const { team, channel } = this.target;
    return body.team_id === team && (!contextTeam || contextTeam === team) && !body.is_ext_shared_channel &&
      (m.team == null || m.team === team) && m.channel_type === "im" && m.channel === channel &&
      !m.edited && !m.hidden && m.thread_ts === undefined &&
      typeof m.ts === "string" && /^\d{10}\.\d{6}$/.test(m.ts) && Math.abs(Date.now() - Number(m.ts) * 1000) < 300_000 &&
      Array.isArray(body.authorizations) && body.authorizations.some(a => a?.team_id === team && a.is_bot === true);
  }

  /** 자동 분석을 쓰는 DM 과 그 주인인지. 안내와 설정 화면을 그 사람에게만 보인다. */
  home(team: string, channel: string, user: string) {
    return this.target.team === team && this.target.channel === channel && this.target.owner === user;
  }

  disarm(team: string, user?: string) {
    if (this.target.team === team && (!user || this.target.owner === user)) {
      this.rules.clear();
      this.consent = undefined;
      if (this.lastChange) this.lastChange = Math.max(this.lastChange, Date.now() / 1000);
    }
  }

  control(op: string, ts: number, subject?: string) {
    const prefix = `${this.target.pcode} Pending 자동 분석`;
    if (op === "상태") return `${prefix}: ${this.rules.pendingEnabled(subject) || (this.consent && this.consent.subject === subject) ? "켜짐" : "꺼짐"}`;
    if (ts <= this.lastChange) return;
    this.lastChange = ts;
    this.consent = undefined;
    if (op === "끄기") {
      this.rules.stopPending();
      return `${prefix}을 껐습니다. 와탭 알림은 계속 받습니다.`;
    }
    if (op !== "켜기" || !subject) return "와탭에 login한 뒤 다시 켜 주세요.";
    this.consent = { subject, since: ts };
    return `${prefix}을 켰습니다. 이 DM의 새 Slack Pending Pod 경고만 내 와탭 권한으로 조회해 원문 스레드에 답합니다. 자동 조치는 없습니다.\n로그아웃·재로그인·봇 재시작 시 꺼집니다. 중지: ${prefix} 끄기`;
  }

  current(ticket: Consent, subject?: string) {
    return ticket.subject === subject && (this.consent === ticket || this.rules.current(ticket));
  }

  claim(m: Message, ownBot: string | undefined, issuer: string) {
    if (m.bot_id !== this.target.sender || typeof m.ts !== "string") return;
    const event = selectedEvent(m, m.ts, ownBot, issuer);
    if (!event?.id || event.pcode !== this.target.pcode || event.recovered) return;
    const a = Array.isArray(m.attachments) && m.attachments[0];
    const title = /^\[Warning\]\[KUBERNETES\]\[[^\[\]\r\n]+\](?:\[[^\[\]\r\n]+\])?\[\[AI\] Slack Pending Pod(?: · ([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))?\]$/.exec(a.pretext);
    const ns = /^알림 라벨 : namespace=([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/m.exec(a.text)?.[1];
    const pending = !!title && !!ns && (!title[1] || title[1] === ns) && /^메트릭스 이름 : pending_pod$/m.test(a.text);
    if (event.title.startsWith("[AI] Slack Pending Pod") && !pending) return;
    const now = Date.now();
    const started = Date.parse(event.start.replace(" ", "T").replace(/ ([+-]\d\d)(\d\d)$/, "$1:$2"));
    if (!Number.isFinite(started) || Math.abs(now - started) > 300_000) return;
    const scope = receivedMetric(event, a.text);
    const setting = scope && this.rules.lookup(scope);
    // Never let an older project-level Pending opt-in override a rule choice.
    const ticket = setting ? setting.ticket : pending && !this.rules.hasTitle(event.title) ? this.consent : undefined;
    if (!ticket || Number(m.ts) <= ticket.since || started < Math.floor(ticket.since) * 1000) return;
    // Claim before the first await, including retries delivered with a new Slack ts.
    for (const [key, time] of this.seen) if (now - time > 600_000) this.seen.delete(key);
    if (this.seen.has(event.id) || this.seen.size >= 20) return;
    this.seen.set(event.id, now);
    return { ticket, event, ts: m.ts, pending, namespace: pending ? ns : undefined };
  }
}
