import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBridge, waitForFeedback } from "../server/bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/review-canvas.mjs");

// Minimal 1x1 transparent PNG
const ONE_PX_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-canvas-test-"));
  const artifact = path.join(dir, "review.html");
  fs.writeFileSync(
    artifact,
    `<!doctype html><html><head><title>Initial Review</title></head><body><main><p>Version 1</p></main></body></html>`,
    "utf8"
  );
  const mediaFile = path.join(dir, "sample.bin");
  fs.writeFileSync(mediaFile, Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
  return { dir, artifact, mediaFile };
}

test("bridge serves injected HTML, health endpoint, and safe Range media requests", async (t) => {
  const { dir, artifact } = makeTempWorkspace();
  const outsideFile = path.join(os.tmpdir(), `rc-outside-${Date.now()}.txt`);
  fs.writeFileSync(outsideFile, "SECRET");
  const escapeLink = path.join(dir, "escape.txt");
  fs.symlinkSync(outsideFile, escapeLink);

  const bridge = await startBridge({ artifactPath: artifact, mediaRoot: dir, sessionId: "test-serve" });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  });

  // 1. GET / injects runtime + bridge globals
  const pageRes = await fetch(`${bridge.url}/`);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.ok(html.includes("window.__REVIEW_BRIDGE__"));
  assert.ok(html.includes('"sessionId":"test-serve"'));
  assert.ok(html.includes("Version 1"));

  // 2. GET /api/health
  const healthRes = await fetch(`${bridge.url}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.sessionId, "test-serve");
  assert.equal(health.port, bridge.port);

  // 3. GET /media/sample.bin with Range header
  const rangeRes = await fetch(`${bridge.url}/media/sample.bin`, {
    headers: { Range: "bytes=10-19" },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
  assert.equal(rangeRes.headers.get("content-range"), "bytes 10-19/36");
  assert.equal(await rangeRes.text(), "ABCDEFGHIJ");

  // 4. Out-of-bounds range returns 416
  const badRange = await fetch(`${bridge.url}/media/sample.bin`, {
    headers: { Range: "bytes=999-1000" },
  });
  assert.equal(badRange.status, 416);

  // 5. Blocks path traversal & symlink escape outside mediaRoot
  const travRes = await fetch(`${bridge.url}/media/%2e%2e/%2e%2e/etc/passwd`);
  assert.equal(travRes.status, 404);
  const symRes = await fetch(`${bridge.url}/media/escape.txt`);
  assert.equal(symRes.status, 404);
});

test("bridge pushes SSE update events when artifact changes on disk", async (t) => {
  const { dir, artifact } = makeTempWorkspace();
  const bridge = await startBridge({ artifactPath: artifact, mediaRoot: dir, sessionId: "test-sse" });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const controller = new AbortController();
  const res = await fetch(`${bridge.url}/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type").includes("text/event-stream"));

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const readUntil = async (predicate) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (predicate(buffer)) return buffer;
    }
    throw new Error(`Timed out waiting for SSE chunk. Buffer:\n${buffer}`);
  };

  await readUntil((b) => b.includes("event: ready"));

  // Modify artifact on disk
  fs.writeFileSync(
    artifact,
    `<!doctype html><html><head><title>Updated Review</title></head><body><main><p>Version 2 Live</p></main></body></html>`,
    "utf8"
  );

  await readUntil((b) => b.includes("event: update") && b.includes("Version 2 Live"));
  controller.abort();
});

test("POST /api/feedback saves PNG exports, writes inbox.jsonl, and wakes CLI wait", async (t) => {
  const { dir, artifact } = makeTempWorkspace();
  const bridge = await startBridge({ artifactPath: artifact, mediaRoot: dir, sessionId: "test-wait" });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Spawn `review-canvas wait` CLI in background
  const waitProc = spawn(
    process.execPath,
    [CLI_PATH, "wait", "--session", "test-wait", "--state-dir", bridge.stateDir, "--timeout", "10"],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  let stdout = "";
  let stderr = "";
  waitProc.stdout.on("data", (d) => (stdout += d.toString()));
  waitProc.stderr.on("data", (d) => (stderr += d.toString()));

  // Brief pause so wait connects before feedback arrives
  await new Promise((r) => setTimeout(r, 150));

  const postRes = await fetch(`${bridge.url}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: "test-wait",
      mode: "single-comment",
      title: "Initial Review",
      markdown: "# Live Review Feedback: Initial Review\n\n## Comments\n1. **[Hero] Mockup** — pin `(42%, 18%)`\n   > Move CTA higher.\n",
      comments: [{ id: "c1", text: "Move CTA higher." }],
      attachments: [
        {
          commentId: "c1",
          commentIndex: 0,
          name: "pin-1.png",
          dataUrl: `data:image/png;base64,${ONE_PX_PNG_B64}`,
        },
      ],
    }),
  });
  assert.equal(postRes.status, 200);
  const postJson = await postRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(postJson.savedPngs.length, 1);

  const exitCode = await new Promise((resolve) => waitProc.on("close", resolve));
  assert.equal(exitCode, 0, `wait CLI failed: ${stderr}`);
  assert.ok(stdout.includes("Move CTA higher."));
  assert.ok(stdout.includes(".review-canvas/exports/"));
  assert.ok(stdout.includes("Saved annotated PNGs:"));

  // Verify PNG file and inbox.jsonl persisted on disk
  const pngPath = path.join(dir, postJson.savedPngs[0]);
  assert.ok(fs.existsSync(pngPath));
  assert.ok(fs.existsSync(bridge.inboxPath));
  const lines = fs.readFileSync(bridge.inboxPath, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
});

test("waitForFeedback immediately returns unread feedback posted before wait starts", async (t) => {
  const { dir, artifact } = makeTempWorkspace();
  const bridge = await startBridge({ artifactPath: artifact, mediaRoot: dir, sessionId: "test-race" });
  t.after(async () => {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await fetch(`${bridge.url}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: "test-race",
      mode: "batch",
      title: "Race Test",
      markdown: "# Live Review Feedback: Race Test\n\n## Comments\n1. **[Doc] Note**\n   > Already queued.\n",
    }),
  });

  const entry = await waitForFeedback({ sessionId: "test-race", stateDir: bridge.stateDir, timeoutMs: 2000 });
  assert.ok(entry);
  assert.ok(entry.markdown.includes("Already queued."));
});
