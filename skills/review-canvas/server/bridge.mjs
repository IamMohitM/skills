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

function sanitizeSlug(name, fallback = "export") {
  return (
    String(name || fallback)
      .toLowerCase()
      .replace(/\.(png|html|htm)$/i, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || fallback
  );
}

function prettifyFilename(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  return base
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim() || "Review";
}

function extractTitleQuick(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  return m[1].replace(/\s+/g, " ").trim();
}

function deriveTabLabel(filePath, html, explicitLabel) {
  if (explicitLabel && String(explicitLabel).trim()) {
    return String(explicitLabel).trim().slice(0, 48);
  }
  const title = extractTitleQuick(html);
  if (title) {
    return title.length > 42 ? `${title.slice(0, 41)}…` : title;
  }
  return prettifyFilename(filePath);
}

function isHtmlFile(name) {
  return /\.html?$/i.test(String(name || ""));
}

function scanDirectoryHtmlFiles(dirPath) {
  const entries = fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isFile() && isHtmlFile(d.name) && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort((a, b) => {
      const rank = (n) => {
        const lower = n.toLowerCase();
        if (lower === "index.html") return 0;
        if (lower === "showcase.html") return 1;
        return 2;
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.localeCompare(b);
    });
  return entries.map((name) => path.join(dirPath, name));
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
  if (!fs.existsSync(rootDir)) return null;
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

function normalizeInitialEntries(artifactPath, artifactPaths) {
  const rawList = [];
  if (Array.isArray(artifactPaths) && artifactPaths.length) {
    rawList.push(...artifactPaths);
  } else if (artifactPath) {
    rawList.push(artifactPath);
  }
  if (!rawList.length) {
    throw new Error("artifactPath or artifactPaths is required");
  }

  let watchedWorkspaceDir = null;
  const resolvedItems = [];

  for (const entry of rawList) {
    const isObj = entry && typeof entry === "object";
    const rawPath = isObj ? entry.path || entry.filePath : entry;
    if (!rawPath) continue;
    const abs = path.resolve(String(rawPath));
    if (!fs.existsSync(abs)) {
      throw new Error(`Artifact path not found: ${abs}`);
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      watchedWorkspaceDir = watchedWorkspaceDir || abs;
      const htmlFiles = scanDirectoryHtmlFiles(abs);
      if (!htmlFiles.length) {
        throw new Error(`No .html review artifacts found in directory: ${abs}`);
      }
      htmlFiles.forEach((f) => resolvedItems.push({ filePath: f, id: null, label: null }));
    } else if (stat.isFile()) {
      resolvedItems.push({
        filePath: abs,
        id: isObj && entry.id ? String(entry.id) : null,
        label: isObj && entry.label ? String(entry.label) : null,
      });
    }
  }

  if (!resolvedItems.length) {
    throw new Error("No valid HTML artifact files provided");
  }

  return { resolvedItems, watchedWorkspaceDir };
}

export async function startBridge({
  artifactPath = null,
  artifactPaths = null,
  mediaRoot = null,
  stateDir = null,
  host = "127.0.0.1",
  port = 0,
  sessionId = null,
  defaultFps = 24,
  tags = null,
} = {}) {
  const { resolvedItems, watchedWorkspaceDir } = normalizeInitialEntries(artifactPath, artifactPaths);

  const primaryArtifact = resolvedItems[0].filePath;
  const primaryDir = watchedWorkspaceDir || path.dirname(primaryArtifact);
  const resolvedMediaRoot = path.resolve(mediaRoot || primaryDir);
  const resolvedStateDir = path.resolve(stateDir || path.join(resolvedMediaRoot, ".review-canvas"));
  const sessionsDir = path.join(resolvedStateDir, "sessions");
  const exportsDir = path.join(resolvedStateDir, "exports");
  const managedTabsDir = path.join(resolvedStateDir, "tabs");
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

  const tabs = [];
  let defaultTabId = null;

  const makeUniqueTabId = (desired) => {
    const base = sanitizeSlug(desired, "tab");
    const used = new Set(tabs.map((t) => t.id));
    if (!used.has(base)) return base;
    let i = 2;
    while (used.has(`${base}-${i}`)) i++;
    return `${base}-${i}`;
  };

  const makeRelPath = (filePath) => {
    const rel = path.relative(resolvedMediaRoot, filePath);
    return !rel.startsWith("..") ? rel : path.basename(filePath);
  };

  const registerTabRecord = ({ filePath, id = null, label = null }) => {
    const abs = path.resolve(filePath);
    const raw = fs.readFileSync(abs, "utf8");
    const hash = sha256(raw);
    const title = extractTitleQuick(raw) || prettifyFilename(abs);
    const tabId = makeUniqueTabId(id || path.basename(abs, path.extname(abs)));
    const record = {
      id: tabId,
      label: deriveTabLabel(abs, raw, label),
      customLabel: Boolean(label && String(label).trim()),
      title,
      filePath: abs,
      file: makeRelPath(abs),
      hash,
      updatedAt: new Date().toISOString(),
    };
    tabs.push(record);
    if (!defaultTabId) defaultTabId = record.id;
    return record;
  };

  resolvedItems.forEach((item) => registerTabRecord(item));

  const isMultiTab = () => tabs.length > 1 || Boolean(watchedWorkspaceDir);

  const getTabReviewId = (tab) =>
    isMultiTab() ? `${sid}::${tab.id}` : `${sid}::${path.basename(tab.filePath)}`;

  const getPublicTabs = () =>
    tabs.map((t) => ({
      id: t.id,
      label: t.label,
      title: t.title,
      file: t.file,
      hash: t.hash,
      updatedAt: t.updatedAt,
      reviewId: getTabReviewId(t),
    }));

  const findTab = (id) => {
    if (!id) return tabs.find((t) => t.id === defaultTabId) || tabs[0];
    return tabs.find((t) => t.id === id) || null;
  };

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

  const dirWatchers = new Map();
  let watchTimer = null;

  const syncWatchedDirectory = () => {
    if (!watchedWorkspaceDir || !fs.existsSync(watchedWorkspaceDir)) return false;
    const diskFiles = scanDirectoryHtmlFiles(watchedWorkspaceDir);
    const diskSet = new Set(diskFiles);
    let listChanged = false;

    // Remove deleted directory-owned files (keep at least 1 tab)
    for (let i = tabs.length - 1; i >= 0; i--) {
      const t = tabs[i];
      if (path.dirname(t.filePath) === watchedWorkspaceDir && !diskSet.has(t.filePath) && tabs.length > 1) {
        tabs.splice(i, 1);
        listChanged = true;
      }
    }

    // Add newly discovered HTML files
    const existingFiles = new Set(tabs.map((t) => t.filePath));
    for (const f of diskFiles) {
      if (!existingFiles.has(f)) {
        registerTabRecord({ filePath: f });
        listChanged = true;
      }
    }

    if (!tabs.some((t) => t.id === defaultTabId) && tabs.length) {
      defaultTabId = tabs[0].id;
    }
    return listChanged;
  };

  const checkArtifactsNow = () => {
    const listChanged = syncWatchedDirectory();
    if (listChanged) {
      broadcastSse("tabs", {
        type: "tabs",
        activeTab: defaultTabId,
        multiTab: isMultiTab(),
        tabs: getPublicTabs(),
      });
    }

    for (const tab of tabs) {
      try {
        if (!fs.existsSync(tab.filePath)) continue;
        const raw = fs.readFileSync(tab.filePath, "utf8");
        const hash = sha256(raw);
        if (hash === tab.hash) continue;
        tab.hash = hash;
        tab.updatedAt = new Date().toISOString();
        const extracted = extractContentPayload(raw);
        tab.title = extracted.title || prettifyFilename(tab.filePath);
        if (!tab.customLabel) {
          tab.label = deriveTabLabel(tab.filePath, raw, null);
        }
        broadcastSse("update", {
          type: "update",
          tabId: tab.id,
          label: tab.label,
          hash,
          title: extracted.title,
          styles: extracted.styles,
          bodyHtml: extracted.bodyHtml,
        });
      } catch (_) {}
    }
  };

  const triggerArtifactCheck = () => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(checkArtifactsNow, 60);
  };

  const ensureWatchingDir = (dirPath) => {
    const absDir = path.resolve(dirPath);
    if (dirWatchers.has(absDir)) return;
    try {
      const watcher = fs.watch(absDir, () => {
        triggerArtifactCheck();
      });
      dirWatchers.set(absDir, watcher);
    } catch (_) {}
  };

  if (watchedWorkspaceDir) ensureWatchingDir(watchedWorkspaceDir);
  tabs.forEach((t) => ensureWatchingDir(path.dirname(t.filePath)));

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

  const addOrUpdateTab = ({ filePath = null, html = null, id = null, label = null, select = false } = {}) => {
    let resolvedPath = filePath ? path.resolve(String(filePath)) : null;

    if (!resolvedPath && typeof html === "string") {
      fs.mkdirSync(managedTabsDir, { recursive: true });
      const slug = sanitizeSlug(id || label || extractTitleQuick(html) || `tab-${tabs.length + 1}`, "tab");
      resolvedPath = path.join(managedTabsDir, `${slug}.html`);
      fs.writeFileSync(resolvedPath, html, "utf8");
    } else if (resolvedPath && typeof html === "string") {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      fs.writeFileSync(resolvedPath, html, "utf8");
    }

    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      throw new Error(`Tab artifact file not found: ${resolvedPath || "(empty)"}`);
    }

    const existing = tabs.find((t) => (id && t.id === id) || t.filePath === resolvedPath);
    if (existing) {
      const raw = fs.readFileSync(resolvedPath, "utf8");
      const hash = sha256(raw);
      existing.filePath = resolvedPath;
      existing.file = makeRelPath(resolvedPath);
      existing.hash = hash;
      existing.updatedAt = new Date().toISOString();
      const extracted = extractContentPayload(raw);
      existing.title = extracted.title || prettifyFilename(resolvedPath);
      if (label && String(label).trim()) {
        existing.label = String(label).trim().slice(0, 48);
        existing.customLabel = true;
      } else if (!existing.customLabel) {
        existing.label = deriveTabLabel(resolvedPath, raw, null);
      }
      if (select) defaultTabId = existing.id;
      ensureWatchingDir(path.dirname(resolvedPath));
      broadcastSse("tabs", {
        type: "tabs",
        activeTab: defaultTabId,
        selectTab: select ? existing.id : null,
        multiTab: isMultiTab(),
        tabs: getPublicTabs(),
      });
      broadcastSse("update", {
        type: "update",
        tabId: existing.id,
        label: existing.label,
        hash,
        title: extracted.title,
        styles: extracted.styles,
        bodyHtml: extracted.bodyHtml,
      });
      return existing;
    }

    const created = registerTabRecord({ filePath: resolvedPath, id, label });
    if (select) defaultTabId = created.id;
    ensureWatchingDir(path.dirname(resolvedPath));
    broadcastSse("tabs", {
      type: "tabs",
      activeTab: defaultTabId,
      selectTab: select ? created.id : null,
      multiTab: isMultiTab(),
      tabs: getPublicTabs(),
    });
    return created;
  };

  const removeTab = (tabId) => {
    const idx = tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return { ok: false, status: 404, error: `Tab not found: ${tabId}` };
    if (tabs.length <= 1) {
      return { ok: false, status: 400, error: "Cannot remove the last remaining tab" };
    }
    tabs.splice(idx, 1);
    if (defaultTabId === tabId) defaultTabId = tabs[0].id;
    broadcastSse("tabs", {
      type: "tabs",
      activeTab: defaultTabId,
      multiTab: isMultiTab(),
      tabs: getPublicTabs(),
    });
    return { ok: true, tabs: getPublicTabs(), activeTab: defaultTabId };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
      const pathname = reqUrl.pathname;

      if (pathname === "/api/health" && req.method === "GET") {
        const addr = server.address();
        const active = findTab(defaultTabId);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            ok: true,
            sessionId: sid,
            port: addr && typeof addr === "object" ? addr.port : port,
            artifactPath: active ? active.filePath : primaryArtifact,
            artifactPaths: tabs.map((t) => t.filePath),
            activeTab: defaultTabId,
            multiTab: isMultiTab(),
            tabs: getPublicTabs(),
            mediaRoot: resolvedMediaRoot,
            stateDir: resolvedStateDir,
            clients: sseClients.size,
            inboxCount: inbox.length,
          })
        );
        return;
      }

      if (pathname === "/api/tabs" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            ok: true,
            activeTab: defaultTabId,
            multiTab: isMultiTab(),
            tabs: getPublicTabs(),
          })
        );
        return;
      }

      if (pathname === "/api/tabs" && req.method === "POST") {
        const body = await readJsonBody(req);
        try {
          const tab = addOrUpdateTab({
            filePath: body.path || body.filePath || null,
            html: typeof body.html === "string" ? body.html : null,
            id: body.id || null,
            label: body.label || null,
            select: Boolean(body.select),
          });
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              ok: true,
              tab: getPublicTabs().find((t) => t.id === tab.id),
              activeTab: defaultTabId,
              multiTab: isMultiTab(),
              tabs: getPublicTabs(),
            })
          );
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
        return;
      }

      if (pathname.startsWith("/api/tabs/") && (req.method === "GET" || req.method === "DELETE")) {
        const rawId = pathname.slice("/api/tabs/".length);
        let tabId = rawId;
        try {
          tabId = decodeURIComponent(rawId);
        } catch (_) {}

        if (req.method === "DELETE") {
          const result = removeTab(tabId);
          res.writeHead(result.ok ? 200 : result.status, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(result));
          return;
        }

        const tab = findTab(tabId);
        if (!tab || !fs.existsSync(tab.filePath)) {
          res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: `Tab not found: ${tabId}` }));
          return;
        }
        const raw = fs.readFileSync(tab.filePath, "utf8");
        const hash = sha256(raw);
        tab.hash = hash;
        const extracted = extractContentPayload(raw);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            ok: true,
            tab: {
              id: tab.id,
              label: tab.label,
              title: extracted.title || tab.title,
              file: tab.file,
              hash,
              updatedAt: tab.updatedAt,
              reviewId: getTabReviewId(tab),
              styles: extracted.styles,
              bodyHtml: extracted.bodyHtml,
            },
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
        const active = findTab(defaultTabId);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(
          `event: ready\ndata: ${JSON.stringify({
            sessionId: sid,
            hash: active ? active.hash : "",
            activeTab: defaultTabId,
            multiTab: isMultiTab(),
            tabs: getPublicTabs(),
          })}\n\n`
        );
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
          tabId: body.tabId || null,
          tabLabel: body.tabLabel || null,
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
        const reqTabId = reqUrl.searchParams.get("tab");
        const tab = (reqTabId && findTab(reqTabId)) || findTab(defaultTabId) || tabs[0];
        const raw = fs.readFileSync(tab.filePath, "utf8");
        const injected = injectAnnotator(raw, {
          reviewId: getTabReviewId(tab),
          defaultFps,
          tags,
          bridge: {
            url: "",
            sessionId: sid,
            activeTab: tab.id,
            multiTab: isMultiTab(),
            tabs: getPublicTabs(),
          },
        });
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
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

      // Fallback: serve safe relative files referenced alongside any registered tab or inside mediaRoot
      if (req.method === "GET" || req.method === "HEAD") {
        const sub = pathname.replace(/^\/+/, "");
        const candidateRoots = Array.from(
          new Set([...tabs.map((t) => path.dirname(t.filePath)), resolvedMediaRoot])
        );
        let found = null;
        for (const root of candidateRoots) {
          found = resolveSafePath(root, sub);
          if (found) break;
        }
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
    artifactPath: primaryArtifact,
    artifactPaths: tabs.map((t) => t.filePath),
    tabs: getPublicTabs(),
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
    for (const w of dirWatchers.values()) {
      try {
        w.close();
      } catch (_) {}
    }
    dirWatchers.clear();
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
    artifactPath: primaryArtifact,
    artifactPaths: tabs.map((t) => t.filePath),
    mediaRoot: resolvedMediaRoot,
    stateDir: resolvedStateDir,
    inboxPath,
    exportsDir,
    getTabs: getPublicTabs,
    addTab: addOrUpdateTab,
    removeTab,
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
