import test from "node:test";
import assert from "node:assert/strict";
import { RulePreferences, confirmedMetric, metricScope, receivedMetric } from "./alert-preferences.js";

const rule = { title: "메모리 경고", category: "server_base", selectString: "host == 'a'", conditions: [
  { level: "Warning", rule: "mem > 80" }, { level: "Critical", rule: "mem > 95" },
] };
const input = { pcodes: [42], rule };
const plan = { action: "create", pcodeCount: 1, confirmToken: "test", targetLabel: rule.title, summary: `${rule.title} · 1 create / 0 skip / 0 fail` };
function chips(overrides = {}) {
  return [{ type: "applyEventRules", label: "적용", payload: { ...plan, ...overrides } },
    { type: "cancelEventRules", label: "취소", payload: { confirmToken: "test", targetLabel: rule.title } }];
}

test("Rule preferences: template fills category only; never infer alert conditions", () => {
  const { category, ...spec } = rule;
  const template = { ...spec, metaId: "server001" };
  assert.deepEqual(confirmedMetric({ ...input, rule: template }, chips()), metricScope(input));
  for (const bad of [spec, { ...template, conditions: [] }, { ...template, category: 42 }, { ...template, metaId: "" }]) {
    assert.equal(confirmedMetric({ ...input, rule: bad }, chips()), undefined);
  }
});

test("Rule preferences: reject contradictory, incomplete and disabled plans", () => {
  assert.equal(confirmedMetric(input, chips())?.conditions.length, 2);
  for (const diff of [{ action: "delete" }, { confirmToken: "mismatch" }, { summary: "other" }, { preview: null },
    { preview: { action: "create", items: [{ action: "create", pcode: 42 }], truncated: 1, rule } },
    { preview: { action: "create", items: [{ action: "create", pcode: 42 }], rule: { ...rule, selectString: "" } } }]) {
    assert.equal(confirmedMetric(input, chips(diff)), undefined);
  }
  for (const spec of [{ pcodes: [42, 43], rule }, { ...input, rule: { ...rule, enabled: false } },
    { ...input, rule: { ...rule, title: "${host}" } }, { ...input, rule: { ...rule, conditions: [] } }]) {
    assert.equal(metricScope(spec), undefined);
  }
});

test("Rule preferences: no single-field matches, overlapping saved rules stay disarmed, no click replay", () => {
  const prefs = new RulePreferences({ team: "T1", channel: "D1", owner: "U1", pcode: 42 });
  const actor = { teamId: "T1", channel: "D1", userId: "U1", subject: "1", ts: "42" };
  const scope = metricScope(input)!;
  const event = receivedMetric({ pcode: 42, title: "[AI] 메모리 경고", level: "Critical" },
    "알림 종류 : METRICS\n알림 조건 : mem &gt; 95\n이벤트 대상 필터링 : host == 'a'")!;
  const save = (k: string) => {
    prefs.offer(k, actor, scope);
    assert.equal(prefs.decide(k, { ...actor, subject: "2" }, true, 0), undefined);
    assert.ok(prefs.decide(k, actor, true, 0));
    return prefs.finish(k, actor, k);
  };
  const card = save("A");
  const ticket = prefs.lookup(event)?.ticket;
  assert.ok(ticket && prefs.current(ticket));
  for (const change of [{ filter: "" }, { kind: "BASIC" }, { title: "other" }, { pcode: 43 },
    { conditions: [{ level: "Warning", rule: "mem > 95" }] }]) assert.equal(prefs.lookup({ ...event, ...change })?.ticket, undefined);
  assert.match(JSON.stringify(save("B")), /구분할 수 없어/);
  assert.equal(prefs.current(ticket), false);
  const [, , k, rev] = (card as any[]).find(b => b.type === "actions").elements[0].action_id.split(":");
  assert.equal(prefs.decide(k, actor, true, Number(rev)), undefined);
  assert.equal(prefs.lookup(event)?.ticket, undefined);
});
