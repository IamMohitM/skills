import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { startMcpStdioServer } from "../server/mcp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/review-canvas.mjs");

function createJsonRpcClient(proc) {
  let buf = "";
  const pending = new Map();
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  let nextId = 1;
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for MCP response to ${method}`));
      }, 6000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  const notify = (method, params = {}) => {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  };

  return { request, notify };
}

test("MCP stdio server runs full open -> add_tab -> status -> feedback/wait -> stop lifecycle", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-mcp-test-"));
  const proc = spawn(process.execPath, [CLI_PATH, "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d.toString()));

  t.after(async () => {
    try {
      proc.stdin.end();
    } catch (_) {}
    await new Promise((r) => {
      const killTimer = setTimeout(() => {
        proc.kill("SIGKILL");
        r();
      }, 1500);
      proc.once("close", () => {
        clearTimeout(killTimer);
        r();
      });
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rpc = createJsonRpcClient(proc);

  // 1. initialize + ping + tools/list
  const initRes = await rpc.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(initRes.result.serverInfo.name, "review-canvas");
  assert.equal(initRes.result.protocolVersion, "2025-03-26");
  rpc.notify("notifications/initialized");

  const pingRes = await rpc.request("ping");
  assert.deepEqual(pingRes.result, {});

  const listRes = await rpc.request("tools/list");
  const toolNames = listRes.result.tools.map((x) => x.name);
  assert.deepEqual(toolNames, ["review_open", "review_add_tab", "review_wait", "review_status", "review_stop"]);

  // 2. review_open with a JSON spec
  const openRes = await rpc.request("tools/call", {
    name: "review_open",
    arguments: {
      mediaRoot: dir,
      sessionId: "mcp-s1",
      spec: {
        title: "MCP Spec Review",
        items: [{ id: "intro", title: "Overview", bodyHtml: "<p>Check latency budget.</p>" }],
      },
    },
  });
  assert.ok(!openRes.result.isError, openRes.result.content[0].text);
  const opened = JSON.parse(openRes.result.content[0].text);
  assert.equal(opened.ok, true);
  assert.equal(opened.sessionId, "mcp-s1");
  assert.ok(opened.url.startsWith("http://127.0.0.1:"));

  // 3. review_add_tab
  const addTabRes = await rpc.request("tools/call", {
    name: "review_add_tab",
    arguments: {
      sessionId: "mcp-s1",
      id: "schema",
      label: "API Schema",
      html: "<!doctype html><html><head><title>API Schema</title></head><body><main><p>v2 payload</p></main></body></html>",
      select: true,
    },
  });
  assert.ok(!addTabRes.result.isError);
  const added = JSON.parse(addTabRes.result.content[0].text);
  assert.equal(added.tabs.length, 2);

  // 4. review_status
  const statusRes = await rpc.request("tools/call", {
    name: "review_status",
    arguments: { stateDir: opened.stateDir },
  });
  const status = JSON.parse(statusRes.result.content[0].text);
  assert.equal(status.sessions.length, 1);
  assert.equal(status.sessions[0].alive, true);
  assert.equal(status.sessions[0].tabs.length, 2);

  // 5. Post feedback and receive via review_wait
  const waitPromise = rpc.request("tools/call", {
    name: "review_wait",
    arguments: { sessionId: "mcp-s1", timeoutSec: 5 },
  });
  await new Promise((r) => setTimeout(r, 80));

  const fbPost = await fetch(`${opened.url}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: "mcp-s1",
      tabId: "schema",
      tabLabel: "API Schema",
      mode: "batch",
      title: "API Schema",
      markdown: "# Live Review Feedback: API Schema\nMode: batch · Session: mcp-s1 · Tab: API Schema (`schema`)\n\n## Comments\n1. **[Schema] Field** — Make idempotencyKey required.\n",
    }),
  });
  assert.equal(fbPost.status, 200);

  const waitRes = await waitPromise;
  assert.ok(!waitRes.result.isError);
  assert.ok(waitRes.result.content[0].text.includes("Make idempotencyKey required."));

  // 6. review_stop
  const stopRes = await rpc.request("tools/call", {
    name: "review_stop",
    arguments: { sessionId: "mcp-s1" },
  });
  assert.ok(!stopRes.result.isError);
  const stopped = JSON.parse(stopRes.result.content[0].text);
  assert.equal(stopped.stopped, "mcp-s1");
  assert.equal(stderr, "");
});

test("MCP stdio server supports Content-Length framed transport", async (t) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = startMcpStdioServer({ input, output });
  t.after(() => server.cleanup());

  let collected = "";
  output.on("data", (d) => (collected += d.toString("utf8")));

  const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" });
  input.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);

  await new Promise((r) => setTimeout(r, 50));
  assert.ok(collected.startsWith("Content-Length:"));
  const [, jsonPart] = collected.split("\r\n\r\n");
  assert.deepEqual(JSON.parse(jsonPart), { jsonrpc: "2.0", id: 7, result: {} });
});
