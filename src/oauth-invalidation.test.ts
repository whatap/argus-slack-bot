import assert from "node:assert/strict";
import type http from "node:http";
import { test } from "node:test";
import { PendingLogins, createOAuthHttpHandler } from "./oauth-http.js";
import { createSlackLifecycleHandlers } from "./slack-lifecycle.js";
import { WhatapLinkStore } from "./whatap-links.js";
import { LoginRequiredError, OAuthError, WhatapOAuthClient, WhatapTokenManager, type TokenSet } from "./whatap-oauth.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function clientFixture() {
  const client = new WhatapOAuthClient({
    issuer: "https://issuer.invalid", clientId: "fixture", clientSecret: "fixture-secret",
    redirectUri: "https://bot.invalid/oauth/callback", scope: "openid",
  });
  const revoked: string[] = [];
  client.revoke = async (token) => { revoked.push(token); return true; };
  return { client, revoked };
}

const oldLink = {
  teamId: "T1", slackUserId: "U1", subject: "old", accessToken: "access-old",
  refreshToken: "refresh-old", expiresAt: 0,
};
const refreshed: TokenSet = { accessToken: "access-rotated", refreshToken: "refresh-rotated", expiresAt: 999_999 };

// Exercise the real listener without starting an application or network server.
function callback(handler: http.RequestListener, state: string) {
  return new Promise<{ status: number; body: string }>((resolve) => {
    let status = 0;
    const res = {
      headersSent: false,
      writeHead(code: number) { status = code; },
      end(body = "") { resolve({ status, body }); },
    } as unknown as http.ServerResponse;
    handler({ method: "GET", url: `/oauth/callback?state=${state}&code=fixture` } as http.IncomingMessage, res);
  });
}

test("workspace invalidation also removes states whose login was already swept", () => {
  let now = 0;
  const pending = new PendingLogins({ isWorkspaceActive: () => true, now: () => now, ttlMs: 10 });
  const login = pending.create("T1", "U1");
  now = 5;
  const state = pending.begin(login)!.state;
  now = 11;
  pending.create("T2", "U1"); // sweeps expired login; its newer state is still alive
  pending.revokeTeam("T1");
  assert.equal(pending.take(state), null);
});

test("a callback already awaiting exchange cannot save after its login is invalidated", { timeout: 2000 }, async () => {
  const store = new WhatapLinkStore(":memory:", "s");
  const pending = new PendingLogins({ isWorkspaceActive: () => true });
  const { client, revoked } = clientFixture();
  const entered = deferred<void>();
  const exchange = deferred<TokenSet>();
  client.exchangeCode = () => { entered.resolve(); return exchange.promise; };
  const loginId = pending.create("T1", "U1");
  const state = pending.begin(loginId)!.state;
  try {
    const response = callback(createOAuthHttpHandler({ client, pending, store, log: () => {} }), state);
    await entered.promise;
    const manager = new WhatapTokenManager(store, client);
    await createSlackLifecycleHandlers({ whatap: { store, pending, manager } })
      .appUninstalled({ body: { team_id: "T1" }, event: { type: "app_uninstalled" } });
    exchange.resolve(refreshed);
    assert.equal((await response).status, 400, "invalidated callback must not display success");
    assert.equal(store.get("T1", "U1"), null);
    assert.ok(revoked.includes("refresh-rotated"));
    assert.equal(pending.take(state), null);
  } finally { store.close(); }
});

test("a cancelled access-only callback revokes its token using the access_token hint", { timeout: 2000 }, async (t) => {
  const store = new WhatapLinkStore(":memory:", "s");
  const pending = new PendingLogins({ isWorkspaceActive: () => true });
  const { client } = clientFixture();
  client.revoke = WhatapOAuthClient.prototype.revoke.bind(client);
  const exchange = deferred<TokenSet>();
  const entered = deferred<void>();
  const sent = deferred<URLSearchParams>();
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests++;
    if (url.includes(".well-known")) return Response.json({ issuer: "https://issuer.invalid", authorization_endpoint: "https://issuer.invalid/authorize", token_endpoint: "https://issuer.invalid/token", revocation_endpoint: "https://issuer.invalid/revoke" });
    assert.equal(init?.redirect, "error");
    sent.resolve(new URLSearchParams(init?.body as string));
    return new Response("", { status: 200 });
  });
  client.exchangeCode = () => { entered.resolve(); return exchange.promise; };
  const login = pending.create("T1", "U1");
  const state = pending.begin(login)!.state;
  try {
    const response = callback(createOAuthHttpHandler({ client, pending, store, log: () => {} }), state);
    await entered.promise;
    pending.revokeTeam("T1");
    exchange.resolve({ accessToken: "access-only", expiresAt: 99 });
    assert.equal((await response).status, 400);
    assert.ok(requests > 0, "access-only credentials must not be abandoned without a revocation attempt");
    const form = await sent.promise;
    assert.equal(form.get("token"), "access-only");
    assert.equal(form.get("token_type_hint"), "access_token");
  } finally { store.close(); }
});

