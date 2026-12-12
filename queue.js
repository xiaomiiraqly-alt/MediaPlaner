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
  const at = action === "now" ? Date.now() : Number(input.at) || null;
  if (action === "schedule" && (!Number.isSafeInteger(at) || at <= Date.now()))
    throw Error("Выберите время в будущем");
  for (let j of jobs) {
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
  return {
    doc,
    modes,
    photo,
    at,
    jobs,
    status: action === "draft" ? "draft" : "scheduled",
  };
}
export async function dispatch(p, config, save, send) {
  p.status = "sending";
  save(p);
  await Promise.all(
    [...new Set(p.jobs.map((j) => j.net))].map(async (net) => {
      for (const j of p.jobs.filter((j) => j.net === net)) {
        if (j.state === "done") continue;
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
            !c.ready[j.to] ||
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
  p.status = p.jobs.every((j) => j.state === "done") ? "done" : "error";
  save(p);
}
