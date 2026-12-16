export const nets = ["vk", "max", "tg"];
export const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const tags = {
  bold: "b",
  italic: "i",
  underline: "u",
  strike: "s",
  code: "code",
};
export function render(doc, net, photo) {
  let plain = "";
  function visit(n, depth = 0, quoted = false) {
    if (depth > 20) throw Error("Слишком много вложенных блоков");
    const add = (t) => {
      plain += t;
      return esc(t);
    };
    let inner = (sep = "") =>
      (n.content || [])
        .map((v, i) => (i ? add(sep) : "") + visit(v, depth + 1, quoted))
        .join("");
    switch (n.type) {
      case "doc":
        return inner("\n\n");
      case "paragraph":
        return inner();
      case "hardBreak":
        return add("\n");
      case "heading":
        // Telegram forbids nesting code inside a bold entity.
        if (
          net === "tg" &&
          n.content?.some((v) => v.marks?.some((mark) => mark.type === "code"))
        )
          return n.content
            .map((v) => {
              const t = visit(v, depth + 1, quoted);
              return v.marks?.some((m) => ["code", "bold"].includes(m.type))
                ? t
                : "<b>" + t + "</b>";
            })
            .join("");
        return net === "vk" ? inner() : "<b>" + inner() + "</b>";
      case "blockquote":
        if (net === "tg" && quoted) return inner("\n");
        quoted = true;
        return net === "vk"
          ? add("❝ ") + inner("\n")
          : "<blockquote>" + inner("\n") + "</blockquote>";
      case "bulletList":
      case "orderedList":
        return n.content
          .map(
            (v, i) =>
              add(
                (i ? "\n" : "") +
                  (n.type === "bulletList"
                    ? "• "
                    : (Number(n.attrs?.start) || 1) + i + ". "),
              ) + visit(v, depth + 1, quoted),
          )
          .join("");
      case "listItem":
        return inner("\n");
      case "text": {
        if (typeof n.text !== "string") throw Error("Ошибка текста");
        let html = add(n.text);
        for (const m of n.marks || []) {
          if (m.type === "link") {
            let url = new URL(m.attrs.href);
            if (!["http:", "https:"].includes(url.protocol))
              throw Error("Укажите ссылку http или https");
            html =
              net === "vk"
                ? html +
                  (n.text === m.attrs.href ? "" : add(" (" + url.href + ")"))
                : '<a href="' + esc(url.href) + '">' + html + "</a>";
          } else if (net !== "vk" && Object.hasOwn(tags, m.type))
            html = "<" + tags[m.type] + ">" + html + "</" + tags[m.type] + ">";
        }
        return html;
      }
      default:
        throw Error("Неизвестный формат");
    }
  }
  let html = visit(doc);
  return {
    html,
    plain,
    text: net === "vk" ? plain : html,
    limit:
      net === "vk"
        ? 15000
        : net === "tg" && photo
          ? 1024
          : net === "max"
            ? 4000
            : 4096,
    size: net === "max" ? html.length : plain.length,
  };
}
export function routes(modes) {
  let result = [];
  for (let net of nets) {
    let mode = modes[net];
    if (!["", "a", "b", "ab", "a>b", "b>a"].includes(mode))
      throw Error("Выберите адресатов");
    if (!mode) continue;
    result.push({ net, to: mode[0] });
    if (mode.length > 1)
      result.push({
        net,
        to: mode.at(-1),
        from: mode.includes(">") ? mode[0] : undefined,
      });
  }
  if (!result.length) throw Error("Выберите хотя бы одну сеть");
  return result;
}
