import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ArgusHttpError, ArgusStreamError, ArgusTimeoutError } from "./argus-direct.js";
import type { RunResult } from "./claude-loop.js";
import { pendingDescription, pendingPlanMatches, pendingRequest, pendingTitle, type PendingPod } from "./pending-alert.js";

// 시험임을 명시한 요청만 처리한다. 기존 규칙을 켜거나 바꾸는 요청은 가로채지 않는다.
export function parseCpuTrial(text: string) {
  const match = /^([1-9]\d{0,9})\s*프로젝트\s*에?\s*(.*)$/is.exec(text.trim());
  if (!match || Number(match[1]) > 2147483647) return;
  const pcode = Number(match[1]);
  const intent = match[2].replace(/\s/g, "").replace(/[.?!]$/, "");
  if (/^(?:cpu알림설정해보고싶어|알림설정해보고싶어cpu알림)$/i.test(intent)) return { pcode };
  const trial = /^(?:노드)?cpu(100|[1-9]\d?)%(?:이상)?시험알림(?:만들어줘|설정해줘)$/i.exec(intent);
  if (trial) return { pcode, percent: Number(trial[1]) };
}

type Owner = { teamId: string; userId: string; channel: string; ts: string };
type Target = Owner & { active: () => boolean } & (PendingPod | { pending?: false; pcode: number; percent: number });
type Pending = Target & { token: string; expires: number; eventId?: string };
type Operation = "apply" | "cancel" | "rollback";
type Blocked = "login" | "expired" | "later" | "consent";
type View = { text: string; blocks: unknown[]; existing?: boolean; key?: string; createdId?: string; deletedId?: string };
const notice = (text: string): View => ({ text, blocks: [] });
const ruleKey = (t: Target) => `${t.pcode}:${title(t)}`;
const prefix = (t: Target) => t.pending ? "pending_alert" : "cpu_trial";
const title = (t: Target) => t.pending ? pendingTitle(t) : `Slack CPU ${t.percent}% 시험`;
const description = (t: Target) => t.pending ? pendingDescription(t) : `${t.pcode} 프로젝트 · ${title(t)}\n노드 CPU ${t.percent}% 이상 · Warning · 꺼짐 (알림 발송 안 함)`;

function request(t: Target) {
  if (t.pending) return pendingRequest(t);
  return { pcodes: [t.pcode], rule: {
    title: title(t), category: "server_base", enabled: false,
    selectString: "oname == 'slack-alert-test-none'", receiver: [] as number[],
    conditions: [{ level: "Warning", rule: `cpu >= ${t.percent}` }],
  } };
}

/** 서버가 내린 생성/취소 쌍과 실제 생성 도구 입력을 대조한다. 답변 문장은 근거로 쓰지 않는다. */
function checkedToken(t: Target, r: RunResult) {
  if (r.chipActions.length !== 2 || !isDeepStrictEqual(r.ruleInput, request(t))) return;
  const a = r.chipActions.find(c => c.type === "applyEventRules")?.payload;
  const b = r.chipActions.find(c => c.type === "cancelEventRules")?.payload;
  if (a?.action !== "create" || a.pcodeCount !== 1 || a.targetLabel !== title(t) || b?.targetLabel !== title(t)) return;
  if (t.pending && !pendingPlanMatches(t, a)) return;
  if (typeof a.confirmToken === "string" && a.confirmToken && a.confirmToken === b.confirmToken) return a.confirmToken;
}

export class CpuTrials {
  private readonly pending = new Map<string, Pending>();
  private readonly busy = new Set<string>();
  private readonly previews = new Set<{ target: string }>();

  deleteTeam(teamId: string): void {
    for (const [key, entry] of this.pending) if (entry.teamId === teamId) this.pending.delete(key);
  }

  private remember(entry: Pending, text: string): View {
    for (const [k, v] of this.pending) if (v.expires <= Date.now()) this.pending.delete(k);
    if (this.pending.size >= 200) return notice(entry.eventId ? text + "\n와탭에서 이 ID를 확인해 삭제해 주세요." : "대기 중인 요청이 많아요. 잠시 뒤 다시 시도해 주세요.");
    const key = randomBytes(18).toString("hex");
    this.pending.set(key, entry);
    const button = (op: string, label: string) => ({
      type: "button", text: { type: "plain_text", text: label }, action_id: `${prefix(entry)}:${op}:${key}`,
      ...(op === "apply" ? { style: "primary" } : {}),
    });
    const elements = entry.eventId ? [button("undo", "되돌리기")] : [button("apply", "적용"), button("cancel", "취소")];
    return { text, key, blocks: [{ type: "actions", elements }] };
  }

