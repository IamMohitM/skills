import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MARKER_START,
  MARKER_END,
  escapeInline,
  injectAnnotator,
  stripInjectedAnnotator,
  extractContentPayload,
  buildGenericReview,
} from "../server/inject.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("escapeInline escapes closing script and style tags case-insensitively", () => {
  assert.equal(escapeInline("const s = '</script></SCRIPT>';", "script"), "const s = '<\\/script><\\/SCRIPT>';");
  assert.equal(escapeInline("body { content: '</style></STYLE>'; }", "style"), "body { content: '<\\/style><\\/STYLE>'; }");
});

test("injectAnnotator is strictly idempotent and preserves host content", () => {
  const sample = `<!doctype html>
<html>
<head><title>Plan Review</title><style>.card { padding: 12px; }</style></head>
<body>
  <section data-review-item="s1"><h2>Intro</h2><p>Hello world</p></section>
</body>
</html>`;

  const once = injectAnnotator(sample, { reviewId: "test-doc", tags: ["UX", "Bug"] });
  assert.ok(once.includes(MARKER_START));
  assert.ok(once.includes(MARKER_END));
  assert.ok(once.includes('"reviewId":"test-doc"'));
  assert.ok(once.includes('"tags":["UX","Bug"]'));
  assert.ok(once.indexOf(MARKER_END) < once.lastIndexOf("</body>"));

  const twice = injectAnnotator(once, { reviewId: "test-doc", tags: ["UX", "Bug"] });
  assert.equal(twice, once);

  // Only one start and one end marker
  assert.equal(twice.split(MARKER_START).length - 1, 1);
  assert.equal(twice.split(MARKER_END).length - 1, 1);

  const stripped = stripInjectedAnnotator(twice);
  assert.ok(!stripped.includes(MARKER_START));
  assert.ok(stripped.includes("Hello world"));
});

test("injectAnnotator escapes special characters inside bridge/config values", () => {
  const html = "<html><body><p>Test</p></body></html>";
  const injected = injectAnnotator(html, {
    reviewId: "x</script><script>alert(1)</script>",
    bridge: { url: "", sessionId: "s1</script>" },
  });
  // None of the injected script tags should break prematurely
  assert.ok(!injected.includes('"reviewId":"x</script>'));
  assert.ok(injected.includes("<\\/script>"));
});

test("extractContentPayload strips runtime style/scripts and extracts title, styles, and body", () => {
  const raw = `<!doctype html>
<html>
<head>
  <title>My Spec</title>
  <style>.hero { color: red; }</style>
</head>
<body>
  <main><p>Updated copy</p></main>
</body>
</html>`;
  const injected = injectAnnotator(raw, { reviewId: "r1" });
  const extracted = extractContentPayload(injected);
  assert.equal(extracted.title, "My Spec");
  assert.ok(extracted.styles.includes(".hero { color: red; }"));
  assert.ok(!extracted.styles.includes(".ra-toolbar"));
  assert.equal(extracted.bodyHtml, "<main><p>Updated copy</p></main>");
});

test("buildGenericReview produces valid injected HTML under T3 512KB html_render cap", () => {
  const html = buildGenericReview({
    title: "API Spec",
    subtitle: "Quick review",
    items: [
      { id: "auth", title: "Auth", bodyHtml: "<p>Use short-lived tokens.</p>" },
    ],
  });
  assert.ok(html.includes('data-review-item="auth"'));
  assert.ok(html.includes(MARKER_START));
  assert.ok(Buffer.byteLength(html, "utf8") < 512_000, "Injected document must stay well below 512KB html_render cap");
});

test("inline-t3 example stays well under 512KB after injection", () => {
  const inlinePath = path.resolve(__dirname, "../examples/inline-t3.html");
  const raw = fs.readFileSync(inlinePath, "utf8");
  const injected = injectAnnotator(raw, { reviewId: "inline-t3" });
  assert.ok(Buffer.byteLength(injected, "utf8") < 512_000);
});
