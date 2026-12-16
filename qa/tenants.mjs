import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { channels } from "../channels.js";
const dir = mkdtempSync(join(tmpdir(), "mp-accounts-"));
const file = join(dir, "media.db"),
  password = randomUUID();
const db = new DatabaseSync(file);
db.exec(
  "CREATE TABLE posts(id TEXT PRIMARY KEY,status TEXT,at INTEGER,summary TEXT,body TEXT)",
);
const id = randomUUID(),
  rev = randomUUID(),
  old = {
    id,
    rev,
    status: "draft",
    jobs: [],
    modes: { vk: "a", max: "", tg: "" },
  };
db.prepare("INSERT INTO posts VALUES(?,?,?,?,?)").run(
  id,
  "draft",
  null,
  JSON.stringify(old),
  JSON.stringify(old),
);
db.close();
let child, url;
const deliveries = [];
async function waitForCalls(count) {
  const deadline = Date.now() + 15000;
  while (deliveries.length < count && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(deliveries.length, count);
}
async function start(mode) {
  child = fork("server.js", [], {
    execArgv: ["--import", "./qa/mock.mjs"],
    env: {
      PORT: "0",
      DATA_DIR: dir,
      REGISTRATION_MODE: mode,
      ADMIN_PASSWORD: password,
      VK_A: "42",
      VK_TOKEN: "test",
    },
  });
  child.on("message", (msg) => {
    if (msg.delivery) deliveries.push(msg);
  });
  const [{ port }] = await once(child, "message");
  url = "http://127.0.0.1:" + port;
}
async function stop() {
  const closed = once(child, "exit");
  child.kill();
  await closed;
  child = null;
}
function client() {
  let cookie = "",
    account = "";
  return async (path, body, status = 200) => {
    const r = await fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: {
        Cookie: cookie,
        "X-Planner": "1",
        "Content-Type": "application/json",
        "X-Account": account,
      },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, status, path);
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    const data = await r.json();
    if (path === "/auth/session") account = data.owner;
    return data;
  };
}
try {
  await start("invite");
  const admin = client(),
    guest = client(),
    other = client();
  await admin("/auth/login", { username: "admin", password });
  await admin("/auth/session");
  assert.equal((await admin("/api")).posts[0].id, id);
  const { code } = await admin("/auth/invite", {});
  const user = { username: "writer", password: randomUUID(), invite: code };
  await guest("/auth/register", { ...user, invite: "" }, 403);
  await guest("/auth/register", user);
  await guest("/auth/session");
  await other("/auth/register", { ...user, username: "second" }, 403);
  await guest("/auth/invite", {}, 403);
  const personal = await guest("/api");
  assert.equal(personal.posts.length, 0);
  assert.equal(personal.ready.vk.a, false);
  await guest("/api/" + id, undefined, 404);
  for (const action of ["draft", "delete", "retry", "now"])
    await guest("/api", { id, rev, action }, 400);
  const post = {
    modes: old.modes,
    action: "now",
    doc: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Личная запись" }],
        },
      ],
    },
  };
  await guest("/api", post, 400);
  const token = randomUUID();
  await guest("/api/channels", { VK_A: "100", VK_TOKEN: token });
  await guest("/api/channels", { NAME_A: "Новое название" });
  await guest("/api/channels", { VK_A: ["123"] }, 400);
  const state = await guest("/api");
  assert.equal(state.labels.a, "Новое название");
  assert.equal(state.ids.vk.a, "100");
  assert.equal(state.ready.vk.a, true);
  assert.ok(!JSON.stringify(state).includes(token));
  const { id: privateId } = await guest("/api", {
    ...post,
    action: "draft",
    owner: "owner",
  });
  await admin("/api/" + privateId, undefined, 404);
  const sqlite = new DatabaseSync(file);
  const row = sqlite.prepare("SELECT encrypted FROM channels").get();
  assert.ok(!Buffer.from(row.encrypted).includes(Buffer.from(token)));
  const wrongKey = join(dir, "wrong.key");
  writeFileSync(wrongKey, Buffer.alloc(32));
  assert.throws(
    () => channels(sqlite, { CHANNEL_KEY_FILE: wrongKey }, dir),
    /Не удалось расшифровать каналы/,
  );
  sqlite.close();
  await stop();
  // An invalid configuration must not change interrupted jobs on startup.
  const pending = new DatabaseSync(file);
  pending.prepare("UPDATE posts SET status='sending' WHERE id=?").run(id);
  const failed = spawnSync(
    process.execPath,
    ["--import", "./qa/mock.mjs", "server.js"],
    {
      timeout: 5000,
      env: {
        PORT: "0",
        DATA_DIR: dir,
        REGISTRATION_MODE: "invalid",
        ADMIN_PASSWORD: password,
      },
    },
  );
  assert.equal(failed.status, 1);
  assert.match(failed.stderr.toString(), /REGISTRATION_MODE/);
  assert.equal(
    pending.prepare("SELECT status FROM posts WHERE id=?").get(id).status,
    "sending",
  );
  pending.prepare("UPDATE posts SET status='draft' WHERE id=?").run(id);
  pending.close();
  await start("closed");
  await other("/auth/register", user, 403);
  await guest("/auth/login", user);
  await guest("/auth/session");
  assert.equal((await guest("/api")).ids.vk.a, "100");
  // Exercise real SQLite, HTTP, timer and restart. The network layer is mocked.
  await guest("/api/channels", {
    VK_B: "200",
    MAX_A: "-11",
    MAX_B: "-22",
    MAX_TOKEN: "mock_max_token",
    TG_A: "-10011",
    TG_B: "-10022",
    TG_TOKEN: "12345:mock_tg_token",
  });
  const first = Date.now() + 800,
    later = first + 5200;
  const { id: scheduled } = await guest("/api", {
    ...post,
    action: "schedule",
    modes: { max: "a>b", vk: "a>b", tg: "b>a" },
    times: { max: first, vk: later, tg: later },
  });
  await waitForCalls(2);
  await stop();
  assert.deepEqual(
    deliveries.map((d) => d.delivery),
    ["messages", "messages"],
  );
  assert.ok(deliveries.every((d) => d.at >= first && d.at < later));
  await start("closed");
  await waitForCalls(6);
  const result = await guest("/api/" + scheduled);
  assert.equal(result.status, "done");
  assert.ok(result.jobs.every((j) => j.state === "done"));
  assert.ok(deliveries.slice(2).every((d) => d.at >= later));
  assert.deepEqual(
    deliveries
      .slice(2)
      .map((d) => d.delivery)
      .sort(),
    ["forwardMessage", "sendMessage", "wall.post", "wall.repost"],
  );
  console.log("Two time slots, 3 originals and 3 reposts across restart OK");
  await guest("/api/channels", { VK_CLEAR: true });
  assert.equal((await guest("/api")).ready.vk.a, false);
  await stop();
  await start("open");
  await other("/auth/register", { ...user, username: "second", invite: "" });
  await other("/auth/session");
  assert.equal((await other("/api")).posts.length, 0);
  console.log(
    "Registration modes, tenant isolation, migration, channel encryption and restart OK",
  );
} finally {
  if (child) await stop();
  rmSync(dir, { force: true, recursive: true });
}