  async preview(t: Target, ask: (query: string, attempt: number) => Promise<RunResult>): Promise<View> {
    const target = ruleKey(t);
    const conflict = notice(`같은 ${t.pending ? "Pending" : "시험"} 규칙의 요청이 겹쳤어요. 기존 요청의 결과를 확인해 주세요.`);
    if (this.busy.has(target) || [...this.pending.values()].some(v =>
      v.eventId && ruleKey(v) === target && v.expires > Date.now())) return conflict;
    const query = `알림 만들어줘. ${t.pcode} 프로젝트 ${t.pending ? "Pending Pod" : "노드 CPU 시험"} 규칙 하나. 다음 JSON 그대로 메트릭스 규칙 생성 도구를 한 번만 호출해. 필드를 추가하거나 생략하지 마. 미리보기에서 멈춰. ${JSON.stringify(request(t))}`;
    // 재시도까지 같은 표식을 쓴다. 적용이 끝나 잠금이 풀려도 소진된 미리보기는 되살리지 않는다.
    const marker = { target };
    this.previews.add(marker);
    const stale = () => !this.previews.has(marker) || this.busy.has(target);
    try {
      // 두 번 모두 대화 이력 없는 미리보기. 적용 요청은 절대 재전송하지 않는다.
      for (let i = 0; i < 2 && t.active(); i++) {
        const started = Date.now();
        let result: RunResult;
        try {
          result = await ask(query, i);
        } catch (err) {
          if (stale()) return conflict;
          const transient = err instanceof ArgusTimeoutError ||
            (err instanceof ArgusStreamError && err.code === "PROCESSING_ERROR") ||
            (err instanceof ArgusHttpError && [502, 503, 504].includes(err.status));
          if (i === 0 && transient) continue;
          throw err;
        }
        if (stale()) return conflict;
        const token = checkedToken(t, result);
        if (token && t.active()) {
          return this.remember({ ...t, token, expires: started + 5 * 60_000 },
            `*알림 규칙 미리보기*\n${description(t)}\n${t.pending ? "[적용]을 누르면 새 규칙 하나가 즉시 활성화됩니다." : "적용하면 기존 규칙은 그대로 두고 시험 규칙 하나만 새로 저장해요."}`);
        }
        const plan = result.chipActions.find(c => c.type === "applyEventRules")?.payload;
        if (plan?.pcodeCount === 0 && plan.action === "create" && plan.targetLabel === title(t)) {
          // 기존 규칙 조회 실패와 중복 모두 0건으로 내려온다. 중복은 절대 다른 이름으로 우회하지 않는다.
          if (plan.summary === `${title(t)} · 0 create / 1 skip / 0 fail`) {
            // A duplicate name proves neither enabled state nor condition. Offer a
            // subscription to the requested signature only, never modify that rule.
            const existing = !!t.pending && isDeepStrictEqual(result.ruleInput, request(t)) && !("preview" in plan);
            return { existing, ...notice(`${t.pcode} 프로젝트에 같은 이름의 규칙이 있어요. 기존 규칙은 바꾸지 않았어요.` +
              (existing ? " 아래 조건과 일치하는 알림이 이 DM에 도착할 때만 분석할 수 있어요." : "")) };
          }
          if (i === 0) continue;
          return notice(`${t.pcode} 프로젝트에서 저장할 대상을 확인하지 못했어요. 같은 이름의 규칙이 있는지, 설정 권한이 있는지 확인해 주세요.`);
        }
        console.info(`[cpu-trial] preview mismatch input=${!!result.ruleInput} actions=${result.chipActions.length} tools=${result.toolCallLog.length}`);
      }
      return notice(`대상 프로젝트와 ${t.pending ? "Pending" : "시험"} 규칙의 조건을 확인하지 못해 적용 버튼을 만들지 않았어요. 저장한 내용은 없어요.`);
    } finally {
      this.previews.delete(marker);
    }
  }

