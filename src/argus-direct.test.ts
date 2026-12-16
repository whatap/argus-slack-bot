// src/argus-direct.test.ts
//
// parseSSEBlock 회귀 가드. argus 의 Anthropic Messages SSE 포맷 파싱이 핵심 —
// 한 줄 깨지면 모든 답변 무응답. consumeSSE 통합은 e2e 영역으로 별도.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  ArgusStreamError,
  ArgusTimeoutError,
  __resetSubToolWarnings,
  askWhatapExpertDirect,
  describeArgusSubTool,
  parseSSEBlock,
} from "./argus-direct.js";

test("event + data 한 줄씩 → 정상 parse", () => {
  const block = 'event: message_start\ndata: {"type":"message_start","id":"msg_1"}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.event, "message_start");
  assert.equal(evt.data.id, "msg_1");
});

test("event 누락 — 기본 'message'", () => {
  const block = 'data: {"type":"foo"}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.event, "message");
  assert.equal(evt.data.type, "foo");
});

test("data 누락 — null 반환", () => {
  const block = "event: ping";
  const evt = parseSSEBlock(block);
  assert.equal(evt, null);
});

test("data 가 plain text (JSON 아님) — raw string 보존", () => {
  const block = "event: error\ndata: not json";
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.event, "error");
  assert.equal(evt.data, "not json");
});

test("data 가 여러 줄 — \\n 으로 join", () => {
  const block = 'event: text\ndata: line1\ndata: line2';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  // line1\nline2 가 JSON 아니므로 raw 로 보존
  assert.equal(evt.data, "line1\nline2");
});

test("content_block_start type=tool_use — 봇이 sub-tool 추적하는 케이스", () => {
  const block =
    'event: content_block_start\n' +
    'data: {"type":"content_block_start","content_block":{"type":"tool_use","name":"whatap_query_data","id":"toolu_xxx"}}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.event, "content_block_start");
  assert.equal(evt.data.content_block.type, "tool_use");
  assert.equal(evt.data.content_block.name, "whatap_query_data");
});

test("content_block_delta text_delta — 답변 텍스트 누적 케이스", () => {
  const block =
    'event: content_block_delta\n' +
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"안녕"}}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.data.delta.text, "안녕");
});

test("message_stop with conversationId + recommendedQuestions + actions", () => {
  const block =
    'event: message_stop\n' +
    'data: {"type":"message_stop","conversationId":"conv_abc","recommendedQuestions":["q1","q2"],"actions":[{"type":"applyEventRules","label":"적용","payload":{"confirmToken":"ct_x"}}]}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.data.conversationId, "conv_abc");
  assert.deepEqual(evt.data.recommendedQuestions, ["q1", "q2"]);
  assert.equal(evt.data.actions[0].type, "applyEventRules");
  assert.equal(evt.data.actions[0].payload.confirmToken, "ct_x");
});

test("conversation_start — convId 발급", () => {
  const block =
    'event: conversation_start\n' +
    'data: {"type":"conversation_start","conversationId":"conv_new"}';
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  assert.equal(evt.data.conversationId, "conv_new");
});

test("data: 뒤 공백 1 칸 trim", () => {
  const block = 'event: x\ndata:  {"a":1}';  // data: 뒤 공백 2개
  const evt = parseSSEBlock(block);
  assert.ok(evt);
  // trimStart 가 모든 leading 공백 제거하므로 JSON parse 성공
  assert.equal(evt.data.a, 1);
});

test("빈 block → null", () => {
  assert.equal(parseSSEBlock(""), null);
  assert.equal(parseSSEBlock("\n"), null);
});

// ── describeArgusSubTool drift detector ──

beforeEach(() => {
  __resetSubToolWarnings();
});

test("describeArgusSubTool — 알려진 도구 → 한국어 라벨", () => {
  assert.equal(describeArgusSubTool("whatap_query_data"), "데이터 쿼리");
  assert.equal(describeArgusSubTool("render_chart"), "차트 생성");
  assert.equal(describeArgusSubTool("docs_search"), "문서 검색");
});

test("describeArgusSubTool — unknown 이름 → raw name fallback + WARN", () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg: string) => warnings.push(msg);
  try {
    const out = describeArgusSubTool("whatap_brand_new_tool");
    assert.equal(out, "whatap_brand_new_tool");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /unknown sub-tool.*whatap_brand_new_tool/);
    assert.match(warnings[0], /SUB_TOOL_DESC 매핑 추가/);
  } finally {
    console.warn = origWarn;
  }
});

