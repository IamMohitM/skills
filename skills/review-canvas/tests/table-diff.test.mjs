import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadCoreAndDraw() {
  const sandbox = { globalThis: null, console };
  sandbox.globalThis = sandbox;
  const coreSrc = fs.readFileSync(path.resolve(__dirname, "../runtime/core.js"), "utf8");
  const drawSrc = fs.readFileSync(path.resolve(__dirname, "../runtime/draw.js"), "utf8");
  vm.runInNewContext(coreSrc, sandbox);
  vm.runInNewContext(drawSrc, sandbox);
  return {
    core: sandbox.__ReviewAnnotatorCore,
    draw: sandbox.__ReviewAnnotatorDraw,
  };
}

test("computeTableDiff tracks cell edits, added rows, deleted rows, and ignores reverted cells", () => {
  const { core } = loadCoreAndDraw();

  const initial = {
    tableId: "rate-limits",
    label: "Rate Limits",
    columns: ["plan", "requests_per_min", "enforcement"],
    rows: [
      { rowId: "free-tier", values: { plan: "Free", requests_per_min: "20", enforcement: "hard" }, deleted: false },
      { rowId: "pro-tier", values: { plan: "Pro", requests_per_min: "60", enforcement: "hard" }, deleted: false },
      { rowId: "legacy-tier", values: { plan: "Legacy", requests_per_min: "10", enforcement: "soft" }, deleted: false },
    ],
  };

  const current = {
    tableId: "rate-limits",
    label: "Rate Limits",
    columns: ["plan", "requests_per_min", "enforcement"],
    rows: [
      // Unchanged (even with trailing whitespace)
      { rowId: "free-tier", values: { plan: "Free ", requests_per_min: "20", enforcement: "hard" }, deleted: false },
      // Edited cell
      { rowId: "pro-tier", values: { plan: "Pro", requests_per_min: "120", enforcement: "hard" }, deleted: false },
      // Soft-deleted existing row
      { rowId: "legacy-tier", values: { plan: "Legacy", requests_per_min: "10", enforcement: "soft" }, deleted: true },
      // Added new row
      { rowId: "enterprise", values: { plan: "Enterprise", requests_per_min: "1000", enforcement: "soft" }, deleted: false },
      // Added then deleted before sending (should cancel out!)
      { rowId: "temp-row", values: { plan: "Temp", requests_per_min: "5", enforcement: "hard" }, deleted: true },
    ],
  };

  const diff = structuredClone(core.computeTableDiff(initial, current));
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.changeCount, 3);
  assert.deepEqual(diff.edits, [
    { rowId: "pro-tier", col: "requests_per_min", from: "60", to: "120" },
  ]);
  assert.deepEqual(diff.added, [
    { rowId: "enterprise", values: { plan: "Enterprise", requests_per_min: "1000", enforcement: "soft" } },
  ]);
  assert.deepEqual(diff.deleted, [
    { rowId: "legacy-tier", values: { plan: "Legacy", requests_per_min: "10", enforcement: "soft" } },
  ]);

  const mdLines = core.formatTableDiffMarkdown([diff]).join("\n");
  assert.ok(mdLines.includes("## Table Edits (`rate-limits`)"));
  assert.ok(mdLines.includes("- Row `pro-tier` · `requests_per_min`: `60` → `120`"));
  assert.ok(mdLines.includes('- Added Row `enterprise`: `{ plan: "Enterprise", requests_per_min: 1000, enforcement: "soft" }`'));
  assert.ok(mdLines.includes('- Deleted Row `legacy-tier`: `{ plan: "Legacy", requests_per_min: 10, enforcement: "soft" }`'));
});

test("computeTableDiff reports hasChanges=false when edits are reverted", () => {
  const { core } = loadCoreAndDraw();
  const snap = {
    tableId: "flags",
    columns: ["name", "enabled"],
    rows: [{ rowId: "f1", values: { name: "dark_mode", enabled: "true" }, deleted: false }],
  };
  const diff = core.computeTableDiff(snap, JSON.parse(JSON.stringify(snap)));
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.changeCount, 0);
});

test("buildFeedbackPayload formats verdicts, table diffs, drawn shapes, pins, and text selections", () => {
  const { core } = loadCoreAndDraw();

  const tableDiff = core.computeTableDiff(
    {
      tableId: "rate-limits",
      columns: ["plan", "requests_per_min"],
      rows: [{ rowId: "pro-tier", values: { plan: "Pro", requests_per_min: "60" } }],
    },
    {
      tableId: "rate-limits",
      columns: ["plan", "requests_per_min"],
      rows: [{ rowId: "pro-tier", values: { plan: "Pro", requests_per_min: "120" } }],
    }
  );

  const { markdown, json } = core.buildFeedbackPayload({
    title: "Billing API v2",
    mode: "batch",
    sessionId: "abc123",
    itemLabels: { "test-auth-02": "Auth Middleware" },
    state: {
      verdicts: { "test-auth-02": "real-bug" },
      verdictLabels: { "test-auth-02": "Real bug" },
      comments: [
        {
          id: "c1",
          tag: "UX",
          text: "Move the CTA button above the fold on 390px screens.",
          target: {
            kind: "pin",
            itemId: "hero",
            itemLabel: "Hero Layout",
            targetLabel: "Mobile Screenshot",
            xPct: 42.5,
            yPct: 18,
            shapes: [{ type: "circle", cx: 42.5, cy: 18, rx: 8, ry: 6, color: "#ef4444" }],
          },
        },
        {
          id: "c2",
          tag: "Logic",
          text: "Split this into canary (5%) then full rollout.",
          target: {
            kind: "selection",
            itemId: "plan",
            itemLabel: "Plan",
            targetLabel: "Rollout Strategy",
            exactQuote: "migrate all tenants in a single window",
            prefix: "the orchestrator will ",
            suffix: " while draining",
          },
        },
      ],
    },
    tableDiffs: [tableDiff],
    pngMap: { c1: ".review-canvas/exports/20261218-pin-1.png" },
  });

  assert.equal(json.sessionId, "abc123");
  assert.ok(markdown.includes("# Live Review Feedback: Billing API v2"));
  assert.ok(markdown.includes("Mode: batch · Session: abc123"));
  assert.ok(markdown.includes("- **Auth Middleware** (`test-auth-02`): Real bug"));
  assert.ok(markdown.includes("- Row `pro-tier` · `requests_per_min`: `60` → `120`"));
  assert.ok(markdown.includes("PNG: `.review-canvas/exports/20261218-pin-1.png`"));
  assert.ok(markdown.includes("Drawn regions: `circle center=(42.5%,18%) rx=8% ry=6%`"));
  assert.ok(markdown.includes('selected quote: `"migrate all tenants in a single window"`'));
});
