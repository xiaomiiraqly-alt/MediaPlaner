import test from "node:test";
import assert from "node:assert/strict";
import { prepare, dispatch } from "./queue.js";
import { settings, publish } from "./publish.js";
import { render, routes, nets } from "./format.js";
const cfg = settings({
  VK_TOKEN: "dummy",
  VK_A: "11",
  VK_B: "12",
  MAX_TOKEN: "dummy",
  MAX_A: "-21",
  MAX_B: "-22",
  TG_TOKEN: "dummy",
  TG_A: "-10031",
  TG_B: "-10032",
});
let doc = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "<A&B>", marks: [{ type: "bold" }] }],
    },
  ],
};
let input = { doc, action: "now", modes: { vk: "a>b", tg: "b>a", max: "a>b" } };
test("format and limits", () => {
  assert.equal(render(doc, "tg").html, "<b>&lt;A&amp;B&gt;</b>");
  assert.equal(render(doc, "vk").text, "<A&B>");
  assert.equal(render(doc, "tg", true).limit, 1024);
  assert.equal(render(doc, "max").limit, 4000);
  assert.throws(() => routes({ vk: "", tg: "", max: "" }));
  assert.throws(() =>
    prepare({ ...input, action: "schedule", at: Date.now() - 1 }, cfg),
  );
  assert.throws(() => prepare(input, settings({})));
  assert.equal(
    prepare({ ...input, action: "draft" }, settings({})).status,
    "draft",
  );
});
test("selective retry and dependencies", async () => {
  let p = prepare(input, cfg),
    calls = [];
  let send = async (p, j, c, source) => {
    calls.push(j.net + j.to);
    if (
      j.net === "tg" &&
      calls.length < 7 &&
      !j.from &&
      calls.filter((x) => x === "tgb").length === 1
    )
      throw Error("offline");
    if (j.from) assert.equal(source, 9);
    return 9;
  };
  await dispatch(p, cfg, () => {}, send);
  assert.equal(p.status, "error");
  assert.equal(p.jobs.at(-1).state, "blocked");
  assert.equal(calls.length, 5);
  retry(p);
  await dispatch(p, cfg, () => {}, send);
  assert.equal(p.status, "done");
  assert.deepEqual(calls.slice(5), ["tgb", "tga"]);
});
test("never redirect a scheduled message after configuration change", async () => {
  let p = prepare(input, cfg);
  await dispatch(
    p,
    { ...cfg, vk: { ...cfg.vk, ids: { a: "999", b: "12" } } },
    () => {},
    async () => 7,
  );
  assert.equal(p.jobs[0].state, "error");
  assert.equal(p.jobs[1].state, "blocked");
});
for (const mode of ["a>b", "b>a", "ab"])
  test("three networks " + mode, async () => {
    let p = prepare(
      { ...input, modes: Object.fromEntries(nets.map((n) => [n, mode])) },
      cfg,
    );
    let calls = [];
    let send = (p, j, c, id) =>
      publish(p, j, c, id, async (url, { body }) => {
        calls.push([
          url,
          body instanceof URLSearchParams
            ? Object.fromEntries(body)
            : JSON.parse(body),
        ]);
        return Response.json({
          response: { post_id: 7 },
          message: { body: { mid: "mid.123" } },
          result: { message_id: 9 },
        });
      });
    await dispatch(p, cfg, () => {}, send);
    assert.equal(p.status, "done");
    assert.equal(calls.length, 6);
    if (mode === "ab") {
      assert.ok(
        !calls.some(
          ([u, b]) => u.includes("repost") || u.includes("forward") || b.link,
        ),
      );
      return;
    }
    let a = mode[0],
      b = mode[2];
    assert.equal(
      calls.find(([u]) => u.includes("wall.repost"))[1].object,
      "wall-" + cfg.vk.ids[a] + "_7",
    );
    assert.deepEqual(calls.find(([u]) => u.includes("forwardMessage"))[1], {
      from_chat_id: cfg.tg.ids[a],
      chat_id: cfg.tg.ids[b],
      message_id: 9,
    });
    assert.deepEqual(calls.find(([, x]) => x.link)[1].link, {
      type: "forward",
      mid: "mid.123",
    });
  });
