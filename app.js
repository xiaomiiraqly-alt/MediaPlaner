import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {
  createIcons,
  Layers,
  Eye,
  EyeOff,
  LogOut,
  ChevronDown,
  Trash2,
  ArrowRight,
  Settings,
  Plus,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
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
      Eye,
      EyeOff,
      LogOut,
      ChevronDown,
      Trash2,
      ArrowRight,
      Settings,
      Plus,
      ChevronLeft,
      ChevronRight,
      ArrowLeft,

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
  if (!$("signin").hidden) return;
  $("toast").textContent = s;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($("toast").hidden = true), 4800);
}
let userId,
  userLabel,
  policy = "closed",
  registering = false;
async function api(path = "", payload) {
  let res = await fetch(
    "/api" + path,
    payload
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Planner": "1",
            "X-Account": userId || "",
          },
          body: JSON.stringify(payload),
        }
      : { headers: { "X-Account": userId } },
  );
  if (res.status === 401)
    showLogin("Сеанс завершён. Войдите снова, чтобы продолжить.");
  let r = await res
    .json()
    .catch(() => ({ error: "Проверьте подключение и вход" }));
  if (!res.ok || r.error || !r) throw Error(r?.error || "Обновите страницу");
  return r;
}
const filters = {
  scheduled: "Календарь",
  draft: "Черновики",
  done: "Опубликовано",
  error: "Ошибки",
};
let refreshId = 0,
  opening = 0;