  async click(id: string, owner: Owner,
    post: (op: Operation, token: string, active: () => boolean) => Promise<Response | Blocked | undefined>,
  ): Promise<View | Blocked | undefined> {
    const match = /^(cpu_trial|pending_alert):(apply|cancel|undo):([a-f0-9]{36})$/.exec(id);
    if (!match) return;
    const [, kind, verb, key] = match;
    const t = this.pending.get(key);
    if (!t || kind !== prefix(t) || t.teamId !== owner.teamId || t.userId !== owner.userId || t.channel !== owner.channel || t.ts !== owner.ts ||
        !!t.eventId !== (verb === "undo") || !t.active() || t.expires <= Date.now()) return;
    // 메시지가 달라도 같은 프로젝트와 임계값이면 첫 await 전에 함께 잠근다.
    const target = ruleKey(t);
    if (this.busy.has(target)) return;
    this.busy.add(target);
    this.pending.delete(key);
    let consumePreviews = verb === "apply";
    const op = verb === "undo" ? "rollback" : verb === "apply" ? "apply" : "cancel";
    const unknown = notice(`${t.pcode} 프로젝트 · ${title(t)}${t.eventId ? ` · ID ${t.eventId}` : ""}\n처리 결과를 확인하지 못했어요. 다시 요청하기 전에 와탭에서 규칙을 확인해 주세요.`);
    try {
      const valid = () => t.active() && t.expires > Date.now();
      const response = await post(op, t.token, valid);
      if (!response || typeof response === "string") {
        // 쓰기 전에 막힌 경우만 원래 버튼과 만료 시각 그대로 복원한다.
        consumePreviews = false;
        if (!response) return;
        if (valid()) this.pending.set(key, t);
        else if (response !== "expired") return;
        return response;
      }
      if (!t.active()) return;
      if (!response.ok) return unknown;
      const data = await response.json() as {
        cancelled?: boolean; action?: string; succeeded?: Array<{ pcode?: number; eventId?: string }>; failed?: unknown[] | null;
        rollbackToken?: string; rollbackExpiresAt: number;
      };
      if (!t.active()) return;
      if (op === "cancel") return data?.cancelled === true ? notice(`${title(t)} 생성을 취소했어요.`) : unknown;
      const item = data?.succeeded?.[0];
      if (data?.action !== (op === "apply" ? "create" : "delete") || !Array.isArray(data.succeeded) || data.succeeded.length !== 1 ||
          !(data.failed === null || (Array.isArray(data.failed) && !data.failed.length)) || item?.pcode !== t.pcode ||
          typeof item.eventId !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(item.eventId)) return unknown;
      if (op === "rollback") return item.eventId === t.eventId ? { deletedId: item.eventId, ...notice(`${t.pcode} 프로젝트에서 ${title(t)} 규칙을 삭제했어요. (ID ${item.eventId})`) } : unknown;
      const saved = `*${t.pending ? "Pending Pod" : "시험"} 규칙을 저장했어요.*\n${description(t)}\nID ${item.eventId}${t.pending ? "\nSlack 채널 연결과 수신 여부는 별도로 확인하세요." : ""}`;
      const { rollbackToken, rollbackExpiresAt } = data;
      if (!rollbackToken || typeof rollbackToken !== "string" || !Number.isSafeInteger(rollbackExpiresAt) || rollbackExpiresAt <= Date.now()) {
        return { createdId: item.eventId, ...notice(saved + "\n와탭에서 이 ID를 확인해 삭제해 주세요.") };
      }
      return { createdId: item.eventId, ...this.remember({ ...t, token: rollbackToken, eventId: item.eventId, expires: Math.min(rollbackExpiresAt, Date.now() + 30 * 60_000) },
        saved + "\n되돌리면 방금 만든 규칙만 삭제해요.") };
    } catch {
      return unknown;
    } finally {
      // 전송 결과가 불명확해도 이전 미리보기로 다시 적용하지 못하게 한다. 되돌리기는 남긴다.
      if (consumePreviews) {
        for (const marker of this.previews) if (marker.target === target) this.previews.delete(marker);
        for (const [k, v] of this.pending) if (!v.eventId && ruleKey(v) === target) this.pending.delete(k);
      }
      this.busy.delete(target);
    }
  }
}
