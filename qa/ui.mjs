import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import axe from "axe-core";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "media-ui-")),
  password = randomUUID();
const proc = fork("server.js", [], {
  execArgv: ["--import", "./qa/mock.mjs"],
  env: {
    PORT: "0",
    DATA_DIR: dir,
    ADMIN_PASSWORD: password,
    NAME_A: "Редакция",
    NAME_B: "Парк",
    TG_TOKEN: "test",
    VK_TOKEN: "test",
    MAX_TOKEN: "test",
    TG_A: "-100111",
    TG_B: "-100222",
    MAX_A: "-11",
    MAX_B: "-22",
    VK_A: "11",
    VK_B: "22",
  },
});
let browser;
try {
  const [{ port }] = await Promise.race([
    once(proc, "message"),
    once(proc, "exit").then(() => {
      throw Error("server stopped");
    }),
  ]);
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
  });
  const p = await browser.newPage({
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
  });
  const failures = [];
  p.on("pageerror", (err) => failures.push(err.message));
  p.setDefaultTimeout(4500);
  await p.goto("http://127.0.0.1:" + port);
  await p.waitForSelector("#login");
  await p.evaluate(axe.source + ";void 0");
  const check = async (name) => {
    await p.evaluate(() => {
      for (const a of document.getAnimations())
        if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish();
    });
    const result = await p.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: {
          type: "tag",
          values: [
            "wcag2a",
            "wcag2aa",
            "wcag21a",
            "wcag21aa",
            "wcag22aa",
            "best-practice",
          ],
        },
      });
      return r.violations.map((v) => [
        v.id,
        v.nodes.slice(0, 3).map((n) => n.target),
      ]);
    });
    console.log(name, JSON.stringify(result));
    if (result.length) failures.push([name, result]);
  };
  const widths = async (name) => {
    for (const width of [320, 360, 412, 540, 768, 901, 1024, 1280, 1536]) {
      await p.setViewportSize({ width, height: 820 });
      await p.evaluate(() => document.fonts.ready);
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth),
        width,
        name + " " + width,
      );
    }
  };
  await widths("login");
  await check("login");
  await p.fill("#username", "admin");
  await p.fill("#password", "wrong");
  await p.click("#enter");
  await p.waitForSelector("#loginError");
  assert.match(await p.innerText("#loginError"), /Неверный/);
  await p.fill("#password", password);
  await p.check("#remember");
  await p.press("#password", "Enter");
  await p.waitForSelector("#days button");
  await p.reload();
  await p.waitForSelector("#days button");
  await p.evaluate(axe.source + ";void 0");
  await check("empty");
  await p.click("#settings");
  await check("channels");
  await p.keyboard.press("Escape");
  await p.click("#new");
  await p.fill("#time-tg", "930");
  await p.locator("#time-tg").blur();
  assert.equal(await p.inputValue("#time-tg"), "09:30");
  await p.click("#schedule");
  await p.waitForSelector("#problem");
  await p.locator(".tiptap").fill("Контрольный пост");
  await p.context().clearCookies();
  await p.click("#draft");
  await p.waitForSelector("#signin");
  await p.fill("#password", password);
  await p.click("#enter");
  await p.waitForSelector(".tiptap");
  assert.equal(await p.innerText(".tiptap"), "Контрольный пост");
  await p.locator(".tiptap").focus();
  await p.keyboard.press("Control+a");
  await p.click('[title="Жирный"]');
  await p.click("[data-net=tg]");
  assert.equal(await p.innerText(".message b"), "Контрольный пост");
  await p.click("[data-net=vk]");
  assert.equal(await p.locator(".message b").count(), 0);
  await p.click("summary");
  await p.click("#both");
  await p.selectOption("#tg", "b");
  await p.uncheck("#re-max");
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  for (const n of ["vk", "max", "tg"]) {
    await p.fill("#date-" + n, day);
    await p.fill("#time-" + n, n === "max" ? "1200" : "1300");
  }
  await widths("editor");
  await check("editor");
  await p.setViewportSize({ width: 360, height: 800 });
  await check("phone editor");
  await p.click("#read");
  await p.click("[data-net=max]");
  assert.match(await p.innerText(".author"), /12:00/);
  await check("phone preview");
  await p.click("#write");
  await p.click("#draft");
  await p.waitForSelector(".row");
  await p.click(".row");
  assert.equal(await p.inputValue("#time-max"), "12:00");
  assert.equal(await p.inputValue("#tg"), "b");
  assert.equal(await p.isChecked("#re-tg"), true);
  await p.fill("#time-max", "28:00");
  await p.click("#schedule");
  await p.waitForSelector("#problem");
  assert.match(await p.innerText("#problem"), /MAX/);
  await p.fill("#time-max", "12:00");
  await p.click("#schedule");
  await p.waitForSelector(".row:nth-child(2)");
  assert.deepEqual(await p.locator(".row time").allInnerTexts(), [
    "12:00",
    "13:00",
  ]);
  await check("phone calendar");
  await widths("calendar");
  await check("calendar");
  await p.locator(".row").first().click();
  assert.match(await p.innerText(".author"), /12:00/);
  await p.selectOption("#vk", "");
  assert.ok(await p.isDisabled("#time-vk"));
  p.on("dialog", (d) => d.accept());
  await p.click("#delete");
  await p.waitForSelector(".empty");
  await p.click("#new");
  await p.locator(".tiptap").press("Control+z");
  assert.equal((await p.innerText(".tiptap")).trim(), "");
  await p.locator(".tiptap").fill("Публикация сейчас");
  await p.click("#now");
  await p.waitForSelector(".row");
  await p.locator(".row .done").waitFor({ timeout: 11000 });
  await p.click(".row");
  await p.waitForSelector("#report p");
  await check("report");
  assert.equal(await p.locator("#report p").count(), 3);
  await p.click("#settings");
  await p.click("#makeInvite");
  await p.waitForSelector("#newCode");
  const code = await p.inputValue("#newCode");
  assert.ok(code.length >= 32);
  await p.keyboard.press("Escape");
  await p.click("#logout");
  await p.waitForSelector("#signin");
  assert.equal(
    (await p.request.get("http://127.0.0.1:" + port + "/api")).status(),
    401,
  );
  await p.reload();
  await p.waitForSelector("#signin");
  await p.evaluate(axe.source + ";void 0");
  await p.click("#switchAuth");
  await check("registration");
  await p.fill("#username", "writer");
  await p.fill("#password", randomUUID());
  await p.fill("#invite", code);
  await p.click("#enter");
  await p.waitForSelector(".empty", { timeout: 12000 });
  await p.click("#settings");
  await p.waitForSelector("#personal");
  assert.equal(await p.isVisible("#makeInvite"), false);
  await p.setViewportSize({ width: 360, height: 800 });
  await check("personal channels");
  await p.fill("#ch-NAME_A", "Город");
  await p.fill("#ch-VK_A", "12345");
  await p.fill("#ch-VK_TOKEN", "dummy_test_token_123");
  await p.click("#saveChannels");
  await p.waitForSelector("#info", { state: "hidden" });
  await p.click("#settings");
  assert.equal(await p.inputValue("#ch-VK_TOKEN"), "");
  assert.equal(await p.inputValue("#ch-VK_A"), "12345");
  await p.keyboard.press("Escape");
  await p.click("#new");
  await p.locator(".tiptap").fill("Пост второго пользователя");
  await p.selectOption("#max", "");
  await p.selectOption("#tg", "");
  await p.click("#now");
  await p.locator(".row .done").waitFor({ timeout: 12000 });
  assert.equal(await p.locator(".row").count(), 1);
  assert.deepEqual(failures, []);
  console.log("UI OK");
} finally {
  await browser?.close();
  proc.kill();
  await once(proc, "exit");
  rmSync(dir, { recursive: true, force: true });
}