test("describeArgusSubTool — 같은 unknown 이름 두 번째 → WARN 1회만", () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg: string) => warnings.push(msg);
  try {
    describeArgusSubTool("same_unknown");
    describeArgusSubTool("same_unknown");
    describeArgusSubTool("same_unknown");
    assert.equal(warnings.length, 1, "노이즈 방지로 1회만 WARN");
  } finally {
    console.warn = origWarn;
  }
});

test("describeArgusSubTool — 다른 unknown 이름은 각각 WARN", () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg: string) => warnings.push(msg);
  try {
    describeArgusSubTool("unknown_a");
    describeArgusSubTool("unknown_b");
    assert.equal(warnings.length, 2);
  } finally {
    console.warn = origWarn;
  }
});

// ── 입구: 로그인 사용자의 질문도 /v1/chat ───────────────────────────────────
// argus 는 토큰용 입구(/v1/agent)와 토큰 검증을 없앴다. 봇은 front 의 /argus/v1/chat 에 사용자
// 토큰을 싣고, front 가 그 계정의 짧은 세션으로 바꿔 argus 에 넘긴다. 그래서 본문은 화면 채팅과
// 같은 모양이어야 한다. 실제 askWhatapExpertDirect 를 돌리고 전송(fetch)만 바꾼다.
async function captureRequest(
  cfg: Parameters<typeof askWhatapExpertDirect>[0],
  params: Parameters<typeof askWhatapExpertDirect>[1],
) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    seen.push({ url: String(input), headers: { ...(init?.headers ?? {}) }, body: JSON.parse(init?.body ?? "{}") });
    return new Response('event: message_stop\ndata: {"type":"message_stop","conversationId":"conv-1"}\n\n', { status: 200 });
  }) as typeof fetch;
  console.log = () => {};
  try {
    await askWhatapExpertDirect(cfg, params, () => {});
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
  }
  assert.equal(seen.length, 1);
  return seen[0];
}

test("로그인 사용자의 질문은 화면 채팅과 같은 /v1/chat 으로 가고, 자격은 사용자 토큰만 싣는다", async () => {
  const sent = await captureRequest(
    { url: "https://front.invalid/argus", apiToken: "", accessToken: "synthetic-access" },
    { query: "CPU 높은 파드 보여줘", pcode: 3396, conversationId: "conv-9" },
  );
  assert.equal(sent.url, "https://front.invalid/argus/v1/chat");
  assert.equal(sent.headers.Authorization, ["Bearer", "synthetic-access"].join(" "));
  assert.equal(sent.headers.Cookie, undefined);
  assert.deepEqual(sent.body, {
    message: "CPU 높은 파드 보여줘",
    pcode: 3396,
    conversationId: "conv-9",
    context: { client: "slack" },
  });
});

test("로그인 사용자의 질문에도 추론한 화면(currentUrl)을 싣는다", async () => {
  const sent = await captureRequest(
    { url: "https://front.invalid/argus", apiToken: "", accessToken: "synthetic-access" },
    { query: "CPU 높은 파드 보여줘", pcode: 3396, currentUrl: "/v2/project/cpm/3396/containerMap" },
  );
  assert.deepEqual(sent.body.context, { client: "slack", currentUrl: "/v2/project/cpm/3396/containerMap" });
});

// ── render_options: argus 가 선택지를 tool_use 블록으로 보낸다 ──────────────
// 실제 askWhatapExpertDirect 를 돌리고 전송(fetch)만 바꾼다. argus 의 SSE 모양은
// internal/platform/wire/sse.go (ToolUseBlockStart · ToolInputJsonDelta · ToolBlockStop).
test("shortcut: reject incomplete remediation commands at EOF", async () => {
  const part: [string, unknown] = ["content_block_delta", { delta: { type: "text_delta", text: "oc patch" } }];
  await assert.rejects(askWithStream([part], "go", true), /INCOMPLETE_STREAM/);
  assert.equal((await askWithStream([part, ["message_stop", { type: "message_stop" }]], "go", true)).text, "oc patch");
});

