// Usage: serve the built SPA on loopback, then run this file with Playwright available.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const base = "http://127.0.0.1:" + (process.env.PANELINE_TEST_PORT || "4187");
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1200, height: 820 },
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === base
      ? route.continue()
      : route.abort(),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  const visit = async (name) => {
    await page.locator(".friend").filter({ hasText: name }).first().click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await page.locator(".online").waitFor();
  };
  const forward = () =>
    page
      .locator(".composer button")
      .filter({ hasText: "转发文稿" })
      .first()
      .click();
  const input = label("消息草稿");
  const dialog = page.locator("dialog.sheet");
  const batch = page.getByRole("button", { name: /确认发送全部就绪文稿/ });
  const shot = async (name) => {
    if (process.env.PL_SHOTS)
      await page.screenshot({
        path: process.env.PL_SHOTS + "/" + name + ".png",
      });
  };
  try {
    await page.goto(base);
    await page.locator(".online").waitFor();
    await page.waitForTimeout(280);
    await shot("home");
    const textRow = page
      .locator(".xterm-rows > div")
      .filter({ hasText: "请对照昨天" })
      .first();
    const rect = await textRow.boundingBox();
    assert(rect);
    await page.mouse.move(rect.x + 1, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + 420, rect.y + rect.height / 2, { steps: 8 });
    await page.mouse.up();
    await forward();
    assert.match(await label("文稿 1").inputValue(), /对照昨天/);
    await button("移除").click();
    await button("返回对话").click();
    await input.fill("输入法正在选词");
    await input.dispatchEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
    });
    assert.equal(await input.inputValue(), "输入法正在选词");
    await input.fill("写给 studio-lead 的草稿");
    await visit("UX");
    assert.equal(await input.inputValue(), "");
    await button("模拟听写").click();
    await button("停止听写").click();
    await page.waitForFunction(() =>
      document.querySelector(".composer textarea").value.includes("摘要"),
    );
    await input.fill("UX 稿件");
    await visit("studio-lead");
    assert.equal(await input.inputValue(), "写给 studio-lead 的草稿");
    await input.fill("");
    await forward();
    await dialog.locator("input[type=file]").setInputFiles([
      {
        name: "web.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("请对照昨天的页面截图，整理差异和时间点。"),
      },
      {
        name: "notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("核对版本记录。"),
      },
    ]);
    await label("文稿 2").fill("请检查发布说明的版本号和下载链接。只读检查。");
    await label("收件好友 1").selectOption({ label: "web-tests" });
    await label("收件好友 2").selectOption({ label: "release-notes" });
    await dialog.getByText("已拦截", { exact: true }).waitFor();
    await dialog.getByText("可发送", { exact: true }).waitFor();
    assert.match(await batch.innerText(), /1$/);
    await shot("forward");
    await batch.click();
    await dialog.getByText("已写入终端", { exact: true }).waitFor();
    assert.equal(
      await label("文稿 2").inputValue(),
      "请检查发布说明的版本号和下载链接。只读检查。",
    );
    await button("返回对话").click();
    await visit("web-tests");
    await page
      .locator(".xterm-rows")
      .getByText(/整理差异和时间点/)
      .first()
      .waitFor();
    await visit("release-notes");
    assert.doesNotMatch(
      await page.locator(".xterm-rows").innerText(),
      /发布说明的版本号/,
    );
    await button("快捷键").click();
    await button("2").click();
    await visit("studio-lead");
    await forward();
    await dialog.getByText("可发送", { exact: true }).waitFor();
    await button("确认发送").click();
    await dialog.getByText("已写入终端", { exact: true }).nth(1).waitFor();
    await button("返回对话").click();
    await visit("UX");
    assert.equal(await input.inputValue(), "UX 稿件");
    await forward();
    await label("收件好友 1").selectOption({ label: "Vega" });
    await button("从对话机器读取").click();
    await label("文稿路径").fill("~/reports/brief.md");
    await button("读取").click();
    await label("收件好友 2").selectOption({ label: "Pixel" });
    await dialog.getByText("可发送", { exact: true }).nth(1).waitFor();
    assert.match(await batch.innerText(), /2$/);
    await batch.click();
    await dialog.getByText("已写入终端", { exact: true }).nth(1).waitFor();
    await button("返回对话").click();
    await button("发送").click();
    await page.waitForFunction(
      () => document.querySelector(".composer textarea").value === "",
    );
    await label("搜索好友").fill("orion");
    assert.equal(await page.locator(".friend").count(), 3);
    await label("搜索好友").fill("");
    await button("添加好友").click();
    await button("读取会话").click();
    await dialog
      .locator(".option")
      .filter({ hasText: "Nova" })
      .getByRole("checkbox")
      .check();
    await dialog.getByText("lab", { exact: true }).click();
    await button("加入好友").click();
    await page.getByRole("heading", { name: "Nova" }).waitFor();
    await label("筛选好友").selectOption({ label: "lab" });
    assert.equal(await page.locator(".friend").count(), 3);
    await label("筛选好友").selectOption({ label: "全部好友" });
    await button("添加好友").click();
    await button("新建会话").click();
    await dialog.getByPlaceholder("例如 小鹿、UX、设计组").fill("主页");
    await dialog
      .getByPlaceholder("默认与好友名相同")
      .fill("homepage-session-2026");
    await button("书本").click();
    await button("创建并打开").click();
    await page.getByRole("heading", { name: "主页" }).waitFor();
    await button("置顶").click();
    assert.match(await page.locator(".friend").first().innerText(), /主页/);
    await button("管理分组").click();
    await dialog.getByPlaceholder("例如 website").fill("publishing");
    await dialog.getByText("主页", { exact: true }).click();
    await button("保存").click();
    await label("筛选好友").selectOption({ label: "publishing" });
    assert.equal(await page.locator(".friend").count(), 1);
    await button("管理分组").click();
    await button("publishing").click();
    await button("解散分组").click();
    await button("确认解散，保留所有好友").click();
    assert.equal(await page.locator(".friend").count(), 10);
    await button("好友详情").click();
    await button("移出好友").click();
    await button("确认移出好友").click();
    assert.equal(await page.locator(".friend").count(), 9);
    await page.setViewportSize({ width: 760, height: 480 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(base + "/?mockView=empty");
    await page.getByText("点 + 加入已有会话").waitFor();
    await button("添加好友").click();
    await button("读取会话").click();
    await button("全选当前列表").click();
    await button("加入好友").click();
    await page.locator(".online").waitFor();
    assert.equal(await page.locator(".friend").count(), 3);
    await shot("compact");
    assert.deepEqual(errors, []);
    console.log(
      "PASS: drafts, dictation, two files, approvals, per-recipient & batch delivery, search, import, create, pin, groups, remove, compact dark mode",
    );
  } catch (e) {
    console.error(
      e,
      errors,
      (await page.locator("body").innerText()).slice(-600),
    );
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
