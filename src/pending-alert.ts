import { isDeepStrictEqual } from "node:util";

export type PendingPod = { pcode: number; pending: true; namespace?: string };

// Only unambiguous create requests. Never strip arbitrary filters or turn a lookup into a write.
export function parsePendingPod(text: string): PendingPod | undefined {
  const m = /^([1-9]\d{0,9})\s*프로젝트(?:에서|에)?\s*(?:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\s*네임스페이스(?:에서|에)?\s*)?(?:pending|peding)\s*(?:pod|파드)(?:\s*가?\s*발생(?:한 경우|하면|시))?\s*알림(?:을)?\s*(?:설정해\s*줘|만들어\s*줘|받고\s*싶어)[.!?]?$/i.exec(text.trim());
  if (!m || +m[1] > 2147483647 || m[2] !== m[2]?.toLowerCase()) return;
  return { pending: true, pcode: +m[1], namespace: m[2] };
}

export function pendingTitle(t: PendingPod) {
  return `Slack Pending Pod${t.namespace ? ` · ${t.namespace}` : ""}`;
}

export function pendingRequest(t: PendingPod) {
  // A per-pod stream filtered to Pending disappears on recovery. Keep the zero count instead.
  return { pcodes: [t.pcode], rule: {
    title: pendingTitle(t), category: "kube_stat", enabled: true, stateful: true,
    ...(t.namespace ? { selectString: `namespace == '${t.namespace}'` } : {}),
    alertLabel: ["namespace"], message: "Pending Pod · namespace=${namespace} · pending_pod=${pending_pod}",
    conditions: [{ level: "Warning", rule: "pending_pod > 0" }],
  } };
}

// Called only after the *single* Go create input was compared in full and the
// apply/cancel pair matched. Go create.go issues its token from this input and
// returns summary, not preview. When a server also supplies a plan, verify both.
export function pendingPlanMatches(t: PendingPod, payload: Record<string, unknown>) {
  const { rule } = pendingRequest(t);
  if (payload.summary !== `${rule.title} · 1 create / 0 skip / 0 fail`) return false;
  if (!("preview" in payload)) return true;
  const plan = payload.preview as { action?: unknown; items?: unknown; truncated?: unknown; rule?: Record<string, unknown> } | null;
  if (plan?.action !== "create" || (plan.truncated !== undefined && plan.truncated !== 0) || !Array.isArray(plan.items) || plan.items.length !== 1 ||
      plan.items[0]?.action !== "create" || plan.items[0].pcode !== t.pcode || !plan.rule) return false;
  const { title, silentMs = 0, conditions, ...rest } = plan.rule;
  if (title !== `[AI] ${rule.title}` && title !== rule.title) return false;
  if (silentMs !== 0 || !Array.isArray(conditions) || conditions.length !== 1 || !conditions[0]) return false;
  const { enabled = true, ...condition } = conditions[0];
  return enabled === true && isDeepStrictEqual({ ...rest, title: rule.title, conditions: [condition] }, rule);
}

export function pendingDescription(t: PendingPod) {
  return `${t.pcode} 프로젝트 · ${t.namespace ?? "전체 네임스페이스"} · Warning · 켜짐\n네임스페이스별 Pending 파드 1개 이상이면 발생, 0개가 수집되면 해소합니다. 기존 수신자에게도 발송될 수 있습니다.`;
}

export function deliveryChoice(t: { pcode: number }, issuer: string, clientId?: string) {
  const origin = new URL(issuer).origin;
  const config = `${origin}/v2/project/cpm/${t.pcode}/event/config`;
  const direct = clientId && /^\d+\.\d+$/.test(clientId) && origin.startsWith("https://");
  const url = direct ? "https://slack.com/oauth/authorize?" + new URLSearchParams({
    scope: "incoming-webhook", client_id: clientId, redirect_uri: `${origin}/slack/auth`, state: String(t.pcode),
  }) : config;
  const text = ["*Slack 수신* — Slack으로 알림을 받겠습니까?",
    direct ? "[예]를 누르면 Slack 승인 화면에서 받을 채널을 골라요. 이미 연결했다면 [아니요]를 누르세요."
      : "[예]를 누르면 와탭 수신 설정이 열려요. Slack을 추가하고 채널을 승인하세요. 이미 연결했다면 [아니요]를 누르세요.",
    `연결은 프로젝트 단위라 이 프로젝트의 다른 알림도 함께 와요. 지금 연결 상태는 <${config}|수신 설정>에서 확인해요.`,
  ].join("\n");
  return { text, block: { type: "actions", elements: [
    { type: "button", action_id: "alert_delivery:open", url, text: { type: "plain_text", text: "예, Slack 연결" } },
    { type: "button", action_id: "alert_delivery:skip", text: { type: "plain_text", text: "아니요" } },
  ] } };
}
