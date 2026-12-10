import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(path.join(root, "frontend/package.json"));
const { chromium } = require("playwright");
const dist = path.join(root, "frontend/dist-pages");
const output = path.join(root, "output/playwright");
await mkdir(output, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".zip": "application/zip" };
let base = process.env.SMOKE_BASE_URL;
let server;
if (!base) {
  server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      assert(pathname.startsWith("/finbatch-workbench/"));
      const relative = decodeURIComponent(pathname.slice("/finbatch-workbench/".length)) || "index.html";
      const target = path.resolve(dist, relative);
      assert(target.startsWith(dist + path.sep));
      const data = await readFile(target);
      response.writeHead(200, { "Content-Type": types[path.extname(target)] ?? "application/octet-stream" });
      response.end(data);
    } catch {
      response.writeHead(404); response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/finbatch-workbench/`;
}
const profile = await mkdtemp(path.join(tmpdir(), "finbatch-smoke-"));
const options = { headless: true, viewport: { width: 1440, height: 1000 } };
let context = await chromium.launchPersistentContext(profile, options);
let page = await context.newPage();
const errors = [], badResponses = [], externalRequests = [];
function observe(current) {
  current.setDefaultTimeout(20000);
  current.on("pageerror", (error) => errors.push(error.message));
  current.on("response", (response) => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });
  current.on("request", (request) => { if (new URL(request.url()).origin !== new URL(base).origin) externalRequests.push(request.url()); });
}
observe(page);
const result = { url: base, checks: [] };
async function exportedCsv(name) {
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 CSV", exact: true }).click();
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /^finbatch-[\w-]+\.csv$/);
  const destination = path.join(output, `risk-export-${name}.csv`);
  await file.saveAs(destination);
  const text = await readFile(destination, "utf8");
  assert(text.startsWith("\uFEFF"));
  const lines = text.slice(1).trimEnd().split("\r\n");
  assert.equal(lines.shift(), "txn_id,account_id,txn_type,amount_cents,risk_level,trade_time,rules,score,severity");
  // Fixed seed 42 has plain identifiers, so each generated row has nine comma-separated fields.
  const rows = lines.filter(Boolean).map((line) => line.split(","));
  assert(rows.every((row) => row.length === 9));
  return { text, rows };
}
try {
  await page.goto(base);
  await page.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 });
  const originalUrl = page.url();
  await page.getByRole("link", { name: "空间 01（当前）", exact: true }).click();
  assert.equal(page.url(), originalUrl, "clicking the selected space must not reload the current workbench");
  await page.getByText("¥838,831.00", { exact: true }).first().waitFor();
  assert.match(await page.locator("body").innerText(), /¥838,831\.00/);
  result.checks.push("default plan and real 13-hit scan preview");
  await page.getByRole("button", { name: /^启动执行/ }).click();
  await page.getByRole("button", { name: /^再次执行/ }).waitFor({ timeout: 30000 });
  assert.match(await page.getByRole("status").first().innerText(), /批次全部完成/);
  await page.getByText("¥838,831.00", { exact: true }).first().waitFor();
  assert.match(await page.locator("body").innerText(), /¥838,831\.00/);
  result.checks.push("complete execution through shared Python engine");
  const originalExport = await exportedCsv("complete");
  assert.equal(originalExport.rows.length, 13);
  assert.equal(originalExport.rows.reduce((sum, row) => sum + BigInt(row[3]), 0n), 83883100n);
  result.checks.push("CSV download includes all 13 hits across pages and exact integer-cent total");
  const rule = page.getByRole("group", { name: "按规则筛选" }).getByRole("button").filter({ hasText: "R1" });
  await rule.click();
  const filteredExport = await exportedCsv("filtered");
  assert(filteredExport.rows.length > 0 && filteredExport.rows.length < 13);
  assert(filteredExport.rows.every((row) => row[6].split("|").includes("R1")));
  await rule.click();
  result.checks.push("CSV export follows the selected rule filter");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const mobileExport = await exportedCsv("mobile");
  assert.equal(mobileExport.text, originalExport.text);
  await page.getByRole("button", { name: "导出 CSV", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, "pages-export-mobile.png") });
  await page.setViewportSize(options.viewport);
  result.checks.push("CSV download remains usable at 390px without document overflow");
  await context.close();
  context = await chromium.launchPersistentContext(profile, options);
  page = await context.newPage();
  observe(page);
  await page.goto(base);
  await page.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: /运行档案/ }).click();
  await page.getByRole("dialog").getByText("全部完成", { exact: true }).waitFor();
  result.checks.push("SQLite history restored from IndexedDB after browser restart");
  await page.getByRole("dialog").getByRole("button").filter({ hasText: "全部完成" }).click();
  const restoredExport = await exportedCsv("restored");
  assert.equal(restoredExport.text, originalExport.text);
  result.checks.push("historical CSV remains identical after browser restart");
  await page.getByRole("button", { name: "返回当前配置", exact: true }).click();
  await page.getByRole("button", { name: "5K", exact: true }).click();
  await page.getByRole("button", { name: /^调度评估/ }).click();
  await page.getByRole("button", { name: /^启动执行/ }).waitFor();
  assert.match(await page.getByRole("status").first().innerText(), /4,100/);
  result.checks.push("5000-row plan and critical-path switch");
  const other = await context.newPage();
  observe(other);
  await other.goto(base);
  await other.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 });
  assert.equal(await other.getByRole("spinbutton", { name: "交易数据量（输入）", exact: true }).inputValue(), "5000");
  assert.match(await other.getByRole("status").first().innerText(), /4,100/);
  await other.close();
  result.checks.push("multiple tabs share the same dataset and Python runtime");

  const spaceUrl = (id) => { const url = new URL(base); url.searchParams.set("workspace", String(id)); return url.href; };
  const second = await context.newPage(), third = await context.newPage();
  observe(second); observe(third);
  await Promise.all([second.goto(spaceUrl(2)), third.goto(spaceUrl(3))]);
  await Promise.all([second, third].map((p) => p.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 })));
  const spaces = page.getByRole("navigation", { name: "选择演示空间" });
  assert.equal(await spaces.getByRole("link", { name: "空间 02（新标签页打开）", exact: true }).getAttribute("href"), spaceUrl(2));
  await second.getByRole("button", { name: "1K", exact: true }).click();
  await second.getByRole("button", { name: "配置", exact: true }).click();
  const secondFault = second.getByRole("dialog", { name: "故障注入" });
  await secondFault.getByRole("radio", { name: /^T2/ }).click();
  await secondFault.getByRole("button", { name: /确认注入/ }).click();
  await second.getByRole("button", { name: /^调度评估/ }).click();
  await second.getByRole("button", { name: /^启动执行/ }).waitFor();
  const three = [page, second, third];
  assert.deepEqual(await Promise.all(three.map((p) => p.getByRole("spinbutton", { name: "交易数据量（输入）", exact: true }).inputValue())), ["5000", "1000", "3000"]);
  await Promise.all(three.map((p) => p.getByRole("button", { name: /^启动执行/ }).click()));
  await Promise.all(three.map((p) => p.getByRole("button", { name: /^执行中/ }).waitFor()));
  await page.screenshot({ path: path.join(output, "spaces-concurrent.png") });
  await Promise.all(three.map((p) => p.getByRole("button", { name: /^再次执行/ }).waitFor({ timeout: 30000 })));
  assert.match(await page.getByRole("status").first().innerText(), /批次全部完成/);
  assert.match(await third.getByRole("status").first().innerText(), /批次全部完成/);
  await second.getByRole("button", { name: /T4 .*跳过/ }).waitFor();
  await second.getByRole("button", { name: /T5 .*成功/ }).waitFor();
  result.checks.push("three independent spaces run overlapping batches; a failed space does not affect peers");
  await second.reload();
  await second.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 });
  assert.equal(await second.getByRole("spinbutton", { name: "交易数据量（输入）", exact: true }).inputValue(), "1000");
  for (const p of [second, third]) {
    await p.getByRole("button", { name: /运行档案/ }).click();
    assert.equal(await p.getByRole("dialog").locator(".drawer-list > button").count(), 1);
  }
  result.checks.push("workspace datasets and histories remain isolated after refresh");
  await second.close(); await third.close();

  const fallback = await context.browser().newContext(options);
  try {
    await fallback.addInitScript(() => Object.defineProperty(globalThis, "SharedWorker", { value: undefined, configurable: true }));
    const fallbackPages = await Promise.all([fallback.newPage(), fallback.newPage(), fallback.newPage()]);
    fallbackPages.forEach(observe);
    await Promise.all(fallbackPages.map((p, i) => p.goto(spaceUrl(i + 1))));
    await Promise.all(fallbackPages.map((p) => p.getByRole("button", { name: /^启动执行/ }).waitFor({ timeout: 60000 })));
    result.checks.push("all three spaces load concurrently with dedicated Workers when SharedWorker is unavailable");
    const invalid = await fallback.newPage(); observe(invalid);
    await invalid.goto(spaceUrl(4));
    await invalid.getByRole("heading", { name: "选择演示空间" }).waitFor();
    assert.equal(await invalid.getByRole("navigation", { name: "选择演示空间" }).getByRole("link").count(), 3);
    result.checks.push("unsupported workspace link opens a recovery screen with the three valid spaces");
  } finally { await fallback.close(); }

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const copy = page.getByRole("button", { name: "复制链接", exact: true });
  await copy.scrollIntoViewIfNeeded();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { globalThis.copiedWorkspaceLink = text; } }, configurable: true }));
  await copy.click();
  assert.equal(await page.evaluate(() => globalThis.copiedWorkspaceLink), spaceUrl(1));
  await page.screenshot({ path: path.join(output, "spaces-mobile.png") });
  await page.setViewportSize(options.viewport);
  result.checks.push("390px workspace selector fits and copies the current shareable link");
  await page.getByRole("button", { name: "配置", exact: true }).click();
  const fault = page.getByRole("dialog", { name: "故障注入" });
  await fault.getByRole("radio", { name: /^T2/ }).click();
  await fault.getByRole("radio", { name: /数据校验失败/ }).click();
  await fault.getByRole("button", { name: /确认注入/ }).click();
  await page.getByRole("button", { name: /^调度评估/ }).click();
  await page.getByRole("button", { name: /^启动执行/ }).click();
  await page.getByRole("button", { name: /^再次执行/ }).waitFor({ timeout: 30000 });
  assert.match(await page.locator("body").innerText(), /跳过/);
  await page.getByRole("button", { name: /T4 .*跳过/ }).waitFor();
  await page.getByRole("button", { name: /T5 .*成功/ }).waitFor();
  result.checks.push("T2 failure skips T4/T6 while independent T5 completes");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  result.checks.push("390px mobile layout without document overflow");
  await page.screenshot({ path: path.join(output, "pages-smoke-mobile.png"), fullPage: true });
  assert.deepEqual(errors, []);
  assert.deepEqual(badResponses, []);
  assert.deepEqual(externalRequests, []);
  result.checks.push("self-hosted runtime; no external requests or browser errors");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await page.screenshot({ path: path.join(output, "pages-smoke-failure.png"), fullPage: true });
  console.error(JSON.stringify({ ...result, errors, badResponses, externalRequests }, null, 2));
  throw error;
} finally {
  await context.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  assert(profile.startsWith(path.join(tmpdir(), "finbatch-smoke-")));
  await rm(profile, { recursive: true, force: true });
}
