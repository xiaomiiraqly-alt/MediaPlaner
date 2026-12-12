import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {
  createIcons,
  Layers,
  Settings,
  Plus,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ImagePlus,
  ArrowLeftRight,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  List,
  ListOrdered,
  Link,
  Quote,
  Code,
  Undo,
  Redo,
  RemoveFormatting,
  CalendarDays,
  Heading2,
} from "lucide";
import { esc, nets, render } from "./format.js";
const icons = () =>
  createIcons({
    icons: {
      Layers,
      Settings,
      Plus,
      ChevronLeft,
      ChevronRight,
      ArrowLeft,
      ImagePlus,
      ArrowLeftRight,
      Bold,
      Italic,
      Underline,
      Strikethrough,
      List,
      ListOrdered,
      Link,
      Quote,
      Code,
      Undo,
      Redo,
      RemoveFormatting,
      CalendarDays,
      Heading2,
    },
  });
const $ = (s) => document.getElementById(s),
  click = (id, fn) => ($(id).onclick = fn);
const names = { vk: "VK", tg: "Telegram", max: "MAX" },
  badge = (n) => '<span class="badge ' + n + '">' + names[n] + "</span>";
const stamp = (t) => new Date(t + 10800000).toISOString().slice(0, 16);
const day = (t) => stamp(t).slice(0, 10),
  parse = (s) => Date.parse(s + ":00+03:00");
const fmt = (t, opts) =>
  new Date(t).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", ...opts });
let data,
  filter = "scheduled",
  selected = day(Date.now()),
  current = {},
  photo = null,
  network = "vk",
  dirty = false,
  locked = false,
  busy = false,
  timer;
function toast(s) {
  $("toast").textContent = s;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 4800);
}
async function api(path = "", payload) {
  let res = await fetch(
    "/api" + path,
    payload
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Planner": "1" },
          body: JSON.stringify(payload),
        }
      : {},
  );
  let r = await res
    .json()
    .catch(() => ({ error: "Проверьте подключение и вход" }));
  if (!res.ok || r.error || !r) throw Error(r?.error || "Обновите страницу");
  return r;
}
const filters = {
  scheduled: "План",
  draft: "Черновики",
  done: "Опубликовано",
  error: "Ошибки",
};
async function refresh() {
  try {
    data = await api();
    draw();
  } catch (e) {
    toast(e.message);
  }
}
function draw() {
  const posts = data.posts;
  $("tabs").innerHTML = Object.entries(filters)
    .map(([k, label]) => {
      let total = posts.filter((p) => p.status === k).length;
      return (
        '<button data-filter="' +
        k +
        '" class="' +
        (filter === k ? "active" : "") +
        '">' +
        label +
        (total ? " · " + total : "") +
        "</button>"
      );
    })
    .join("");
  $("week").hidden = filter !== "scheduled";
  let t = parse(selected + "T12:00"),
    first = t - ((new Date(t).getUTCDay() + 6) % 7) * 86400000;
  $("month").textContent = fmt(t, { month: "long", year: "numeric" });
  $("days").innerHTML = Array.from({ length: 7 }, (_, i) => {
    let time = first + i * 86400000,
      date = day(time),
      count = posts.filter(
        (p) => p.status !== "draft" && day(p.at) === date,
      ).length;
    return (
      '<button class="' +
      (selected === date ? "chosen" : date === day(Date.now()) ? "today" : "") +
      '" data-day="' +
      date +
      '">' +
      fmt(time, { weekday: "short" }) +
      "<b>" +
      Number(date.slice(-2)) +
      "</b><span>" +
      (count || "") +
      "</span></button>"
    );
  }).join("");
  let rows = posts.filter((p) =>
    filter === "scheduled"
      ? p.status !== "draft" && day(p.at) === selected
      : p.status === filter,
  );
  if (filter === "scheduled") rows.sort((a, b) => a.at - b.at);
  $("list").innerHTML =
    rows
      .map(
        (p) =>
          '<button class="row" data-id="' +
          p.id +
          '"><time>' +
          (p.at
            ? (filter === "scheduled"
                ? ""
                : fmt(p.at, { day: "numeric", month: "short" }) + " ") +
              stamp(p.at).slice(-5)
            : "—") +
          "</time><b>" +
          esc(p.title) +
          "</b><span>" +
          nets
            .filter((n) => p.modes[n])
            .map(badge)
            .join(" ") +
          '</span><small class="' +
          p.status +
          '">' +
          {
            scheduled: "В плане",
            sending: "Отправка",
            ...Object.fromEntries(Object.entries(filters).slice(1)),
          }[p.status] +
          "</small></button>",
      )
      .join("") ||
    '<div class="empty"><i data-lucide="calendar-days"></i><h2>' +
      {
        scheduled: "На этот день публикаций нет",
        draft: "Нет черновиков",
        error: "Нет ошибок",
        done: "Пока нет публикаций",
      }[filter] +
      "</h2>" +
      (filter === "scheduled"
        ? '<button id="emptyNew">Добавить пост</button>'
        : "") +
      "</div>";
  if ($("emptyNew")) click("emptyNew", () => openPost());
  icons();
}
click("tabs", (e) => {
  let f = e.target.closest("button")?.dataset.filter;
  if (f) {
    filter = f;
    draw();
  }
});
click("days", (e) => {
  let d = e.target.closest("button")?.dataset.day;
  if (d) {
    selected = d;
    draw();
  }
});
for (let [id, x] of [
  ["prev", -7],
  ["next", 7],
  ["today", 0],
])
  click(id, () => {
    selected = x
      ? day(parse(selected + "T12:00") + x * 86400000)
      : day(Date.now());
    draw();
  });
