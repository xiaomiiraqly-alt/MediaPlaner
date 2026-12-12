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
