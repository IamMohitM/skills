#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { findSessionMeta, listSessionMetas, startBridge, waitForFeedback } from "../server/bridge.mjs";
import { buildGenericReview, injectAnnotator } from "../server/inject.mjs";
import { startMcpStdioServer } from "../server/mcp.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const multiFlags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      let key;
      let val;
      if (eq !== -1) {
        key = arg.slice(2, eq);
        val = arg.slice(eq + 1);
      } else {
        key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          val = next;
          i++;
        } else {
          val = true;
        }
      }
      flags[key] = val;
      if (!multiFlags[key]) multiFlags[key] = [];
      multiFlags[key].push(val);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags, multiFlags };
}

function parseTabSpec(raw) {
  const str = String(raw || "").trim();
  const eq = str.indexOf("=");
  if (eq > 0 && !str.slice(0, eq).includes(path.sep)) {
    const label = str.slice(0, eq).trim();
    const filePath = str.slice(eq + 1).trim();
    if (filePath) return { label, path: filePath };
  }
  return str;
}

function printHelp() {
  console.log(`review-canvas — Live interactive review canvas for coding agents

Usage:
  review-canvas serve <artifact.html|dir> [artifact2.html ...] [options]
      --tab <label=file>  Add a labeled workspace tab (repeatable)
      --port <n>          Port to listen on (default: 0 = ephemeral)
      --host <addr>       Bind address (default: 127.0.0.1)
      --media-root <dir>  Workspace root allowed for /media/* (default: artifact dir)
      --state-dir <dir>   State directory (default: <media-root>/.review-canvas)
      --session <id>      Custom session ID
      --fps <n>           Default video FPS (default: 24)
      --tags <a,b,c>      Comma-separated comment tag presets
      --json              Print session metadata as JSON

  review-canvas add-tab <artifact.html> [options]
      --session <id>      Target running session ID (default: most recent)
      --state-dir <dir>   State directory (default: ./.review-canvas)
      --url <http://...>  Direct bridge URL
      --id <tab-id>       Optional stable tab ID
      --label <text>      Optional display label in the workspace tab bar
      --select            Switch open browsers to this tab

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

  review-canvas mcp
      Start the zero-dependency MCP stdio server (review_open, review_add_tab,
      review_wait, review_status, review_stop).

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

  const { positionals, flags, multiFlags } = parseArgs(rest);

  if (cmd === "mcp") {
    const { cleanup } = startMcpStdioServer();
    const shutdown = async () => {
      await cleanup();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  if (cmd === "serve") {
    const tabEntries = [];
    positionals.forEach((p) => tabEntries.push(parseTabSpec(p)));
    if (Array.isArray(multiFlags.tab)) {
      multiFlags.tab.forEach((t) => {
        if (typeof t === "string") tabEntries.push(parseTabSpec(t));
      });
    }
    if (typeof flags.tabs === "string") {
      flags.tabs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((t) => tabEntries.push(parseTabSpec(t)));
    }
    if (!tabEntries.length) {
      console.error("Error: `serve` requires <artifact.html|dir>");
      process.exit(1);
    }
    const tags = typeof flags.tags === "string" ? flags.tags.split(",").map((s) => s.trim()).filter(Boolean) : null;
    const bridge = await startBridge({
      artifactPath: tabEntries.length === 1 && typeof tabEntries[0] === "string" ? tabEntries[0] : null,
      artifactPaths: tabEntries.length > 1 || typeof tabEntries[0] === "object" ? tabEntries : null,
      mediaRoot: typeof flags["media-root"] === "string" ? flags["media-root"] : null,
      stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
      host: typeof flags.host === "string" ? flags.host : "127.0.0.1",
      port: flags.port ? Number(flags.port) : 0,
      sessionId: typeof flags.session === "string" ? flags.session : null,
      defaultFps: flags.fps ? Number(flags.fps) : 24,
      tags,
    });

    const tabs = bridge.getTabs();
    const info = {
      ok: true,
      url: bridge.url,
      port: bridge.port,
      sessionId: bridge.sessionId,
      artifactPath: bridge.artifactPath,
      artifactPaths: bridge.artifactPaths,
      tabs,
      mediaRoot: bridge.mediaRoot,
      stateDir: bridge.stateDir,
    };

    if (flags.json) {
      console.log(JSON.stringify(info));
    } else {
      console.log(`Live Studio running: ${bridge.url}`);
      console.log(`Session ID:          ${bridge.sessionId}`);
      if (tabs.length > 1) {
        console.log(`Workspace tabs (${tabs.length}):  ${tabs.map((t) => `${t.label} (${t.id})`).join(" · ")}`);
      } else {
        console.log(`Artifact:            ${bridge.artifactPath}`);
      }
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

  if (cmd === "add-tab") {
    const artifact = positionals[0];
    if (!artifact) {
      console.error("Error: `add-tab` requires <artifact.html>");
      process.exit(1);
    }
    let targetUrl = typeof flags.url === "string" ? flags.url : null;
    if (!targetUrl) {
      const meta = findSessionMeta({
        sessionId: typeof flags.session === "string" ? flags.session : null,
        stateDir: typeof flags["state-dir"] === "string" ? flags["state-dir"] : null,
      });
      if (!meta) {
        console.error("No matching review-canvas session found.");
        process.exit(1);
      }
      targetUrl = meta.url;
    }
    const res = await fetch(`${targetUrl.replace(/\/$/, "")}/api/tabs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: path.resolve(artifact),
        id: typeof flags.id === "string" ? flags.id : undefined,
        label: typeof flags.label === "string" ? flags.label : undefined,
        select: Boolean(flags.select),
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      console.error(`Failed to add tab: ${data.error || res.status}`);
      process.exit(1);
    }
    if (flags.json) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(`Added tab "${data.tab.label}" (${data.tab.id}) — total tabs: ${data.tabs.length}`);
    }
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
      let tabCount = Array.isArray(m.tabs) ? m.tabs.length : 1;
      try {
        const res = await fetch(`${m.url}/api/health`);
        if (res.ok) {
          alive = true;
          const h = await res.json();
          if (Array.isArray(h.tabs)) tabCount = h.tabs.length;
        }
      } catch (_) {}
      const suffix = tabCount > 1 ? ` [${tabCount} tabs]` : "";
      console.log(`${m.sessionId}  ${alive ? "ALIVE" : "STALE"}  ${m.url}  ${m.artifactPath}${suffix}`);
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
