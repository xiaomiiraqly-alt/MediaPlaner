import { render } from "./format.js";
export function settings(env) {
  return Object.fromEntries(
    ["vk", "max", "tg"].map((net) => {
      let key = net.toUpperCase(),
        token = env[key + "_TOKEN"],
        ids = { a: env[key + "_A"], b: env[key + "_B"] };
      let valid = (id) =>
        (net === "vk"
          ? /^[1-9]\d*$/
          : net === "tg"
            ? /^(?:-100\d+|@[\w]+)$/
            : /^-[1-9]\d*$/
        ).test(id || "");
      return [
        net,
        {
          token,
          ids,
          ready: Object.fromEntries(
            ["a", "b"].map((k) => [
              k,
              !!token &&
                valid(ids[k]) &&
                ids.a?.toLowerCase() !== ids.b?.toLowerCase(),
            ]),
          ),
        },
      ];
    }),
  );
}
export async function publish(p, j, c, source, request = fetch) {
  const { net, to, from } = j,
    { ids, token } = c,
    id = ids[to];
  if (!["tg", "max", "vk"].includes(net) || !["a", "b"].includes(to))
    throw Error("Неверный адресат");
  if (from && (!source || from === to || !["a", "b"].includes(from)))
    throw Error("Нет подтверждённого оригинала для репоста");
  const { text } = render(p.doc, net, p.photo);
  const file =
    p.photo && !from
      ? new Blob([Buffer.from(p.photo.split(",")[1], "base64")], {
          type: "image/jpeg",
        })
      : null;
  function form(name, fields = {}) {
    const data = new FormData();
    for (const [k, v] of Object.entries(fields)) data.append(k, v);
    data.append(name, file, "image.jpg");
    return data;
  }
  function confirmed(id) {
    const valid =
      net === "max"
        ? typeof id === "string" && id.trim().length > 0
        : Number.isSafeInteger(id) && id > 0;
    if (!valid) throw Error("Нет подтверждения");
    return id;
  }
  async function post(url, body, headers = {}) {
    if (new URL(url).protocol !== "https:") throw Error("Требуется HTTPS");
    const r = await request(url, {
      method: "POST",
      body,
      headers,
      signal: AbortSignal.timeout(45000),
      redirect: "error",
    });
    let x = await r.json();
    if (!r.ok || x.error || x.ok === false || x.code)
      throw Error(
        "API " +
          r.status +
          " / " +
          String(
            x.error?.error_code || x.error_code || x.code || "ошибка",
          ).slice(0, 48),
      );
    return x;
  }
  if (net === "tg") {
    let method = from ? "forwardMessage" : file ? "sendPhoto" : "sendMessage";
    let fields = from
      ? { chat_id: id, from_chat_id: ids[from], message_id: source }
      : {
          chat_id: id,
          parse_mode: "HTML",
          ...(file
            ? { caption: text }
            : { text, link_preview_options: { is_disabled: true } }),
        };
    let x = await post(
      "https://api.telegram.org/bot" + token + "/" + method,
      file ? form("photo", fields) : JSON.stringify(fields),
      file ? {} : { "Content-Type": "application/json" },
    );
    return confirmed(x.result.message_id);
  }
  if (net === "max") {
    const call = async (path, data) =>
      await post("https://platform-api.max.ru/" + path, JSON.stringify(data), {
        Authorization: token,
        "Content-Type": "application/json",
      });
    let data = from
      ? { link: { type: "forward", mid: source } }
      : { text, format: "html" };
    if (file) {
      const upload = await call("uploads?type=image", {});
      let payload = await post(upload.url, form("data"));
      const photos = Object.values(payload.photos || {});
      if (!payload.token && !photos.some((item) => item?.token))
        throw Error("API MAX — фото не загружено");
      data.attachments = [{ type: "image", payload }];
    }
    for (let i = 0; ; i++) {
      try {
        return confirmed(
          (await call("messages?disable_link_preview=true&chat_id=" + id, data))
            .message.body.mid,
        );
      } catch (e) {
        if (!file || !e.message.endsWith("attachment.not.ready") || i >= 4)
          throw e;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
      }
    }
  }
  const vk = async (method, data) =>
    (
      await post(
        "https://api.vk.com/method/" + method,
        new URLSearchParams({ ...data, v: "5.199", access_token: token }),
      )
    ).response;
  if (from)
    return confirmed(
      (
        await vk("wall.repost", {
          object: "wall-" + ids[from] + "_" + source,
          group_id: id,
        })
      ).post_id,
    );
  let fields = { owner_id: "-" + id, from_group: 1, message: text };
  // Stable for a retry after a timeout, distinct for two independent posts.
  if (p.id) fields.guid = p.id + "-" + to;
  if (file) {
    let { upload_url } = await vk("photos.getWallUploadServer", {
      group_id: id,
    });
    let { photo, server, hash } = await post(upload_url, form("photo"));
    if (!photo || !hash || !server || photo === "[]")
      throw Error("API VK — фото не загружено");
    let [saved] = await vk("photos.saveWallPhoto", {
      group_id: id,
      photo,
      server,
      hash,
    });
    if (!saved?.owner_id || !saved.id)
      throw Error("API VK — фото не сохранено");
    fields.attachments = "photo" + saved.owner_id + "_" + saved.id;
  }
  return confirmed((await vk("wall.post", fields)).post_id);
}
