import { routes, render } from "./format.js";
export function prepare(input, config) {
  const { doc, modes, photo, action } = input;
  if (!["draft", "now", "schedule"].includes(action))
    throw Error("Неверное действие");
  if (
    photo &&
    (typeof photo !== "string" ||
      !/^data:image\/jpeg;base64,\/9j\/[a-z0-9+/]+=*$/i.test(photo))
  )
    throw Error("Неверное изображение");
  let jobs = routes(modes);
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
            " в .env",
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
        if (parent && parent.state !== "done") {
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
