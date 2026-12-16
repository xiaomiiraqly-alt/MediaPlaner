import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import { authentication } from "./auth.js";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { prepare, dispatch, slots, nextDue, settle, retry } from "./queue.js";
import { channels } from "./channels.js";
import { publish } from "./publish.js";
import { render } from "./format.js";
process.umask(0o077);
const env = process.env;
if (!env.ADMIN_PASSWORD?.trim() || Array.from(env.ADMIN_PASSWORD).length < 16)
  throw Error("Задайте ADMIN_PASSWORD от 16 символов");
const dir = env.DATA_DIR || "data";
mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(dir + "/media.db");
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY,status TEXT,at INTEGER,summary TEXT,body TEXT); CREATE INDEX IF NOT EXISTS due ON posts(status,at)",
);
if (
  !db
    .prepare("PRAGMA table_info(posts)")
    .all()
    .some((c) => c.name === "owner")
)
  db.exec("ALTER TABLE posts ADD COLUMN owner TEXT NOT NULL DEFAULT 'owner'");
db.exec("CREATE INDEX IF NOT EXISTS personal ON posts(owner,status)");
const handleAuth = authentication(db, env);
const vault = channels(db, env, dir);
const get = (id, owner) =>
  JSON.parse(
    db.prepare("SELECT body FROM posts WHERE id=? AND owner=?").get(id, owner)
      ?.body || "null",
  );