import { nextDue, slots, retry, settle } from "./queue.js";
test("MAX at noon, VK and TG later with native forwards only", async () => {
  const noon = Date.now() + 3600000,
    later = noon + 3600000;
  const p = prepare(
    {
      ...input,
      action: "schedule",
      times: { max: noon, vk: later, tg: later },
      modes: { max: "a", vk: "a>b", tg: "b>a" },
    },
    cfg,
  );
  assert.equal(nextDue(p), noon);
  assert.equal(slots(p).length, 2);
  let calls = [];
  const send = async (p, j, c, id) => {
    calls.push([j.net, j.to, id]);
    return j.net + "-" + j.to;
  };
  await dispatch(p, cfg, () => {}, send, noon - 1);
  assert.equal(calls.length, 0);
  await dispatch(p, cfg, () => {}, send, noon);
  assert.deepEqual(calls, [["max", "a", undefined]]);
  assert.equal(nextDue(p), later);
  let restored = JSON.parse(JSON.stringify(p));
  await dispatch(restored, cfg, () => {}, send, later);
  assert.equal(restored.status, "done");
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.slice(-2), [
    ["vk", "b", "vk-a"],
    ["tg", "a", "tg-b"],
  ]);
});
test("failure is not retried at the next time slot", async () => {
  const a = Date.now() + 60000,
    b = a + 60000;
  const p = prepare(
    {
      ...input,
      action: "schedule",
      times: { max: a, vk: b },
      modes: { max: "b>a", vk: "a", tg: "" },
    },
    cfg,
  );
  let calls = [];
  const send = async (p, j) => {
    calls.push(j.net);
    if (calls.length === 1) throw Error();
    return 5;
  };
  await dispatch(p, cfg, () => {}, send, a);
  assert.equal(nextDue(p), b);
  await dispatch(p, cfg, () => {}, send, b);
  assert.deepEqual(calls, ["max", "vk"]);
  assert.equal(p.status, "error");
  retry(p);
  await dispatch(p, cfg, () => {}, send, b);
  assert.deepEqual(calls, ["max", "vk", "max", "max"]);
});
test("invalid time, disabled networks, legacy posts, interrupted send", () => {
  let at = Date.now() + 60000;
  assert.throws(() =>
    prepare(
      { ...input, action: "schedule", times: { vk: at, tg: at, max: 0 } },
      cfg,
    ),
  );
  let p = prepare({ ...input, action: "schedule", at }, cfg);
  delete p.times;
  assert.equal(nextDue(p), at);
  assert.equal(slots(p).length, 1);
  p.jobs[0].state = "error";
  settle(p);
  assert.equal(nextDue(p), at);
  assert.equal(p.status, "scheduled");
});

test("Photo delivery uses each network's upload and attachment format", async () => {
  const p = { doc, photo: "data:image/jpeg;base64,/9j/2Q==" };
  const sent = [];
  async function request(url, { body, headers }) {
    sent.push(url);
    if (url.endsWith("sendPhoto")) {
      assert.equal(body.get("chat_id"), cfg.tg.ids.a);
      assert.equal(body.get("photo").type, "image/jpeg");
      assert.equal(body.get("parse_mode"), "HTML");
      return Response.json({ result: { message_id: 111 } });
    }
    if (url.includes("uploads?type=image")) {
      assert.equal(headers.Authorization, cfg.max.token);
      return Response.json({ url: "https://upload.test/max" });
    }
    if (url === "https://upload.test/max") {
      assert.ok(body.get("data"));
      return Response.json({ photos: { one: { token: "photo" } } });
    }
    if (url.includes("/messages?")) {
      const m = JSON.parse(body);
      assert.equal(m.attachments[0].payload.photos.one.token, "photo");
      return Response.json({ message: { body: { mid: "mid.1" } } });
    }
    if (url.endsWith("photos.getWallUploadServer"))
      return Response.json({
        response: { upload_url: "https://upload.test/vk" },
      });
    if (url === "https://upload.test/vk") {
      assert.ok(body.get("photo"));
      return Response.json({ photo: "[{photo}]", server: 3, hash: "hash" });
    }
    if (url.endsWith("photos.saveWallPhoto"))
      return Response.json({ response: [{ owner_id: -11, id: 1 }] });
    assert.ok(url.endsWith("wall.post"));
    assert.equal(body.get("attachments"), "photo-11_1");
    return Response.json({ response: { post_id: 9 } });
  }
  for (const net of nets)
    assert.ok(await publish(p, { net, to: "a" }, cfg[net], null, request));
  assert.equal(sent.length, 8);
});

