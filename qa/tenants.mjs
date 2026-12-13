import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  assert.ok(!JSON.stringify(await guest("/api")).includes(token));
  const { id: privateId } = await guest("/api", {
    ...post,
    action: "draft",
    owner: "owner",
  });
  await admin("/api/" + privateId, undefined, 404);
  const sqlite = new DatabaseSync(file);
  const row = sqlite.prepare("SELECT encrypted FROM channels").get();
  assert.ok(!Buffer.from(row.encrypted).includes(Buffer.from(token)));
  sqlite.close();
  await stop();
  await start("closed");
  await other("/auth/register", user, 403);
  await guest("/auth/login", user);
  await guest("/auth/session");
  assert.equal((await guest("/api")).ids.vk.a, "100");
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
