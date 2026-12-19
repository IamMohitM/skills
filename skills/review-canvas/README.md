# review-canvas

Zero-dependency **Agent Skill + local Live Studio bridge** that turns any coding agent (T3 Code, Claude Code, Codex, or standalone CLI) into a real-time, bidirectional interactive review canvas.

Review and annotate:
- **Documents, plans, PRDs & code blocks** — click-to-pin, text-selection quoting, per-section verdicts
- **Images, videos, SVGs & visual diffs** — frame-accurate `<video>` pinning, Pointer-Events sketch modal (Brush, Circle, Box, Arrow, Pin), Before/After comparison slider, automatic annotated PNG export
- **Generated test suites** — sticky pass/fail/skip filter bar, search, expandable failure traces, triage verdicts, 1-click **Comment & Send**
- **Editable tables** — inline typed cell editing (`text`, `number`, `select`), column sorting, filtering, add/soft-delete rows with Undo, and automatic cell-level diff tracking
- **Appearance & color palettes** — built-in System/Light/Dark mode toggle + 6 curated editorial palettes (`Warm Paper`, `Studio Ink`, `Sage`, `Rose`, `Amber`, `Indigo`) persisted in `localStorage` with full host CSS-token compatibility

---

## Requirements

- **Node.js ≥ 18**
- **Zero runtime `npm` dependencies**

---

## Quickstart

### 1. Run the All-in-One Showcase
```bash
node bin/review-canvas.mjs serve examples/showcase.html --media-root examples
```
Open the printed `http://127.0.0.1:<port>` URL in your browser (or T3 Code preview tab).

In a second terminal (or agent background task), wait for feedback:
```bash
node bin/review-canvas.mjs wait --state-dir examples/.review-canvas
```
Add a comment, edit a table cell, or draw on the mockup and click **Send to Agent** (or **Send now**). The `wait` command prints the structured Markdown + saved PNG paths to stdout and exits `0`.

Edit `examples/showcase.html` on disk and watch the open page hot-update via SSE without losing scroll position, filters, or unsent drafts.

### 2. Standalone / Inline HTML Mode (`html_render` or `file://`)
Inject the self-contained runtime into any HTML file:
```bash
node bin/review-canvas.mjs inject examples/inline-t3.html --out /tmp/review-inline.html
```
When opened without a live bridge, the toolbar automatically adapts to **Copy for AI** (with a fallback Markdown modal if clipboard access is blocked) and client-side **Export PNG Sheet**.

### 3. Build from JSON Spec
```bash
node bin/review-canvas.mjs build spec.json --out review.html
```

---

## CLI Reference

| Command | Description |
|---|---|
| `review-canvas serve <artifact.html> [--port 0] [--media-root <dir>] [--session <id>] [--json]` | Start Live Studio HTTP + SSE + Range media bridge |
| `review-canvas wait [--session <id>] [--state-dir <dir>] [--timeout <sec>] [--json]` | Block until next feedback payload arrives, print Markdown + PNG paths, exit `0` |
| `review-canvas inject <input.html> [--out <file.html>] [--review-id <id>] [--tags a,b]` | Idempotently inject self-contained runtime for inline/offline use |
| `review-canvas build <spec.json> [--out <file.html>] [--no-inject]` | Generate a semantic review HTML document from a compact JSON spec |
| `review-canvas status [--state-dir <dir>]` | List active sessions and check `/api/health` |
| `review-canvas stop [--session <id>] [--state-dir <dir>]` | Gracefully stop a running bridge server |

---

## Using as an Agent Skill

Install from [`IamMohitM/skills`](https://github.com/IamMohitM/skills) or point your agent's skills directory at `skills/review-canvas` (which contains [`SKILL.md`](SKILL.md)):

```bash
npx skills add IamMohitM/skills --skill review-canvas
```

- **T3 Code**: copy or symlink into your T3 skills folder; use `preview_open` for Live Studio or `html_render` for inline mode.
- **Claude Code / Codex**: symlink into `.claude/skills/review-canvas` or `.agents/skills/review-canvas`.

---

## Development & Tests

```bash
# Bundle runtime/* into dist/annotator.bundle.html
npm run bundle

# Run automated test suite (node:test)
npm test
```

## License

MIT
