import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { extractContentPayload, injectAnnotator } from "./inject.mjs";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function getMime(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function sha256(content) {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

function formatTimestampSlug(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function sanitizeSlug(name) {
  return (
    String(name || "export")
      .toLowerCase()
      .replace(/\.png$/i, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "export"
  );
}

export function resolveSafePath(rootDir, rawSubpath) {
  if (!rawSubpath || rawSubpath.includes("\0")) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch (_) {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const cleaned = decoded.replace(/^\/+/, "");
  const realRoot = fs.realpathSync(rootDir);
  const candidate = path.resolve(realRoot, cleaned);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }
  if (!fs.existsSync(candidate)) return null;
  const realTarget = fs.realpathSync(candidate);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    return null;
  }
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) return null;
  return { filePath: realTarget, stat };
}

function serveFileWithRange(req, res, filePath, stat) {
  const size = stat.size;
  const mime = getMime(filePath);
  const rangeHeader = req.headers.range;

  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-cache");

  if (!rangeHeader) {
    res.writeHead(200, { "Content-Length": size });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    res.end();
    return;
  }

  let start;
  let end;
  if (m[1] === "" && m[2] !== "") {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] !== "" ? Number(m[2]) : size - 1;
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= size || end < start) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    res.end();
    return;
  }
  end = Math.min(end, size - 1);
  const chunkSize = end - start + 1;

  res.writeHead(206, {
    "Content-Range": `bytes ${start}-${end}/${size}`,
    "Content-Length": chunkSize,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

function readJsonBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function injectPngPathsIntoMarkdown(markdown, savedPngs) {
  if (!savedPngs || !savedPngs.length) return markdown;
  const lines = String(markdown || "").split("\n");
  const unattached = [];
  for (const item of savedPngs) {
    const idxNum = typeof item.commentIndex === "number" ? item.commentIndex + 1 : null;
    let matched = false;
    if (idxNum != null) {
      const prefix = `${idxNum}. **`;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith(prefix)) {
          if (!lines[i].includes(item.displayPath)) {
            lines[i] = `${lines[i]} · PNG: \`${item.displayPath}\``;
          }
          matched = true;
          break;
        }
      }
    }
    if (!matched) unattached.push(item);
  }
  if (unattached.length) {
    lines.push("", "## Annotated PNG Exports");
    unattached.forEach((u) => lines.push(`- \`${u.displayPath}\``));
  }
  return lines.join("\n").trimEnd() + "\n";
}

export async function startBridge({
  artifactPath,
  mediaRoot = null,
  stateDir = null,
  host = "127.0.0.1",
  port = 0,
  sessionId = null,
  defaultFps = 24,
  tags = null,
} = {}) {
  if (!artifactPath) throw new Error("artifactPath is required");
  const resolvedArtifact = path.resolve(artifactPath);
  if (!fs.existsSync(resolvedArtifact)) {
    throw new Error(`Artifact file not found: ${resolvedArtifact}`);
  }
  const artifactDir = path.dirname(resolvedArtifact);
  const resolvedMediaRoot = path.resolve(mediaRoot || artifactDir);
  const resolvedStateDir = path.resolve(stateDir || path.join(resolvedMediaRoot, ".review-canvas"));
  const sessionsDir = path.join(resolvedStateDir, "sessions");
  const exportsDir = path.join(resolvedStateDir, "exports");
  const inboxPath = path.join(resolvedStateDir, "inbox.jsonl");

  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(exportsDir, { recursive: true });

  const sid = sessionId || crypto.randomBytes(4).toString("hex");
  const sessionFile = path.join(sessionsDir, `${sid}.json`);

  const sseClients = new Set();
  const waiters = new Set();
  const inbox = [];
  let seq = 0;
  let lastConsumedSeq = 0;
  let lastHash = "";

  const readArtifactHtml = () => fs.readFileSync(resolvedArtifact, "utf8");

  const getArtifactState = () => {
    const raw = readArtifactHtml();
    const hash = sha256(raw);
    return { raw, hash };
  };

  lastHash = getArtifactState().hash;

  const broadcastSse = (event, dataObj) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(dataObj)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  };

  let watchTimer = null;
  const triggerArtifactCheck = () => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      try {
        if (!fs.existsSync(resolvedArtifact)) return;
        const { raw, hash } = getArtifactState();
        if (hash === lastHash) return;
        lastHash = hash;
        const extracted = extractContentPayload(raw);
        broadcastSse("update", {
          type: "update",
          hash,
          title: extracted.title,
          styles: extracted.styles,
          bodyHtml: extracted.bodyHtml,
        });
      } catch (_) {}
    }, 60);
  };

  const watchers = [];
  try {
    const artifactBase = path.basename(resolvedArtifact);
    const dirWatcher = fs.watch(artifactDir, (_, filename) => {
      if (!filename || filename === artifactBase) triggerArtifactCheck();
    });
    watchers.push(dirWatcher);
  } catch (_) {}

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(": ping\n\n");
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }, 25000);
  heartbeat.unref();

  const resolveWaiters = (entry) => {
    for (const w of Array.from(waiters)) {
      if (entry.seq > w.afterSeq) {
        waiters.delete(w);
        clearTimeout(w.timer);
        lastConsumedSeq = Math.max(lastConsumedSeq, entry.seq);
        w.respond(entry);
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
      const pathname = reqUrl.pathname;

      if (pathname === "/api/health" && req.method === "GET") {
        const addr = server.address();
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            ok: true,
            sessionId: sid,
            port: addr && typeof addr === "object" ? addr.port : port,
            artifactPath: resolvedArtifact,
            mediaRoot: resolvedMediaRoot,
            stateDir: resolvedStateDir,
            clients: sseClients.size,
            inboxCount: inbox.length,
          })
        );
        return;
      }

      if (pathname === "/api/shutdown" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        setImmediate(() => close());
        return;
      }

      if ((pathname === "/events" || pathname === "/api/events") && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ sessionId: sid, hash: lastHash })}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (pathname === "/api/feedback" && req.method === "POST") {
        const body = await readJsonBody(req);
        const tsSlug = formatTimestampSlug();
        const savedPngs = [];
        const attachments = Array.isArray(body.attachments) ? body.attachments : [];

        for (let i = 0; i < attachments.length; i++) {
          const att = attachments[i];
          if (!att || typeof att.dataUrl !== "string") continue;
          const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(att.dataUrl);
          if (!m) continue;
          const buf = Buffer.from(m[1], "base64");
          const fname = `${tsSlug}-${sanitizeSlug(att.name || `pin-${i + 1}`)}.png`;
          const fullPath = path.join(exportsDir, fname);
          fs.writeFileSync(fullPath, buf);
          const relFromMedia = path.relative(resolvedMediaRoot, fullPath);
          const displayPath = !relFromMedia.startsWith("..") ? relFromMedia : fullPath;
          savedPngs.push({
            commentId: att.commentId || null,
            commentIndex: typeof att.commentIndex === "number" ? att.commentIndex : i,
            path: fullPath,
            displayPath,
          });
        }

        const enrichedMarkdown = injectPngPathsIntoMarkdown(body.markdown || "", savedPngs);
        seq += 1;
        const entry = {
          seq,
          id: `fb-${seq}-${crypto.randomBytes(3).toString("hex")}`,
          sessionId: sid,
          receivedAt: new Date().toISOString(),
          mode: body.mode || "batch",
          title: body.title || "",
          markdown: enrichedMarkdown,
          verdicts: body.verdicts || {},
          tableDiffs: body.tableDiffs || [],
          comments: body.comments || [],
          savedPngs: savedPngs.map((p) => p.path),
          savedPngDisplayPaths: savedPngs.map((p) => p.displayPath),
        };
        inbox.push(entry);
        fs.appendFileSync(inboxPath, JSON.stringify(entry) + "\n", "utf8");
        resolveWaiters(entry);

        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            ok: true,
            seq: entry.seq,
            id: entry.id,
            savedPngs: entry.savedPngDisplayPaths,
          })
        );
        return;
      }

      if (pathname === "/api/wait" && req.method === "GET") {
        const afterParam = reqUrl.searchParams.get("after");
        const afterSeq = afterParam != null ? Number(afterParam) : lastConsumedSeq;
        const timeoutMs = Number(reqUrl.searchParams.get("timeout") || 0);

        const queued = inbox.find((item) => item.seq > afterSeq);
        if (queued) {
          lastConsumedSeq = Math.max(lastConsumedSeq, queued.seq);
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify(queued));
          return;
        }

        const waiter = {
          afterSeq,
          timer: null,
          respond(entry) {
            if (res.writableEnded) return;
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(entry));
          },
        };
        if (timeoutMs > 0) {
          waiter.timer = setTimeout(() => {
            waiters.delete(waiter);
            if (!res.writableEnded) {
              res.writeHead(204);
              res.end();
            }
          }, timeoutMs);
          waiter.timer.unref();
        }
        waiters.add(waiter);
        req.on("close", () => {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
        });
        return;
      }

      if ((pathname === "/" || pathname === "/index.html") && (req.method === "GET" || req.method === "HEAD")) {
        const raw = readArtifactHtml();
        const injected = injectAnnotator(raw, {
          reviewId: `${sid}::${path.basename(resolvedArtifact)}`,
          defaultFps,
          tags,
          bridge: { url: "", sessionId: sid },
        });
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        res.end(injected);
        return;
      }

      if (pathname.startsWith("/media/") && (req.method === "GET" || req.method === "HEAD")) {
        const sub = pathname.slice("/media/".length);
        const found = resolveSafePath(resolvedMediaRoot, sub);
        if (!found) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        serveFileWithRange(req, res, found.filePath, found.stat);
        return;
      }

      // Fallback: serve safe relative files referenced alongside the artifact or inside mediaRoot
      if (req.method === "GET" || req.method === "HEAD") {
        const sub = pathname.replace(/^\/+/, "");
        const found =
          resolveSafePath(artifactDir, sub) ||
          (artifactDir !== resolvedMediaRoot ? resolveSafePath(resolvedMediaRoot, sub) : null);
        if (found) {
          serveFileWithRange(req, res, found.filePath, found.stat);
          return;
        }
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  const sessionMeta = {
    sessionId: sid,
    host,
    port: actualPort,
    url,
    pid: process.pid,
    artifactPath: resolvedArtifact,
    mediaRoot: resolvedMediaRoot,
    stateDir: resolvedStateDir,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(sessionFile, JSON.stringify(sessionMeta, null, 2) + "\n", "utf8");

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(watchTimer);
    watchers.forEach((w) => {
      try {
        w.close();
      } catch (_) {}
    });
    for (const res of sseClients) {
      try {
        res.end();
      } catch (_) {}
    }
    sseClients.clear();
    for (const w of waiters) {
      clearTimeout(w.timer);
    }
    waiters.clear();
    try {
      if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
    } catch (_) {}
    await new Promise((resolve) => server.close(() => resolve()));
  };

  return {
    server,
    sessionId: sid,
    host,
    port: actualPort,
    url,
    artifactPath: resolvedArtifact,
    mediaRoot: resolvedMediaRoot,
    stateDir: resolvedStateDir,
    inboxPath,
    exportsDir,
    close,
  };
}

