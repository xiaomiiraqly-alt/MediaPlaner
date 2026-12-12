import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { prepare, dispatch, slots, nextDue, settle, retry } from "./queue.js";
import { publish, settings } from "./publish.js";
import { render } from "./format.js";
const env = process.env,
  config = settings(env);
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16)
  throw Error("Задайте ADMIN_PASSWORD от 16 символов");
const hash = (s) => createHash("sha256").update(s).digest();
const auth = hash(
  "Basic " + Buffer.from("admin:" + env.ADMIN_PASSWORD).toString("base64"),
);
const dir = env.DATA_DIR || "data";
mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(dir + "/media.db");
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY,status TEXT,at INTEGER,summary TEXT,body TEXT); CREATE INDEX IF NOT EXISTS due ON posts(status,at)",
);
const get = (id) =>
  JSON.parse(
    db.prepare("SELECT body FROM posts WHERE id=?").get(id)?.body || "null",
  );
function save(p) {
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
  db.prepare("INSERT OR REPLACE INTO posts VALUES(?,?,?,?,?)").run(
    p.id,
    p.status,
    p.status === "scheduled" ? nextDue(p) : p.at,
    JSON.stringify(summary),
    JSON.stringify(p),
  );
}
for (let { id } of db
  .prepare("SELECT id FROM posts WHERE status='sending'")
  .all()) {
  let p = get(id);

  for (let j of p.jobs)
    if (j.state === "sending") {
      j.state = "error";
      j.error = "Отправка прервана. Проверьте канал";
    }
  settle(p);
  save(p);
}
async function tick() {
  if (stopping) process.exit(0);
  let row = db
    .prepare(
      "SELECT id FROM posts WHERE status='scheduled' AND at<=? ORDER BY at,rowid LIMIT 1",
    )
    .get(Date.now());
  if (row) await dispatch(get(row.id), config, save, publish);
  setTimeout(tick, row ? 100 : 1500);
}
process.on("SIGTERM", () => {
  stopping = true;
});
let stopping = false;
tick();
const files = {
  "/latin.woff2": "font/woff2",
  "/cyrillic.woff2": "font/woff2",
  "/inter-license.txt": "text/plain",
  "/": "text/html",
  "/app.js": "application/javascript",
  "/style.css": "text/css",
};
const labels = { a: env.NAME_A || "Аккаунт 1", b: env.NAME_B || "Аккаунт 2" };
const ready = Object.fromEntries(
  Object.entries(config).map(([n, c]) => [n, c.ready]),
);
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!timingSafeEqual(hash(req.headers.authorization || ""), auth)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="MediaPlaner"' });
    return res.end();
  }
  const answer = (x) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(x));
  };
  let path = req.url;
  try {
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
          labels,
          ready,
          posts: db
            .prepare("SELECT summary FROM posts ORDER BY rowid DESC")
            .all()
            .map((x) => JSON.parse(x.summary)),
        });
      if (path.startsWith("/api/")) {
        let p = get(path.slice(5));
        if (p) {
          for (let j of p.jobs) delete j.target;
          return answer(p);
        }
      }
    }
    if (
      req.method !== "POST" ||
      path !== "/api" ||
      req.headers["content-type"] !== "application/json" ||
      req.headers["x-planner"] !== "1"
    ) {
      res.writeHead(403);
      return res.end();
    }
    let chunks = [],
      length = 0;
    for await (let b of req) {
      if ((length += b.length) > 9000000) throw Error("Файл слишком большой");
      chunks.push(b);
    }
    let input = JSON.parse(Buffer.concat(chunks)),
      { id, rev, action } = input;
    let old = id && get(id);
    if (id && (!old || old.rev !== rev))
      throw Error("Статус изменился. Откройте пост заново");
    if (
      action === "retry" &&
      old &&
      old.status !== "sending" &&
      old.jobs.some((j) => j.state === "error")
    ) {
      retry(old);
      save(old);
      return answer({ id });
    }
    if (
      old &&
      (!["draft", "scheduled"].includes(old.status) ||
        old.jobs.some((j) => j.state !== "wait"))
    )
      throw Error("Отправка уже началась");
    if (action === "delete" && old) {
      db.prepare("DELETE FROM posts WHERE id=?").run(id);
      return answer({ id });
    }
    const p = { ...prepare(input, config), id: id || randomUUID() };
    save(p);
    answer({ id: p.id });
  } catch (e) {
    res.statusCode = 400;
    answer({ error: e.code ? "Ошибка обработки запроса" : e.message });
  }
});
server.listen(Number(env.PORT ?? 8080), env.HOST || "127.0.0.1", () =>
  process.send?.({ port: server.address().port }),
);
