---
name: review-canvas
description: Turn any coding agent into a real-time, bidirectional interactive review canvas for documents, plans, PRDs, images/videos/visual diffs, generated test suites, and editable tables. Use when presenting artifacts that benefit from pin/text-selection commenting, freehand drawing, test triage, multi-tab workspace reviews, or inline table editing with instant round-trip feedback.
---

# review-canvas — Live Interactive Review Artifact Skill

Use `review-canvas` whenever the user should review, annotate, draw on, triage, or edit structured output — plans, PRDs, code diffs, UI screenshots/videos, generated test results, multi-artifact review workspaces, or editable configuration tables.

## 1. Choose the Right Operating Mode

| Use **Live Studio Mode** (local bridge or MCP) when... | Use **Inline / Static Mode** (`html_render` or standalone `.html`) when... |
|---|---|
| Multi-turn review where the user clicks **Send to Agent** and sees live updates without leaving the page | Quick single-turn review inside a T3 Code reply (`html_render`) or shareable offline HTML file |
| Reviewing multiple related artifacts side by side in workspace tabs (e.g. Plan + API Contract + QA Suite) | Content + runtime fits comfortably under T3's 512 KB `html_render` cap (runtime is ~182 KB) |
| Artifacts include `<video>` scrubbing, large image galleries, or annotated PNG exports | User does not need a localhost server |

---

## 2. Live Studio Workflow (Bidirectional Agent Loop)

1. **Author semantic HTML** (content only — keep it tiny; the bridge injects the runtime automatically) to one or more files such as `.review-canvas/plan.html` and `.review-canvas/api.html` (or a directory `.review-canvas/pages/`).
2. **Start the local bridge** in the background (zero `npm` dependencies, Node ≥ 18):
   ```bash
   # Single artifact
   node <skill-dir>/bin/review-canvas.mjs serve .review-canvas/review.html --media-root <workspace> --json

   # Multi-tab workspace (multiple files or a watched directory)
   node <skill-dir>/bin/review-canvas.mjs serve .review-canvas/plan.html .review-canvas/api.html --media-root <workspace> --json
   ```
   Read `url`, `port`, `sessionId`, `tabs`, and `stateDir` from stdout.
   - To add or update tabs dynamically in a running session:
     ```bash
     node <skill-dir>/bin/review-canvas.mjs add-tab .review-canvas/tests.html --session <sessionId> --state-dir <stateDir> --label "QA Suite" --select
     ```
   - **MCP clients** with `review-canvas mcp` registered can call `review_open`, `review_add_tab`, `review_wait`, `review_status`, and `review_stop` directly.
3. **Open the live canvas**:
   - In **T3 Code**: call `preview_open` with `target: { kind: "environment-port", port }` (or `url`).
   - In **Claude Code / Codex / terminal**: print the `http://127.0.0.1:<port>` URL for the user to open in their browser.
4. **Arm the background feedback waiter** (non-blocking — the user can still chat normally):
   ```bash
   node <skill-dir>/bin/review-canvas.mjs wait --session <sessionId> --state-dir <stateDir>
   ```
   Leave this running as a background task. Do **not** poll in a loop.
5. **Handle wakeup**:
   - When the user clicks **Send now** or **Send to Agent**, `wait` prints structured Markdown (active workspace tab, verdicts, table cell diffs, pinned/selected comments, drawn shape descriptions, and saved PNG paths under `.review-canvas/exports/`) and exits `0`.
   - Inspect any referenced `.review-canvas/exports/*.png` files with your image viewer tool if needed.
   - Apply the requested changes to the codebase and rewrite the target `.html` file on disk — SSE pushes the update to the open canvas automatically (preserving scroll position, active filters, and unsent drafts, or showing an update dot on background tabs).
   - Re-arm `review-canvas wait` if the review is ongoing, or stop the server with `review-canvas stop --session <sessionId> --state-dir <stateDir>` when finished.

---

## 3. Inline / Static Mode (`html_render` or Standalone `.html`)