test("VK keeps one guid per original across retries and restarts", async () => {
  const p = { ...prepare(input, cfg), id: "record-1" };
  const keys = [];
  for (const to of ["a", "b", "a"])
    await publish(
      structuredClone(p),
      { net: "vk", to },
      cfg.vk,
      null,
      async (url, { body }) => {
        keys.push(body.get("guid"));
        return Response.json({ response: { post_id: 8 } });
      },
    );
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[2]);
  assert.notEqual(keys[0], keys[1]);
});

test("invalid confirmation blocks the repost in each network", async () => {
  const p = prepare(input, cfg);
  let calls = 0;
  const send = (p, j, c, id) =>
    publish(p, j, c, id, async () => {
      calls++;
      return Response.json({
        response: { post_id: -1 },
        result: { message_id: {} },
        message: { body: { mid: " " } },
      });
    });
  await dispatch(p, cfg, () => {}, send);
  assert.equal(calls, 3);
  assert.equal(p.status, "error");
  for (const j of p.jobs) assert.equal(j.state, j.from ? "blocked" : "error");
});

test("a missing original never turns into a direct post or cross-network repost", async () => {
  const p = prepare(input, cfg);
  p.jobs.shift();
  const sent = [];
  await dispatch(
    p,
    cfg,
    () => {},
    async (_, j) => {
      sent.push(j.net);
      return 1;
    },
  );
  assert.equal(p.jobs[0].state, "blocked");
  assert.ok(!sent.includes("vk"));
});

test("an empty upload response stops before publication", async () => {
  for (const net of ["vk", "max"]) {
    let calls = 0;
    const request = async () => {
      calls++;
      const url = "https://upload.test/photo";
      return Response.json(
        calls === 1 ? { url, response: { upload_url: url } } : {},
      );
    };
    await assert.rejects(
      publish(
        { doc, photo: "data:image/jpeg;base64,/9j/2Q==" },
        { net, to: "a" },
        cfg[net],
        null,
        request,
      ),
      /фото не загружено/,
    );
    assert.equal(calls, 2);
  }
});

test("Telegram flattens nested quotes and separates code in headings", () => {
  const heading = {
    type: "heading",
    content: [
      { type: "text", text: "Версия " },
      { type: "text", text: "1", marks: [{ type: "code" }] },
    ],
  };
  assert.equal(render(heading, "tg").html, "<b>Версия </b><code>1</code>");
  const quote = (child) => ({ type: "blockquote", content: [child] });
  assert.equal(
    render(quote(quote(doc)), "tg").html,
    "<blockquote><b>&lt;A&amp;B&gt;</b></blockquote>",
  );
});

test("channel settings reject equivalent Telegram handles and invalid MAX IDs", () => {
  const c = settings({
    TG_TOKEN: "test",
    TG_A: "@News",
    TG_B: "@news",
    MAX_TOKEN: "test",
    MAX_A: "-01",
    MAX_B: "-1",
  });
  assert.deepEqual(c.tg.ready, { a: false, b: false });
  assert.deepEqual(c.max.ready, { a: false, b: true });
});

test("JPEG metadata and Telegram dimensions checked before scheduling", () => {
  const jpeg = (width) => {
    const bytes = Buffer.from(
      "ffd8ffe000040000ffc0000b080001000101011100ffda0008010100003f0034ffd9",
      "hex",
    );
    bytes.writeUInt16BE(width, 15);
    return "data:image/jpeg;base64," + bytes.toString("base64");
  };
  assert.throws(
    () => prepare({ ...input, photo: "data:image/jpeg;base64,/9j/2Q==" }, cfg),
    /JPEG/,
  );
  assert.throws(() => prepare({ ...input, photo: jpeg(21) }, cfg), /Telegram/);
  assert.ok(prepare({ ...input, photo: jpeg(20) }, cfg));
  assert.ok(
    prepare(
      { ...input, modes: { vk: "a", max: "", tg: "" }, photo: jpeg(21) },
      cfg,
    ),
  );
});