click("settings", () => {
  if (!data) return;
  $("connections").innerHTML = nets
    .map(
      (n) =>
        "<p>" +
        badge(n) +
        " " +
        ["a", "b"]
          .map(
            (k) =>
              esc(data.labels[k]) +
              " — " +
              (data.ready[n][k] ? "настроен" : "нет настроек"),
          )
          .join("<br>") +
        "</p>",
    )
    .join("");
  $("info").showModal();
});
click("new", () => openPost());
click("list", async (e) => {
  let id = e.target.closest("[data-id]")?.dataset.id;
  if (id)
    try {
      openPost(await api("/" + id));
    } catch (e) {
      toast(e.message);
    }
});
const editor = new Editor({
  element: $("editor"),
  extensions: [
    StarterKit.configure({
      horizontalRule: false,
      codeBlock: false,
      heading: { levels: [2] },
      link: { openOnClick: false, autolink: false, linkOnPaste: false },
    }),
  ],
  editorProps: { attributes: { "aria-label": "Текст поста", role: "textbox" } },
  onUpdate: () => {
    dirty = true;
    preview();
  },
  onTransaction: ({ editor }) => {
    for (let el of $("tools").children)
      el.classList.toggle("pressed", editor.isActive(el.dataset.mark));
  },
});
for (let [icon, title, mark, cmd] of [
  ["heading-2", "Заголовок", "heading", (c) => c.toggleHeading({ level: 2 })],
  ["bold", "Жирный", "bold"],
  ["italic", "Курсив", "italic"],
  ["underline", "Подчёркнутый", "underline"],
  ["strikethrough", "Зачёркнутый", "strike"],
  ["code", "Код", "code"],
  [
    "link",
    "Ссылка",
    "link",
    (c) => {
      let url = prompt(
        "Адрес ссылки. Чтобы убрать ссылку, очистите поле.",
        editor.getAttributes("link").href || "https://",
      );
      if (url === null) return c;
      if (!url) return c.extendMarkRange("link").unsetLink();
      if (!URL.canParse(url) || !/^https?:\/\//i.test(url)) {
        toast("Укажите полный адрес ссылки");
        return c;
      }
      if (editor.state.selection.empty && !editor.isActive("link"))
        return c.insertContent({
          type: "text",
          text: url,
          marks: [{ type: "link", attrs: { href: url } }],
        });
      return c.extendMarkRange("link").setLink({ href: url });
    },
  ],
  ["list", "Список", "bulletList"],
  ["list-ordered", "Нумерация", "orderedList"],
  ["quote", "Цитата", "blockquote"],
  [
    "remove-formatting",
    "Снять оформление",
    "clear",
    (c) => c.unsetAllMarks().clearNodes(),
  ],
  ["undo", "Отменить", "undo", (c) => c.undo()],
  ["redo", "Вернуть", "redo", (c) => c.redo()],
]) {
  let b = document.createElement("button");
  b.title = title;
  b.dataset.mark = mark;
  b.innerHTML = '<i data-lucide="' + icon + '"></i>';
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = () => {
    editor.view.focus();
    let c = editor.chain();
    (cmd
      ? cmd(c)
      : c["toggle" + mark[0].toUpperCase() + mark.slice(1)]()
    ).run();
  };
  $("tools").append(b);
}
function modes() {
  return Object.fromEntries(nets.map((n) => [n, $(n).value]));
}
function openPost(p = {}) {
  if (!data) return;
  $("toast").hidden = true;
  current = p;
  photo = p.photo || null;
  locked = !!p.id && !["draft", "scheduled"].includes(p.status);
  $("home").hidden = true;
  $("compose").hidden = false;
  $("title").textContent = locked
    ? "Отчёт о публикации"
    : p.id
      ? "Редактирование"
      : "Новый пост";
  for (let id of ["bulk", "swap", "timing", "tools", "attach"])
    $(id).hidden = locked;
  $("delete").hidden = locked || !p.id;
  $("date").value = p.at
    ? stamp(p.at)
    : stamp(Math.max(Date.now() + 3600000, parse(selected + "T10:00")));
  let { a, b } = data.labels;
  $("targets").innerHTML = nets
    .map(
      (n) =>
        "<label>" +
        badge(n) +
        '<select id="' +
        n +
        '" ' +
        (locked ? "disabled" : "") +
        ">" +
        Object.entries({
          "": "Не публиковать",
          a,
          b,
          "a>b": a + " → репост в " + b,
          "b>a": b + " → репост в " + a,
          ab: "Оба · два оригинала",
        })
          .map(([k, v]) => '<option value="' + k + '">' + esc(v) + "</option>")
          .join("") +
        "</select></label>",
    )
    .join("");
  for (let n of nets) {
    $(n).value = p.modes?.[n] ?? "a";
    $(n).onchange = () => {
      network = n;
      dirty = true;
      preview();
    };
  }
  network = nets.find((n) => $(n).value) || "vk";
  editor.setEditable(!locked, false);
  editor.commands.setContent(p.doc || "", { emitUpdate: false });
  $("report").innerHTML = locked
    ? "<h2>" +
      fmt(p.at, { dateStyle: "medium", timeStyle: "short" }) +
      " МСК</h2>" +
      p.jobs
        .map(
          (j) =>
            "<p>" +
            badge(j.net) +
            " " +
            esc(data.labels[j.to]) +
            (j.from ? " · репост" : "") +
            " — " +
            {
              done: "Готово",
              blocked: "Нет оригинала",
              wait: "Ожидает",
              sending: "Отправка",
              error: esc(j.error || "Ошибка"),
            }[j.state] +
            "</p>",
        )
        .join("") +
      (p.status === "error"
        ? '<button id="retry">Повторить неотправленные</button>'
        : "")
    : "";
  if ($("retry")) click("retry", () => submit("retry"));
  dirty = false;
  preview();
  window.scrollTo(0, 0);
  icons();
}
function preview() {
  if (!data || $("compose").hidden || !$("vk")) return;
  const n = network,
    m = $(n).value,
    label = data.labels[m[0]] || "Канал";
  $("networks").innerHTML = nets
    .map(
      (k) =>
        '<button data-net="' +
        k +
        '" class="' +
        (k === n ? "active" : "") +
        '">' +
        names[k] +
        "</button>",
    )
    .join("");
  $("attach").textContent = photo ? "Убрать фото" : "+ Фото";
  let r;
  try {
    r = render(editor.getJSON(), n, photo);
  } catch (e) {
    $("preview").textContent = e.message;
    return;
  }
  $("count").textContent = names[n] + " · " + r.size + " / " + r.limit;
  $("count").className = r.size > r.limit ? "error" : "";
  const pic = photo ? '<img src="' + photo + '" alt="Вложение">' : "";
  $("preview").className = n;
  $("preview").innerHTML =
    '<article><div class="bar"><strong>' +
    esc(label) +
    "</strong><small>" +
    ($("date").value.slice(-5) || "") +
    "</small></div>" +
    (n === "vk" ? "" : pic) +
    '<div class="message">' +
    (r.html || "Текст публикации") +
    "</div>" +
    (n === "vk" ? pic : "") +
    "</article>";
  $("hint").textContent =
    (!m
      ? "Сеть отключена. "
      : m.includes(">")
        ? "Репост в " + data.labels[m[2]] + ". "
        : m === "ab"
          ? "Два отдельных оригинала. "
          : "") +
    (n === "vk"
      ? "VK получит обычный текст. Ссылки раскроются рядом с подписью."
      : "");
}
click("networks", (e) => {
  if (e.target.dataset.net) {
    network = e.target.dataset.net;
    preview();
  }
});
for (let action of ["both", "single"])
  click(action, () => {
    for (let n of nets) {
      let k = $(n).value[0];
      if (k) $(n).value = action === "single" ? k : k === "a" ? "a>b" : "b>a";
    }
    dirty = true;
    preview();
  });