async function askWithStream(events: Array<[string, unknown]>, engine?: "go", requireComplete = false, collectRule = false) {
  const body = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch;
  console.log = () => {};
  try {
    return await askWhatapExpertDirect(
      { url: "https://argus.invalid", apiToken: "", accessToken: "synthetic-access", engine, requireComplete, collectRule },
      { query: "알림 삭제해줘" },
      () => {},
    );
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
  }
}
const optionsBlock = (index: number, ...partials: string[]): Array<[string, unknown]> => [
  ["content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: "opt_call_1", name: "render_options", input: {} } }],
  ...partials.map((partial_json): [string, unknown] => ["content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } }]),
  ["content_block_stop", { type: "content_block_stop", index }],
];
test("CPU 시험만 Go 엔진을 요청하고, 끝까지 받은 단일 생성 입력만 돌려준다", async () => {
  const sent = await captureRequest({ url: "https://front.invalid/argus", apiToken: "", accessToken: "synthetic-access", engine: "go" }, { query: "알림 만들어줘" });
  assert.equal(sent.body.engine, "go");
  const blocks = optionsBlock(0, '{"pcodes":', '[1234]}');
  (blocks[0][1] as any).content_block.name = "whatap_bulk_create_event_rule";
  assert.deepEqual((await askWithStream(blocks, "go")).ruleInput, { pcodes: [1234] });
  assert.equal((await askWithStream(blocks)).ruleInput, undefined);
  assert.deepEqual((await askWithStream([...blocks, ["message_stop", {}]], undefined, false, true)).ruleInput, { pcodes: [1234] });
  assert.equal((await askWithStream(blocks, undefined, false, true)).ruleInput, undefined);
  assert.equal((await askWithStream([...blocks, ...blocks], "go")).ruleInput, undefined);
  assert.equal((await askWithStream(blocks.slice(0, -1), "go")).ruleInput, undefined);
});

test("CPU 시험: 생성 도구의 시작 입력과 조각 입력이 충돌하면 거절한다", async () => {
  const blocks = optionsBlock(1, '{"pcodes":[1234]}');
  Object.assign((blocks[0][1] as any).content_block, { name: "whatap_bulk_create_event_rule", input: { pcodes: [999] } });
  assert.equal((await askWithStream(blocks, "go")).ruleInput, undefined);
});

test("CPU 시험: 같은 인덱스에서 도구 입력이 겹치면 거절한다", async () => {
  const blocks = optionsBlock(1, '{"pcodes":[1234]}');
  (blocks[0][1] as any).content_block.name = "whatap_bulk_create_event_rule";
  const read = optionsBlock(1)[0];
  for (const starts of [[blocks[0], read], [read, blocks[0]]]) {
    assert.equal((await askWithStream([...starts, ...blocks.slice(1)], "go")).ruleInput, undefined);
  }
});

test("CPU 시험: 같은 제목의 변경 도구가 섞이면 순서와 무관하게 생성 입력을 버리고 조회는 허용한다", async () => {
  const title = "Slack CPU 95% 시험";
  const input = { pcodes: [1234], rule: { title, category: "server_base", enabled: false,
    selectString: "oname == 'slack-alert-test-none'", receiver: [], conditions: [{ level: "Warning", rule: "cpu >= 95" }] } };
  const tool = (name: string, index: number) => {
    const blocks = optionsBlock(index, JSON.stringify(input));
    (blocks[0][1] as any).content_block.name = name;
    return blocks;
  };
  const create = tool("whatap_bulk_create_event_rule", 1);
  const stop: [string, unknown] = ["message_stop", { actions: ["applyEventRules", "cancelEventRules"].map(type => ({
    type, label: type, payload: { confirmToken: "synthetic", targetLabel: title, action: "create", pcodeCount: 1 },
  })) }];
  const read = tool("whatap_query_data", 0);
  assert.deepEqual((await askWithStream([...read, ...create, stop], "go")).ruleInput, input);
  for (const name of ["create_flex_event", "update_event_rule", "delete_event_rule", "update_flex_event", "delete_flex_event"]) {
    const other = tool(`whatap_bulk_${name}`, 2);
    for (const both of [[...create, ...other], [...other, ...create]]) {
      assert.equal((await askWithStream([...both, stop], "go")).ruleInput, undefined, name);
    }
  }
});

const textDelta = (index: number, text: string): [string, unknown] =>
  ["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text } }];

test("render_options 의 선택지를 결과에 싣고, 글보다 먼저 왔음을 알린다", async () => {
  const r = await askWithStream([
    ...optionsBlock(0, '{"options":["sample (1234)","example (5678)"]}'),
    textDelta(1, "위 버튼에서 프로젝트를 선택해 주세요."),
    ["message_stop", { type: "message_stop", conversationId: "conv-1" }],
  ]);
  assert.deepEqual(r.options, [
    { label: "sample (1234)", value: "sample (1234)" },
    { label: "example (5678)", value: "example (5678)" },
  ]);
  assert.equal(r.optionsBeforeText, true);
  assert.equal(r.text, "위 버튼에서 프로젝트를 선택해 주세요.");
  assert.equal(r.conversationId, "conv-1");
});

test("글 뒤에 온 선택지는 optionsBeforeText=false, {label,value} 꼴과 조각난 JSON 도 받는다", async () => {
  const r = await askWithStream([
    textDelta(0, "어떤 대시보드를 만들까요?"),
    ...optionsBlock(1, '{"options":[{"label":"성능","va', 'lue":"성능 대시보드 만들어줘"},"직접 입력할게"]}'),
    ["message_stop", { type: "message_stop" }],
  ]);
  assert.deepEqual(r.options, [
    { label: "성능", value: "성능 대시보드 만들어줘" },
    { label: "직접 입력할게", value: "직접 입력할게" },
  ]);
  assert.equal(r.optionsBeforeText, false);
});

test("읽을 수 없는 선택지·빈 값·중복·다른 도구의 입력은 선택지가 아니다", async () => {
  const otherTool: Array<[string, unknown]> = [
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "whatap_query_data", input: {} } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"options":["도구 인자일 뿐"]}' } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ];
  const broken = await askWithStream([...otherTool, ...optionsBlock(1, '{"options":["A"'), textDelta(2, "답변")]);
  assert.equal(broken.options, undefined);
  assert.equal(broken.optionsBeforeText, undefined);

  const cleaned = await askWithStream([
    ...optionsBlock(0, '{"options":["A","  ","A",{"label":"B"},{"value":""},7,null]}'),
    ...optionsBlock(1, '{"options":["A","C"]}'),
  ]);
  assert.deepEqual(cleaned.options, [
    { label: "A", value: "A" },
    { label: "B", value: "B" },
    { label: "C", value: "C" },
  ]);
});

test("블록을 닫는 이벤트 없이 끝난 스트림의 선택지도 쓴다", async () => {
  const r = await askWithStream(optionsBlock(0, '{"options":["A","B"]}').slice(0, 2));
  assert.deepEqual(r.options?.map((o) => o.value), ["A", "B"]);
});

test("실제 argus 스트림 모양 (2026-11-12 로컬 argus 캡처, id 만 바꿈)", async () => {
  // 선택지는 도구 상태 이벤트(block_delta 의 params.options)에도 한 번 더 실려 온다 — 두 번 세지 않는다.
  const r = await askWithStream([
    ["conversation_start", { conversationId: "conv-real", type: "conversation_start" }],
    ["message_start", { message: { content: [], id: "msg_1", model: "argus-v1", role: "assistant" }, type: "message_start" }],
    ["block_delta", { callId: "call_1", delta: { params: { options: ["성능", "리소스", "에러"] }, status: "completed", type: "block_delta" }, type: "block_delta" }],
    ["content_block_start", { content_block: { id: "opt_call_1", input: {}, name: "render_options", type: "tool_use" }, index: 0, type: "content_block_start" }],
    ["content_block_delta", { delta: { partial_json: '{"options":["성능","리소스","에러"]}', type: "input_json_delta" }, index: 0, type: "content_block_delta" }],
    ["content_block_stop", { index: 0, type: "content_block_stop" }],
    ["content_block_start", { content_block: { text: "", type: "text" }, index: 1, type: "content_block_start" }],
    ...["분", "석", " 방향", "을", " 선택", "해", " 주세요", "."].map((text) => textDelta(1, text)),
    ["content_block_stop", { index: 1, type: "content_block_stop" }],
    ["message_stop", { conversationId: "conv-real", recommendedQuestions: ["성능 분석", "리소스 분석", "에러 분석"], type: "message_stop" }],
  ]);
  assert.equal(r.text, "분석 방향을 선택해 주세요.");
  assert.deepEqual(r.options?.map((o) => o.value), ["성능", "리소스", "에러"]);
  assert.equal(r.optionsBeforeText, true);
  assert.deepEqual(r.recommendedQuestions, ["성능 분석", "리소스 분석", "에러 분석"]);
});

test("argus 의 error 이벤트는 종류(code)를 가진 오류로 던진다", async () => {
  // 실제 모양 (2026-11-12 로컬 argus 캡처: 모르는 conversationId 를 보냈을 때).
  await assert.rejects(
    askWithStream([["error", { error: { message: "A temporary error occurred while generating a response.", title: "", type: "NOT_FOUND" }, type: "error" }]]),
    (err: unknown) => {
      assert.ok(err instanceof ArgusStreamError);
      assert.equal(err.code, "NOT_FOUND");
      assert.equal(err.message, "argus error [NOT_FOUND]: A temporary error occurred while generating a response.");
      return true;
    },
  );
  // 예전 모양 { code, message } 도 받는다.
  await assert.rejects(
    askWithStream([["error", { code: "RATE_LIMITED", message: "slow down" }]]),
    (err: unknown) => err instanceof ArgusStreamError && err.code === "RATE_LIMITED" && err.message === "argus error [RATE_LIMITED]: slow down",
  );
  // 모르는 모양은 받은 그대로 보여 준다.
  await assert.rejects(
    askWithStream([["error", { reason: "quota" }]]),
    (err: unknown) => err instanceof ArgusStreamError && err.code === "ARGUS_ERROR" && err.message === 'argus error [ARGUS_ERROR]: {"reason":"quota"}',
  );
});


// ── 기다리는 시간: 조용한 시간(idle)과 전체 시간(total) ─────────────────────
// argus 는 도구를 여러 번 부르는 질문(알림 설정 등)에 2분 넘게 쓴다. 이벤트가 오는 동안은 기다리고,
// 조용해졌거나 전체 상한을 넘겼을 때만 끊는다. 끊은 쪽이 봇이면 AbortError 가 아니라 이유를 알려 준다.
// 가짜 전송은 실제 fetch 처럼 signal 이 끊기면 본문 스트림을 오류로 닫는다.
const sseEvent = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const textChunk = (text: string) => sseEvent("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });

async function askWithTimedStream(
  timeouts: { totalMs: number; idleMs: number },
  /** [기다릴 ms, 보낼 조각]. 조각이 null 이면 스트림을 닫는다. 다 보내고 닫지 않으면 열린 채 조용해진다. */
  script: Array<[number, string | null]>,
  opts: { neverRespond?: boolean } = {},
) {
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  globalThis.fetch = (async (_input: unknown, init?: { signal?: AbortSignal }) => {
    const signal = init?.signal;
    if (opts.neverRespond) {
      return await new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        signal?.addEventListener("abort", () => {
          if (closed) return;
          closed = true;
          controller.error(signal.reason);
        });
        let at = 0;
        for (const [wait, chunk] of script) {
          at += wait;
          timers.push(
            setTimeout(() => {
              if (closed) return;
              if (chunk === null) {
                closed = true;
                controller.close();
              } else {
                controller.enqueue(encoder.encode(chunk));
              }
            }, at),
          );
        }
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  console.log = () => {};
  try {
    return await askWhatapExpertDirect(
      { url: "https://argus.invalid", apiToken: "", accessToken: "synthetic-access", timeouts },
      { query: "알림 설정해 줘" },
      () => {},
    );
  } finally {
    for (const t of timers) clearTimeout(t);
    globalThis.fetch = realFetch;
    console.log = realLog;
  }
}

test("이벤트가 계속 오면 조용한 시간 제한보다 오래 걸려도 답을 끝까지 받는다", async () => {
  // 40ms 마다 한 조각씩 8번(320ms) — idle 150ms 보다 길지만 조각 사이는 짧다.
  const script: Array<[number, string | null]> = [];
  for (let i = 0; i < 8; i++) script.push([40, textChunk(`${i}`)]);
  script.push([10, sseEvent("message_stop", { type: "message_stop", conversationId: "conv-1" })], [5, null]);
  const result = await askWithTimedStream({ totalMs: 5_000, idleMs: 150 }, script);
  assert.equal(result.text, "01234567");
  assert.equal(result.conversationId, "conv-1");
});

test("이벤트가 오다가 조용해지면 idle 로 끊고 이유를 알려 준다", async () => {
  await assert.rejects(
    askWithTimedStream({ totalMs: 5_000, idleMs: 80 }, [[10, textChunk("조회 중")]]),
    (err: unknown) => err instanceof ArgusTimeoutError && err.kind === "idle" && /^argus timeout \[idle\] after /.test(err.message),
  );
});

test("이벤트가 계속 와도 전체 상한을 넘기면 total 로 끊는다", async () => {
  const script: Array<[number, string | null]> = [];
  for (let i = 0; i < 40; i++) script.push([25, textChunk(".")]);
  await assert.rejects(
    askWithTimedStream({ totalMs: 200, idleMs: 5_000 }, script),
    (err: unknown) => err instanceof ArgusTimeoutError && err.kind === "total",
  );
});

test("응답 머리가 오기 전에 멈춰 있어도 idle 로 끊는다", async () => {
  await assert.rejects(
    askWithTimedStream({ totalMs: 5_000, idleMs: 80 }, [], { neverRespond: true }),
    (err: unknown) => err instanceof ArgusTimeoutError && err.kind === "idle",
  );
});

test("시간 제한 오류는 걸린 시간을 초로 적는다 (안내 문구가 이 값을 읽는다)", () => {
  assert.equal(new ArgusTimeoutError("total", 600).message, "argus timeout [total] after 600s");
  assert.equal(new ArgusTimeoutError("idle", 180).message, "argus timeout [idle] after 180s");
});
