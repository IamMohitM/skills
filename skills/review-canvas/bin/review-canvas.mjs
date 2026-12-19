#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { startBridge, waitForFeedback, findSessionMeta, listSessionMetas } from "../server/bridge.mjs";
import { buildGenericReview, injectAnnotator } from "../server/inject.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function printHelp() {
  console.log(`review-canvas — Live interactive review canvas for coding agents

Usage:
  review-canvas serve <artifact.html> [options]
      --port <n>          Port to listen on (default: 0 = ephemeral)
      --host <addr>       Bind address (default: 127.0.0.1)
      --media-root <dir>  Workspace root allowed for /media/* (default: artifact dir)
      --state-dir <dir>   State directory (default: <media-root>/.review-canvas)
      --session <id>      Custom session ID
      --fps <n>           Default video FPS (default: 24)
      --tags <a,b,c>      Comma-separated comment tag presets
      --json              Print session metadata as JSON

  review-canvas wait [options]
      --session <id>      Session ID (default: most recent active session)
      --url <http://...>  Direct bridge URL
      --state-dir <dir>   State directory (default: ./.review-canvas)
      --timeout <sec>     Optional timeout in seconds (default: wait until feedback)
      --json              Print raw JSON payload instead of formatted Markdown

  review-canvas inject <input.html> [options]
      --out <file.html>   Output path (default: overwrite input)
      --review-id <id>    Review storage key identifier
      --fps <n>           Default video FPS (default: 24)
      --tags <a,b,c>      Comma-separated comment tag presets

  review-canvas build <spec.json> [--out <output.html>] [--no-inject]
      Build a semantic review HTML page from a JSON spec.

  review-canvas status [--state-dir <dir>]
      List active sessions and verify health.

  review-canvas stop [--session <id>] [--state-dir <dir>]
      Shut down an active bridge server.
`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return;
  }

  const { positionals, flags } = parseArgs(rest);

  if (cmd === "serve") {
    const artifact = positionals[0];
    if (!artifact) {
      console.error("Error: `serve` requires <artifact.html>");
      process.exit(1);
    }
    const tags = typeof flags.tags === "string" ? flags.tags.split(",").map((s) => s.trim()).filter(Boolean) : null;
    const bridge = await startBridge({
      artifactPath: artifact,
      mediaRoot: typeof flags["media-root"] === "string" ? flags["media-root"] : null,
      stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
      host: typeof flags.host === "string" ? flags.host : "127.0.0.1",
      port: flags.port ? Number(flags.port) : 0,
      sessionId: typeof flags.session === "string" ? flags.session : null,
      defaultFps: flags.fps ? Number(flags.fps) : 24,
      tags,
    });

    const info = {
      ok: true,
      url: bridge.url,
      port: bridge.port,
      sessionId: bridge.sessionId,
      artifactPath: bridge.artifactPath,
      mediaRoot: bridge.mediaRoot,
      stateDir: bridge.stateDir,
    };

    if (flags.json) {
      console.log(JSON.stringify(info));
    } else {
      console.log(`Live Studio running: ${bridge.url}`);
      console.log(`Session ID:          ${bridge.sessionId}`);
      console.log(`Artifact:            ${bridge.artifactPath}`);
      console.log(`Media root:          ${bridge.mediaRoot}`);
      console.log(`Wait command:        review-canvas wait --session ${bridge.sessionId} --state-dir "${bridge.stateDir}"`);
    }

    const shutdown = async () => {
      await bridge.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  if (cmd === "wait") {
    const timeoutMs = flags.timeout ? Math.round(Number(flags.timeout) * 1000) : 0;
    const entry = await waitForFeedback({
      sessionId: typeof flags.session === "string" ? flags.session : null,
      stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
      url: typeof flags.url === "string" ? flags.url : null,
      timeoutMs,
      after: flags.after != null ? Number(flags.after) : null,
    });
    if (!entry) {
      process.exit(2);
    }
    if (flags.json) {
      console.log(JSON.stringify(entry, null, 2));
    } else {
      process.stdout.write(entry.markdown);
      if (entry.savedPngs && entry.savedPngs.length) {
        console.log("\nSaved annotated PNGs:");
        entry.savedPngs.forEach((p) => console.log(`- ${p}`));
      }
    }
    return;
  }

  if (cmd === "inject") {
    const input = positionals[0];
    if (!input) {
      console.error("Error: `inject` requires <input.html>");
      process.exit(1);
    }
    const inputPath = path.resolve(input);
    const outPath = typeof flags.out === "string" ? path.resolve(flags.out) : inputPath;
    const tags = typeof flags.tags === "string" ? flags.tags.split(",").map((s) => s.trim()).filter(Boolean) : null;
    const src = fs.readFileSync(inputPath, "utf8");
    const updated = injectAnnotator(src, {
      reviewId: typeof flags["review-id"] === "string" ? flags["review-id"] : path.basename(inputPath, path.extname(inputPath)),
      defaultFps: flags.fps ? Number(flags.fps) : 24,
      tags,
    });
    fs.writeFileSync(outPath, updated, "utf8");
    console.log(`Injected review-canvas runtime into ${outPath}`);
    return;
  }

  if (cmd === "build") {
    const specFile = positionals[0];
    if (!specFile) {
      console.error("Error: `build` requires <spec.json>");
      process.exit(1);
    }
    const spec = JSON.parse(fs.readFileSync(path.resolve(specFile), "utf8"));
    if (flags["no-inject"]) spec.inject = false;
    const html = buildGenericReview(spec);
    if (typeof flags.out === "string") {
      const outPath = path.resolve(flags.out);
      fs.writeFileSync(outPath, html, "utf8");
      console.log(`Built review artifact: ${outPath}`);
    } else {
      process.stdout.write(html);
    }
    return;
  }

  if (cmd === "status") {
    const metas = listSessionMetas({
      stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
    });
    if (!metas.length) {
      console.log("No active review-canvas sessions.");
      return;
    }
    for (const m of metas) {
      let alive = false;
      try {
        const res = await fetch(`${m.url}/api/health`);
        alive = res.ok;
      } catch (_) {}
      console.log(`${m.sessionId}  ${alive ? "ALIVE" : "STALE"}  ${m.url}  ${m.artifactPath}`);
    }
    return;
  }

  if (cmd === "stop") {
    const meta = findSessionMeta({
      sessionId: typeof flags.session === "string" ? flags.session : null,
      stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
    });
    if (!meta) {
      console.error("No matching review-canvas session found.");
      process.exit(1);
    }
    try {
      await fetch(`${meta.url}/api/shutdown`, { method: "POST" });
      console.log(`Stopped session ${meta.sessionId} (${meta.url})`);
    } catch (err) {
      console.error(`Failed to stop session ${meta.sessionId}: ${err.message}`);
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
