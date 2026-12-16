import { routes, render } from "./format.js";
// Inspect JPEG frame metadata without decoding the image or allocating a bitmap.
function imageSize(photo) {
  const invalid = new Error("Выберите корректное изображение JPEG.");
  if (
    typeof photo !== "string" ||
    !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(photo)
  )
    throw invalid;
  const bytes = Buffer.from(photo.slice(photo.indexOf(",") + 1), "base64");
  if (bytes.length < 16 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9)
    throw invalid;
  let dimensions;
  for (let i = 2; i + 4 < bytes.length; ) {
    if (bytes[i++] !== 0xff) throw invalid;
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if (i + 2 > bytes.length) throw invalid;
    const length = bytes.readUInt16BE(i);
    if (length < 2 || i + length > bytes.length - 2) throw invalid;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8) throw invalid;
      const height = bytes.readUInt16BE(i + 3),
        width = bytes.readUInt16BE(i + 5);
      if (!width || !height) throw invalid;
      dimensions = { width, height };
    }
    if (marker === 0xda && dimensions && i + length < bytes.length - 2)
      return dimensions;
    i += length;
  }
  throw invalid;
}
export function prepare(input, config) {
  const { doc, modes, photo, action } = input;
  if (!["draft", "now", "schedule"].includes(action))
    throw Error("Неверное действие");
  let jobs = routes(modes);
  if (photo != null) {
    const { width, height } = imageSize(photo);
    if (
      action !== "draft" &&
      modes.tg &&
      (width + height > 10000 ||
        Math.max(width, height) > Math.min(width, height) * 20)
    )
      throw Error(
        "Telegram — сумма ширины и высоты фото не должна превышать 10 000 пикселей, а соотношение сторон — 20:1.",
      );
  }
  if (!render(doc, "vk").plain.trim()) throw Error("Добавьте текст");
  const now = Date.now(),
    times = {};
  for (let j of jobs) {
    const at =
      action === "now"
        ? now
        : input.times === undefined
          ? input.at
          : input.times?.[j.net];
    if (
      action === "schedule" &&
      (!Number.isSafeInteger(at) || at <= now || at > 253402289999999)
    )
      throw Error(j.net.toUpperCase() + " — выберите дату и время в будущем");
    times[j.net] =
      Number.isSafeInteger(at) && at > 0 && at <= 253402289999999 ? at : null;
    let { size, limit } = render(doc, j.net, photo);
    if (action !== "draft") {
      if (size > limit)
        throw Error(j.net.toUpperCase() + " — превышен лимит " + limit);
      if (!config[j.net].ready[j.to])
        throw Error(
          "Настройте " +
            j.net.toUpperCase() +
            " · " +
            j.to.toUpperCase() +
            " в настройках каналов",
        );
    }
    j.target = config[j.net].ids[j.to];
    j.state = "wait";
  }
  const validTimes = Object.values(times).filter(Boolean);
  return {
    doc,
    modes,
    photo,
    times,
    at: validTimes.length ? Math.min(...validTimes) : null,
    jobs,
    status: action === "draft" ? "draft" : "scheduled",
  };
}
// Old records have only the shared timestamp.
const timeOf = (p, j) => p.times?.[j.net] ?? p.at;
export function nextDue(p) {
  const waiting = p.jobs.filter((j) => j.state === "wait");
  return waiting.length ? Math.min(...waiting.map((j) => timeOf(p, j))) : null;
}
export function settle(p) {
  p.status =
    nextDue(p) !== null
      ? "scheduled"
      : p.jobs.every((j) => j.state === "done")
        ? "done"
        : "error";
}
export function retry(p) {
  for (const j of p.jobs)
    if (["error", "blocked"].includes(j.state)) {
      j.state = "wait";
      delete j.error;
    }
  settle(p);
}
export function slots(p) {
  const groups = new Map();
  for (const j of p.jobs) {
    const at = timeOf(p, j);
    const list = groups.get(at) ?? [];
    list.push(j);
    groups.set(at, list);
  }
  return Array.from(groups, ([at, jobs]) => ({
    at,
    nets: [...new Set(jobs.map((j) => j.net))],
    status: jobs.some((j) => j.state === "error" || j.state === "blocked")
      ? "error"
      : jobs.every((j) => j.state === "done")
        ? "done"
        : jobs.some((j) => j.state === "sending")
          ? "sending"
          : "scheduled",
  }));
}
export async function dispatch(p, config, save, send, now = Date.now()) {
  if (p.status !== "scheduled" || nextDue(p) === null || nextDue(p) > now)
    return;

  p.status = "sending";
  save(p);
  await Promise.all(
    [...new Set(p.jobs.map((j) => j.net))].map(async (net) => {
      for (const j of p.jobs.filter((j) => j.net === net)) {
        if (j.state !== "wait" || timeOf(p, j) > now) continue;
        let parent =
          j.from && p.jobs.find((k) => k.net === net && k.to === j.from);
        if (j.from && (!parent || parent.state !== "done" || !parent.remote)) {
          j.state = "blocked";
          continue;
        }
        j.state = "sending";
        delete j.error;
        save(p);
        try {
          let c = config[net];
          if (
            !c?.ready[j.to] ||
            c.ids[j.to] !== j.target ||
            (parent && parent.target !== c.ids[j.from])
          )
            throw Error("Адресат изменён");
          let id = await send(p, j, c, parent?.remote);
          if (!id) throw Error("Нет подтверждения");
          j.remote = id;
          j.state = "done";
        } catch (e) {
          j.state = "error";
          j.error = /^(API |Адресат )/.test(e.message)
            ? e.message
            : "Проверьте, опубликована ли запись";
        }
        save(p);
      }
    }),
  );
  settle(p);
  save(p);
}
