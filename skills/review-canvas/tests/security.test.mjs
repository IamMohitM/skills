import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { extractContentPayload } from "../server/inject.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = path.resolve(__dirname, "../runtime");

function loadCore() {
  const code = fs.readFileSync(path.join(RUNTIME_DIR, "core.js"), "utf8");
  const sandbox = { window: {}, globalThis: {}, URL };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.__ReviewAnnotatorCore;
}

test("sanitizeBridgeUrl allows only same-origin or loopback HTTP(S) URLs", () => {
  const core = loadCore();
  assert.equal(core.sanitizeBridgeUrl("", "http://127.0.0.1:43123"), "");
  assert.equal(core.sanitizeBridgeUrl("http://127.0.0.1:43123/", "http://127.0.0.1:43123"), "http://127.0.0.1:43123");
  assert.equal(core.sanitizeBridgeUrl("http://localhost:8080/sub/", "http://127.0.0.1:43123"), "http://localhost:8080/sub");
  assert.equal(core.sanitizeBridgeUrl("http://[::1]:9000", "http://127.0.0.1:43123"), "http://[::1]:9000");

  // External origins and non-http(s) protocols are rejected (fall back to same-origin "")
  assert.equal(core.sanitizeBridgeUrl("https://evil.example.com", "http://127.0.0.1:43123"), "");
  assert.equal(core.sanitizeBridgeUrl("http://169.254.169.254/latest", "http://127.0.0.1:43123"), "");
  assert.equal(core.sanitizeBridgeUrl("javascript:alert(1)", "http://127.0.0.1:43123"), "");
  assert.equal(core.sanitizeBridgeUrl("file:///etc/passwd", "http://127.0.0.1:43123"), "");
});

test("sanitizeCss blocks @import, CSS expressions, dangerous url() schemes, and style tag breakouts", () => {
  const core = loadCore();
  const dirty = `
    @import url("https://evil.example/leak.css");
    .card {
      background: var(--rc-fb-card, #fff);
      width: expression(alert(1));
      behavior: url(xss.htc);
      background-image: url("javascript:alert(1)");
      mask-image: url('data:image/svg+xml,<svg onload=alert(1)>');
    }
    </style><script>alert(1)</script>
  `;
  const clean = core.sanitizeCss(dirty);
  assert.ok(!/@import/i.test(clean));
  assert.ok(!/expression\s*\(/i.test(clean));
  assert.ok(!/behavior\s*:/i.test(clean));
  assert.ok(!/javascript:/i.test(clean));
  assert.ok(!/image\/svg\+xml/i.test(clean));
  assert.ok(!/<\/style/i.test(clean));
  assert.ok(clean.includes("var(--rc-fb-card, #fff)"));
});

test("sanitizeUrlAttr rejects javascript/vbscript/unsafe data URIs while allowing safe URLs", () => {
  const core = loadCore();
  assert.equal(core.sanitizeUrlAttr("javascript:alert(1)"), null);
  assert.equal(core.sanitizeUrlAttr("  JaVa\tScRiPt:alert(1)"), null);
  assert.equal(core.sanitizeUrlAttr("vbscript:msgbox(1)"), null);
  assert.equal(core.sanitizeUrlAttr("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(core.sanitizeUrlAttr("data:image/svg+xml;base64,PHN2Zz4="), null);

  assert.equal(core.sanitizeUrlAttr("/media/demo-clip.mp4"), "/media/demo-clip.mp4");
  assert.equal(core.sanitizeUrlAttr("#section-1"), "#section-1");
  assert.equal(core.sanitizeUrlAttr("https://example.com/img.png"), "https://example.com/img.png");
  const safePng = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(core.sanitizeUrlAttr(safePng), safePng);
});

test("extractContentPayload strips script blocks and @import CSS server-side", () => {
  const html = `<!doctype html><html><head><title>Sec</title><style>@import url("https://evil.test/x.css"); .ok{color:green}</style></head><body><main><p>Hello</p><script>window.pwn=1</script></main></body></html>`;
  const extracted = extractContentPayload(html);
  assert.ok(!extracted.bodyHtml.includes("<script>"));
  assert.ok(!extracted.bodyHtml.includes("window.pwn"));
  assert.ok(extracted.bodyHtml.includes("<p>Hello</p>"));
  assert.ok(!/@import/i.test(extracted.styles));
  assert.ok(extracted.styles.includes(".ok{color:green}"));
});

test("runtime scripts contain zero innerHTML assignments", () => {
  for (const file of ["core.js", "draw.js", "blocks.js", "ui.js"]) {
    const src = fs.readFileSync(path.join(RUNTIME_DIR, file), "utf8");
    assert.ok(!/\.innerHTML\b/.test(src), `${file} must not use .innerHTML`);
  }
});
