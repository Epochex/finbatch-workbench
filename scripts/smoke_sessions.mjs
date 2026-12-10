import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(path.join(root, "frontend/package.json"));
const { chromium } = require("playwright");
const temporary = await mkdtemp(path.join(tmpdir(), "finbatch-sessions-"));
const socket = createServer();
await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const base = `http://127.0.0.1:${port}/`;
const server = spawn(process.env.FINBATCH_TEST_PYTHON || "python", ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)], {
  cwd: path.join(root, "backend"), windowsHide: true,
  env: { ...process.env, DB_PATH: path.join(temporary, "sessions.db"), TIME_SCALE: "0.7" },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (chunk) => { log += chunk; });
server.stderr.on("data", (chunk) => { log += chunk; });
const exited = new Promise((resolve) => { server.once("exit", resolve); server.once("error", (error) => { log += error.message; resolve(); }); });
let browser;
const checks = [], errors = [];
const ready = (page) => page.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 30000 });
const identity = (page) => page.evaluate(() => ({ session_id: sessionStorage.getItem("finbatch-session"), generation: Number(sessionStorage.getItem("finbatch-generation")), workspace: sessionStorage.getItem("finbatch-workspace") }));
try {
  let available = false;
  for (let i = 0; i < 300 && !available; i++) {
    if (server.exitCode !== null || server.pid === undefined) throw new Error(log);
    try { available = (await fetch(base + "api/health")).ok; } catch { /* Wait for startup. */ }
    if (!available) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(available, log);
  browser = await chromium.launch({ headless: true });
  const contexts = await Promise.all([1, 2, 3].map(() => browser.newContext()));
  contexts.forEach((context) => context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message))));
  const pages = await Promise.all(contexts.map((context) => context.newPage()));
  await Promise.all(pages.map((page) => page.goto(base)));
  await Promise.all(pages.map(ready));
  const original = await Promise.all(pages.map(identity));
  assert.equal(new Set(original.map((id) => id.workspace)).size, 3);
  for (const page of pages) {
    assert.equal(page.url(), base);
    assert.equal(await page.locator(".workspace-bar").count(), 0);
  }
  checks.push("three browser clients automatically receive distinct server spaces at one URL");
  const second = pages[1];
  await second.getByRole("button", { name: "1K", exact: true }).click();
  await second.getByRole("button", { name: /^调度评估/ }).click();
  await ready(second);
  for (let i = 0; i < 4; i++) {
    const old = await identity(second);
    await second.reload(); await ready(second);
    const current = await identity(second);
    assert.equal(current.session_id, original[1].session_id);
    assert.equal(current.workspace, original[1].workspace);
    assert.equal(current.generation, old.generation + 1);
    const released = await contexts[1].request.post(base + "api/workspaces/session/release", { data: { session_id: old.session_id, generation: old.generation } });
    assert.equal(released.status(), 409);
    assert.equal(await second.getByRole("spinbutton", { name: "交易数据量（输入）", exact: true }).inputValue(), "1000");
  }
  checks.push("four real navigations retain data and ownership; delayed old releases cannot revoke the new document");
  await Promise.all(pages.map((page) => page.getByRole("button", { name: /^启动执行/ }).click()));
  await Promise.all(pages.map((page) => page.getByRole("button", { name: /^执行中/ }).waitFor()));
  await Promise.all(pages.map((page) => page.getByRole("button", { name: /^再次执行/ }).waitFor({ timeout: 30000 })));
  checks.push("three server batches overlap and all complete");
  const popup = contexts[0].waitForEvent("page");
  await pages[0].evaluate(() => window.open(location.href, "_blank"));
  const copied = await popup;
  await copied.getByRole("alert").filter({ hasText: "三个演示席位正在使用中" }).waitFor();
  const copiedId = await identity(copied);
  assert.notEqual(copiedId.session_id, original[0].session_id);
  assert.equal(copied.url(), base);
  await pages[2].close();
  await copied.reload(); await ready(copied);
  assert.equal((await identity(copied)).workspace, original[2].workspace);
  await second.reload(); await ready(second);
  assert.equal((await identity(second)).workspace, original[1].workspace);
  checks.push("copied tab receives a new identity and can claim a closed client's slot without affecting peers");
  await second.close();
  const reopened = await contexts[1].newPage();
  await reopened.goto(base); await ready(reopened);
  assert.equal((await identity(reopened)).workspace, original[1].workspace);
  assert.equal(await reopened.getByRole("spinbutton", { name: "交易数据量（输入）", exact: true }).inputValue(), "1000");
  checks.push("closing and immediately reopening reuses the free server slot with its archive intact");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ checks, errors, server: log.slice(-3000) }, null, 2));
  throw error;
} finally {
  if (browser) await browser.close();
  // Windows virtualenv launchers can own a separate interpreter child.
  if (process.platform === "win32" && server.pid && server.exitCode === null)
    await promisify(execFile)("taskkill", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true });
  else server.kill();
  await exited;
  assert(temporary.startsWith(path.join(tmpdir(), "finbatch-sessions-")));
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
