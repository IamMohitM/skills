# review-canvas

Zero-dependency **Agent Skill, local Live Studio bridge & MCP server** that turns any coding agent (T3 Code, Claude Code, Codex, Cursor, or standalone CLI) into a real-time, bidirectional interactive review canvas.

Review and annotate:
- **Documents, plans, PRDs & code blocks** — click-to-pin, text-selection quoting, per-section verdicts
- **Images, videos, SVGs & visual diffs** — frame-accurate `<video>` pinning (HTTP `Range` streaming + frame-exact PNG export), Pointer-Events sketch modal (Brush, Circle, Box, Arrow, Pin), Before/After comparison slider
- **Generated test suites** — sticky pass/fail/skip filter bar, search, expandable failure traces, triage verdicts, 1-click **Comment & Send**
- **Editable tables** — inline typed cell editing (`text`, `number`, `select`), column sorting, filtering, add/soft-delete rows with Undo, and automatic cell-level diff tracking
- **Multi-page Live Studio workspaces** — serve multiple `.html` artifacts or a watched directory as instant workspace tabs (`Alt+1..9`), with per-tab state isolation, background SSE update indicators, and dynamic tab registration (`add-tab` / `POST /api/tabs`)
- **Appearance & color palettes** — built-in System/Light/Dark mode toggle + 6 curated editorial palettes (`Warm Paper`, `Studio Ink`, `Sage`, `Rose`, `Amber`, `Indigo`) persisted in `localStorage` with full host CSS-token compatibility
- **Zero-dependency MCP server** — optional stdio MCP wrapper (`review_open`, `review_add_tab`, `review_wait`, `review_status`, `review_stop`) alongside the CLI skill

---

## Requirements

- **Node.js ≥ 18**
- **Zero runtime `npm` dependencies**

---

## Quickstart

### 1. Run the All-in-One Showcase (Single or Multi-Tab Workspace)
Single artifact (includes document plan, interactive mockup, Before/After slider, real 30fps `<video>`, test suite, and editable table):
```bash
node bin/review-canvas.mjs serve examples/showcase.html --media-root examples
```

Multi-tab Live Studio workspace (or pass any directory of `.html` files):
```bash
node bin/review-canvas.mjs serve examples/showcase.html examples/api-contract.html --media-root examples
```

Open the printed `http://127.0.0.1:<port>` URL in your browser (or T3 Code preview tab).

In a second terminal (or agent background task), wait for feedback:
```bash
node bin/review-canvas.mjs wait --state-dir examples/.review-canvas
```
Add a comment, pin a `<video>` frame, edit a table cell, or draw on the mockup and click **Send to Agent** (or **Send now**). The `wait` command prints the structured Markdown + saved PNG paths to stdout and exits `0`.

Edit `examples/showcase.html` on disk and watch the open page hot-update via SSE without losing scroll position, filters, or unsent drafts (or highlight background tabs with an update dot).

### 2. Optional MCP Server Mode (Claude Code, Codex, Cursor, T3 Code)
Start the zero-dependency JSON-RPC 2.0 MCP server over stdio:
```bash
node bin/review-canvas.mjs mcp
```
Example MCP client config:
```json
{
  "mcpServers": {
    "review-canvas": {
      "command": "node",
      "args": ["/path/to/review-canvas/bin/review-canvas.mjs", "mcp"]
    }
  }
}
```
Exposed MCP tools:
- `review_open` — serve one or more `.html` files, a directory, raw HTML, or a JSON spec
- `review_add_tab` — dynamically add or update a tab in a running Live Studio session
- `review_wait` — block until user feedback arrives (returns structured Markdown + PNG paths)
- `review_status` — inspect active sessions, tabs, SSE clients, and inbox counts
- `review_stop` — gracefully shut down one or all Live Studio sessions

### 3. Standalone / Inline HTML Mode (`html_render` or `file://`)
Inject the self-contained runtime into any HTML file:
```bash
node bin/review-canvas.mjs inject examples/inline-t3.html --out /tmp/review-inline.html
```
When opened without a live bridge, the toolbar automatically adapts to **Copy for AI** (with a fallback Markdown modal if clipboard access is blocked) and client-side **Export PNG Sheet**.

### 4. Build from JSON Spec
```bash
node bin/review-canvas.mjs build spec.json --out review.html
```

---

## CLI Reference

| Command | Description |
|---|---|
| `review-canvas serve <artifact.html\|dir> [artifact2.html ...] [--tab label=file] [--port 0] [--media-root <dir>] [--session <id>] [--json]` | Start Live Studio HTTP + SSE + Range media bridge (single page or multi-tab workspace) |
| `review-canvas add-tab <artifact.html> [--session <id>] [--state-dir <dir>] [--id <id>] [--label <text>] [--select]` | Dynamically add or update a tab in a running Live Studio workspace |
| `review-canvas wait [--session <id>] [--state-dir <dir>] [--timeout <sec>] [--json]` | Block until next feedback payload arrives, print Markdown + PNG paths, exit `0` |
| `review-canvas inject <input.html> [--out <file.html>] [--review-id <id>] [--tags a,b]` | Idempotently inject self-contained runtime for inline/offline use |
| `review-canvas build <spec.json> [--out <file.html>] [--no-inject]` | Generate a semantic review HTML document from a compact JSON spec |
| `review-canvas mcp` | Start the zero-dependency MCP stdio server |
| `review-canvas status [--state-dir <dir>]` | List active sessions, workspace tabs, and verify health |
| `review-canvas stop [--session <id>] [--state-dir <dir>]` | Gracefully stop a running bridge server |

---

## Using as an Agent Skill

Install from [`IamMohitM/skills`](https://github.com/IamMohitM/skills) or point your agent's skills directory at `skills/review-canvas` (which contains [`SKILL.md`](SKILL.md)):

```bash
npx skills add IamMohitM/skills --skill review-canvas
```

- **T3 Code**: copy or symlink into your T3 skills folder; use `preview_open` for Live Studio or `html_render` for inline mode.
- **Claude Code / Codex**: symlink into `.claude/skills/review-canvas` or `.agents/skills/review-canvas` (or register `review-canvas mcp` as an MCP server).

---

## Development & Tests

```bash
# Bundle runtime/* into dist/annotator.bundle.html
npm run bundle

# Run automated unit, MCP, video Range, and headless Chrome E2E tests (node:test)
npm test

# Launch multi-tab showcase locally
npm run showcase:multi
```

## License

MIT