function save(p, owner) {
  p.rev = randomUUID();
  let summary = {
    id: p.id,
    rev: p.rev,
    status: p.status,
    at: p.at,
    title: render(p.doc, "vk").plain.slice(0, 100),
    modes: p.modes,
    slots: p.status === "draft" ? null : slots(p),
  };
  db.prepare(
    "INSERT INTO posts(id,status,at,summary,body,owner) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,at=excluded.at,summary=excluded.summary,body=excluded.body WHERE posts.owner=excluded.owner",
  ).run(
    p.id,
    p.status,
    p.status === "scheduled" ? nextDue(p) : p.at,
    JSON.stringify(summary),
    JSON.stringify(p),
    owner,
  );
}
function recover() {
  for (let { id, owner } of db
    .prepare("SELECT id,owner FROM posts WHERE status='sending'")
    .all()) {
    let p = get(id, owner);

    for (let j of p.jobs)
      if (j.state === "sending") {
        j.state = "error";
        j.error = "Отправка прервана. Проверьте канал";
      }
    settle(p);
    save(p, owner);
  }
}
async function tick() {
  if (stopping) process.exit(0);
  let row = db
    .prepare(
      "SELECT id,owner FROM posts WHERE status='scheduled' AND at<=? ORDER BY at,rowid LIMIT 1",
    )
    .get(Date.now());
  if (row) {
    const p = get(row.id, row.owner);
    let config;
    try {
      config = vault.config(row.owner);
    } catch {
      console.error("Ошибка ключа каналов. Проверьте резервную копию.");
      config = {};
    }
    await dispatch(p, config, (post) => save(post, row.owner), publish);
  }
  setTimeout(tick, row ? 100 : 1500);
}
process.on("SIGTERM", () => {
  stopping = true;
});
let stopping = false;
const files = {
  "/latin.woff2": "font/woff2",
  "/cyrillic.woff2": "font/woff2",
  "/inter-license.txt": "text/plain",
  "/": "text/html",
  "/app.js": "application/javascript",
  "/style.css": "text/css",
};
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  const answer = (x) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(x));
  };
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  let path = req.url;
  if (
    req.method === "POST" &&
    req.headers["sec-fetch-site"] &&
    req.headers["sec-fetch-site"] !== "same-origin"
  ) {
    res.statusCode = 403;
    return answer({ error: "Запрос отклонён." });
  }

  try {
    if (
      !(req.method === "GET" && Object.hasOwn(files, path)) &&
      (await handleAuth(req, res, answer))
    )
      return;
    const owner = req.account;
    if (
      (path === "/api" || path.startsWith("/api/")) &&
      req.headers["x-account"] !== owner
    ) {
      res.statusCode = 409;
      return answer({ error: "Обновите страницу и войдите снова." });
    }
    if (req.method === "GET") {
      if (Object.hasOwn(files, path)) {
        if (files[path] === "font/woff2")
          res.setHeader("Cache-Control", "private, max-age=604800");
        res.setHeader(
          "Content-Type",
          files[path] + (files[path] === "font/woff2" ? "" : "; charset=utf-8"),
        );
        return res.end(
          readFileSync("public" + (path === "/" ? "/index.html" : path)),
        );
      }
      if (path === "/api")
        return answer({
          ...vault.info(owner),
          posts: db
            .prepare(
              "SELECT summary FROM posts WHERE owner=? ORDER BY rowid DESC",
            )
            .all(owner)
            .map((x) => JSON.parse(x.summary)),
        });
      if (path.startsWith("/api/")) {
        let p = get(path.slice(5), owner);
        if (!p) {
          res.statusCode = 404;
          return answer({ error: "Публикация не найдена." });
        }
        {
          for (let j of p.jobs) delete j.target;
          return answer(p);
        }
      }
    }
    if (
      req.method !== "POST" ||
      !["/api", "/api/channels"].includes(path) ||
      req.headers["content-type"] !== "application/json" ||
      req.headers["x-planner"] !== "1"
    ) {
      res.writeHead(403);
      return res.end();
    }
    let chunks = [],
      length = 0;
    for await (let b of req) {
      if ((length += b.length) > (path === "/api/channels" ? 16384 : 9000000))
        throw Error("Файл слишком большой");
      chunks.push(b);
    }
    if (await handleAuth(req, res, answer)) return;
    let input = JSON.parse(Buffer.concat(chunks)),
      { id, rev, action } = input;
    if (path === "/api/channels") {
      vault.save(owner, input);
      return answer({ ok: true });
    }
    if (id != null && (typeof id !== "string" || !id))
      throw Error("Неверный номер поста.");
    let old = id && get(id, owner);
    if (id && (!old || old.rev !== rev))
      throw Error("Статус изменился. Откройте пост заново");
    if (
      action === "retry" &&
      old &&
      old.status !== "sending" &&
      old.jobs.some((j) => j.state === "error")
    ) {
      retry(old);
      save(old, owner);
      return answer({ id });
    }
    if (
      old &&
      (!["draft", "scheduled"].includes(old.status) ||
        old.jobs.some((j) => j.state !== "wait"))
    )
      throw Error("Отправка уже началась");
    if (action === "delete" && old) {
      db.prepare("DELETE FROM posts WHERE id=? AND owner=?").run(id, owner);
      return answer({ id });
    }
    if (
      JSON.stringify(input.doc ?? null).length > 100000 ||
      JSON.stringify(input.modes ?? null).length > 256
    )
      throw Error("Слишком длинный пост.");
    if (owner !== "owner") {
      const used = db
        .prepare(
          "SELECT COUNT(*) AS total,coalesce(sum(length(cast(body AS blob))),0) AS bytes FROM posts WHERE owner=? AND id<>?",
        )
        .get(owner, id || "");
      if (used.total >= 1000 || used.bytes + length > 256 * 1024 * 1024)
        throw Error("Лимит аккаунта исчерпан. Обратитесь к владельцу сервера.");
    }
    const p = {
      ...prepare(input, vault.config(owner)),
      id: id || randomUUID(),
    };
    save(p, owner);
    answer({ id: p.id });
  } catch (e) {
    res.statusCode = 400;
    answer({
      error:
        e.code ||
        e instanceof SyntaxError ||
        e instanceof TypeError ||
        e instanceof RangeError
          ? "Проверьте формат данных запроса."
          : e.message,
    });
  }
});
server.requestTimeout = 60000;
server.headersTimeout = 15000;
server.listen(Number(env.PORT ?? 8080), env.HOST || "127.0.0.1", () => {
  // Only the process that owns the listening socket may recover and dispatch.
  recover();
  tick();
  process.send?.({ port: server.address().port });
});
