# skills

A collection of open-source Agent Skills for T3 Code, Claude Code, Codex, and compatible coding agents.

## Available Skills

| Skill | Description | Path |
|---|---|---|
| [**review-canvas**](skills/review-canvas/README.md) | Zero-dependency live interactive review canvas & local HTTP/SSE bridge for documents, plans, media/visual diffs, SVG sketching, test suites, and editable tables. | [`skills/review-canvas`](skills/review-canvas) |

## Install

Install all skills or a specific skill using the [`skills`](https://skills.sh) CLI:

```bash
# Install review-canvas
npx skills add IamMohitM/skills --skill review-canvas

# Or install all skills in this repository
npx skills add IamMohitM/skills
```

Or clone and symlink directly into your agent's skills directory:

```bash
git clone https://github.com/IamMohitM/skills.git
ln -s "$PWD/skills/skills/review-canvas" ~/.claude/skills/review-canvas
```

## Quickstart: `review-canvas`

```bash
cd skills/review-canvas
npm run showcase
```

Run tests:

```bash
cd skills/review-canvas
npm run bundle && npm test
```

## License

MIT