async function refresh(force = false) {
  const id = ++refreshId;
  try {
    const next = await api();
    if (id !== refreshId) return;
    if (data && JSON.stringify(data) === JSON.stringify(next) && !force) return;
    data = next;
    draw();
  } catch (e) {
    toast(e.message);
  }
}
function updateClock() {
  if ($("workspace").hidden || $("home").hidden) return;
  const now = Date.now();
  const time = stamp(now).slice(-5);
  const [h, m] = time.split(":").map(Number);
  $("localTime").textContent = time;
  $("localDate").textContent = fmt(now, { day: "numeric", month: "long" });
  $("hourHand").setAttribute(
    "transform",
    "rotate(" + (30 * h + m / 2) + " 60 60)",
  );
  $("minuteHand").setAttribute("transform", "rotate(" + 6 * m + " 60 60)");
  $("elapsed").setAttribute("stroke-dasharray", m + " 60");
}
setInterval(updateClock, 10000);
function draw() {
  updateClock();
  const focused = document.activeElement;
  const posts = data.posts.flatMap((p) =>
    p.slots?.length ? p.slots.map((slot) => ({ ...p, ...slot })) : [p],
  );
  const next = posts
    .filter((p) => p.status === "scheduled")
    .sort((a, b) => a.at - b.at)[0];
  $("upNext").textContent = next
    ? fmt(next.at, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Нет в плане";
  $("tabs").innerHTML = Object.entries(filters)
    .map(([k, label]) => {
      let total =
        k === "scheduled" ? 0 : posts.filter((p) => p.status === k).length;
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
  $("daylabel").textContent =
    filter === "scheduled"
      ? fmt(parse(selected + "T12:00"), {
          weekday: "long",
          day: "numeric",
          month: "long",
        })
      : filters[filter];
  for (const button of $("tabs").children)
    button.setAttribute("aria-pressed", button.dataset.filter === filter);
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
  for (const b of $("days").children) {
    b.setAttribute("aria-pressed", b.dataset.day === selected);
    b.setAttribute(
      "aria-description",
      fmt(parse(b.dataset.day + "T12:00"), { dateStyle: "full" }) +
        ", публикаций " +
        (b.querySelector("span").textContent || 0),
    );
  }
  let rows = posts.filter((p) =>
    filter === "scheduled"
      ? p.status !== "draft" && day(p.at) === selected
      : p.status === filter,
  );
  if (filter === "scheduled") rows.sort((a, b) => a.at - b.at);
  $("list").innerHTML =
    rows
      .map((p) => {
        const group = new Map();
        for (const n of nets) {
          const m = p.modes[n];
          if (!m || (p.nets && !p.nets.includes(n))) continue;
          if (!group.has(m)) group.set(m, []);
          group.get(m).push(n);
        }
        const routes = [...group]
          .map(([m, ns]) => {
            const names =
              m === "ab"
                ? esc(data.labels.a) + " и " + esc(data.labels.b)
                : esc(data.labels[m[0]]) +
                  (m.includes(">")
                    ? '<i data-lucide="arrow-right" aria-label="репост в"></i>' +
                      esc(data.labels[m[2]])
                    : "");
            return (
              '<span class="route"><span class="badges">' +
              ns.map(badge).join("") +
              '</span><span class="path">' +
              names +
              "</span></span>"
            );
          })
          .join("");
        const [title, ...rest] = p.title.split(/\n+/);
        const time = p.at ? stamp(p.at).slice(-5) : "—";
        return `<button class="row" data-id="${p.id}" data-first="${p.nets?.[0] || ""}"><time>${time}${filter !== "scheduled" && p.at ? "<small>" + fmt(p.at, { day: "numeric", month: "short" }) + "</small>" : ""}</time><span class="excerpt"><b>${esc(title)}</b><small>${esc(rest.join(" "))}</small></span><span class="destinations">${routes}</span><small class="status ${p.status}">${{ scheduled: "В плане", sending: "Отправка", draft: "Черновик", done: "Опубликовано", error: "Ошибка" }[p.status]}</small><i data-lucide="chevron-right"></i></button>`;
      })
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
  for (const key of ["day", "filter", "id"])
    if (focused?.dataset[key])
      document
        .querySelector("[data-" + key + '="' + focused.dataset[key] + '"]')
        ?.focus({ preventScroll: true });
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
function channelError(e) {
  $("configError").hidden = false;
  $("configError").textContent = e.message;
}
click("makeInvite", async () => {
  try {
    const response = await authPost("invite");
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    $("newCode").value = result.code;
    $("generated").hidden = false;
    $("newCode").select();
  } catch (e) {
    channelError(e);
  }
});
click("copyInvite", async () => {
  $("newCode").select();
  try {
    await navigator.clipboard.writeText($("newCode").value);
    $("copyInvite").textContent = "Код скопирован";
  } catch {
    channelError(Error("Скопируйте выделенный код вручную."));
  }
});
function personalFields() {
  const field = (key, label, value = "", type = "text", placeholder = "") =>
    `<label>${esc(label)}<input type="${type}" autocomplete="off" spellcheck="false" id="ch-${key}" value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`;
  return (
    "<p>Подключите свои каналы. Используйте только те токены, которые разрешено передавать этому серверу. Права проверяются при отправке.</p>" +
    field("NAME_A", "Первый аккаунт", data.labels.a) +
    field("NAME_B", "Второй аккаунт", data.labels.b) +
    nets
      .map((n) => {
        const k = n.toUpperCase(),
          ids = data.ids[n];
        return (
          "<section>" +
          badge(n) +
          field(
            k + "_TOKEN",
            "Токен",
            "",
            "password",
            data.connected[n]
              ? "Сохранён. Оставьте пустым для сохранения"
              : "Введите токен",
          ) +
          field(k + "_A", "ID первого аккаунта", ids.a || "") +
          field(k + "_B", "ID второго аккаунта", ids.b || "") +
          "<small>" +
          {
            vk: "Числовой ID сообщества без минуса. Нужен токен пользователя.",
            tg: "ID канала вида −100… или @username. Боту нужны права публикации.",
            max: "Отрицательный ID канала. Боту нужны права публикации.",
          }[n] +
          "</small>" +
          (data.connected[n]
            ? '<label><input type="checkbox" id="ch-' +
              k +
              '_CLEAR"> Отключить сеть и удалить токен</label>'
            : "") +
          "</section>"
        );
      })
      .join("")
  );
}
$("info").addEventListener("close", () => {
  $("accountFields").replaceChildren();
  $("newCode").value = "";
});
click("saveChannels", async () => {
  const fields = Object.fromEntries(
    [...$("accountFields").querySelectorAll("input")].map((el) => [
      el.id.slice(3),
      el.type === "checkbox" ? el.checked : el.value,
    ]),
  );
  $("saveChannels").disabled = true;
  try {
    await api("/channels", fields);
    await refresh(true);
    if (!$("compose").hidden) {
      for (const n of nets) {
        for (const k of ["a", "b"])
          $(n).querySelector('option[value="' + k + '"]').textContent =
            data.labels[k];
        syncRow(n);
      }
      preview();
    }
    $("info").close();
    toast("Настройки сохранены. Для проверки прав используйте тестовый канал.");
  } catch (e) {
    channelError(e);
  } finally {
    $("saveChannels").disabled = false;
  }
});
click("settings", () => {
  if (!data)
    return toast(
      "Данные ещё не загружены. Проверьте соединение и обновите страницу.",
    );
  $("connections").innerHTML = nets
    .map(
      (n) =>
        "<section>" +
        badge(n) +
        ["a", "b"]
          .map(
            (k) =>
              '<div class="bar">' +
              esc(data.labels[k]) +
              '<span class="grow"></span><small>' +
              (data.ready[n][k] ? "Настроено" : "Нет настроек") +
              "</small></div>",
          )
          .join("") +
        "</section>",
    )
    .join("");
  const owner = userId === "owner";
  $("identity").textContent = "Вы вошли как " + userLabel;
  $("invitePanel").hidden = !owner || policy !== "invite";
  $("generated").hidden = true;
  $("configError").hidden = true;
  $("copyInvite").textContent = "Скопировать код";
  $("connections").hidden = !owner;
  $("ownerNote").hidden = !owner;
  $("personal").hidden = owner;
  if (!owner) $("accountFields").innerHTML = personalFields();
  $("info").showModal();
});
click("new", () => openPost());
click("list", async (e) => {
  const row = e.target.closest("[data-id]");
  if (!row) return;
  const request = ++opening;
  try {
    const post = await api("/" + row.dataset.id);
    if (request === opening) openPost(post, row.dataset.first);
  } catch (e) {
    if (request === opening) toast(e.message);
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
    $("problem").hidden = true;
    preview();
  },
  onTransaction: ({ editor }) => {
    for (let el of $("tools").children) {
      el.classList.toggle("pressed", editor.isActive(el.dataset.mark));
      if (!["undo", "redo", "clear"].includes(el.dataset.mark))
        el.setAttribute("aria-pressed", editor.isActive(el.dataset.mark));
    }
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
  b.setAttribute("aria-label", title);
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
function mode(n) {
  let k = $(n).value;
  return (k === "a" || k === "b") && $("re-" + n).checked
    ? k + ">" + (k === "a" ? "b" : "a")
    : k;
}
function modes() {
  return Object.fromEntries(nets.map((n) => [n, mode(n)]));
}
function view(read) {
  $("compose").classList.toggle("reading", read);
  $("write").setAttribute("aria-pressed", !read);
  $("read").setAttribute("aria-pressed", read);
}
click("write", () => view(false));
click("read", () => view(true));
document.addEventListener("click", (e) => {
  if (!e.target.closest("summary")) $("bulk").open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("bulk").open) {
    $("bulk").open = false;
    $("bulk").querySelector("summary").focus();
  }
});
const when = (n) => $("date-" + n).value + "T" + $("time-" + n).value;
function syncRow(n) {
  const k = $(n).value,
    possible = k === "a" || k === "b";
  for (const key of ["date-", "time-"]) $(key + n).disabled = locked || !k;
  const value = $("date-" + n).value;
  $("display-" + n).textContent = value
    ? value.split("-").reverse().join(".")
    : "Дата";
  $("problem").hidden = true;
  $("re-" + n).disabled = locked || !possible;
  $("relabel-" + n).hidden = !possible;
  $("recipient-" + n).textContent =
    "Репост в " + data.labels[k === "a" ? "b" : "a"];
  $("row-" + n).classList.toggle("off", !k);
}
function openPost(p = {}, firstNet) {
  ++opening;
  if (!data)
    return toast(
      "Данные ещё не загружены. Проверьте соединение и обновите страницу.",
    );
  $("toast").hidden = true;
  current = p;
  view(false);
  $("bulk").open = false;
  photo = p.photo || null;
  locked =
    !!p.id &&
    (!["draft", "scheduled"].includes(p.status) ||
      p.jobs.some((j) => j.state !== "wait"));
  $("home").hidden = true;
  $("compose").hidden = false;
  $("title").textContent = locked
    ? "Отчёт о публикации"
    : p.id
      ? "Изменить пост"
      : "Новый пост";
  for (let id of ["bulk", "draft", "timing", "tools", "attach"])
    $(id).hidden = locked;
  $("schedule").textContent =
    p.status === "scheduled" ? "Сохранить изменения" : "Запланировать";
  $("draft").textContent =
    p.status === "scheduled" ? "В черновики" : "Сохранить черновик";
  $("delete").hidden = locked || !p.id;
  const base =
    p.at || Math.max(Date.now() + 3600000, parse(selected + "T10:00"));
  const { a, b } = data.labels;
  $("targets").innerHTML = nets
    .map(
      (n) => `
   <div class="destination" id="row-${n}">
   <div class="netname">${badge(n)}</div>
   <div class="account">
    <select aria-label="Аккаунт для публикации в ${names[n]}" id="${n}">
     <option value="a">${esc(a)}</option>
     <option value="b">${esc(b)}</option>
     <option value="ab">Два оригинала</option>
     <option value="">Не публиковать</option>
    </select>
   </div>
   <label class="date"><span id="display-${n}"></span><i data-lucide="calendar-days"></i><input type="date" id="date-${n}" aria-label="Дата публикации в ${names[n]}"></label>
   <input type="text" inputmode="numeric" placeholder="ЧЧ:ММ" maxlength="5" class="clock" id="time-${n}" aria-label="Время публикации в ${names[n]} по Москве">
   <label class="repeat" id="relabel-${n}"><input type="checkbox" id="re-${n}"><span id="recipient-${n}"></span></label>
   </div>`,
    )
    .join("");
  for (let n of nets) {
    const m = p.modes?.[n] ?? "a";
    $(n).value = m.includes(">") ? m[0] : m;
    $(n).disabled = locked;
    $("re-" + n).checked = m.includes(">");
    const [date, time] = stamp(p.times?.[n] || base).split("T");
    $("date-" + n).value = date;
    $("time-" + n).value = time;
    syncRow(n);
    const change = () => {
      syncRow(n);
      network = n;
      dirty = true;
      preview();
    };
    $(n).onchange = () => {
      if (!["a", "b"].includes($(n).value)) $("re-" + n).checked = false;
      change();
    };
    $("re-" + n).onchange = change;
    $("date-" + n).oninput = change;
    const clock = $("time-" + n);
    clock.onfocus = () => clock.select();
    clock.oninput = (e) => {
      if (
        /^\d{4}$/.test(clock.value) &&
        e.inputType !== "deleteContentBackward"
      )
        clock.value = clock.value.slice(0, 2) + ":" + clock.value.slice(2);
      change();
    };
    clock.onblur = () => {
      clock.value = clock.value.replace(/^(\d)(\d{2})$/, "0$1:$2");
      if (/^\d{1,2}$/.test(clock.value))
        clock.value = clock.value.padStart(2, "0") + ":00";
      if (/^\d:\d{2}$/.test(clock.value)) clock.value = "0" + clock.value;
      preview();
    };
  }
  network = firstNet || nets.find((n) => $(n).value) || "vk";
  editor.setEditable(!locked, false);
  editor.commands.setContent(p.doc || "", { emitUpdate: false });
  // A new document must not inherit the previous post's undo stack.
  const { doc, plugins } = editor.state;
  editor.view.updateState(editor.state.constructor.create({ doc, plugins }));
  $("report").innerHTML = locked
    ? "<h2>Статус отправки · МСК</h2>" +
      p.jobs
        .map(
          (j) =>
            "<p>" +
            badge(j.net) +
            " " +
            fmt(p.times?.[j.net] ?? p.at, {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            }) +
            " " +
            esc(data.labels[j.to]) +
            (j.from ? " · репост" : "") +
            " — " +
            {
              done: "Опубликовано",
              blocked: "Нет оригинала",
              wait: "Ожидает",
              sending: "Отправка",
              error: esc(j.error || "Ошибка"),
            }[j.state] +
            "</p>",
        )
        .join("") +
      (p.status !== "sending" && p.jobs.some((j) => j.state === "error")
        ? '<button id="retry">Повторить неотправленные</button>'
        : "")
    : "";
  if ($("retry")) click("retry", () => submit("retry"));
  dirty = false;
  preview();
  $("title").focus();
  window.scrollTo(0, 0);
  icons();
}
function preview() {
  if (!data || $("compose").hidden || !$("vk")) return;
  const n = network,
    m = mode(n),
    label =
      m === "ab"
        ? data.labels.a + " и " + data.labels.b
        : data.labels[m[0]] || "Канал";
  if (!$("networks").children.length)
    $("networks").innerHTML = nets
      .map((k) => '<button data-net="' + k + '">' + names[k] + "</button>")
      .join("");
  for (const tab of $("networks").children) {
    const active = tab.dataset.net === n;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-pressed", active);
  }
  $("attach").textContent = photo ? "Убрать фото" : "Добавить фото";
  let r;
  try {
    r = render(editor.getJSON(), n, photo);
  } catch (e) {
    $("count").textContent = $("hint").textContent = "";
    $("preview").textContent = e.message;
    return;
  }
  $("count").textContent = names[n] + " · " + r.size + " / " + r.limit;
  $("count").className = r.size > r.limit ? "error" : "";
  const pic = photo ? '<img src="' + photo + '" alt="Вложение">' : "";
  $("preview").className = n;
  const at = when(n),
    valid = Number.isFinite(parse(at));
  const date = valid
    ? fmt(parse(at), { day: "numeric", month: "short" }) + " в " + at.slice(-5)
    : "Выберите время";
  const avatar = esc(Array.from(label)[0]?.toUpperCase() || "");
  $("preview").innerHTML =
    `<article><div class="author"><span aria-hidden="true">${avatar}</span><div><strong>${esc(label)}</strong><small>${m ? date : "Публикация отключена"}</small></div></div>${n === "vk" ? "" : pic}<div class="message">${r.html || "<small>Здесь появится текст поста</small>"}</div>${n === "vk" ? pic : ""}</article>`;
  $("hint").textContent =
    (!m
      ? "В этой сети пост не выйдет. "
      : m.includes(">")
        ? "Репост в аккаунт «" + data.labels[m[2]] + "». "
        : m === "ab"
          ? "В каждом аккаунте выйдет отдельный пост. "
          : "") +
    (n === "vk" && m
      ? "VK покажет текст без выделений и раскроет ссылки."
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
    for (let n of nets)
      if (!$("re-" + n).disabled) $("re-" + n).checked = action === "both";
    dirty = true;
    preview();
  });
click("swap", () => {
  for (let n of nets) {
    $(n).value = { a: "b", b: "a" }[$(n).value] ?? $(n).value;
    syncRow(n);
  }
  dirty = true;
  preview();
});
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
  if (!file || busy) return;
  $("attach").disabled = true;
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
    $("attach").disabled = false;
    busy = false;
  }
};
function close() {
  dirty = false;
  $("home").hidden = false;
  $("compose").hidden = true;
  refresh(true);
  $("new").focus();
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
    toast("Дождитесь завершения загрузки");
    return;
  }
  const questions = {
    draft:
      current.status === "scheduled"
        ? "Снять пост с расписания и сохранить в черновиках?"
        : null,
    now: "Отправить во все выбранные каналы сейчас, без учёта расписания?",
    delete: "Удалить пост из планировщика?",
    retry:
      "Проверьте каналы. Если пост уже вышел, повторная отправка создаст дубликат. Отправить ещё раз?",
  };
  if (questions[action] && !confirm(questions[action])) return;
  busy = true;
  try {
    const times = Object.fromEntries(
      nets.filter((n) => mode(n)).map((n) => [n, parse(when(n))]),
    );
    if (!["delete", "retry"].includes(action)) {
      if (!editor.getText().trim()) {
        throw Error("Напишите текст поста.");
      }
      if (!Object.keys(times).length)
        throw Error("Выберите аккаунт хотя бы в одной сети.");
      if (action !== "draft")
        for (const n of Object.keys(times)) {
          const name = names[n],
            m = mode(n);
          if (
            action === "schedule" &&
            (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(when(n)) ||
              !(times[n] > Date.now()))
          )
            throw Error(
              name +
                " — укажите будущую дату и время по Москве в формате ЧЧ:ММ.",
            );
          const r = render(editor.getJSON(), n, photo);
          if (r.size > r.limit)
            throw Error(
              name +
                " — сократите текст. Превышение лимита на " +
                (r.size - r.limit) +
                ".",
            );
          for (const k of ["a", "b"])
            if (m.includes(k) && !data.ready[n][k])
              throw Error(
                name +
                  " — для «" +
                  data.labels[k] +
                  "» нет настроек. Проверьте раздел «Каналы» или выберите другой аккаунт.",
              );
        }
    }
    const at = Math.min(...Object.values(times));
    $("compose").inert = true;
    await api("", {
      id: current.id,
      rev: current.rev,
      action,
      doc: editor.getJSON(),
      modes: modes(),
      photo,
      times,
    });
    filter = action === "draft" ? "draft" : "scheduled";
    selected = day(
      action === "schedule"
        ? at
        : action === "retry"
          ? (current.times?.[
              current.jobs.find((j) => j.state === "error")?.net
            ] ?? current.at)
          : Date.now(),
    );
    close();
    toast(
      {
        delete: "Пост удалён",
        draft: "Черновик сохранён",
        schedule: "Публикация запланирована",
      }[action] || "Пост добавлен в очередь",
    );
  } catch (e) {
    $("toast").hidden = true;
    view(false);
    $("problem").textContent =
      e instanceof TypeError
        ? "Связь с сервером прервалась. Проверьте календарь перед повторной отправкой."
        : e.message;
    $("problem").hidden = false;
    $("compose").inert = false;
    $("problem").focus();
  } finally {
    $("compose").inert = false;
    busy = false;
  }
}
for (let a of ["draft", "schedule", "now", "delete"]) click(a, () => submit(a));
icons();
const accounts =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("mp-session")
    : null;
function message(text) {
  $("loginError").textContent = text;
  $("loginError").hidden = !text;
}
function authView(signup) {
  registering = signup;
  $("authTitle").textContent = signup ? "Регистрация" : "Вход в планировщик";
  $("switchAuth").textContent = signup
    ? "Войти в свой аккаунт"
    : "Создать аккаунт";
  $("switchAuth").hidden = policy === "closed";
  $("inviteBox").hidden = !signup || policy !== "invite";
  $("invite").required = !$("inviteBox").hidden;
  $("password").autocomplete = signup ? "new-password" : "current-password";
  $("rules").hidden = !signup;
  $("enter").textContent = signup ? "Создать аккаунт" : "Войти";
  $("password").value = "";
  message("");
}
click("switchAuth", () => {
  authView(!registering);
  reveal(false);
});
function showLogin(note = "") {
  authView(false);
  fetch("/auth/policy")
    .then((r) => r.json())
    .then((x) => {
      policy = x.mode;
      $("switchAuth").hidden = policy === "closed";
    })
    .catch(() => {});

  if ($("info").open) $("info").close();
  $("workspace").hidden = true;
  $("signin").hidden = false;
  $("toast").hidden = true;
  message(note);
  $("password").value = "";
  reveal(false);
  $($("username").value ? "password" : "username").focus();
}
function reveal(visible) {
  $("password").type = visible ? "text" : "password";
  $("reveal").setAttribute(
    "aria-label",
    visible ? "Скрыть пароль" : "Показать пароль",
  );
  $("reveal").innerHTML =
    '<i data-lucide="' + (visible ? "eye-off" : "eye") + '"></i>';
  icons();
}
click("reveal", () => reveal($("password").type === "password"));
async function session(initial = false) {
  try {
    const response = await fetch("/auth/session", { cache: "no-store" });
    if (response.status === 401) {
      if (initial || $("signin").hidden)
        showLogin(initial ? "" : "Сеанс завершён. Войдите снова.");
      return false;
    }
    if (!response.ok) throw Error();
    const { username, owner, mode } = await response.json();
    if (userId && owner !== userId) {
      clearScreen();
      return true;
    }
    userId = owner;
    userLabel = username;
    policy = mode;
    $("username").value = username;
    $("logout").title = "Выйти из аккаунта " + username;
    if ($("workspace").hidden) {
      $("signin").hidden = true;
      $("workspace").hidden = false;
      await refresh(true);
      if (!$("compose").hidden) {
        $("problem").hidden = true;
        toast("Вход выполнен. Проверьте изменения перед сохранением.");
      }
    }
    return true;
  } catch {
    if (initial) showLogin("Нет связи с сервером. Попробуйте войти ещё раз.");
    return false;
  }
}
const authPost = (method, body = {}) =>
  fetch("/auth/" + method, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Planner": "1",
      "X-Account": userId || "",
    },
    body: JSON.stringify(body),
  });
$("login").onsubmit = async (e) => {
  e.preventDefault();
  if ($("enter").disabled) return;
  if (!window.isSecureContext) {
    message("Откройте планировщик через HTTPS.");
    return;
  }
  $("enter").disabled = true;
  $("switchAuth").disabled = true;
  $("enter").textContent = registering ? "Регистрация…" : "Вход…";
  message("");
  try {
    const result = await authPost(registering ? "register" : "login", {
      invite: $("invite").value,
      username: $("username").value,
      password: $("password").value,
      remember: $("remember").checked,
    });
    if (!result.ok) {
      message((await result.json()).error || "Не удалось войти.");
      $("password").select();
      return;
    }
    $("password").value = "";
    reveal(false);
    $("invite").value = "";
    accounts?.postMessage("login");
    if (!(await session()))
      message(
        "Не удалось сохранить сеанс. Проверьте подключение и разрешите cookie для этого сайта.",
      );
  } catch {
    message("Нет связи с сервером. Повторите попытку.");
  } finally {
    $("enter").disabled = false;
    $("switchAuth").disabled = false;
    $("enter").textContent = registering ? "Создать аккаунт" : "Войти";
  }
};
function clearScreen() {
  dirty = false;
  $("workspace").hidden = true;
  location.replace("/");
}
if (accounts)
  accounts.onmessage = () => {
    if ($("signin").hidden) clearScreen();
  };
click("logout", async () => {
  if (busy || (dirty && !confirm("Выйти без сохранения изменений?"))) return;
  $("logout").disabled = true;
  try {
    const r = await authPost("logout");
    if (r.status === 409) {
      await session();
      $("logout").disabled = false;
      return;
    }
    if (!r.ok) throw Error();
    accounts?.postMessage("logout");
    clearScreen();
  } catch {
    toast("Не удалось завершить сеанс. Повторите выход.");
    $("logout").disabled = false;
  }
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) session();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && $("signin").hidden) session();
});
session(true);
async function updateReport() {
  const post = current;
  try {
    const updated = await api("/" + post.id);
    if (
      updated.rev === post.rev ||
      post !== current ||
      $("compose").hidden ||
      busy
    )
      return;
    const y = window.scrollY,
      reading = $("compose").classList.contains("reading");
    openPost(updated, network);
    view(reading);
    window.scrollTo(0, y);
  } catch {
    toast("Не удалось обновить отчёт. Проверьте соединение.");
  }
}
setInterval(() => {
  if (document.hidden || busy || $("workspace").hidden) return;
  if ($("compose").hidden) refresh();
  else if (locked && ["scheduled", "sending"].includes(current.status))
    updateReport();
  else session();
}, 6000);
