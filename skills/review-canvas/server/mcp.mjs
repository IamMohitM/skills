import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findSessionMeta, listSessionMetas, startBridge, waitForFeedback } from "./bridge.mjs";
import { buildGenericReview } from "./inject.mjs";

const SERVER_INFO = {
  name: "review-canvas",
  version: "0.2.0",
};

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "review_open",
    description:
      "Start a Live Studio review-canvas session for one or more HTML artifacts, a directory of HTML artifacts, raw semantic HTML, or a JSON review spec. Returns the local URL, sessionId, and workspace tabs.",
    inputSchema: {
      type: "object",
      properties: {
        artifactPath: {
          type: "string",
          description: "Path to an HTML artifact file or a directory of HTML artifacts.",
        },
        artifacts: {
          type: "array",
          description: "Multiple HTML artifact file paths or { path, id?, label? } tab objects for a multi-tab workspace.",
          items: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  path: { type: "string" },
                  id: { type: "string" },
                  label: { type: "string" },
                },
                required: ["path"],
              },
            ],
          },
        },
        html: {
          type: "string",
          description: "Optional semantic HTML content to write into the session workspace and serve immediately.",
        },
        spec: {
          type: "object",
          description: "Optional review-canvas JSON spec (title, subtitle, items[]) to generate semantic HTML and serve.",
        },
        title: {
          type: "string",
          description: "Optional filename/tab slug hint when providing raw html.",
        },
        mediaRoot: {
          type: "string",
          description: "Workspace root directory allowed for /media/* streaming.",
        },
        stateDir: {
          type: "string",
          description: "Directory for sessions, inbox.jsonl, and PNG exports (default: <mediaRoot>/.review-canvas).",
        },
        sessionId: {
          type: "string",
          description: "Optional custom session ID.",
        },
        port: {
          type: "integer",
          description: "Port to listen on (default: 0 = ephemeral).",
        },
        defaultFps: {
          type: "number",
          description: "Default video FPS for frame-accurate pinning (default: 24).",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional custom comment tag presets.",
        },
      },
    },
  },
  {
    name: "review_add_tab",
    description:
      "Add or update an artifact tab in a running Live Studio workspace. Open browsers receive the tab list and content update over SSE immediately.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Target session ID (defaults to latest active session)." },
        stateDir: { type: "string", description: "State directory for looking up external sessions." },
        path: { type: "string", description: "Path to an HTML file to add or update as a tab." },
        html: { type: "string", description: "Raw semantic HTML content for the tab." },
        spec: { type: "object", description: "JSON review spec to render into semantic HTML for this tab." },
        id: { type: "string", description: "Optional stable tab ID." },
        label: { type: "string", description: "Optional display label in the workspace tab bar." },
        select: { type: "boolean", description: "If true, switch open browsers to this tab." },
      },
    },
  },
  {
    name: "review_wait",
    description:
      "Wait for the next user feedback submission from a Live Studio session. Returns structured Markdown feedback (verdicts, table diffs, comments, drawn regions) and any saved annotated PNG paths.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Session ID (defaults to most recent active session)." },
        stateDir: { type: "string", description: "State directory for looking up external sessions." },
        timeoutSec: { type: "number", description: "Optional timeout in seconds (0 or omitted = wait until feedback)." },
        afterSeq: { type: "integer", description: "Optional sequence cursor to wait after." },
      },
    },
  },
  {
    name: "review_status",
    description: "List active review-canvas Live Studio sessions, connected SSE clients, workspace tabs, and inbox counts.",
    inputSchema: {
      type: "object",
      properties: {
        stateDir: { type: "string", description: "Optional state directory to inspect." },
      },
    },
  },
  {
    name: "review_stop",
    description: "Gracefully stop one or all running review-canvas Live Studio sessions.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Session ID to stop (defaults to most recent active session)." },
        stateDir: { type: "string", description: "Optional state directory for external sessions." },
        all: { type: "boolean", description: "Stop all sessions managed by this MCP server." },
      },
    },
  },
];

function slugify(s, fallback = "review") {
  return (
    String(s || fallback)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || fallback
  );
}