test("a successful retired refresh preserves the newer login and revokes only the retired credentials", { timeout: 2000 }, async () => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client, revoked } = clientFixture();
  const entered = deferred<void>();
  const exchange = deferred<TokenSet>();
  client.refresh = () => { entered.resolve(); return exchange.promise; };
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  try {
    const running = manager.accessToken("T1", "U1");
    await entered.promise;
    const relinked = { ...oldLink, subject: "new-user", accessToken: "new-login", refreshToken: "new-refresh" };
    store.save(relinked);
    exchange.resolve(refreshed);
    assert.equal(await running, "new-login");
    assert.equal(store.get("T1", "U1")?.refreshToken, "new-refresh");
    assert.ok(revoked.includes("refresh-rotated"), "orphaned refresh credentials must be revoked");
    assert.ok(!revoked.includes("new-refresh"));
  } finally { store.close(); }
});

test("relogin remains authoritative even when the provider reused a refresh token", { timeout: 2000 }, async () => {
  const store = new WhatapLinkStore(":memory:", "s");
  try {
    for (const fails of [false, true]) {
      const { client } = clientFixture();
      const entered = deferred<void>();
      const exchange = deferred<TokenSet>();
      client.refresh = () => { entered.resolve(); return exchange.promise; };
      const manager = new WhatapTokenManager(store, client);
      store.save(oldLink);
      const result = manager.accessToken("T1", "U1").then((value) => value, () => "unexpected error");
      await entered.promise;
      store.save({ ...oldLink, accessToken: "new-login", subject: "new-user" });
      if (fails) exchange.reject(new OAuthError("expired", 400, "invalid_grant"));
      else exchange.resolve(refreshed);
      assert.equal(await result, "new-login");
      assert.equal(store.get("T1", "U1")?.subject, "new-user");
    }
  } finally { store.close(); }
});

test("a new login does not join the old login's in-flight refresh", { timeout: 2000 }, async () => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client } = clientFixture();
  const oldExchange = deferred<TokenSet>();
  const newExchange = deferred<TokenSet>();
  let calls = 0;
  client.refresh = () => ++calls === 1 ? oldExchange.promise : newExchange.promise;
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  const first = manager.accessToken("T1", "U1").catch(() => "deleted");
  try {
    await manager.unlink("T1", "U1");
    store.save({ ...oldLink, accessToken: "new-login", refreshToken: "new-refresh" });
    const second = manager.accessToken("T1", "U1");
    const joined = manager.accessToken("T1", "U1");
    assert.equal(calls, 2, "single-flight must be scoped to the login, not just team/user");
    newExchange.resolve({ ...refreshed, accessToken: "new-rotated", refreshToken: "new-rotated-refresh" });
    assert.deepEqual(await Promise.all([second, joined]), ["new-rotated", "new-rotated"]);
    oldExchange.resolve(refreshed);
    assert.equal(await first, "new-rotated");
    assert.equal(store.get("T1", "U1")?.accessToken, "new-rotated");
  } finally {
    oldExchange.resolve(refreshed);
    newExchange.resolve(refreshed);
    await first;
    store.close();
  }
});

