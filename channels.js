import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { settings } from "./publish.js";
import { nets } from "./format.js";
export function channels(db, env, dir) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS channels(owner TEXT PRIMARY KEY, encrypted BLOB NOT NULL)",
  );
  const file = env.CHANNEL_KEY_FILE || dir + "/channels.key";
  if (
    !existsSync(file) &&
    !env.CHANNEL_KEY_FILE &&
    !db.prepare("SELECT 1 FROM channels LIMIT 1").get()
  )
    writeFileSync(file, randomBytes(32), { mode: 0o600, flag: "wx" });
  const key = readFileSync(file);
  if (key.length !== 32) throw Error("Нужен исходный ключ каналов (32 байта).");
  const read = (owner) => {
    if (owner === "owner") return env;
    const bytes = db
      .prepare("SELECT encrypted FROM channels WHERE owner=?")
      .get(owner)?.encrypted;
    if (!bytes) return {};
    const dec = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    dec.setAAD(Buffer.from(owner));
    dec.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([dec.update(bytes.subarray(28)), dec.final()]),
    );
  };
  const save = (owner, input) => {
    if (owner === "owner") throw Error("Каналы владельца задаются в .env");
    const next = { ...read(owner) };
    for (const k of ["NAME_A", "NAME_B"]) {
      const name = String(input[k] ?? "").trim();
      if (name.length > 60)
        throw Error("Сократите название аккаунта до 60 символов.");
      next[k] = name;
    }
    for (const net of nets) {
      const n = net.toUpperCase();
      const token = String(input[n + "_TOKEN"] ?? "").trim();
      if (input[n + "_CLEAR"] === true) {
        for (const s of ["TOKEN", "A", "B"]) delete next[n + "_" + s];
        continue;
      }
      if (token) {
        if (
          !/^[A-Za-z0-9_:.+~=-]{8,2048}$/.test(token) ||
          (net === "tg" && !/^\d+:[\w-]+$/.test(token))
        )
          throw Error(n + " — проверьте токен.");
        next[n + "_TOKEN"] = token;
      }
      for (const suffix of ["A", "B"]) {
        const k = n + "_" + suffix;
        next[k] = String(input[k] ?? "").trim();
        if (next[k].length > 64) throw Error(n + " — слишком длинный ID.");
      }
      const c = settings(next)[net];
      if (c.ids.a && c.ids.a.toLowerCase() === c.ids.b.toLowerCase())
        throw Error(n + " — выберите разные каналы.");
      for (const k of ["a", "b"])
        if (c.ids[k] && !c.ready[k])
          throw Error(n + " — проверьте ID и токен.");
    }
    const iv = randomBytes(12),
      enc = createCipheriv("aes-256-gcm", key, iv);
    enc.setAAD(Buffer.from(owner));
    const raw = Buffer.concat([enc.update(JSON.stringify(next)), enc.final()]);
    db.prepare("INSERT OR REPLACE INTO channels VALUES(?,?)").run(
      owner,
      Buffer.concat([iv, enc.getAuthTag(), raw]),
    );
  };
  function info(owner) {
    const values = read(owner),
      config = settings(values);
    return {
      labels: {
        a: values.NAME_A || "Аккаунт 1",
        b: values.NAME_B || "Аккаунт 2",
      },
      ready: Object.fromEntries(nets.map((n) => [n, config[n].ready])),
      ids:
        owner === "owner"
          ? undefined
          : Object.fromEntries(nets.map((n) => [n, config[n].ids])),
      connected: Object.fromEntries(nets.map((n) => [n, !!config[n].token])),
    };
  }
  return { save, info, config: (owner) => settings(read(owner)) };
}
