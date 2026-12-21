import assert from "node:assert/strict";
import { test } from "node:test";
import { runClaudeWithMcp, type ClaudeLoopConfig } from "./claude-loop.js";

// 모델과 MCP 만 대역으로 바꾸고 루프는 그대로 돌린다. 모델의 첫 응답은 도구 두 개를 부르고 두 번째 응답에서 끝난다.
function loop(active?: () => boolean) {
  const calls = { model: 0, tools: [] as string[] };
  const hooks: { afterModel?: () => void; afterTool?: (name: string) => void } = {};
  const responses: { stop_reason: string; content: { type: string; text?: string; id?: string; name?: string; input?: unknown }[] }[] = [
    { stop_reason: "tool_use", content: [
      { type: "tool_use", id: "t1", name: "first_tool", input: {} },
      { type: "tool_use", id: "t2", name: "second_tool", input: {} },
    ] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "끝" }] },
  ];
  const cfg = {
    anthropic: { messages: { stream: () => {
      const response = responses[calls.model++];
      let onText: (delta: string) => void = () => undefined;
      return {
        on: (event: string, fn: (delta: string) => void) => { if (event === "text") onText = fn; },
        finalMessage: async () => {
          for (const block of response.content) if (block.type === "text") onText(String(block.text));
          hooks.afterModel?.();
          return response;
        },
      };
    } } },
    mcpClient: {
      toolsForAnthropic: () => [],
      callTool: async (name: string) => { calls.tools.push(name); hooks.afterTool?.(name); return "ok"; },
    },
    model: "m", maxTokens: 16, system: "s", active,
  } as unknown as ClaudeLoopConfig;
  return { calls, hooks, run: () => runClaudeWithMcp(cfg, "질문", []) };
}

test("모델 응답을 기다리는 사이 설치가 지워지면 도구를 부르지 않고 멈춘다", async () => {
  let installed = true;
  const { calls, hooks, run } = loop(() => installed);
  hooks.afterModel = () => { installed = false; };
  await assert.rejects(run(), /workspace removed/);
  assert.deepEqual([calls.model, calls.tools], [1, []]);
});

test("첫 도구 응답을 기다리는 사이 설치가 지워지면 다음 도구를 부르지 않는다", async () => {
  let installed = true;
  const { calls, hooks, run } = loop(() => installed);
  hooks.afterTool = () => { installed = false; };
  await assert.rejects(run(), /workspace removed/);
  assert.deepEqual([calls.model, calls.tools], [1, ["first_tool"]]);
});

test("마지막 도구 응답을 기다리는 사이 설치가 지워지면 다음 모델 요청을 시작하지 않는다", async () => {
  let installed = true;
  const { calls, hooks, run } = loop(() => installed);
  hooks.afterTool = (name) => { if (name === "second_tool") installed = false; };
  await assert.rejects(run(), /workspace removed/);
  assert.deepEqual([calls.model, calls.tools], [1, ["first_tool", "second_tool"]]);
});

for (const [name, active] of [["설치가 그대로면", () => true], ["설치 확인을 넘기지 않으면", undefined]] as const) {
  test(`${name} 도구 두 개와 다음 모델 요청까지 마치고 답을 돌려준다`, async () => {
    const { calls, run } = loop(active);
    const result = await run();
    assert.deepEqual([calls.model, calls.tools, result.text], [2, ["first_tool", "second_tool"], "끝"]);
  });
}