for (const outcome of ["success", "invalid_grant"]) {
  test(`같은 토큰으로 재설치해도 이전 갱신이 새 연결을 덮거나 지우지 않는다 (${outcome})`, async t => {
    const store = new WhatapLinkStore(":memory:", "s");
    t.after(() => store.close());
    const { client, revoked } = clientFixture();
    const old = deferred<TokenSet>();
    client.refresh = () => old.promise;
    const manager = new WhatapTokenManager(store, client);
    store.save({ ...oldLink, email: "former@example.com" });
    const pending = manager.accessToken("T1", "U1");
    manager.unlinkTeam("T1");
    store.save(oldLink);
    if (outcome === "success") old.resolve(refreshed);
    else old.reject(new OAuthError("expired", 400, "invalid_grant"));
    await assert.rejects(pending, LoginRequiredError);
    assert.equal(store.get("T1", "U1")?.accessToken, "access-old");
    assert.equal(store.get("T1", "U1")?.email, undefined);
    assert.deepEqual(revoked, outcome === "success" ? ["refresh-old", "refresh-rotated"] : ["refresh-old"]);
  });
}

test("같은 토큰으로 재설치해도 새 갱신은 이전 갱신과 합쳐지지 않고 같은 설치 안에서만 공유된다", async t => {
  const store = new WhatapLinkStore(":memory:", "s");
  t.after(() => store.close());
  const { client, revoked } = clientFixture();
  const previous = deferred<TokenSet>(), current = deferred<TokenSet>();
  let calls = 0;
  client.refresh = () => ++calls === 1 ? previous.promise : current.promise;
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  const first = manager.accessToken("T1", "U1");
  manager.unlinkTeam("T1");
  store.save(oldLink);
  const second = manager.accessToken("T1", "U1");
  assert.equal(calls, 2);
  previous.resolve({ ...refreshed, refreshToken: oldLink.refreshToken });
  await assert.rejects(first, LoginRequiredError);
  assert.deepEqual(revoked, ["refresh-old"], "새 연결의 갱신 토큰을 다시 회수하지 않는다");
  const joined = manager.accessToken("T1", "U1");
  assert.equal(calls, 2, "이전 작업 종료 시 새 작업은 유지한다");
  current.resolve(refreshed);
  assert.deepEqual(await Promise.all([second, joined]), ["access-rotated", "access-rotated"]);
});

test("an in-flight refresh cannot resurrect a deleted link and revokes its returned credentials", { timeout: 2000 }, async () => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client, revoked } = clientFixture();
  const entered = deferred<void>();
  const exchange = deferred<TokenSet>();
  client.refresh = () => { entered.resolve(); return exchange.promise; };
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  try {
    const running = manager.accessToken("T1", "U1");
    const result = running.then((value) => ({ value }), (error: unknown) => ({ error }));
    await entered.promise;
    await manager.unlink("T1", "U1");
    assert.equal(store.get("T1", "U1"), null);
    exchange.resolve(refreshed);
    const outcome = await result;
    assert.ok("error" in outcome && outcome.error instanceof LoginRequiredError, "deleted authorization must fail closed, not return a refreshed token");
    assert.equal(store.get("T1", "U1"), null);
    assert.ok(revoked.includes("refresh-rotated"));
  } finally { store.close(); }
});

// 아래 세 테스트는 fetch 와 토큰 회수(client.revoke)만 대체하고 실제 manager·client·sqlite 를 쓴다. 최초 OIDC 탐색 응답을 붙잡아 둔 채
// 설치를 지우고, 탐색이 끝난 뒤 토큰 엔드포인트로 새로 나간 요청을 센다.
function heldDiscovery() {
  const entered = deferred<void>(), release = deferred<void>();
  const posted = deferred<void>(), answer = deferred<void>();
  const posts: string[] = [];
  const fakeFetch = async (url: string, init?: RequestInit) => {
    if (url === "https://issuer.invalid/.well-known/openid-configuration") {
      entered.resolve();
      await release.promise;
      return Response.json({ issuer: "https://issuer.invalid", authorization_endpoint: "https://issuer.invalid/authorize", token_endpoint: "https://issuer.invalid/token" });
    }
    const form = new URLSearchParams(init?.body as string);
    posts.push(`${init?.method} ${url} ${form.get("grant_type")} ${form.get("refresh_token")}`);
    posted.resolve();
    await answer.promise;
    return Response.json({ access_token: "access-rotated", refresh_token: "refresh-rotated", expires_in: 3600 });
  };
  return { entered, release, posted, answer, posts, fakeFetch };
}
const refreshPost = "POST https://issuer.invalid/token refresh_token refresh-old";
const settle = <T>(p: Promise<T>) => p.then((value) => ({ value }), (error: unknown) => ({ error }));
const flush = () => new Promise<void>((resolve) => { setImmediate(resolve); });

