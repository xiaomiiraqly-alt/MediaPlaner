import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { authentication } from "./auth.js";
function fixture() {
  const db = new DatabaseSync(":memory:");
  let now = Date.now();
  const env = { ADMIN_USERNAME: "Иван", ADMIN_PASSWORD: randomUUID() };
  let handle = authentication(db, env, () => now);
  const credentials = {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD,
  };
  async function request(url, body, cookie = "", extra = {}) {
    const headers = {
      host: "planner.example.org",
      "content-type": "application/json",
      "x-planner": "1",
      cookie,
      ...extra,
    };
    const req = {
      url,
      headers,
      socket: { remoteAddress: "127.0.0.1" },
      method: body ? "POST" : "GET",
      async *[Symbol.asyncIterator]() {
        if (body) yield Buffer.from(JSON.stringify(body));
      },
    };
    const res = {
      statusCode: 200,
      setHeader(k, v) {
        this[k] = v;
      },
    };
    const handled = await handle(req, res, (x) => (res.data = x));
    return { status: res.statusCode, cookie: res["Set-Cookie"], handled };
  }
  return {
    request,
    credentials,
    advance: (ms) => (now += ms),
    restart: (password = env.ADMIN_PASSWORD) => {
      handle = authentication(
        db,
        { ...env, ADMIN_PASSWORD: password },
        () => now,
      );
    },
  };
}
test("Private API, sign-in, cookie flags and explicit revocation", async () => {
  const { request, credentials } = fixture();
  for (const [path, body] of [["/api"], ["/api/post"], ["/api", {}]])
    assert.equal((await request(path, body)).status, 401);
  assert.equal(
    (
      await request("/auth/login", credentials, "", {
        "sec-fetch-site": "cross-site",
      })
    ).status,
    403,
  );
  const { cookie } = await request("/auth/login", credentials);
  assert.match(cookie, /^__Host-mp=.*HttpOnly; SameSite=Lax; Secure$/);
  assert.equal((await request("/api", null, cookie)).handled, false);
  assert.equal(
    (await request("/auth/logout", {}, cookie, { "x-planner": "" })).status,
    403,
  );
  await request("/auth/logout", {}, cookie);
  assert.equal((await request("/api", null, cookie)).status, 401);
});
test("12 hours by default, 30 days when remembered, restart and password change", async () => {
  const { request, credentials, advance, restart } = fixture();
  const login = async (remember) =>
    (await request("/auth/login", { ...credentials, remember })).cookie;
  const status = async (c) => (await request("/auth/session", null, c)).status;
  const regular = await login(false),
    long = await login(true);
  assert.match(long, /Max-Age=2592000/);
  restart();
  advance(12 * 3600000);
  assert.equal(await status(regular), 401);
  assert.equal(await status(long), 200);
  advance(30 * 86400000);
  assert.equal(await status(long), 401);
  const fresh = await login(true);
  restart(randomUUID());
  assert.equal(await status(fresh), 401);
});
test("Temporary throttling and recovery", async () => {
  const { request, credentials, advance } = fixture();
  for (let i = 0; i < 8; i++)
    assert.equal((await request("/auth/login", {})).status, 401);
  assert.equal((await request("/auth/login", credentials)).status, 429);
  advance(60001);
  assert.equal((await request("/auth/login", credentials)).status, 200);
});
test("A stale tab cannot sign out the active account", async () => {
  const { request, credentials } = fixture();
  const { cookie } = await request("/auth/login", credentials);
  const stale = await request("/auth/logout", {}, cookie, {
    "x-account": "old",
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.cookie, undefined);
  assert.equal((await request("/auth/session", null, cookie)).status, 200);
});
test("A successful login leaves unrelated failures in the same window", async () => {
  const { request, credentials } = fixture();
  for (let i = 0; i < 7; i++)
    assert.equal((await request("/auth/login", {})).status, 401);
  assert.equal((await request("/auth/login", credentials)).status, 200);
  assert.equal((await request("/auth/login", {})).status, 401);
  assert.equal((await request("/auth/login", credentials)).status, 429);
});
