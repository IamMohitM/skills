import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startBridge } from "../server/bridge.mjs";

function makeMultiWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-tabs-test-"));
  const pageA = path.join(dir, "plan.html");
  const pageB = path.join(dir, "api.html");
  fs.writeFileSync(
    pageA,
    `<!doctype html><html><head><title>Rollout Plan</title><style>.only-a{color:red}</style></head><body><main><section data-review-item="plan"><h1>Plan V1</h1></section></main></body></html>`,
    "utf8"
  );
  fs.writeFileSync(
    pageB,
    `<!doctype html><html><head><title>API Contract</title><style>.only-b{color:blue}</style></head><body><main><section data-review-item="api"><h1>API V1</h1></section></main></body></html>`,
    "utf8"
  );
  return { dir, pageA, pageB };
}

test("multi-file bridge serves workspace tabs, per-tab content API, and tab-scoped SSE updates", async (t) => {
  const { dir, pageA, pageB } = makeMultiWorkspace();
  const bridge = await startBridge({
    artifactPaths: [
      { path: pageA, id: "plan", label: "Plan" },
      { path: pageB, id: "api", label: "API" },
    ],
    mediaRoot: dir,
    sessionId: "multi-1",
  });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // GET / injects bridge with multiTab=true and both tabs
  const rootHtml = await (await fetch(`${bridge.url}/`)).text();
  assert.ok(rootHtml.includes('"multiTab":true'));
  assert.ok(rootHtml.includes('"activeTab":"plan"'));
  assert.ok(rootHtml.includes("Plan V1"));

  // GET /?tab=api serves the second tab directly
  const apiHtml = await (await fetch(`${bridge.url}/?tab=api`)).text();
  assert.ok(apiHtml.includes('"activeTab":"api"'));
  assert.ok(apiHtml.includes("API V1"));

  // GET /api/tabs and /api/tabs/:id
  const tabsRes = await (await fetch(`${bridge.url}/api/tabs`)).json();
  assert.equal(tabsRes.ok, true);
  assert.equal(tabsRes.tabs.length, 2);
  assert.deepEqual(
    tabsRes.tabs.map((x) => x.id),
    ["plan", "api"]
  );

  const tabBRes = await (await fetch(`${bridge.url}/api/tabs/api`)).json();
  assert.equal(tabBRes.ok, true);
  assert.equal(tabBRes.tab.id, "api");
  assert.ok(tabBRes.tab.styles.includes(".only-b"));
  assert.ok(tabBRes.tab.bodyHtml.includes("API V1"));

  // SSE update carries tabId for background tab changes
  const controller = new AbortController();
  const sseRes = await fetch(`${bridge.url}/events`, { signal: controller.signal });
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const readUntil = async (pred) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      if (pred(buf)) return buf;
    }
    throw new Error(`Timed out waiting for SSE:\n${buf}`);
  };

  await readUntil((s) => s.includes("event: ready") && s.includes('"multiTab":true'));

  fs.writeFileSync(
    pageB,
    `<!doctype html><html><head><title>API Contract</title></head><body><main><section data-review-item="api"><h1>API V2 Live</h1></section></main></body></html>`,
    "utf8"
  );
  await readUntil((s) => s.includes("event: update") && s.includes('"tabId":"api"') && s.includes("API V2 Live"));
  controller.abort();
});

test("directory workspace auto-discovers HTML files and supports dynamic POST/DELETE /api/tabs", async (t) => {
  const { dir } = makeMultiWorkspace();
  const bridge = await startBridge({ artifactPath: dir, mediaRoot: dir, sessionId: "dir-ws" });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let tabsRes = await (await fetch(`${bridge.url}/api/tabs`)).json();
  assert.equal(tabsRes.multiTab, true);
  assert.equal(tabsRes.tabs.length, 2);

  // Add a 3rd tab dynamically with raw HTML
  const addRes = await fetch(`${bridge.url}/api/tabs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "tests",
      label: "QA Suite",
      html: `<!doctype html><html><head><title>QA Suite</title></head><body><main><p>All passing</p></main></body></html>`,
      select: true,
    }),
  });
  assert.equal(addRes.status, 200);
  const added = await addRes.json();
  assert.equal(added.ok, true);
  assert.equal(added.tab.id, "tests");
  assert.equal(added.tabs.length, 3);
  assert.equal(added.activeTab, "tests");

  // Delete the dynamic tab
  const delRes = await fetch(`${bridge.url}/api/tabs/tests`, { method: "DELETE" });
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.tabs.length, 2);

  // Removing all remaining tabs fails on the last one
  const firstId = delJson.tabs[0].id;
  const secondId = delJson.tabs[1].id;
  assert.equal((await fetch(`${bridge.url}/api/tabs/${firstId}`, { method: "DELETE" })).status, 200);
  assert.equal((await fetch(`${bridge.url}/api/tabs/${secondId}`, { method: "DELETE" })).status, 400);
});