click("swap", () => {
  for (let n of nets)
    $(n).value =
      { a: "b", b: "a", "a>b": "b>a", "b>a": "a>b" }[$(n).value] ?? $(n).value;
  dirty = true;
  preview();
});
$("date").oninput = () => {
  dirty = true;
  preview();
};
click("attach", () => {
  if (photo) {
    photo = null;
    dirty = true;
    preview();
  } else $("file").click();
});
$("file").onchange = async (e) => {
  let file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  let owner = current;
  busy = true;
  try {
    let img = await createImageBitmap(file),
      canvas = document.createElement("canvas"),
      ratio = Math.min(1, 2400 / Math.max(img.width, img.height));
    canvas.width = img.width * ratio;
    canvas.height = img.height * ratio;
    let ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.close();
    if (owner !== current) return;
    photo = canvas.toDataURL("image/jpeg", 0.88);
    dirty = true;
    preview();
  } catch {
    toast("Не удалось прочитать фото");
  } finally {
    busy = false;
  }
};
function close() {
  dirty = false;
  $("home").hidden = false;
  $("compose").hidden = true;
  refresh();
}
click("back", () => {
  if (!busy && (!dirty || confirm("Отменить несохранённые изменения?")))
    close();
});
window.onbeforeunload = (e) => {
  if (dirty) e.preventDefault();
};
async function submit(action) {
  if (busy) {
    toast("Дождитесь выполнения операции");
    return;
  }
  const questions = {
    now: "Отправить сейчас во все выбранные каналы?",
    delete: "Удалить пост из планировщика?",
    retry:
      "Сначала проверьте каналы. Если API не подтвердил отправку, возможен дубль. Повторить?",
  };
  if (questions[action] && !confirm(questions[action])) return;
  busy = true;
  try {
    let at = parse($("date").value);
    await api("", {
      id: current.id,
      rev: current.rev,
      action,
      doc: editor.getJSON(),
      modes: modes(),
      photo,
      at,
    });
    filter = action === "draft" ? "draft" : "scheduled";
    selected = day(
      action === "schedule" ? at : action === "retry" ? current.at : Date.now(),
    );
    close();
    toast(
      {
        delete: "Пост удалён",
        draft: "Черновик сохранён",
        schedule: "Публикация запланирована",
      }[action] || "Пост в очереди",
    );
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
  }
}
for (let a of ["draft", "schedule", "now", "delete"]) click(a, () => submit(a));
icons();
refresh();
setInterval(() => {
  if ($("compose").hidden && !document.hidden) refresh();
}, 6000);
