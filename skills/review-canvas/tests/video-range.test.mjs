import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startBridge } from "../server/bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, "../examples");
const SHOWCASE_HTML = path.join(EXAMPLES_DIR, "showcase.html");
const DEMO_MP4 = path.join(EXAMPLES_DIR, "media/demo-clip.mp4");

test("real MP4 fixture streams cleanly with HTTP Range 206, video/mp4 MIME, and byte-exact slices", async (t) => {
  assert.ok(fs.existsSync(DEMO_MP4), "examples/media/demo-clip.mp4 fixture must exist");
  const diskBytes = fs.readFileSync(DEMO_MP4);
  assert.ok(diskBytes.length > 5000, "MP4 fixture should be non-trivial");

  const bridge = await startBridge({
    artifactPath: SHOWCASE_HTML,
    mediaRoot: EXAMPLES_DIR,
    sessionId: "video-range-test",
  });
  t.after(() => bridge.close());

  const videoUrl = `${bridge.url}/media/media/demo-clip.mp4`;

  // 1. HEAD request reports size, MIME, and Accept-Ranges
  const headRes = await fetch(videoUrl, { method: "HEAD" });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("content-type"), "video/mp4");
  assert.equal(headRes.headers.get("accept-ranges"), "bytes");
  assert.equal(Number(headRes.headers.get("content-length")), diskBytes.length);

  // 2. Initial Range request (0-1023) contains valid MP4 ftyp header
  const r1 = await fetch(videoUrl, { headers: { Range: "bytes=0-1023" } });
  assert.equal(r1.status, 206);
  assert.equal(r1.headers.get("content-range"), `bytes 0-1023/${diskBytes.length}`);
  const buf1 = Buffer.from(await r1.arrayBuffer());
  assert.equal(buf1.length, 1024);
  assert.ok(buf1.subarray(4, 8).toString("ascii") === "ftyp");
  assert.deepEqual(buf1, diskBytes.subarray(0, 1024));

  // 3. Mid-stream Range request
  const start = 2048;
  const end = 4095;
  const r2 = await fetch(videoUrl, { headers: { Range: `bytes=${start}-${end}` } });
  assert.equal(r2.status, 206);
  const buf2 = Buffer.from(await r2.arrayBuffer());
  assert.deepEqual(buf2, diskBytes.subarray(start, end + 1));

  // 4. Suffix Range request
  const r3 = await fetch(videoUrl, { headers: { Range: "bytes=-512" } });
  assert.equal(r3.status, 206);
  const buf3 = Buffer.from(await r3.arrayBuffer());
  assert.equal(buf3.length, 512);
  assert.deepEqual(buf3, diskBytes.subarray(diskBytes.length - 512));

  // 5. Out-of-bounds Range returns 416
  const r4 = await fetch(videoUrl, { headers: { Range: `bytes=${diskBytes.length + 100}-` } });
  assert.equal(r4.status, 416);
});