export function findSessionMeta({ sessionId = null, stateDir = null } = {}) {
  const dir = path.resolve(stateDir || path.join(process.cwd(), ".review-canvas"));
  const sessionsDir = path.join(dir, "sessions");
  if (!fs.existsSync(sessionsDir)) return null;
  if (sessionId) {
    const f = path.join(sessionsDir, `${sessionId}.json`);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, "utf8"));
  }
  const files = fs
    .readdirSync(sessionsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const full = path.join(sessionsDir, f);
      return { full, meta: JSON.parse(fs.readFileSync(full, "utf8")) };
    })
    .sort((a, b) => String(b.meta.startedAt || "").localeCompare(String(a.meta.startedAt || "")));
  return files.length ? files[0].meta : null;
}

export function listSessionMetas({ stateDir = null } = {}) {
  const dir = path.resolve(stateDir || path.join(process.cwd(), ".review-canvas"));
  const sessionsDir = path.join(dir, "sessions");
  if (!fs.existsSync(sessionsDir)) return [];
  return fs
    .readdirSync(sessionsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(sessionsDir, f), "utf8")));
}

export async function waitForFeedback({ sessionId = null, stateDir = null, url = null, timeoutMs = 0, after = null } = {}) {
  let targetUrl = url;
  if (!targetUrl) {
    const meta = findSessionMeta({ sessionId, stateDir });
    if (!meta) {
      throw new Error(
        sessionId
          ? `No active review-canvas session found for id "${sessionId}"`
          : "No active review-canvas session found. Start one with `review-canvas serve <file.html>`."
      );
    }
    targetUrl = meta.url;
  }
  const qs = new URLSearchParams();
  if (timeoutMs > 0) qs.set("timeout", String(timeoutMs));
  if (after != null) qs.set("after", String(after));
  const waitUrl = `${targetUrl.replace(/\/$/, "")}/api/wait${qs.toString() ? `?${qs.toString()}` : ""}`;
  const res = await fetch(waitUrl);
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`Bridge wait failed with HTTP ${res.status}`);
  return res.json();
}