test("최초 OIDC 탐색 중 설치가 지워지면 탐색이 끝나도 지워진 설치의 갱신 POST 를 시작하지 않는다", { timeout: 2000 }, async (t) => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client, revoked } = clientFixture();
  const gate = heldDiscovery();
  gate.answer.resolve();
  t.mock.method(globalThis, "fetch", gate.fakeFetch);
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  const running = settle(manager.accessToken("T1", "U1"));
  try {
    await gate.entered.promise;
    assert.equal(manager.unlinkTeam("T1"), 1);
    gate.release.resolve();
    const outcome = await running;
    assert.equal(gate.posts.length, 0, "지워진 설치의 갱신 자격으로 토큰 POST 를 시작하면 안 된다");
    assert.ok("error" in outcome && outcome.error instanceof LoginRequiredError, "지워진 설치의 갱신은 다시 로그인으로 끝난다");
    assert.equal(store.get("T1", "U1"), null);
    assert.deepEqual(revoked, ["refresh-old"], "삭제할 때의 회수는 그대로 한 번이다");
  } finally {
    gate.release.resolve();
    await running;
    store.close();
  }
});

test("최초 OIDC 탐색 중 삭제된 뒤 같은 자격으로 다시 연결되면 이전 요청은 POST 하지 않고 새 연결의 갱신만 한 번 POST 한다", { timeout: 2000 }, async (t) => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client, revoked } = clientFixture();
  const gate = heldDiscovery();
  t.mock.method(globalThis, "fetch", gate.fakeFetch);
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  const previous = settle(manager.accessToken("T1", "U1"));
  let current: typeof previous | undefined;
  try {
    await gate.entered.promise;
    assert.equal(manager.unlinkTeam("T1"), 1);
    store.save(oldLink); // 같은 사용자·같은 자격으로 다시 연결
    current = settle(manager.accessToken("T1", "U1"));
    gate.release.resolve();
    await gate.posted.promise;
    await flush(); // 뒤따라 나갈 POST 가 있다면 여기까지는 나간다
    assert.equal(gate.posts.length, 1, "탐색이 끝난 뒤 갱신 POST 는 새 연결의 것 하나뿐이어야 한다");
    // POST 응답을 아직 주지 않았는데 이전 요청은 이미 끝났다. 그러므로 나간 POST 는 새 연결의 것이다.
    const old = await previous;
    assert.ok("error" in old && old.error instanceof LoginRequiredError, "이전 설치의 요청은 POST 없이 다시 로그인으로 끝난다");
    gate.answer.resolve();
    assert.deepEqual(await current, { value: "access-rotated" });
    assert.deepEqual(gate.posts, [refreshPost]);
    assert.equal(store.get("T1", "U1")?.refreshToken, "refresh-rotated");
    assert.deepEqual(revoked, ["refresh-old"], "새 연결이 받은 토큰은 회수하지 않는다");
  } finally {
    gate.release.resolve();
    gate.answer.resolve();
    await previous;
    await current;
    store.close();
  }
});

test("최초 OIDC 탐색 중 다른 팀이 삭제되면 이 팀의 갱신은 POST 한 번으로 정상 완료된다", { timeout: 2000 }, async (t) => {
  const store = new WhatapLinkStore(":memory:", "s");
  const { client, revoked } = clientFixture();
  const gate = heldDiscovery();
  gate.answer.resolve();
  t.mock.method(globalThis, "fetch", gate.fakeFetch);
  const manager = new WhatapTokenManager(store, client);
  store.save(oldLink);
  store.save({ ...oldLink, teamId: "T2", accessToken: "access-other", refreshToken: "refresh-other" });
  const running = settle(manager.accessToken("T1", "U1"));
  try {
    await gate.entered.promise;
    assert.equal(manager.unlinkTeam("T2"), 1);
    gate.release.resolve();
    assert.deepEqual(await running, { value: "access-rotated" });
    assert.deepEqual(gate.posts, [refreshPost], "남아 있는 설치의 갱신은 정확히 한 번 POST 한다");
    assert.equal(store.get("T1", "U1")?.refreshToken, "refresh-rotated");
    assert.equal(store.get("T2", "U1"), null);
    assert.deepEqual(revoked, ["refresh-other"]);
  } finally {
    gate.release.resolve();
    await running;
    store.close();
  }
});
