import {
  createHash,
  randomUUID,
  scrypt,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
const derive = promisify(scrypt);
const normalize = (s) => s.trim().normalize("NFKC").toLowerCase();
const digest = (value) => createHash("sha256").update(value).digest();
const hour = 3600;
export function authentication(db, env, now = Date.now) {
  const name = env.ADMIN_USERNAME || "admin";
  if (!normalize(name)) throw Error("Задайте непустой ADMIN_USERNAME.");
  const username = digest(normalize(name)),
    password = digest(env.ADMIN_PASSWORD);
  const sessionKey = createHmac("sha256", password).update(username).digest();
  const key = (token) =>
    createHmac("sha256", sessionKey).update(token).digest("hex");
  // Sessions from the single-owner version expire on upgrade.
  db.exec(`CREATE TABLE IF NOT EXISTS accounts (
 id TEXT PRIMARY KEY, login TEXT COLLATE BINARY UNIQUE NOT NULL,
 salt BLOB NOT NULL, verifier BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS logins (id TEXT PRIMARY KEY,expires INTEGER NOT NULL,owner TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS invites (digest TEXT PRIMARY KEY,expires INTEGER NOT NULL)`);
  if (findReserved())
    throw Error(
      "ADMIN_USERNAME совпадает с логином пользователя. Укажите другой логин.",
    );
  function findReserved() {
    return db
      .prepare("SELECT 1 FROM accounts WHERE login=?")
      .get(normalize(name));
  }
  const policy = env.REGISTRATION_MODE || "invite";
  if (!["invite", "open", "closed"].includes(policy))
    throw Error("Проверьте REGISTRATION_MODE");
  const remove = db.prepare("DELETE FROM logins WHERE id=?");
  const valid = db.prepare("SELECT owner FROM logins WHERE id=? AND expires>?");
  const prune = db.prepare("DELETE FROM logins WHERE expires<=?");
  const add = db.prepare("INSERT INTO logins VALUES(?,?,?)");
  const consume = db.prepare(
    "DELETE FROM invites WHERE digest=? AND expires>?",
  );
  const find = db.prepare("SELECT * FROM accounts WHERE login=?");
  const dummy = randomBytes(16);
  let running = 0;
  const cost = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
  const attempts = new Map();
  const windowMs = 60000;
  // Use the socket peer. Never trust a client-provided forwarding address.
  setInterval(() => {
    for (const [k, v] of attempts) if (v.until <= now()) attempts.delete(k);
    prune.run(now());
  }, windowMs).unref();
  return async function handle(req, res, answer) {
    const reply = (status, error) => {
      res.statusCode = status;
      answer({ error });
      return true;
    };
    const local =
      /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(
        req.headers.host || "",
      ) && req.headers["x-forwarded-proto"] !== "https";
    const cookie = local ? "mp_local" : "__Host-mp";
    const token =
      (req.headers.cookie || "")
        .split(/;\s*/)
        .find((x) => x.startsWith(cookie + "="))
        ?.slice(cookie.length + 1) || "";
    const id = key(token);
    const set = (value, age) =>
      res.setHeader(
        "Set-Cookie",
        cookie +
          "=" +
          value +
          "; Path=/; HttpOnly; SameSite=Lax" +
          (local ? "" : "; Secure") +
          (age === null ? "" : "; Max-Age=" + age),
      );
    if (req.url === "/auth/policy" && req.method === "GET") {
      answer({ mode: policy });
      return true;
    }
    const register = req.url === "/auth/register";
    const login = req.url === "/auth/login",
      logout = req.url === "/auth/logout";
    if (login || logout || register) {
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json" ||
        req.headers["x-planner"] !== "1" ||
        (req.headers["sec-fetch-site"] &&
          req.headers["sec-fetch-site"] !== "same-origin")
      )
        return reply(403, "Запрос отклонён. Обновите страницу.");
      if (logout) {
        const current = valid.get(id, now());
        if (
          current &&
          req.headers["x-account"] &&
          req.headers["x-account"] !== current.owner
        )
          return reply(409, "Аккаунт изменился. Обновите страницу.");
        remove.run(id);
        set("", 0);
        answer({ ok: true });
        return true;
      }
      const chunks = [];
      let bytes = 0;
      for await (const b of req) {
        bytes += b.length;
        if (bytes > 8192)
          return reply(413, "Слишком длинные данные для входа.");
        chunks.push(b);
      }
      let input;
      try {
        input = JSON.parse(Buffer.concat(chunks));
      } catch {
        return reply(400, "Проверьте данные для входа.");
      }
      if (register && policy === "closed")
        return reply(403, "Регистрация отключена.");
      const user =
        typeof input?.username === "string" ? normalize(input.username) : "";
      const secret = typeof input?.password === "string" ? input.password : "";
      const isAdmin = timingSafeEqual(username, digest(user));
      const peer = req.socket.remoteAddress || "local";
      const identity =
        (register ? "reg:" : "login:") +
        peer +
        ":" +
        digest(user).toString("hex");
      const failures = "fail:" + peer;
      const limits = [
        [identity, 8],
        [failures, 8],
        [(register ? "new:" : "all:") + peer, register ? 16 : 60],
        ["system", 180],
      ];
      const buckets = limits.map(([k, limit]) => {
        let record = attempts.get(k);
        if (!record || record.until <= now())
          record = { count: 0, until: now() + windowMs };
        return { record, k, limit };
      });
      for (const { record, limit } of buckets)
        if (record.count >= limit) {
          res.setHeader(
            "Retry-After",
            Math.ceil((record.until - now()) / 1000),
          );
          return reply(429, "Слишком много попыток. Повторите через минуту.");
        }
      for (const { record, k } of buckets) {
        record.count++;
        attempts.set(k, record);
      }
      if (!user || !secret) return reply(401, "Неверный логин или пароль.");
      let owner = "owner";
      if (register) {
        if (!/^[a-zа-яё0-9][a-zа-яё0-9_.-]{2,39}$/u.test(user))
          return reply(
            400,
            "Логин — от 3 до 40 букв, цифр или знаков . _ -. Начните с буквы или цифры.",
          );
        if (
          Array.from(secret).length < 16 ||
          secret.length > 256 ||
          !secret.trim()
        )
          return reply(400, "Пароль должен содержать от 16 до 256 символов.");
      }
      if (isAdmin && !register) {
        if (!timingSafeEqual(password, digest(secret)))
          return reply(401, "Неверный логин или пароль.");
      } else {
        const code = digest(String(input?.invite || "").trim()).toString("hex");
        if (
          register &&
          policy === "invite" &&
          !db
            .prepare("SELECT 1 FROM invites WHERE digest=? AND expires>?")
            .get(code, now())
        )
          return reply(403, "Код приглашения недействителен или истёк.");
        const acc = find.get(user);
        if (register && (acc || isAdmin))
          return reply(409, "Выберите другой логин.");
        if (running >= 2)
          return reply(429, "Сервер занят. Повторите через несколько секунд.");
        const salt = register ? randomBytes(16) : acc?.salt || dummy;
        let result;
        running++;
        try {
          result = await derive(secret, salt, 64, cost);
        } finally {
          running--;
        }
        if (register) {
          owner = randomUUID();
          db.exec("BEGIN IMMEDIATE");
          try {
            if (policy === "invite" && !consume.run(code, now()).changes) {
              db.exec("ROLLBACK");
              return reply(403, "Приглашение уже использовано или истекло.");
            }
            if (
              !db
                .prepare("INSERT OR IGNORE INTO accounts VALUES(?,?,?,?)")
                .run(owner, user, salt, result).changes
            ) {
              db.exec("ROLLBACK");
              return reply(409, "Выберите другой логин.");
            }
            db.exec("COMMIT");
          } catch (e) {
            db.exec("ROLLBACK");
            throw e;
          }
        } else {
          if (!acc || !timingSafeEqual(result, acc.verifier))
            return reply(401, "Неверный логин или пароль.");
          owner = acc.id;
        }
      }
      attempts.delete(identity);
      // A successful login cancels only its own attempt, not unrelated failures.
      const peerBucket = buckets.find((b) => b.k === failures).record;
      if (--peerBucket.count === 0 && attempts.get(failures) === peerBucket)
        attempts.delete(failures);
      const remember = input.remember === true,
        seconds = remember ? 30 * 24 * hour : 12 * hour;
      const fresh = randomBytes(32).toString("base64url");
      prune.run(now());
      remove.run(id);
      add.run(key(fresh), now() + seconds * 1000, owner);
      set(fresh, remember ? seconds : null);
      answer({ ok: true });
      return true;
    }
    const user = token && valid.get(id, now());
    if (!user) return reply(401, "Войдите в MediaPlaner.");
    if (req.url === "/auth/session" && req.method === "GET") {
      answer({
        username:
          user.owner === "owner"
            ? name
            : db
                .prepare("SELECT login FROM accounts WHERE id=?")
                .get(user.owner).login,
        owner: user.owner,
        mode: policy,
      });
      return true;
    }
    req.account = user.owner;
    if (req.headers["x-account"] && req.headers["x-account"] !== user.owner)
      return reply(409, "Аккаунт изменился. Обновите страницу.");
    if (req.url === "/auth/invite") {
      if (
        user.owner !== "owner" ||
        policy !== "invite" ||
        req.method !== "POST" ||
        req.headers["x-planner"] !== "1" ||
        req.headers["content-type"] !== "application/json"
      )
        return reply(403, "Недоступно.");
      const code = randomBytes(24).toString("base64url");
      db.prepare("DELETE FROM invites WHERE expires<=?").run(now());
      db.prepare("INSERT INTO invites VALUES(?,?)").run(
        digest(code).toString("hex"),
        now() + 24 * hour * 1000,
      );
      answer({ code });
      return true;
    }
    return false;
  };
}