export function createMcpRuntime() {
  const managedBridges = new Map();
  let lastSessionId = null;

  const resolveManagedOrExternalUrl = ({ sessionId = null, stateDir = null } = {}) => {
    const sid = sessionId || lastSessionId;
    if (sid && managedBridges.has(sid)) {
      const b = managedBridges.get(sid);
      return { bridge: b, url: b.url, sessionId: b.sessionId, stateDir: b.stateDir };
    }
    if (!sessionId && managedBridges.size > 0) {
      const last = Array.from(managedBridges.values()).pop();
      return { bridge: last, url: last.url, sessionId: last.sessionId, stateDir: last.stateDir };
    }
    const meta = findSessionMeta({ sessionId: sessionId || null, stateDir: stateDir || null });
    if (meta) {
      return { bridge: null, url: meta.url, sessionId: meta.sessionId, stateDir: meta.stateDir };
    }
    return null;
  };

  const callTool = async (name, args = {}) => {
    if (name === "review_open") {
      const mediaRoot = args.mediaRoot ? path.resolve(String(args.mediaRoot)) : process.cwd();
      const stateDir = args.stateDir
        ? path.resolve(String(args.stateDir))
        : path.join(mediaRoot, ".review-canvas");

      let artifactPath = args.artifactPath || null;
      let artifactPaths = Array.isArray(args.artifacts) && args.artifacts.length ? args.artifacts : null;

      if (!artifactPath && !artifactPaths) {
        const htmlContent =
          typeof args.html === "string"
            ? args.html
            : args.spec && typeof args.spec === "object"
              ? buildGenericReview({ ...args.spec, inject: false })
              : null;
        if (!htmlContent) {
          throw new Error("review_open requires one of: artifactPath, artifacts, html, or spec.");
        }
        const tabsDir = path.join(stateDir, "tabs");
        fs.mkdirSync(tabsDir, { recursive: true });
        const slug = slugify(args.title || (args.spec && args.spec.title) || "review", "review");
        const outFile = path.join(tabsDir, `${slug}-${crypto.randomBytes(2).toString("hex")}.html`);
        fs.writeFileSync(outFile, htmlContent, "utf8");
        artifactPath = outFile;
      }

      const bridge = await startBridge({
        artifactPath,
        artifactPaths,
        mediaRoot: args.mediaRoot || (artifactPath && !args.html && !args.spec ? null : mediaRoot),
        stateDir: args.stateDir || (args.html || args.spec ? stateDir : null),
        port: args.port != null ? Number(args.port) : 0,
        sessionId: args.sessionId || null,
        defaultFps: args.defaultFps != null ? Number(args.defaultFps) : 24,
        tags: Array.isArray(args.tags) ? args.tags : null,
      });

      managedBridges.set(bridge.sessionId, bridge);
      lastSessionId = bridge.sessionId;

      const payload = {
        ok: true,
        url: bridge.url,
        port: bridge.port,
        sessionId: bridge.sessionId,
        artifactPath: bridge.artifactPath,
        mediaRoot: bridge.mediaRoot,
        stateDir: bridge.stateDir,
        tabs: bridge.getTabs(),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    }

    if (name === "review_add_tab") {
      const resolved = resolveManagedOrExternalUrl({
        sessionId: args.sessionId,
        stateDir: args.stateDir,
      });
      if (!resolved) {
        throw new Error("No active review-canvas session found. Call review_open first.");
      }

      const htmlContent =
        typeof args.html === "string"
          ? args.html
          : args.spec && typeof args.spec === "object"
            ? buildGenericReview({ ...args.spec, inject: false })
            : null;

      if (!args.path && !htmlContent) {
        throw new Error("review_add_tab requires one of: path, html, or spec.");
      }

      if (resolved.bridge) {
        const tab = resolved.bridge.addTab({
          filePath: args.path || null,
          html: htmlContent,
          id: args.id || null,
          label: args.label || null,
          select: Boolean(args.select),
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: true,
                  sessionId: resolved.sessionId,
                  tabId: tab.id,
                  label: tab.label,
                  tabs: resolved.bridge.getTabs(),
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const res = await fetch(`${resolved.url.replace(/\/$/, "")}/api/tabs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: args.path || undefined,
          html: htmlContent || undefined,
          id: args.id || undefined,
          label: args.label || undefined,
          select: Boolean(args.select),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `Failed to add tab (HTTP ${res.status})`);
      }
      return {
        content: [{ type: "text", text: JSON.stringify(json, null, 2) }],
      };
    }

    if (name === "review_wait") {
      const resolved = resolveManagedOrExternalUrl({
        sessionId: args.sessionId,
        stateDir: args.stateDir,
      });
      if (!resolved) {
        throw new Error("No active review-canvas session found. Call review_open first.");
      }
      const timeoutMs = args.timeoutSec ? Math.round(Number(args.timeoutSec) * 1000) : 0;
      const entry = await waitForFeedback({
        url: resolved.url,
        timeoutMs,
        after: args.afterSeq != null ? Number(args.afterSeq) : null,
      });
      if (!entry) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: true, timedOut: true, sessionId: resolved.sessionId }),
            },
          ],
        };
      }

      const parts = [entry.markdown.trimEnd()];
      if (entry.savedPngs && entry.savedPngs.length) {
        parts.push("", "Saved annotated PNGs:", ...entry.savedPngs.map((p) => `- ${p}`));
      }
      return {
        content: [{ type: "text", text: parts.join("\n") + "\n" }],
      };
    }

    if (name === "review_status") {
      const seen = new Set();
      const sessions = [];

      for (const b of managedBridges.values()) {
        seen.add(b.sessionId);
        let health = null;
        try {
          const r = await fetch(`${b.url}/api/health`);
          if (r.ok) health = await r.json();
        } catch (_) {}
        sessions.push({
          sessionId: b.sessionId,
          managed: true,
          alive: Boolean(health && health.ok),
          url: b.url,
          tabs: (health && health.tabs) || b.getTabs(),
          clients: health ? health.clients : 0,
          inboxCount: health ? health.inboxCount : 0,
          stateDir: b.stateDir,
        });
      }

      for (const meta of listSessionMetas({ stateDir: args.stateDir || null })) {
        if (seen.has(meta.sessionId)) continue;
        let health = null;
        try {
          const r = await fetch(`${meta.url}/api/health`);
          if (r.ok) health = await r.json();
        } catch (_) {}
        sessions.push({
          sessionId: meta.sessionId,
          managed: false,
          alive: Boolean(health && health.ok),
          url: meta.url,
          tabs: (health && health.tabs) || meta.tabs || [],
          clients: health ? health.clients : 0,
          inboxCount: health ? health.inboxCount : 0,
          stateDir: meta.stateDir,
        });
      }

      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, sessions }, null, 2) }],
      };
    }

    if (name === "review_stop") {
      if (args.all) {
        const stopped = [];
        for (const [sid, b] of Array.from(managedBridges.entries())) {
          await b.close();
          managedBridges.delete(sid);
          stopped.push(sid);
        }
        lastSessionId = null;
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, stopped }) }],
        };
      }

      const resolved = resolveManagedOrExternalUrl({
        sessionId: args.sessionId,
        stateDir: args.stateDir,
      });
      if (!resolved) {
        throw new Error("No matching review-canvas session found.");
      }

      if (resolved.bridge) {
        await resolved.bridge.close();
        managedBridges.delete(resolved.sessionId);
        if (lastSessionId === resolved.sessionId) {
          const keys = Array.from(managedBridges.keys());
          lastSessionId = keys.length ? keys[keys.length - 1] : null;
        }
      } else {
        const res = await fetch(`${resolved.url.replace(/\/$/, "")}/api/shutdown`, { method: "POST" });
        if (!res.ok) throw new Error(`Failed to stop session ${resolved.sessionId} (HTTP ${res.status})`);
      }

      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, stopped: resolved.sessionId }) }],
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  };

  const handleMessage = async (msg) => {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return {
        jsonrpc: "2.0",
        id: msg && msg.id != null ? msg.id : null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    if (method === "initialize") {
      const requested = params && typeof params.protocolVersion === "string" ? params.protocolVersion : null;
      const protocolVersion =
        requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOLS },
      };
    }

    if (method === "tools/call") {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      try {
        const result = await callTool(toolName, toolArgs);
        return { jsonrpc: "2.0", id, result };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: err.message || String(err) }],
            isError: true,
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };

  const closeAll = async () => {
    for (const b of Array.from(managedBridges.values())) {
      try {
        await b.close();
      } catch (_) {}
    }
    managedBridges.clear();
  };

  return { handleMessage, callTool, closeAll, tools: TOOLS };
}

export function startMcpStdioServer({ input = process.stdin, output = process.stdout } = {}) {
  const runtime = createMcpRuntime();
  let buf = Buffer.alloc(0);
  let useContentLengthFraming = false;

  const writeResponse = (obj) => {
    if (!obj) return;
    const payload = JSON.stringify(obj);
    if (useContentLengthFraming) {
      const len = Buffer.byteLength(payload, "utf8");
      output.write(`Content-Length: ${len}\r\n\r\n${payload}`);
    } else {
      output.write(payload + "\n");
    }
  };

  const dispatchRaw = (rawJson) => {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (_) {
      writeResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    Promise.resolve(runtime.handleMessage(parsed))
      .then((resp) => {
        if (resp) writeResponse(resp);
      })
      .catch((err) => {
        writeResponse({
          jsonrpc: "2.0",
          id: parsed && parsed.id != null ? parsed.id : null,
          error: { code: -32603, message: err.message || "Internal error" },
        });
      });
  };

  const drainBuffer = () => {
    while (buf.length > 0) {
      // Check for Content-Length header framing
      const headStr = buf.subarray(0, Math.min(buf.length, 64)).toString("utf8");
      if (/^Content-Length:\s*\d+/i.test(headStr)) {
        useContentLengthFraming = true;
        const sepIdx = buf.indexOf("\r\n\r\n");
        if (sepIdx === -1) return;
        const headerText = buf.subarray(0, sepIdx).toString("utf8");
        const m = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!m) {
          buf = buf.subarray(sepIdx + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = sepIdx + 4;
        if (buf.length < bodyStart + len) return;
        const body = buf.subarray(bodyStart, bodyStart + len).toString("utf8");
        buf = buf.subarray(bodyStart + len);
        dispatchRaw(body);
        continue;
      }

      // Standard MCP newline-delimited JSON-RPC framing
      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = buf.subarray(0, nlIdx).toString("utf8").trim();
      buf = buf.subarray(nlIdx + 1);
      if (!line) continue;
      dispatchRaw(line);
    }
  };

  input.on("data", (chunk) => {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drainBuffer();
  });

  const cleanup = async () => {
    await runtime.closeAll();
  };

  input.on("end", () => {
    cleanup().finally(() => {
      if (input === process.stdin) process.exit(0);
    });
  });

  return { runtime, cleanup };
}
