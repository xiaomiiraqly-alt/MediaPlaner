import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
const digest = (value) => createHash("sha256").update(value).digest();
const hour = 3600;
export function authentication(db, env, now = Date.now) {
  const name = env.ADMIN_USERNAME || "admin";
  const username = digest(name),
    password = digest(env.ADMIN_PASSWORD);
  const sessionKey = createHmac("sha256", password).update(username).digest();
  const key = (token) =>
    createHmac("sha256", sessionKey).update(token).digest("hex");
  db.exec(
    "CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  );
  const remove = db.prepare("DELETE FROM sessions WHERE id=?");
  const valid = db.prepare(
    "SELECT expires FROM sessions WHERE id=? AND expires>?",
  );
  const prune = db.prepare("DELETE FROM sessions WHERE expires<=?");
  const add = db.prepare("INSERT INTO sessions VALUES (?,?)");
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
    const login = req.url === "/auth/login",
      logout = req.url === "/auth/logout";
    if (login || logout) {
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json" ||
        req.headers["x-planner"] !== "1" ||
        (req.headers["sec-fetch-site"] &&
          req.headers["sec-fetch-site"] !== "same-origin")
      )
        return reply(403, "Запрос отклонён. Обновите страницу.");
      if (logout) {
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
      const peer = req.socket.remoteAddress;
      let bucket = attempts.get(peer);
      if (!bucket || bucket.until <= now())
        bucket = { count: 0, until: now() + windowMs };
      if (bucket.count >= 8) {
        res.setHeader("Retry-After", Math.ceil((bucket.until - now()) / 1000));
        return reply(429, "Слишком много попыток. Повторите через минуту.");
      }
      const userOK = timingSafeEqual(
        username,
        digest(typeof input?.username === "string" ? input.username : ""),
      );
      const passOK = timingSafeEqual(
        password,
        digest(typeof input?.password === "string" ? input.password : ""),
      );
      if (!userOK || !passOK) {
        bucket.count++;
        attempts.set(peer, bucket);
        return reply(401, "Неверный логин или пароль.");
      }
      attempts.delete(peer);
      const remember = input.remember === true,
        seconds = remember ? 30 * 24 * hour : 12 * hour;
      const fresh = randomBytes(32).toString("base64url");
      prune.run(now());
      remove.run(id);
      add.run(key(fresh), now() + seconds * 1000);
      set(fresh, remember ? seconds : null);
      answer({ ok: true });
      return true;
    }
    if (!token || !valid.get(id, now()))
      return reply(401, "Войдите в MediaPlaner.");
    if (req.url === "/auth/session" && req.method === "GET") {
      answer({ username: name });
      return true;
    }
    return false;
  };
}