1. Write semantic HTML **without** setting `height: 100%`, `vh` units, or a page background color on `html`/`body` (for T3 `html_render` compatibility).
2. Inject the self-contained runtime idempotently:
   ```bash
   node <skill-dir>/bin/review-canvas.mjs inject draft.html --out review-inline.html
   ```
3. Pass the injected HTML to `html_render` (or open `review-inline.html` directly). Without a live bridge, the toolbar automatically switches to **Copy for AI** with a clipboard-blocked modal fallback.

---

## 4. Semantic HTML Block Contract

Write clean HTML using these `data-*` attributes; the runtime discovers and upgrades every block automatically:

### A. Documents, Plans & Code (`[data-review-item]`)
```html
<section data-review-item="rollout-plan" data-review-label="Plan · Rollout Strategy">
  <h2>Rollout Strategy</h2>
  <p>Select any text to comment with quote context, or press C to pin any block.</p>
</section>
```
- Optional `data-review-verdicts="Approve,Needs tweaks,Reject"` to customize per-section verdict buttons.
- Optional `data-review-target="Custom label"` on any child element.

### B. Media, Videos & Before/After Visual Diffs
```html
<figure data-review-target="Mobile Checkout (390px)">
  <img src="/media/screenshots/checkout.png" alt="Mobile Checkout" />
  <figcaption>Click in Draw mode (D) to sketch circles, boxes, arrows, or freehand marks.</figcaption>
</figure>

<figure data-review-fps="30" data-review-target="Animation Preview">
  <video src="/media/renders/preview.mp4" controls muted playsinline></video>
</figure>

<div data-review-compare="hero-diff" data-before-label="Before" data-after-label="After">
  <img src="/media/before.png" alt="Before" />
  <img src="/media/after.png" alt="After" />
</div>
```
- Serve workspace files via `/media/<relative-path>` (supports HTTP `Range` for `<video>` seeking and untainted frame-accurate canvas PNG exports).
- Add `data-review-drag="true"` on any custom draggable widget so Pin mode does not hijack pointer drags.

### C. Generated Test Suites (`[data-review-tests]`)
```html
<section data-review-tests="auth-suite" data-review-item="auth-suite" data-review-label="Auth Test Suite">
  <article data-test-case="test-auth-02" data-status="fail" data-review-label="Auth Middleware">
    <strong class="test-title">rejects revoked API keys within 5s</strong>
    <div data-test-details>
      <pre>AssertionError: Expected 401, received 200</pre>
    </div>
  </article>
</section>
```
- `data-status`: `pass` | `fail` | `skip`.
- Runtime adds a sticky summary/filter/search bar, expandable failure traces, triage verdicts (`Real bug`, `Update test`, `Flaky`, `Verified`), and 1-click **Comment & Send**.

### D. Editable Tables (`table[data-review-table]`)
```html
<table data-review-table="rate-limits" data-editable="true">
  <thead>
    <tr>
      <th data-col="plan" data-type="text">Plan</th>
      <th data-col="requests_per_min" data-type="number">Req / Min</th>
      <th data-col="enforcement" data-type="select" data-options="hard,soft,shadow">Enforcement</th>
    </tr>
  </thead>
  <tbody>
    <tr data-row-id="pro-tier"><td>Pro</td><td>60</td><td>hard</td></tr>
  </tbody>
</table>
```
- Supports click-to-edit cells, column sorting, quick filtering, `+ Add row`, soft-delete with `Undo`, and automatic diff tracking (only modified, added, or deleted rows are emitted in the feedback payload).

---

## 5. Theme & Responsive Safety Rules

- Always style custom artifact sections with CSS variables (`--background`, `--foreground`, `--card`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--radius`, `--font-sans`, `--font-mono`) plus light/dark fallbacks.
- Prefer `var(--background, var(--rc-fb-bg, ...))` (and matching `--rc-fb-*` fallbacks) so custom artifacts automatically respond to the runtime's built-in Light/Dark/System & 6-palette Appearance switcher without clashing with host CSS tokens.
- Never use `height: 100%` or `vh` units on `html` or `body`.
- Keep interactive layouts fluid from `360px` (mobile / narrow split-pane) up to wide desktop screens.
