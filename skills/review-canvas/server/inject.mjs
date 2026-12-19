import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = path.resolve(__dirname, "../runtime");

export const MARKER_START = "<!-- REVIEW_ANNOTATOR_START -->";
export const MARKER_END = "<!-- REVIEW_ANNOTATOR_END -->";

const RUNTIME_JS_ORDER = ["core.js", "draw.js", "blocks.js", "ui.js"];

export function escapeInline(text, tag) {
  const re = new RegExp(`</(${tag})>`, "gi");
  return String(text || "").replace(re, "<\\/$1>");
}

export function loadRuntimeAssets() {
  const css = fs.readFileSync(path.join(RUNTIME_DIR, "styles.css"), "utf8");
  const js = RUNTIME_JS_ORDER.map((f) => fs.readFileSync(path.join(RUNTIME_DIR, f), "utf8")).join("\n;\n");
  return { css, js };
}

export function buildAnnotatorSnippet({
  reviewId = null,
  defaultFps = 24,
  tags = null,
  bridge = null,
} = {}) {
  const cfg = { defaultFps: Number(defaultFps || 24) };
  if (reviewId) cfg.reviewId = String(reviewId);
  if (Array.isArray(tags) && tags.length) cfg.tags = tags;

  const { css, js } = loadRuntimeAssets();
  const safeCss = escapeInline(css, "style");
  const safeJs = escapeInline(js, "script");
  const cfgJson = escapeInline(JSON.stringify(cfg), "script");
  const bridgeLine = bridge
    ? `window.__REVIEW_BRIDGE__ = ${escapeInline(JSON.stringify(bridge), "script")};\n`
    : "";

  return [
    MARKER_START,
    "<style data-rc-runtime-style>",
    safeCss,
    "</style>",
    `<script>${bridgeLine}window.__REVIEW_ANNOTATOR_CONFIG__ = ${cfgJson};</script>`,
    "<script>",
    safeJs,
    "</script>",
    MARKER_END,
  ].join("\n");
}

export function stripInjectedAnnotator(htmlDoc) {
  const pattern = new RegExp(
    `\\r?\\n?${MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\r?\\n?`,
    "g"
  );
  return String(htmlDoc || "").replace(pattern, "\n").trim();
}

export function injectAnnotator(htmlDoc, opts = {}) {
  const cleaned = stripInjectedAnnotator(htmlDoc);
  const snippet = buildAnnotatorSnippet(opts);
  const bodyClose = /<\/body>/i;
  if (bodyClose.test(cleaned)) {
    return cleaned.replace(bodyClose, (m) => `${snippet}\n${m}`) + "\n";
  }
  return `${cleaned}\n${snippet}\n`;
}

export function extractContentPayload(htmlDoc) {
  const cleaned = stripInjectedAnnotator(htmlDoc);
  const titleMatch = cleaned.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : "";

  // Collect author-defined <style> blocks inside <head> (or document)
  const styleParts = [];
  const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = styleRe.exec(cleaned)) !== null) {
    if (/data-rc-runtime-style/i.test(m[1])) continue;
    styleParts.push(m[2]);
  }

  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1].trim() : cleaned;
  return {
    title,
    styles: styleParts.join("\n"),
    bodyHtml,
  };
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildGenericReview(spec = {}) {
  const title = spec.title || "Review Artifact";
  const subtitle = spec.subtitle || "";
  const items = Array.isArray(spec.items) ? spec.items : [];

  const navLinks = items
    .map((it) => `<a href="#${escapeHtml(it.id)}">${escapeHtml(it.title || it.id)}</a>`)
    .join(" ");

  const cards = items
    .map((it) => {
      const id = escapeHtml(it.id || "section");
      const lbl = escapeHtml(it.title || it.id || "Section");
      const meta = it.meta ? `<p class="rc-sub">${escapeHtml(it.meta)}</p>` : "";
      const verdictsAttr = it.verdicts ? ` data-review-verdicts="${escapeHtml(Array.isArray(it.verdicts) ? it.verdicts.join(",") : it.verdicts)}"` : "";
      const testsAttr = it.kind === "tests" ? ` data-review-tests="${id}"` : "";
      return [
        `<section class="rc-card" id="${id}" data-review-item="${id}" data-review-label="${lbl}"${verdictsAttr}${testsAttr}>`,
        `  <div class="card-head"><h2>${lbl}</h2>${meta}</div>`,
        `  <div class="rc-card-body">${it.bodyHtml || ""}</div>`,
        `</section>`,
      ].join("\n");
    })
    .join("\n");

  const doc = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --rc-page-bg: var(--background, #f8fafc);
    --rc-page-fg: var(--foreground, #0f172a);
    --rc-page-card: var(--card, #ffffff);
    --rc-page-muted: var(--muted, #f1f5f9);
    --rc-page-muted-fg: var(--muted-foreground, #475569);
    --rc-page-border: var(--border, #e2e8f0);
    --rc-page-radius: var(--radius, 12px);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --rc-page-bg: var(--background, #0b1120);
      --rc-page-fg: var(--foreground, #e2e8f0);
      --rc-page-card: var(--card, #111827);
      --rc-page-muted: var(--muted, #1e293b);
      --rc-page-muted-fg: var(--muted-foreground, #94a3b8);
      --rc-page-border: var(--border, #334155);
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    background: var(--rc-page-bg);
    color: var(--rc-page-fg);
    line-height: 1.55;
  }
  .rc-header {
    background: var(--rc-page-card);
    border-bottom: 1px solid var(--rc-page-border);
    padding: 16px 22px;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .rc-header h1 { margin: 0; font-size: 19px; }
  .rc-header p { margin: 4px 0 0; color: var(--rc-page-muted-fg); font-size: 13px; }
  .rc-nav { display: flex; gap: 6px; flex-wrap: wrap; }
  .rc-nav a {
    text-decoration: none;
    color: var(--rc-page-fg);
    background: var(--rc-page-muted);
    border: 1px solid var(--rc-page-border);
    padding: 5px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
  }
  .rc-main {
    max-width: 1080px;
    margin: 20px auto;
    padding: 0 16px 96px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .rc-card {
    background: var(--rc-page-card);
    border: 1px solid var(--rc-page-border);
    border-radius: var(--rc-page-radius);
    padding: 18px;
  }
  .card-head h2 { margin: 0; font-size: 16.5px; }
  .rc-sub { margin: 4px 0 0; color: var(--rc-page-muted-fg); font-size: 13px; }
  .rc-card-body { margin-top: 12px; }
</style>
</head>
<body>
  <header class="rc-header">
    <div><h1>${escapeHtml(title)}</h1>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ""}</div>
    ${navLinks ? `<nav class="rc-nav">${navLinks}</nav>` : ""}
  </header>
  <main class="rc-main">
    ${cards}
  </main>
</body>
</html>`;

  if (spec.inject === false) return doc;
  return injectAnnotator(doc, {
    reviewId: spec.reviewId || title,
    defaultFps: spec.defaultFps || 24,
    tags: spec.tags || null,
  });
}
