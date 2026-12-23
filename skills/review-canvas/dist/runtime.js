/* review-canvas Core — targeting, text-selection capture, table diffing, state & Markdown/JSON serializer */
(function (root) {
  const clipText = (s, n = 90) => {
    const clean = String(s || "").replace(/\s+/g, " ").trim();
    return clean.length > n ? clean.slice(0, n - 1) + "…" : clean;
  };

  const slugify = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item";

  const isUiNode = (node) =>
    !node ||
    !(typeof Element !== "undefined" && node instanceof Element) ||
    !!node.closest(".ra-ui, .ra-pin, .ra-selection-pill, .ra-test-bar, .ra-test-case-bar, .ra-table-controls");

  const isMedia = (node) => {
    if (!node || !node.tagName) return false;
    if (!/^(IMG|VIDEO|CANVAS|SVG)$/i.test(node.tagName)) return false;
    if (node.classList && node.classList.contains("ra-shape-svg")) return false;
    if (node.closest && node.closest(".ra-ui")) return false;
    return true;
  };

  const cssEscape = (val) => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(val);
    return String(val).replace(/([^\w-])/g, "\\$1");
  };

  const cssPath = (node) => {
    if (!node || !(typeof Element !== "undefined" && node instanceof Element)) return "";
    if (node.hasAttribute("data-test-case")) {
      return `[data-test-case="${cssEscape(node.getAttribute("data-test-case"))}"]`;
    }
    if (node.hasAttribute("data-review-table")) {
      return `[data-review-table="${cssEscape(node.getAttribute("data-review-table"))}"]`;
    }
    if (node.hasAttribute("data-review-item") && !node.id) {
      return `[data-review-item="${cssEscape(node.getAttribute("data-review-item"))}"]`;
    }
    const parts = [];
    let cur = node;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur.id !== "ra-content-root" && parts.length < 7) {
      if (cur.id) {
        parts.unshift("#" + cssEscape(cur.id));
        break;
      }
      if (cur.hasAttribute("data-review-item")) {
        parts.unshift(`[data-review-item="${cssEscape(cur.getAttribute("data-review-item"))}"]`);
        break;
      }
      if (cur.hasAttribute("data-test-case")) {
        parts.unshift(`[data-test-case="${cssEscape(cur.getAttribute("data-test-case"))}"]`);
        break;
      }
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${idx})`);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  };

  const DEFAULT_VERDICTS = [
    { value: "approve", label: "Approve" },
    { value: "tweaks", label: "Needs tweaks" },
    { value: "reject", label: "Reject" },
  ];

  const TEST_VERDICTS = [
    { value: "real-bug", label: "Real bug" },
    { value: "update-test", label: "Update test" },
    { value: "flaky", label: "Flaky" },
    { value: "verified", label: "Verified" },
  ];

  const parseVerdictChoices = (attrVal, fallback = DEFAULT_VERDICTS) => {
    if (!attrVal) return fallback;
    const trimmed = String(attrVal).trim();
    if (!trimmed) return fallback;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length) {
        return parsed.map((entry) =>
          typeof entry === "string"
            ? { value: slugify(entry), label: entry }
            : { value: slugify(entry.value || entry.label), label: String(entry.label || entry.value) }
        );
      }
    } catch (_) {}
    const parts = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return fallback;
    return parts.map((lbl) => ({ value: slugify(lbl), label: lbl }));
  };

  const resolveItemContext = (node, defaultFps = 24) => {
    const testCase = node && node.closest ? node.closest("[data-test-case]") : null;
    if (testCase) {
      const itemId = testCase.getAttribute("data-test-case") || "test-case";
      const heading = testCase.querySelector("h1, h2, h3, h4, .test-title, strong");
      const itemLabel =
        testCase.getAttribute("data-review-label") ||
        (heading ? clipText(heading.textContent, 60) : itemId);
      const fps = Number(testCase.getAttribute("data-review-fps") || defaultFps);
      return { itemId, itemLabel, fps, host: testCase, isTestCase: true };
    }
    const host =
      node && node.closest
        ? node.closest("[data-review-item], [data-review-table], section[id], article[id], .card")
        : null;
    if (!host) {
      return {
        itemId: "general",
        itemLabel: (typeof document !== "undefined" && document.title) || "Page",
        fps: defaultFps,
        host: null,
        isTestCase: false,
      };
    }
    const itemId =
      host.getAttribute("data-review-item") ||
      host.getAttribute("data-review-table") ||
      host.id ||
      "section";
    const heading = host.querySelector("h1, h2, h3, h4");
    const itemLabel =
      host.getAttribute("data-review-label") ||
      (heading ? clipText(heading.textContent, 60) : itemId);
    const fps = Number(host.getAttribute("data-review-fps") || defaultFps);
    return { itemId, itemLabel, fps, host, isTestCase: false };
  };

  const resolveTargetElement = (raw) => {
    if (!raw || !(typeof Element !== "undefined" && raw instanceof Element) || isUiNode(raw)) return null;
    if (isMedia(raw)) return raw;
    const svgAncestor = raw.closest("svg");
    if (svgAncestor && isMedia(svgAncestor)) return svgAncestor;
    const cap = raw.closest("figcaption");
    if (cap) return cap;
    const explicit = raw.closest("[data-review-target]");
    if (explicit) return explicit;
    const fig = raw.closest("figure");
    if (fig) return fig.querySelector("video, img, canvas, svg") || fig;
    return (
      raw.closest(
        "[data-test-case], li, tr, p, h1, h2, h3, h4, blockquote, pre, code, .callout, .pill, [data-review-item], section, article"
      ) || raw
    );
  };

  const describeTarget = (target, clientX, clientY, defaultFps = 24) => {
    const ctx = resolveItemContext(target, defaultFps);
    const rect = target.getBoundingClientRect();
    const media = isMedia(target);
    const fig = target.closest ? target.closest("figure") : null;
    const cap = fig ? fig.querySelector("figcaption") : null;
    const explicitLabel =
      target.getAttribute("data-review-target") ||
      (fig && fig.getAttribute("data-review-target")) ||
      (cap && clipText(cap.textContent, 60)) ||
      target.getAttribute("alt") ||
      target.getAttribute("aria-label") ||
      (media ? target.tagName.toLowerCase() : `${target.tagName.toLowerCase()} block`);

    const info = {
      kind: media ? "pin" : "element",
      itemId: ctx.itemId,
      itemLabel: ctx.itemLabel,
      targetLabel: explicitLabel,
      selector: cssPath(target),
      src: media ? target.getAttribute("src") || "" : "",
      quote: media ? "" : clipText(target.textContent, 120),
    };
    if (media && rect.width > 0 && rect.height > 0) {
      info.xPct = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 1000) / 10));
      info.yPct = Math.max(0, Math.min(100, Math.round(((clientY - rect.top) / rect.height) * 1000) / 10));
      if (target.tagName === "VIDEO" && !Number.isNaN(target.currentTime)) {
        info.timeSec = Math.round(target.currentTime * 100) / 100;
        info.frame = Math.max(1, Math.round(target.currentTime * ctx.fps) + 1);
        info.fps = ctx.fps;
      }
    }
    return info;
  };

  const describeSelection = (range, defaultFps = 24) => {
    if (!range || range.collapsed) return null;
    const exactQuote = String(range.toString() || "").replace(/\s+/g, " ").trim();
    if (!exactQuote) return null;
    const common =
      range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
    if (!common || isUiNode(common)) return null;
    const ctx = resolveItemContext(common, defaultFps);
    const blockEl =
      common.closest("p, li, pre, code, blockquote, td, th, h1, h2, h3, h4, [data-test-case], [data-review-item]") ||
      common;
    const fullText = String(blockEl.textContent || "").replace(/\s+/g, " ");
    const idx = fullText.indexOf(exactQuote);
    const prefix = idx > 0 ? fullText.slice(Math.max(0, idx - 32), idx).trimStart() : "";
    const suffix =
      idx >= 0 ? fullText.slice(idx + exactQuote.length, idx + exactQuote.length + 32).trimEnd() : "";
    const heading =
      ctx.host && ctx.host.querySelector("h1, h2, h3, h4")
        ? clipText(ctx.host.querySelector("h1, h2, h3, h4").textContent, 60)
        : blockEl.tagName.toLowerCase();

    return {
      kind: "selection",
      itemId: ctx.itemId,
      itemLabel: ctx.itemLabel,
      targetLabel: heading || ctx.itemLabel,
      selector: cssPath(blockEl),
      exactQuote: clipText(exactQuote, 240),
      prefix,
      suffix,
      quote: clipText(exactQuote, 240),
      src: "",
    };
  };

  /* Pure Table Diff Engine */
  const normalizeCellVal = (v) => String(v == null ? "" : v).trim();

  const computeTableDiff = (initialSnapshot, currentSnapshot) => {
    const tableId = (currentSnapshot && currentSnapshot.tableId) || (initialSnapshot && initialSnapshot.tableId) || "table";
    const label = (currentSnapshot && currentSnapshot.label) || (initialSnapshot && initialSnapshot.label) || tableId;
    const cols = (currentSnapshot && currentSnapshot.columns) || (initialSnapshot && initialSnapshot.columns) || [];
    const initRows = new Map(((initialSnapshot && initialSnapshot.rows) || []).map((r) => [r.rowId, r]));
    const currRows = (currentSnapshot && currentSnapshot.rows) || [];

    const edits = [];
    const added = [];
    const deleted = [];

    currRows.forEach((row) => {
      const orig = initRows.get(row.rowId);
      if (!orig) {
        if (!row.deleted) {
          added.push({
            rowId: row.rowId,
            values: { ...row.values },
          });
        }
        return;
      }
      if (row.deleted) {
        deleted.push({
          rowId: row.rowId,
          values: { ...orig.values },
        });
        return;
      }
      const keys = cols.length ? cols : Array.from(new Set([...Object.keys(orig.values || {}), ...Object.keys(row.values || {})]));
      keys.forEach((col) => {
        const from = normalizeCellVal(orig.values ? orig.values[col] : "");
        const to = normalizeCellVal(row.values ? row.values[col] : "");
        if (from !== to) {
          edits.push({
            rowId: row.rowId,
            col,
            from,
            to,
          });
        }
      });
    });

    // Rows completely removed from currentSnapshot array
    const currIds = new Set(currRows.map((r) => r.rowId));
    initRows.forEach((orig, rowId) => {
      if (!currIds.has(rowId)) {
        deleted.push({
          rowId,
          values: { ...orig.values },
        });
      }
    });

    return {
      tableId,
      label,
      edits,
      added,
      deleted,
      hasChanges: edits.length > 0 || added.length > 0 || deleted.length > 0,
      changeCount: edits.length + added.length + deleted.length,
    };
  };

  const formatRowObject = (values) => {
    const entries = Object.entries(values || {}).map(([k, v]) => {
      const num = v !== "" && !Number.isNaN(Number(v)) ? Number(v) : null;
      return `${k}: ${num !== null && String(num) === String(v).trim() ? num : JSON.stringify(String(v))}`;
    });
    return `{ ${entries.join(", ")} }`;
  };

  const formatTableDiffMarkdown = (tableDiffs) => {
    const active = (tableDiffs || []).filter((d) => d && d.hasChanges);
    if (!active.length) return [];
    const lines = [];
    active.forEach((d) => {
      lines.push(`## Table Edits (\`${d.tableId}\`)`);
      d.edits.forEach((e) => {
        lines.push(`- Row \`${e.rowId}\` · \`${e.col}\`: \`${e.from}\` → \`${e.to}\``);
      });
      d.added.forEach((a) => {
        lines.push(`- Added Row \`${a.rowId}\`: \`${formatRowObject(a.values)}\``);
      });
      d.deleted.forEach((del) => {
        lines.push(`- Deleted Row \`${del.rowId}\`: \`${formatRowObject(del.values)}\``);
      });
      lines.push("");
    });
    return lines;
  };

  const shapeList = (t) =>
    root.__ReviewAnnotatorDraw && t && Array.isArray(t.shapes) && t.shapes.length
      ? root.__ReviewAnnotatorDraw.describeShapes(t.shapes)
      : [];

  const formatTargetSummary = (t) => {
    if (!t) return "General";
    const parts = [`[${t.itemLabel || "Page"}]`, t.targetLabel];
    if (t.frame != null) parts.push(`frame ${t.frame} (${Number(t.timeSec).toFixed(2)}s)`);
    if (t.xPct != null) parts.push(`(${t.xPct}%, ${t.yPct}%)`);
    if (t.exactQuote) parts.push(`"${clipText(t.exactQuote, 44)}"`);
    const sh = shapeList(t);
    if (sh.length) parts.push(`${sh.length} drawn mark${sh.length > 1 ? "s" : ""}`);
    return parts.filter(Boolean).join(" · ");
  };

  const loadState = (storageKey) => {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || "");
      if (parsed && Array.isArray(parsed.comments)) {
        return {
          verdicts: parsed.verdicts || {},
          verdictLabels: parsed.verdictLabels || {},
          comments: parsed.comments,
        };
      }
    } catch (_) {}
    return { verdicts: {}, verdictLabels: {}, comments: [] };
  };

  const saveState = (storageKey, state) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (_) {}
  };

  const THEME_STORAGE_KEY = "review-canvas::theme";
  const THEME_MODES = ["system", "light", "dark"];
  const THEME_PALETTES = [
    {
      id: "paper",
      label: "Warm Paper",
      note: "Alabaster & terracotta",
      lightSwatch: ["#FAF8F5", "#E3DCD2", "#B84A27"],
      darkSwatch: ["#151311", "#3B342D", "#E07A55"],
    },
    {
      id: "ink",
      label: "Studio Ink",
      note: "Gallery monochrome",
      lightSwatch: ["#FAFAFA", "#E4E4E7", "#18181B"],
      darkSwatch: ["#0C0C0E", "#2D2D34", "#F4F4F5"],
    },
    {
      id: "sage",
      label: "Sage",
      note: "Botanical mineral",
      lightSwatch: ["#F5F7F5", "#D8E2DA", "#2D6A4F"],
      darkSwatch: ["#101613", "#2D3D34", "#5CC492"],
    },
    {
      id: "rose",
      label: "Rose",
      note: "Porcelain & berry",
      lightSwatch: ["#FBF7F8", "#E9DBE0", "#B83254"],
      darkSwatch: ["#161114", "#3F2F37", "#F27495"],
    },
    {
      id: "amber",
      label: "Amber",
      note: "Parchment & ochre",
      lightSwatch: ["#FBF9F4", "#E6DCC7", "#A85208"],
      darkSwatch: ["#16130E", "#423626", "#F2A93B"],
    },
    {
      id: "indigo",
      label: "Indigo",
      note: "Studio mist & ink",
      lightSwatch: ["#F7F8FC", "#DCE1F0", "#4338CA"],
      darkSwatch: ["#0E111A", "#2E3650", "#8B95FA"],
    },
  ];
  const VALID_PALETTE_IDS = new Set(THEME_PALETTES.map((t) => t.id));

  const normalizeThemePrefs = (raw, defaults = {}) => {
    const defMode = THEME_MODES.includes(defaults.mode) ? defaults.mode : "system";
    const defPalette = VALID_PALETTE_IDS.has(defaults.palette) ? defaults.palette : "paper";
    if (!raw || typeof raw !== "object") {
      return { mode: defMode, palette: defPalette, custom: false };
    }
    const mode = THEME_MODES.includes(raw.mode) ? raw.mode : defMode;
    const palette = VALID_PALETTE_IDS.has(raw.palette) ? raw.palette : defPalette;
    const custom = Boolean(raw.custom);
    return { mode, palette, custom };
  };

  const resolveThemeMode = (mode, prefersDark = false) => {
    if (mode === "light" || mode === "dark") return mode;
    return prefersDark ? "dark" : "light";
  };

  const loadThemePrefs = (storageKey = THEME_STORAGE_KEY, defaults = {}) => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        return normalizeThemePrefs(parsed, defaults);
      }
    } catch (_) {}
    return normalizeThemePrefs(null, defaults);
  };

  const saveThemePrefs = (storageKey = THEME_STORAGE_KEY, prefs = {}) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(normalizeThemePrefs(prefs)));
    } catch (_) {}
  };

  const clearThemePrefs = (storageKey = THEME_STORAGE_KEY) => {
    try {
      localStorage.removeItem(storageKey);
    } catch (_) {}
  };


  const collectItemLabels = () => {
    const map = {};
    if (typeof document === "undefined") return map;
    document.querySelectorAll("[data-review-item], [data-test-case]").forEach((node) => {
      const id = node.getAttribute("data-test-case") || node.getAttribute("data-review-item");
      if (!id) return;
      const heading = node.querySelector("h1, h2, h3, h4, .test-title, strong");
      map[id] = node.getAttribute("data-review-label") || (heading ? clipText(heading.textContent, 60) : id);
    });
    return map;
  };

  const buildFeedbackPayload = ({
    title,
    mode = "batch",
    sessionId = "local",
    tab = null,
    state = { verdicts: {}, verdictLabels: {}, comments: [] },
    commentsOverride = null,
    verdictsOverride = null,
    tableDiffs = [],
    pngMap = {},
    itemLabels = null,
  } = {}) => {
    const docTitle = title || (typeof document !== "undefined" && document.title) || "Review";
    const comments = commentsOverride != null ? commentsOverride : state.comments || [];
    const verdicts = verdictsOverride != null ? verdictsOverride : state.verdicts || {};
    const vLabelMap = state.verdictLabels || {};
    const byId = itemLabels || collectItemLabels();

    const defaultLabels = {
      approve: "Approved",
      tweaks: "Needs tweaks",
      reject: "Rejected",
      "real-bug": "Real bug",
      "update-test": "Update test",
      flaky: "Flaky",
      verified: "Verified",
    };

    const tabMeta = tab && tab.id ? ` · Tab: ${tab.label || tab.id} (\`${tab.id}\`)` : "";
    const lines = [
      `# Live Review Feedback: ${docTitle}`,
      `Mode: ${mode} · Session: ${sessionId}${tabMeta}`,
      "",
    ];

    const vEntries = Object.entries(verdicts).filter(([, v]) => v);
    if (vEntries.length) {
      lines.push("## Verdicts");
      vEntries.forEach(([id, v]) => {
        const display = vLabelMap[id] || defaultLabels[v] || v;
        lines.push(`- **${byId[id] || id}** (\`${id}\`): ${display}`);
      });
      lines.push("");
    }

    const activeTableDiffs = (tableDiffs || []).filter((d) => d && d.hasChanges);
    if (activeTableDiffs.length) {
      lines.push(...formatTableDiffMarkdown(activeTableDiffs));
    }

    if (comments.length || (!vEntries.length && !activeTableDiffs.length)) {
      lines.push("## Comments");
      if (!comments.length) {
        lines.push("_No individual comments added._");
      } else {
        comments.forEach((c, i) => {
          const t = c.target || {};
          const meta = [];
          if (t.frame != null) meta.push(`\`frame ${t.frame} (${Number(t.timeSec).toFixed(2)}s)\``);
          if (t.xPct != null) meta.push(`pin \`(${t.xPct}%, ${t.yPct}%)\``);
          if (t.exactQuote) meta.push(`selected quote: \`"${t.exactQuote}"\``);
          if (t.src) meta.push(`file \`${t.src}\``);
          if (c.tag) meta.push(`\`[${c.tag}]\``);
          const pngPath = pngMap[c.id] || pngMap[i];
          if (pngPath) meta.push(`PNG: \`${pngPath}\``);

          const itemLbl = t.itemLabel || "General";
          const targetLbl = t.targetLabel ? ` ${t.targetLabel}` : "";
          lines.push(`${i + 1}. **[${itemLbl}]${targetLbl}**${meta.length ? " — " + meta.join(" · ") : ""}`);
          if (t.exactQuote && (t.prefix || t.suffix)) {
            lines.push(`   - Context: \`…${t.prefix}${t.exactQuote}${t.suffix}…\``);
          } else if (t.quote && !t.exactQuote) {
            lines.push(`   - Context: "${t.quote}"`);
          }
          const sh = shapeList(t);
          if (sh.length) lines.push(`   - Drawn regions: ${sh.map((s) => `\`${s}\``).join("; ")}`);
          lines.push(`   > ${String(c.text || "").replace(/\n/g, "\n   > ")}`);
        });
      }
      lines.push("");
    }

    const markdown = lines.join("\n").trimEnd() + "\n";
    const json = {
      title: docTitle,
      mode,
      sessionId,
      tabId: tab && tab.id ? tab.id : null,
      tabLabel: tab && (tab.label || tab.id) ? tab.label || tab.id : null,
      exportedAt: new Date().toISOString(),
      verdicts,
      tableDiffs: activeTableDiffs,
      comments,
    };
    return { markdown, json };
  };

  const buildMarkdown = (state, opts = {}) =>
    buildFeedbackPayload({ ...opts, state }).markdown;


  /* Security Sanitizers (defense-in-depth for live SSE / tab updates & bridge URLs) */
  const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

  const sanitizeBridgeUrl = (rawUrl, currentOrigin = "") => {
    const trimmed = String(rawUrl == null ? "" : rawUrl).trim();
    if (!trimmed) return "";
    try {
      const base = currentOrigin && /^https?:\/\//i.test(currentOrigin) ? currentOrigin : "http://127.0.0.1";
      const parsed = new URL(trimmed, base);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      const isSameOrigin = currentOrigin && parsed.origin === currentOrigin;
      const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
      if (!isSameOrigin && !isLoopback) return "";
      return parsed.origin + parsed.pathname.replace(/\/+$/, "");
    } catch (_) {
      return "";
    }
  };

  const sanitizeCss = (cssText) => {
    let out = String(cssText == null ? "" : cssText);
    out = out.replace(/<\/style/gi, "");
    out = out.replace(/@import\b[^;{}]*(?:;|$)/gi, "");
    out = out.replace(/expression\s*\(/gi, "/* blocked */(");
    out = out.replace(/(?:behavior|-moz-binding)\s*:[^;{}]*(?:;|$)/gi, "");
    out = out.replace(
      /url\(\s*"[^"]*(?:javascript:|vbscript:|data\s*:\s*(?:text\/html|image\/svg\+xml))[^"]*"\s*\)/gi,
      "none"
    );
    out = out.replace(
      /url\(\s*'[^']*(?:javascript:|vbscript:|data\s*:\s*(?:text\/html|image\/svg\+xml))[^']*'\s*\)/gi,
      "none"
    );
    out = out.replace(
      /url\(\s*(?:javascript:|vbscript:|data\s*:\s*(?:text\/html|image\/svg\+xml))[^)]*\)/gi,
      "none"
    );
    return out;
  };

  const sanitizeUrlAttr = (rawValue) => {
    const val = String(rawValue == null ? "" : rawValue).trim();
    if (!val) return "";
    // Normalize away ASCII control characters and whitespace when checking scheme
    const compact = val.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
    if (compact.startsWith("javascript:") || compact.startsWith("vbscript:")) {
      return null;
    }
    if (compact.startsWith("data:")) {
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(compact)) {
        return val;
      }
      return null;
    }
    return val;
  };

  root.__ReviewAnnotatorCore = {
    sanitizeBridgeUrl,
    sanitizeCss,
    sanitizeUrlAttr,
    DEFAULT_VERDICTS,
    TEST_VERDICTS,
    clipText,
    slugify,
    isUiNode,
    isMedia,
    cssPath,
    parseVerdictChoices,
    resolveItemContext,
    resolveTargetElement,
    describeTarget,
    describeSelection,
    computeTableDiff,
    formatTableDiffMarkdown,
    formatTargetSummary,
    loadState,
    saveState,
    THEME_STORAGE_KEY,
    THEME_MODES,
    THEME_PALETTES,
    normalizeThemePrefs,
    resolveThemeMode,
    loadThemePrefs,
    saveThemePrefs,
    clearThemePrefs,
    buildFeedbackPayload,
    buildMarkdown,
  };
})(typeof window !== "undefined" ? window : globalThis);

;
/* review-canvas Visual Drawing Module — Pointer Events Brush, Circle, Box, Arrow, Pin + SVG Overlays + PNG Export */
(function (root) {
  const COLORS = ["#ef4444", "#f59e0b", "#06b6d4", "#22c55e"];
  const TOOLS = [
    ["brush", "Brush"],
    ["circle", "Circle"],
    ["box", "Box"],
    ["arrow", "Arrow"],
    ["pin", "Pin"],
  ];
  const r1 = (v) => Math.round(v * 10) / 10;
  const clamp = (v) => Math.max(0, Math.min(100, v));
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const describeShape = (s) => {
    if (s.type === "circle") return `circle center=(${s.cx}%,${s.cy}%) rx=${s.rx}% ry=${s.ry}%`;
    if (s.type === "box") return `box [${s.x1}%,${s.y1}%]->[${s.x2}%,${s.y2}%]`;
    if (s.type === "arrow") return `arrow (${s.x1}%,${s.y1}%)->(${s.x2}%,${s.y2}%)`;
    if (s.type === "pin") return `pin (${s.x}%,${s.y}%)`;
    if (s.type === "brush" && Array.isArray(s.pts) && s.pts.length) {
      const xs = s.pts.map((p) => p[0]);
      const ys = s.pts.map((p) => p[1]);
      return `brush bbox [${r1(Math.min(...xs))}%,${r1(Math.min(...ys))}%]->[${r1(Math.max(...xs))}%,${r1(Math.max(...ys))}%] (${s.pts.length}pts)`;
    }
    return s.type || "mark";
  };

  const describeShapes = (shapes) => (Array.isArray(shapes) && shapes.length ? shapes.map(describeShape) : []);

  const shapeAnchor = (shapes) => {
    if (!Array.isArray(shapes) || !shapes.length) return null;
    const s = shapes[0];
    if (s.type === "circle") return { xPct: s.cx, yPct: s.cy };
    if (s.type === "box" || s.type === "arrow") {
      return { xPct: r1((s.x1 + s.x2) / 2), yPct: r1((s.y1 + s.y2) / 2) };
    }
    if (s.type === "pin") return { xPct: s.x, yPct: s.y };
    if (s.type === "brush" && s.pts && s.pts.length) return { xPct: s.pts[0][0], yPct: s.pts[0][1] };
    return null;
  };

  const drawShape2d = (ctx, s, w, h, scale = 1) => {
    const px = (x) => (x / 100) * w;
    const py = (y) => (y / 100) * h;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = s.color || "#ef4444";
    ctx.lineWidth = Math.max(2.5, Math.min(w, h) * 0.0065) * scale;
    ctx.lineCap = ctx.lineJoin = "round";
    if (s.type === "circle") {
      ctx.beginPath();
      ctx.ellipse(px(s.cx), py(s.cy), Math.max(2, px(s.rx)), Math.max(2, py(s.ry)), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.type === "box") {
      ctx.strokeRect(
        px(Math.min(s.x1, s.x2)),
        py(Math.min(s.y1, s.y2)),
        px(Math.abs(s.x2 - s.x1)),
        py(Math.abs(s.y2 - s.y1))
      );
    } else if (s.type === "arrow") {
      const x1 = px(s.x1), y1 = py(s.y1), x2 = px(s.x2), y2 = py(s.y2);
      if (Math.hypot(x2 - x1, y2 - y1) < 2) {
        ctx.beginPath();
        ctx.arc(x1, y1, Math.max(3, ctx.lineWidth * 0.9), 0, Math.PI * 2);
        ctx.fill();
      } else {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(10, ctx.lineWidth * 4.2);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      }
    } else if (s.type === "pin") {
      ctx.beginPath();
      ctx.arc(px(s.x), py(s.y), Math.max(6, ctx.lineWidth * 2.4), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = Math.max(1.5, ctx.lineWidth * 0.55);
      ctx.stroke();
    } else if (s.type === "brush" && Array.isArray(s.pts) && s.pts.length > 0) {
      if (s.pts.length === 1) {
        ctx.beginPath();
        ctx.arc(px(s.pts[0][0]), py(s.pts[0][1]), Math.max(2.5, ctx.lineWidth * 0.65), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(px(s.pts[0][0]), py(s.pts[0][1]));
        for (let i = 1; i < s.pts.length; i++) ctx.lineTo(px(s.pts[i][0]), py(s.pts[i][1]));
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  const svgShape = (s, w, h) => {
    const ns = "http://www.w3.org/2000/svg";
    const mk = (t, attrs) => {
      const n = document.createElementNS(ns, t);
      Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
      return n;
    };
    const px = (x) => (x / 100) * w;
    const py = (y) => (y / 100) * h;
    const sw = Math.max(2.2, Math.min(w, h) * 0.008);
    const col = s.color || "#ef4444";
    if (s.type === "circle") {
      return mk("ellipse", {
        cx: px(s.cx),
        cy: py(s.cy),
        rx: Math.max(2, px(s.rx)),
        ry: Math.max(2, py(s.ry)),
        fill: "none",
        stroke: col,
        "stroke-width": sw,
      });
    }
    if (s.type === "box") {
      return mk("rect", {
        x: px(Math.min(s.x1, s.x2)),
        y: py(Math.min(s.y1, s.y2)),
        width: Math.max(2, px(Math.abs(s.x2 - s.x1))),
        height: Math.max(2, py(Math.abs(s.y2 - s.y1))),
        fill: "none",
        stroke: col,
        "stroke-width": sw,
        rx: 3,
      });
    }
    if (s.type === "arrow") {
      const g = mk("g", {});
      const x1 = px(s.x1), y1 = py(s.y1), x2 = px(s.x2), y2 = py(s.y2);
      if (Math.hypot(x2 - x1, y2 - y1) < 2) {
        g.appendChild(mk("circle", { cx: x1, cy: y1, r: Math.max(3, sw * 0.9), fill: col }));
        return g;
      }
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const hd = Math.max(10, sw * 3.8);
      g.appendChild(mk("line", { x1, y1, x2, y2, stroke: col, "stroke-width": sw, "stroke-linecap": "round" }));
      const p1 = `${x2},${y2}`;
      const p2 = `${x2 - hd * Math.cos(ang - 0.45)},${y2 - hd * Math.sin(ang - 0.45)}`;
      const p3 = `${x2 - hd * Math.cos(ang + 0.45)},${y2 - hd * Math.sin(ang + 0.45)}`;
      g.appendChild(mk("polygon", { points: `${p1} ${p2} ${p3}`, fill: col }));
      return g;
    }
    if (s.type === "pin") {
      return mk("circle", {
        cx: px(s.x),
        cy: py(s.y),
        r: Math.max(6, sw * 2.2),
        fill: col,
        stroke: "#ffffff",
        "stroke-width": Math.max(1.5, sw * 0.55),
      });
    }
    if (s.type === "brush" && Array.isArray(s.pts) && s.pts.length > 0) {
      if (s.pts.length === 1) {
        return mk("circle", { cx: px(s.pts[0][0]), cy: py(s.pts[0][1]), r: Math.max(2.5, sw * 0.65), fill: col });
      }
      const d = s.pts.map((p, i) => `${i ? "L" : "M"}${px(p[0]).toFixed(1)},${py(p[1]).toFixed(1)}`).join(" ");
      return mk("path", {
        d,
        fill: "none",
        stroke: col,
        "stroke-width": sw,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      });
    }
    return null;
  };

  const renderShapeOverlays = (comments, layer) => {
    if (!layer) return;
    layer.replaceChildren();
    (comments || []).forEach((c) => {
      const t = c.target;
      if (!t || !t.selector || !Array.isArray(t.shapes) || !t.shapes.length) return;
      let node = null;
      try {
        node = document.querySelector(t.selector);
      } catch (_) {}
      if (!node) return;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("class", "ra-shape-svg");
      svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
      svg.style.cssText = `left:${rect.left + window.scrollX}px;top:${rect.top + window.scrollY}px;width:${rect.width}px;height:${rect.height}px`;
      t.shapes.forEach((s) => {
        const g = svgShape(s, rect.width, rect.height);
        if (g) svg.appendChild(g);
      });
      layer.appendChild(svg);
    });
  };

  const drawBadge = (ctx, x, y, num, scale = 1) => {
    const rad = 14 * scale;
    ctx.save();
    ctx.fillStyle = "#dc2626";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5 * scale;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${Math.round(13 * scale)}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(num), x, y + 0.5);
    ctx.restore();
  };

  const rasterizeSvgToImage = (svgNode) =>
    new Promise((resolve) => {
      try {
        const clone = svgNode.cloneNode(true);
        const r = svgNode.getBoundingClientRect();
        const w = Math.max(1, Math.round(r.width || Number(svgNode.getAttribute("width")) || 640));
        const h = Math.max(1, Math.round(r.height || Number(svgNode.getAttribute("height")) || 400));
        if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
        clone.setAttribute("width", String(w));
        clone.setAttribute("height", String(h));
        const xml = new XMLSerializer().serializeToString(clone);
        const img = new Image();
        img.onload = () => resolve({ source: img, width: w, height: h });
        img.onerror = () => resolve(null);
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
      } catch (_) {
        resolve(null);
      }
    });

  const getDrawableSource = async (node) => {
    if (!node) return null;
    if (node.tagName === "SVG" || node.tagName === "svg") {
      return rasterizeSvgToImage(node);
    }
    if (node.tagName === "VIDEO") {
      return {
        source: node,
        width: node.videoWidth || node.clientWidth || 640,
        height: node.videoHeight || node.clientHeight || 360,
      };
    }
    if (node.tagName === "CANVAS") {
      return {
        source: node,
        width: node.width || node.clientWidth || 640,
        height: node.height || node.clientHeight || 360,
      };
    }
    if (node.tagName === "IMG") {
      return {
        source: node,
        width: node.naturalWidth || node.clientWidth || 640,
        height: node.naturalHeight || node.clientHeight || 360,
      };
    }
    return null;
  };

  const renderAnnotatedCanvas = async (comments) => {
    const mediaGroups = new Map();
    (comments || []).forEach((c, idx) => {
      const t = c.target;
      if (!t || !t.selector || t.kind === "general") return;
      let node = null;
      try {
        node = document.querySelector(t.selector);
      } catch (_) {}
      if (!node || !/^(IMG|VIDEO|CANVAS|SVG)$/i.test(node.tagName)) return;
      if (!mediaGroups.has(t.selector)) mediaGroups.set(t.selector, { node, target: t, entries: [] });
      mediaGroups.get(t.selector).entries.push({ num: idx + 1, comment: c });
    });
    if (!mediaGroups.size) return null;

    const groups = Array.from(mediaGroups.values());
    const cols = groups.length === 1 ? 1 : 2;
    const tileW = 680, pad = 20, capH = 34;
    const tiles = [];
    for (const g of groups) {
      const src = await getDrawableSource(g.node);
      if (!src) continue;
      const tileH = Math.max(120, Math.round((src.height / Math.max(1, src.width)) * tileW));
      tiles.push({ ...g, drawable: src.source, tileH });
    }
    if (!tiles.length) return null;

    const rows = Math.ceil(tiles.length / cols);
    const rowH = [];
    for (let r = 0; r < rows; r++) {
      rowH.push(Math.max(...tiles.slice(r * cols, (r + 1) * cols).map((t) => t.tileH + capH)));
    }

    const legendLines = [];
    tiles.forEach((g) =>
      g.entries.forEach((e) => {
        legendLines.push(`#${e.num} [${e.comment.target.targetLabel}] ${e.comment.text}`);
      })
    );
    const legendH = 36 + legendLines.length * 22 + 14;
    const canvas = document.createElement("canvas");
    canvas.width = cols * tileW + (cols + 1) * pad;
    canvas.height = pad + rowH.reduce((a, b) => a + b + pad, 0) + legendH;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    let yOff = pad;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const t = tiles[r * cols + c];
        if (!t) continue;
        const x0 = pad + c * (tileW + pad);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(x0, yOff, tileW, t.tileH + capH);
        try {
          ctx.drawImage(t.drawable, x0, yOff + capH, tileW, t.tileH);
        } catch (_) {}
        ctx.fillStyle = "#0f172a";
        ctx.font = "600 14px -apple-system, BlinkMacSystemFont, sans-serif";
        ctx.fillText(`${t.target.itemLabel} · ${t.target.targetLabel}`, x0 + 10, yOff + 22);
        ctx.save();
        ctx.translate(x0, yOff + capH);
        t.entries.forEach(({ num, comment }) => {
          const ct = comment.target;
          (ct.shapes || []).forEach((s) => drawShape2d(ctx, s, tileW, t.tileH, 1.1));
          if (ct.xPct != null && ct.yPct != null) {
            drawBadge(ctx, (ct.xPct / 100) * tileW, (ct.yPct / 100) * t.tileH, num, 1.1);
          }
        });
        ctx.restore();
      }
      yOff += rowH[r] + pad;
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(pad, yOff, canvas.width - 2 * pad, legendH - pad);
    ctx.fillStyle = "#0f172a";
    ctx.font = "700 14px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText("Visual Feedback Legend", pad + 12, yOff + 22);
    ctx.font = "400 13px -apple-system, BlinkMacSystemFont, sans-serif";
    legendLines.forEach((line, i) => ctx.fillText(line.slice(0, 125), pad + 12, yOff + 44 + i * 22));
    return canvas;
  };

  const seekVideoFrame = (video, targetSec) =>
    new Promise((resolve) => {
      if (!video || video.tagName !== "VIDEO" || targetSec == null || Number.isNaN(Number(targetSec))) {
        resolve(false);
        return;
      }
      if (video.readyState < 1 || Math.abs(video.currentTime - Number(targetSec)) <= 0.04) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        video.removeEventListener("seeked", onSeeked);
        clearTimeout(timer);
        resolve(ok);
      };
      const onSeeked = () => finish(true);
      const timer = setTimeout(() => finish(false), 700);
      video.addEventListener("seeked", onSeeked, { once: true });
      try {
        video.pause();
        video.currentTime = Number(targetSec);
      } catch (_) {
        finish(false);
      }
    });

  /* Generate per-comment annotated PNG attachments for Live Bridge upload */
  const renderAnnotatedAttachments = async (comments) => {
    const attachments = [];
    for (let i = 0; i < (comments || []).length; i++) {
      const c = comments[i];
      const t = c.target;
      if (!t || !t.selector) continue;
      const hasVisual = (Array.isArray(t.shapes) && t.shapes.length > 0) || t.kind === "pin";
      if (!hasVisual) continue;
      let node = null;
      try {
        node = document.querySelector(t.selector);
      } catch (_) {}
      if (!node || !/^(IMG|VIDEO|CANVAS|SVG)$/i.test(node.tagName)) continue;

      let prevVideoTime = null;
      if (node.tagName === "VIDEO" && t.timeSec != null && node.readyState >= 1) {
        if (Math.abs(node.currentTime - Number(t.timeSec)) > 0.04) {
          prevVideoTime = node.currentTime;
          await seekVideoFrame(node, Number(t.timeSec));
        }
      }

      const src = await getDrawableSource(node);
      if (!src) {
        if (prevVideoTime != null) await seekVideoFrame(node, prevVideoTime);
        continue;
      }
      const maxW = 960;
      const scale = Math.min(1, maxW / Math.max(1, src.width));
      const w = Math.max(120, Math.round(src.width * scale));
      const h = Math.max(90, Math.round(src.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      try {
        ctx.drawImage(src.source, 0, 0, w, h);
        (t.shapes || []).forEach((s) => drawShape2d(ctx, s, w, h, 1));
        if (t.xPct != null && t.yPct != null) {
          drawBadge(ctx, (t.xPct / 100) * w, (t.yPct / 100) * h, i + 1, 1);
        }
        const dataUrl = canvas.toDataURL("image/png");
        const name = t.frame != null ? `frame-${t.frame}-pin-${i + 1}.png` : `pin-${i + 1}.png`;
        attachments.push({
          commentId: c.id,
          commentIndex: i,
          name,
          dataUrl,
        });
      } catch (_) {
        // Cross-origin or tainted canvas — skip PNG attachment gracefully
      } finally {
        if (prevVideoTime != null) await seekVideoFrame(node, prevVideoTime);
      }
    }
    return attachments;
  };

  const exportAnnotatedSheet = async (comments, showToast) => {
    const canvas = await renderAnnotatedCanvas(comments);
    if (!canvas) {
      if (showToast) showToast("No annotated media to export");
      return;
    }
    try {
      const blob = await new Promise((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error("tainted"))), "image/png")
      );
      let copied = false;
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          copied = true;
        }
      } catch (_) {}
      const a = el("a");
      a.href = URL.createObjectURL(blob);
      a.download = "annotated-review-sheet.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      if (showToast) {
        showToast(copied ? "Copied & downloaded annotated PNG!" : "Downloaded annotated-review-sheet.png!");
      }
    } catch (_) {
      if (showToast) {
        showToast("Browser blocked canvas export — serve via Live Studio or Copy Markdown");
      }
    }
  };

  const openSketchModal = ({ targetEl, targetInfo, existing, tagChoices, isLive, onSave, onSendNow }) => {
    const bg = el("div", "ra-modal-bg ra-ui");
    const box = el("div", "ra-modal ra-sketch-modal");
    const head = el("div", "ra-sketch-head");
    head.append(el("strong", "", `Draw Feedback · ${targetInfo.itemLabel} · ${targetInfo.targetLabel}`));
    const closeBtn = el("button", "ra-btn", "Close");
    closeBtn.type = "button";
    head.appendChild(closeBtn);

    let tool = "circle";
    let color = COLORS[0];
    const shapes = JSON.parse(JSON.stringify(targetInfo.shapes || []));
    const bar = el("div", "ra-sketch-toolbar");
    const toolBtns = {};
    TOOLS.forEach(([id, lbl]) => {
      const b = el("button", "ra-btn" + (id === tool ? " ra-save" : ""), lbl);
      b.type = "button";
      b.dataset.tool = id;
      b.addEventListener("click", () => {
        tool = id;
        Object.entries(toolBtns).forEach(([k, n]) => n.classList.toggle("ra-save", k === tool));
      });
      toolBtns[id] = b;
      bar.appendChild(b);
    });
    bar.appendChild(el("span", "ra-sketch-sep"));
    COLORS.forEach((c) => {
      const sw = el("button", "ra-swatch" + (c === color ? " ra-selected" : ""));
      sw.type = "button";
      sw.style.background = c;
      sw.setAttribute("aria-label", `Color ${c}`);
      sw.addEventListener("click", () => {
        color = c;
        bar.querySelectorAll(".ra-swatch").forEach((n) => n.classList.toggle("ra-selected", n === sw));
      });
      bar.appendChild(sw);
    });
    const undoBtn = el("button", "ra-btn", "Undo");
    undoBtn.type = "button";
    const clrBtn = el("button", "ra-btn ra-danger", "Clear");
    clrBtn.type = "button";
    bar.append(el("span", "ra-sketch-sep"), undoBtn, clrBtn);

    const stage = el("div", "ra-sketch-stage");
    const imgWrap = el("div", "ra-sketch-canvas-wrap");
    const isVideoOrCanvas = targetEl.tagName === "VIDEO" || targetEl.tagName === "CANVAS";
    let mediaEl = isVideoOrCanvas ? el("canvas", "ra-sketch-media") : el("img", "ra-sketch-media");
    mediaEl.draggable = false;

    const svgNs = "http://www.w3.org/2000/svg";
    const overlaySvg = document.createElementNS(svgNs, "svg");
    overlaySvg.setAttribute("class", "ra-sketch-overlay");
    overlaySvg.setAttribute("aria-hidden", "true");
    imgWrap.append(mediaEl, overlaySvg);
    stage.appendChild(imgWrap);

    let chosenTag = existing ? existing.tag || "" : "";
    const tagsRow = el("div", "ra-tags");
    (tagChoices || []).forEach((tag) => {
      const tb = el("button", "ra-tag-btn" + (chosenTag === tag ? " ra-selected" : ""), tag);
      tb.type = "button";
      tb.addEventListener("click", () => {
        chosenTag = chosenTag === tag ? "" : tag;
        tagsRow.querySelectorAll(".ra-tag-btn").forEach((x) => x.classList.toggle("ra-selected", x.textContent === chosenTag));
      });
      tagsRow.appendChild(tb);
    });

    const ta = el("textarea");
    ta.placeholder = "Describe what should change inside your drawn circle / box / arrow…";
    ta.value = existing ? existing.text : "";

    const foot = el("div", "ra-pop-actions");
    const hintEl = el("span", "ra-hint", "");
    foot.appendChild(hintEl);
    const right = el("div", "ra-pop-actions-right");
    const saveBtn = el("button", "ra-btn ra-save", existing ? "Update Mark" : "Add to batch");
    saveBtn.type = "button";
    right.appendChild(saveBtn);
    let sendBtn = null;
    if (isLive && typeof onSendNow === "function") {
      sendBtn = el("button", "ra-btn ra-send-now", "Send now");
      sendBtn.type = "button";
      right.appendChild(sendBtn);
    }
    foot.appendChild(right);

    box.append(head, bar, stage, tagsRow, ta, foot);
    bg.appendChild(box);
    document.body.appendChild(bg);

    let draft = null;
    let lastMoveX = null;
    let lastMoveY = null;
    let activePointerId = null;
    let activePointerType = null;
    let lastPointerDownTs = 0;

    const activeToolLabel = () => {
      const found = TOOLS.find(([id]) => id === tool);
      return found ? found[1] : tool;
    };

    const updateControls = () => {
      const n = shapes.length;
      hintEl.textContent = `${activeToolLabel()} · Drag on image to draw · ${n} mark${n === 1 ? "" : "s"} · ⌘/Ctrl+Enter to save`;
      undoBtn.disabled = n === 0;
      clrBtn.disabled = n === 0;
    };

    const redraw = () => {
      const r = imgWrap.getBoundingClientRect();
      const w = Math.max(10, Math.round(r.width || mediaEl.clientWidth || 480));
      const h = Math.max(10, Math.round(r.height || mediaEl.clientHeight || 320));
      overlaySvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      while (overlaySvg.firstChild) overlaySvg.removeChild(overlaySvg.firstChild);
      shapes.forEach((s) => {
        const node = svgShape(s, w, h);
        if (node) overlaySvg.appendChild(node);
      });
      if (draft) {
        const node = svgShape(draft, w, h);
        if (node) overlaySvg.appendChild(node);
      }
      updateControls();
    };

    // Update hint when tool changes
    Object.values(toolBtns).forEach((btn) => {
      btn.addEventListener("click", () => updateControls());
    });

    // Attach load listener BEFORE setting src so cached images also sync cleanly
    mediaEl.addEventListener("load", redraw);
    if (targetEl.tagName === "VIDEO") {
      mediaEl.width = targetEl.videoWidth || targetEl.clientWidth || 640;
      mediaEl.height = targetEl.videoHeight || targetEl.clientHeight || 360;
      try {
        mediaEl.getContext("2d").drawImage(targetEl, 0, 0, mediaEl.width, mediaEl.height);
      } catch (_) {}
    } else if (targetEl.tagName === "CANVAS") {
      mediaEl.width = targetEl.width || targetEl.clientWidth || 640;
      mediaEl.height = targetEl.height || targetEl.clientHeight || 360;
      try {
        mediaEl.getContext("2d").drawImage(targetEl, 0, 0, mediaEl.width, mediaEl.height);
      } catch (_) {}
    } else if (targetEl.tagName === "SVG" || targetEl.tagName === "svg") {
      rasterizeSvgToImage(targetEl).then((res) => {
        if (res && res.source) {
          mediaEl.src = res.source.src;
          requestAnimationFrame(redraw);
          setTimeout(redraw, 40);
        } else {
          // Fallback: mount cloned inline SVG directly if data-URI rasterization failed
          const svgClone = targetEl.cloneNode(true);
          const tr = targetEl.getBoundingClientRect();
          const w = Math.max(120, Math.round(tr.width || 480));
          const h = Math.max(90, Math.round(tr.height || 320));
          svgClone.setAttribute("width", String(w));
          svgClone.setAttribute("height", String(h));
          svgClone.classList.add("ra-sketch-media");
          imgWrap.replaceChild(svgClone, mediaEl);
          mediaEl = svgClone;
          if (ro) ro.observe(mediaEl);
          requestAnimationFrame(redraw);
        }
      });
    } else {
      mediaEl.src = targetEl.currentSrc || targetEl.getAttribute("src") || "";
      if (mediaEl.complete && mediaEl.naturalWidth > 0) requestAnimationFrame(redraw);
    }

    const toPct = (clientX, clientY) => {
      const r = imgWrap.getBoundingClientRect();
      return [
        r1(clamp(((clientX - r.left) / Math.max(1, r.width)) * 100)),
        r1(clamp(((clientY - r.top) / Math.max(1, r.height)) * 100)),
      ];
    };

    const startStroke = (clientX, clientY) => {
      const [x, y] = toPct(clientX, clientY);
      if (tool === "pin") {
        shapes.push({ type: "pin", x, y, color });
        redraw();
        return false;
      }
      lastMoveX = x;
      lastMoveY = y;
      if (tool === "brush") draft = { type: "brush", pts: [[x, y]], color };
      else if (tool === "circle") draft = { type: "circle", cx: x, cy: y, rx: 0.5, ry: 0.5, x0: x, y0: y, color };
      else draft = { type: tool, x1: x, y1: y, x2: x, y2: y, color };
      redraw();
      return true;
    };

    const moveStroke = (clientX, clientY) => {
      if (!draft) return;
      const [x, y] = toPct(clientX, clientY);
      if (x === lastMoveX && y === lastMoveY) return;
      lastMoveX = x;
      lastMoveY = y;
      if (draft.type === "brush") {
        const last = draft.pts[draft.pts.length - 1];
        if (Math.hypot(x - last[0], y - last[1]) >= 0.4) draft.pts.push([x, y]);
      } else if (draft.type === "circle") {
        draft.cx = r1((draft.x0 + x) / 2);
        draft.cy = r1((draft.y0 + y) / 2);
        draft.rx = r1(Math.max(0.8, Math.abs(x - draft.x0) / 2));
        draft.ry = r1(Math.max(0.8, Math.abs(y - draft.y0) / 2));
      } else {
        draft.x2 = x;
        draft.y2 = y;
      }
      redraw();
    };

    const detachActiveListeners = () => {
      window.removeEventListener("pointermove", onWindowPointerMove, true);
      window.removeEventListener("pointerup", onWindowPointerUp, true);
      window.removeEventListener("pointercancel", onWindowPointerCancel, true);
      window.removeEventListener("mousemove", onWindowMouseMove, true);
      window.removeEventListener("mouseup", onWindowMouseUp, true);
      window.removeEventListener("blur", onWindowBlur);
    };

    const finishStroke = () => {
      detachActiveListeners();
      if (!draft) {
        activePointerId = null;
        activePointerType = null;
        return;
      }
      const clean = { ...draft };
      delete clean.x0;
      delete clean.y0;
      shapes.push(clean);
      draft = null;
      activePointerId = null;
      activePointerType = null;
      redraw();
    };

    const attachActiveListeners = () => {
      window.addEventListener("pointermove", onWindowPointerMove, { capture: true, passive: false });
      window.addEventListener("pointerup", onWindowPointerUp, true);
      window.addEventListener("pointercancel", onWindowPointerCancel, true);
      window.addEventListener("mousemove", onWindowMouseMove, true);
      window.addEventListener("mouseup", onWindowMouseUp, true);
      window.addEventListener("blur", onWindowBlur);
    };

    const onWindowPointerMove = (e) => {
      if (!draft) return;
      // Only filter by pointerId for non-mouse pointers (touch/pen); mouse always tracks cleanly
      if (activePointerType && activePointerType !== "mouse" && activePointerId != null && e.pointerId !== activePointerId) {
        return;
      }
      // If mouse button was released outside window and pointerup never arrived, commit cleanly
      if (e.pointerType === "mouse" && e.buttons === 0) {
        finishStroke();
        return;
      }
      if (e.cancelable) e.preventDefault();
      moveStroke(e.clientX, e.clientY);
    };
    const onWindowPointerUp = (e) => {
      if (!draft) return;
      if (activePointerType && activePointerType !== "mouse" && activePointerId != null && e.pointerId !== activePointerId) {
        return;
      }
      finishStroke();
    };
    const onWindowPointerCancel = (e) => {
      if (!draft) return;
      // Never abort a desktop mouse stroke on spurious pointercancel — mousemove/mouseup keep tracking
      if (e.pointerType === "mouse") return;
      if (activePointerId != null && e.pointerId !== activePointerId) return;
      finishStroke();
    };
    const onWindowMouseMove = (e) => {
      if (!draft) return;
      if (e.buttons === 0) {
        finishStroke();
        return;
      }
      if (e.cancelable) e.preventDefault();
      moveStroke(e.clientX, e.clientY);
    };
    const onWindowMouseUp = () => {
      if (!draft) return;
      finishStroke();
    };
    const onWindowBlur = () => {
      if (!draft) return;
      finishStroke();
    };

    const preventNative = (e) => {
      if (e.cancelable) e.preventDefault();
    };
    stage.addEventListener("dragstart", preventNative);
    stage.addEventListener("selectstart", preventNative);
    imgWrap.addEventListener("dragstart", preventNative);
    imgWrap.addEventListener("selectstart", preventNative);
    imgWrap.addEventListener("touchstart", preventNative, { passive: false });

    const beginInteraction = (clientX, clientY, pointerId, pointerType) => {
      // If a previous stroke was somehow left open, commit it before starting a new one
      if (draft) finishStroke();
      activePointerId = pointerId;
      activePointerType = pointerType;
      const started = startStroke(clientX, clientY);
      if (!started) {
        activePointerId = null;
        activePointerType = null;
        return;
      }
      attachActiveListeners();
    };

    imgWrap.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.stopPropagation();
      // For touch/pen, preventDefault stops scrolling; for mouse, let mousedown fire and call preventDefault there
      if (e.pointerType !== "mouse" && e.cancelable) e.preventDefault();
      lastPointerDownTs = Date.now();
      beginInteraction(e.clientX, e.clientY, e.pointerId, e.pointerType || "mouse");
    });

    imgWrap.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      // Ignore the paired mousedown immediately following pointerdown
      if (Date.now() - lastPointerDownTs < 60) return;
      beginInteraction(e.clientX, e.clientY, null, "mouse");
    });

    undoBtn.addEventListener("click", () => {
      shapes.pop();
      redraw();
    });
    clrBtn.addEventListener("click", () => {
      shapes.length = 0;
      redraw();
    });

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(redraw) : null;
    if (ro) ro.observe(imgWrap);

    const onDocKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("keydown", onDocKeyDown, true);

    const close = () => {
      detachActiveListeners();
      document.removeEventListener("keydown", onDocKeyDown, true);
      if (ro) ro.disconnect();
      bg.remove();
    };
    closeBtn.addEventListener("click", close);

    // Only close on backdrop click if the pointer also started on the backdrop
    let backdropDown = false;
    bg.addEventListener("pointerdown", (e) => {
      backdropDown = e.target === bg;
    });
    bg.addEventListener("click", (e) => {
      if (backdropDown && e.target === bg) close();
      backdropDown = false;
    });

    const buildPayload = () => {
      const rawText = ta.value.trim();
      if (!rawText && shapes.length === 0) {
        ta.focus();
        return null;
      }
      const text = rawText || "(Visual markup)";
      const updatedTarget = { ...targetInfo, shapes: shapes.slice() };
      const anc = shapeAnchor(shapes);
      if (anc) {
        updatedTarget.xPct = anc.xPct;
        updatedTarget.yPct = anc.yPct;
      }
      return { target: updatedTarget, tag: chosenTag, text };
    };

    saveBtn.addEventListener("click", () => {
      const payload = buildPayload();
      if (!payload) return;
      onSave(payload);
      close();
    });
    if (sendBtn) {
      sendBtn.addEventListener("click", () => {
        const payload = buildPayload();
        if (!payload) return;
        onSendNow(payload);
        close();
      });
    }
    ta.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        const payload = buildPayload();
        if (!payload) return;
        onSave(payload);
        close();
      }
    });

    updateControls();
    requestAnimationFrame(redraw);
    setTimeout(redraw, 60);
  };

  root.__ReviewAnnotatorDraw = {
    describeShapes,
    renderShapeOverlays,
    renderAnnotatedAttachments,
    exportAnnotatedSheet,
    openSketchModal,
  };
})(typeof window !== "undefined" ? window : globalThis);

;
/* review-canvas Flexible Blocks — Text-Selection Pill, Compare Slider, Test Suite Triage, Editable Tables + Diff Tracker */
(function (root) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const createBlocksController = ({ core, getState, setVerdict, openComposer, onTableChange, isLive, defaultFps }) => {
    // Persistent UI state across SSE hot-swaps
    const compareSplitState = new Map();
    const testSuiteUiState = new Map(); // suiteKey -> { filter, query, openDetails: Set }
    const tableStores = new Map(); // tableId -> { initial, current, sortCol, sortDir, filter, addCounter }

    /* ============================================================
     * A. Text-Selection Commenting Pill
     * ============================================================ */
    const selPill = el("div", "ra-selection-pill ra-ui");
    const selBtn = el("button", "", "Comment on selection");
    selBtn.type = "button";
    selPill.appendChild(selBtn);
    document.body.appendChild(selPill);

    let pendingSelection = null;
    let pendingSelCoords = { x: 0, y: 0 };
    let selTimer = null;

    const hideSelectionPill = () => {
      selPill.classList.remove("ra-visible");
      pendingSelection = null;
    };

    const inspectSelection = () => {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        hideSelectionPill();
        return;
      }
      const range = sel.getRangeAt(0);
      const common =
        range.commonAncestorContainer.nodeType === 1
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (!common || core.isUiNode(common)) {
        hideSelectionPill();
        return;
      }
      if (common.closest("input, textarea, select, [contenteditable='true'], .ra-cell-input")) {
        hideSelectionPill();
        return;
      }
      // Require selection to be inside a review item or main content
      const insideReview = common.closest("[data-review-item], [data-test-case], main, article, section");
      if (!insideReview) {
        hideSelectionPill();
        return;
      }
      const info = core.describeSelection(range, defaultFps);
      if (!info || info.exactQuote.length < 2) {
        hideSelectionPill();
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        hideSelectionPill();
        return;
      }
      pendingSelection = info;
      const cx = Math.max(84, Math.min(window.innerWidth - 84, rect.left + rect.width / 2));
      const cy = Math.max(44, rect.top - 8);
      pendingSelCoords = { x: cx, y: rect.bottom + 8 };
      selPill.style.left = `${cx + window.scrollX}px`;
      selPill.style.top = `${cy + window.scrollY}px`;
      selPill.classList.add("ra-visible");
    };

    const scheduleInspectSelection = () => {
      clearTimeout(selTimer);
      selTimer = setTimeout(inspectSelection, 60);
    };

    document.addEventListener("pointerup", (e) => {
      if (core.isUiNode(e.target)) return;
      scheduleInspectSelection();
    });
    document.addEventListener("keyup", (e) => {
      if (e.key === "Escape") {
        hideSelectionPill();
        return;
      }
      if (e.shiftKey || e.key === "Shift") scheduleInspectSelection();
    });
    document.addEventListener("pointerdown", (e) => {
      if (e.target && e.target.closest && e.target.closest(".ra-selection-pill")) return;
      hideSelectionPill();
    });

    selBtn.addEventListener("pointerdown", (e) => {
      // Prevent clearing browser text selection before click fires
      e.preventDefault();
      e.stopPropagation();
    });
    selBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!pendingSelection) return;
      const info = pendingSelection;
      const coords = pendingSelCoords;
      hideSelectionPill();
      try {
        window.getSelection().removeAllRanges();
      } catch (_) {}
      openComposer(info, coords.x, coords.y, null, null);
    });

    /* ============================================================
     * B. Before / After Comparison Slider ([data-review-compare])
     * ============================================================ */
    const enhanceCompareSliders = (rootEl) => {
      const nodes = (rootEl || document).querySelectorAll("[data-review-compare]");
      nodes.forEach((host, idx) => {
        if (host.dataset.raCompareEnhanced === "1") return;
        const children = Array.from(host.children).filter((c) => !c.classList.contains("ra-ui"));
        if (children.length < 2) return;
        const beforeNode = children[0];
        const afterNode = children[1];
        const key = host.getAttribute("data-review-compare") || host.id || `compare-${idx}`;
        const beforeLabel = host.getAttribute("data-before-label") || "Before";
        const afterLabel = host.getAttribute("data-after-label") || "After";

        const wrap = el("div", "ra-compare-wrap");
        const base = el("div", "ra-compare-base");
        const overlay = el("div", "ra-compare-overlay");
        base.appendChild(afterNode);
        overlay.appendChild(beforeNode);

        const divider = el("div", "ra-compare-divider");
        const handle = el("button", "ra-compare-handle ra-ui", "↔");
        handle.type = "button";
        handle.setAttribute("data-review-drag", "true");
        handle.setAttribute("role", "slider");
        handle.setAttribute("aria-label", `${beforeLabel} vs ${afterLabel} comparison slider`);
        handle.setAttribute("aria-valuemin", "0");
        handle.setAttribute("aria-valuemax", "100");

        const lblBefore = el("span", "ra-compare-label ra-compare-label-before", beforeLabel);
        const lblAfter = el("span", "ra-compare-label ra-compare-label-after", afterLabel);

        wrap.append(base, overlay, divider, handle, lblBefore, lblAfter);
        host.replaceChildren();
        host.appendChild(wrap);
        host.dataset.raCompareEnhanced = "1";

        let pct = compareSplitState.has(key) ? compareSplitState.get(key) : 50;
        const applyPct = (val) => {
          pct = Math.max(0, Math.min(100, Math.round(val * 10) / 10));
          compareSplitState.set(key, pct);
          overlay.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
          divider.style.left = `${pct}%`;
          handle.style.left = `${pct}%`;
          handle.setAttribute("aria-valuenow", String(Math.round(pct)));
        };
        applyPct(pct);

        let dragging = false;
        const updateFromEvent = (e) => {
          const r = wrap.getBoundingClientRect();
          if (r.width <= 0) return;
          applyPct(((e.clientX - r.left) / r.width) * 100);
        };
        wrap.addEventListener("pointerdown", (e) => {
          if (document.body.classList.contains("ra-mode-on") && !e.target.closest(".ra-compare-handle")) {
            return;
          }
          dragging = true;
          try {
            wrap.setPointerCapture(e.pointerId);
          } catch (_) {}
          updateFromEvent(e);
        });
        wrap.addEventListener("pointermove", (e) => {
          if (!dragging) return;
          updateFromEvent(e);
        });
        const stopDrag = () => {
          dragging = false;
        };
        wrap.addEventListener("pointerup", stopDrag);
        wrap.addEventListener("pointercancel", stopDrag);

        handle.addEventListener("keydown", (e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            applyPct(pct - (e.shiftKey ? 10 : 2));
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            applyPct(pct + (e.shiftKey ? 10 : 2));
          }
        });
      });
    };

    /* ============================================================
     * C. Test Cases & QA Suites ([data-review-tests])
     * ============================================================ */
    const enhanceTestSuites = (rootEl) => {
      const suites = (rootEl || document).querySelectorAll("[data-review-tests]");
      suites.forEach((suite, idx) => {
        if (suite.dataset.raTestsEnhanced === "1") return;
        const suiteKey = suite.getAttribute("data-review-tests") || suite.getAttribute("data-review-item") || `suite-${idx}`;
        if (!testSuiteUiState.has(suiteKey)) {
          testSuiteUiState.set(suiteKey, { filter: "all", query: "", detailsState: new Map() });
        }
        const uiState = testSuiteUiState.get(suiteKey);
        const cases = Array.from(suite.querySelectorAll("[data-test-case]"));
        const counts = { all: cases.length, pass: 0, fail: 0, skip: 0 };
        cases.forEach((tc) => {
          const st = (tc.getAttribute("data-status") || "pass").toLowerCase();
          if (counts[st] != null) counts[st]++;
        });

        const bar = el("div", "ra-test-bar ra-ui");
        const pillsWrap = el("div", "ra-test-pills");
        const summaryDefs = [
          ["all", `All (${counts.all})`],
          ["pass", `${counts.pass} Passed`],
          ["fail", `${counts.fail} Failed`],
          ["skip", `${counts.skip} Skipped`],
        ];
        const pillBtns = [];
        summaryDefs.forEach(([key, label]) => {
          const b = el("button", "ra-test-pill" + (uiState.filter === key ? " ra-active" : ""), label);
          b.type = "button";
          b.dataset.filter = key;
          b.addEventListener("click", () => {
            uiState.filter = key;
            pillBtns.forEach((p) => p.classList.toggle("ra-active", p.dataset.filter === key));
            applyFilters();
          });
          pillBtns.push(b);
          pillsWrap.appendChild(b);
        });

        const search = el("input", "ra-test-search");
        search.type = "search";
        search.placeholder = "Filter test cases…";
        search.value = uiState.query;
        search.addEventListener("input", () => {
          uiState.query = search.value;
          applyFilters();
        });

        bar.append(pillsWrap, search);
        const heading = suite.querySelector(":scope > .card-head, :scope > header, :scope > h2, :scope > h3");
        if (heading) heading.after(bar);
        else suite.prepend(bar);

        const applyFilters = () => {
          const q = uiState.query.trim().toLowerCase();
          cases.forEach((tc) => {
            const st = (tc.getAttribute("data-status") || "pass").toLowerCase();
            const statusOk = uiState.filter === "all" || st === uiState.filter;
            const textOk = !q || tc.textContent.toLowerCase().includes(q);
            tc.classList.toggle("ra-hidden", !(statusOk && textOk));
          });
          if (typeof onTableChange === "function") onTableChange({ silent: true });
        };

        // Enhance each test case with expandable details + triage bar
        const suiteVerdicts = core.parseVerdictChoices(
          suite.getAttribute("data-review-verdicts"),
          core.TEST_VERDICTS
        );
        cases.forEach((tc) => {
          const caseId = tc.getAttribute("data-test-case") || "case";
          const status = (tc.getAttribute("data-status") || "pass").toLowerCase();
          const titleNode = tc.querySelector("h1, h2, h3, h4, .test-title, strong");
          const caseLabel = tc.getAttribute("data-review-label") || (titleNode ? core.clipText(titleNode.textContent, 60) : caseId);

          // Add status badge if missing
          if (titleNode && !tc.querySelector(".ra-status-chip")) {
            const chip = el("span", `ra-status-chip ra-status-${status}`, status);
            titleNode.parentElement.insertBefore(chip, titleNode);
            chip.style.marginRight = "8px";
          }

          // Details toggle
          const details = tc.querySelector("[data-test-details]");
          let toggleDetailsBtn = null;
          if (details) {
            const defaultOpen = status === "fail";
            const isOpen = uiState.detailsState.has(caseId) ? uiState.detailsState.get(caseId) : defaultOpen;
            details.classList.toggle("ra-collapsed", !isOpen);
            toggleDetailsBtn = el("button", "ra-vbtn", isOpen ? "Hide trace" : "Show trace");
            toggleDetailsBtn.type = "button";
            toggleDetailsBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              const nextOpen = details.classList.contains("ra-collapsed");
              details.classList.toggle("ra-collapsed", !nextOpen);
              uiState.detailsState.set(caseId, nextOpen);
              toggleDetailsBtn.textContent = nextOpen ? "Hide trace" : "Show trace";
              if (typeof onTableChange === "function") onTableChange({ silent: true });
            });
          }

          const caseBar = el("div", "ra-test-case-bar ra-ui");
          const left = el("div");
          left.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center";
          const choices = core.parseVerdictChoices(tc.getAttribute("data-review-verdicts"), suiteVerdicts);
          const curVerdict = (getState().verdicts || {})[caseId] || "";
          choices.forEach(({ value, label }) => {
            const vb = el("button", `ra-vbtn ra-v-${value}` + (curVerdict === value ? " ra-active" : ""), label);
            vb.type = "button";
            vb.dataset.verdict = value;
            vb.dataset.verdictTarget = caseId;
            vb.addEventListener("click", (e) => {
              e.stopPropagation();
              setVerdict(caseId, value, label);
            });
            left.appendChild(vb);
          });

          const right = el("div");
          right.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center";
          if (toggleDetailsBtn) right.appendChild(toggleDetailsBtn);
          const commentBtn = el(
            "button",
            "ra-vbtn" + (isLive() ? " ra-send-now" : ""),
            isLive() ? "Comment & Send" : "+ Comment"
          );
          commentBtn.type = "button";
          commentBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const r = commentBtn.getBoundingClientRect();
            openComposer(
              {
                kind: "element",
                itemId: caseId,
                itemLabel: caseLabel,
                targetLabel: `Test case (${status})`,
                selector: core.cssPath(tc),
                src: "",
                quote: core.clipText(details ? details.textContent : tc.textContent, 140),
              },
              r.left,
              r.bottom + 8,
              null,
              tc
            );
          });
          right.appendChild(commentBtn);
          caseBar.append(left, right);
          tc.appendChild(caseBar);
        });

        applyFilters();
        suite.dataset.raTestsEnhanced = "1";
      });
    };

    /* ============================================================
     * D. Editable Tables (<table data-review-table="id">)
     * ============================================================ */
    const readTableSchemaAndRows = (table) => {
      const tableId = table.getAttribute("data-review-table") || table.id || "table";
      const label = table.getAttribute("data-review-label") || tableId;
      const ths = Array.from(table.querySelectorAll("thead th")).filter((th) => !th.classList.contains("ra-row-act-head"));
      const columns = ths.map((th, idx) => ({
        key: th.getAttribute("data-col") || core.slugify(th.textContent) || `col_${idx + 1}`,
        label: th.textContent.trim() || `Col ${idx + 1}`,
        type: (th.getAttribute("data-type") || "text").toLowerCase(),
        options: (th.getAttribute("data-options") || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        readonly: th.getAttribute("data-readonly") === "true",
      }));
      const trs = Array.from(table.querySelectorAll("tbody tr"));
      const rows = trs.map((tr, rIdx) => {
        const tds = Array.from(tr.querySelectorAll("td")).filter((td) => !td.classList.contains("ra-row-act-cell"));
        const rowId = tr.getAttribute("data-row-id") || (tds[0] ? core.slugify(tds[0].textContent) : `row-${rIdx + 1}`);
        const values = {};
        columns.forEach((col, cIdx) => {
          values[col.key] = tds[cIdx] ? tds[cIdx].textContent.trim() : "";
        });
        return { rowId, values, deleted: false, isNew: false };
      });
      return {
        tableId,
        label,
        columns,
        snapshot: {
          tableId,
          label,
          columns: columns.map((c) => c.key),
          rows: rows.map((r) => ({ rowId: r.rowId, values: { ...r.values }, deleted: false })),
        },
        rows,
      };
    };

    const enhanceTables = (rootEl) => {
      const tables = (rootEl || document).querySelectorAll("table[data-review-table]");
      tables.forEach((table) => {
        if (table.dataset.raTableEnhanced === "1") return;
        const parsed = readTableSchemaAndRows(table);
        const editable = table.getAttribute("data-editable") !== "false";
        const tableId = parsed.tableId;

        let store = tableStores.get(tableId);
        if (!store) {
          store = {
            tableId,
            label: parsed.label,
            columns: parsed.columns,
            initial: JSON.parse(JSON.stringify(parsed.snapshot)),
            current: JSON.parse(JSON.stringify(parsed.snapshot)),
            sortCol: null,
            sortDir: 0,
            filter: "",
            addCounter: 1,
          };
          tableStores.set(tableId, store);
        } else {
          // On SSE hot-update: refresh initial snapshot from new DOM, then preserve any unsent user edits!
          const prevDiff = core.computeTableDiff(store.initial, store.current);
          store.columns = parsed.columns;
          store.label = parsed.label;
          store.initial = JSON.parse(JSON.stringify(parsed.snapshot));
          store.current = JSON.parse(JSON.stringify(parsed.snapshot));
          if (prevDiff.hasChanges) {
            const byId = new Map(store.current.rows.map((r) => [r.rowId, r]));
            prevDiff.edits.forEach((ed) => {
              const row = byId.get(ed.rowId);
              if (row) row.values[ed.col] = ed.to;
            });
            prevDiff.deleted.forEach((del) => {
              const row = byId.get(del.rowId);
              if (row) row.deleted = true;
            });
            prevDiff.added.forEach((add) => {
              if (!byId.has(add.rowId)) {
                store.current.rows.push({ rowId: add.rowId, values: { ...add.values }, deleted: false, isNew: true });
              }
            });
          }
        }

        // Build wrapper UI
        const wrap = el("div", "ra-table-wrap");
        const controls = el("div", "ra-table-controls ra-ui");
        const left = el("div", "ra-table-controls-left");
        const right = el("div", "ra-table-controls-right");

        const filterInput = el("input", "ra-table-filter");
        filterInput.type = "search";
        filterInput.placeholder = "Filter rows…";
        filterInput.value = store.filter;

        const dirtyPill = el("span", "ra-table-dirty-pill");
        left.append(filterInput, dirtyPill);

        const resetBtn = el("button", "ra-btn", "Reset edits");
        resetBtn.type = "button";
        resetBtn.style.display = "none";

        let addBtn = null;
        if (editable) {
          addBtn = el("button", "ra-btn ra-save", "+ Add row");
          addBtn.type = "button";
          right.append(resetBtn, addBtn);
        } else {
          right.append(resetBtn);
        }
        controls.append(left, right);

        const scroll = el("div", "ra-table-scroll");
        table.parentNode.insertBefore(wrap, table);
        scroll.appendChild(table);
        wrap.append(controls, scroll);
        table.dataset.raTableEnhanced = "1";

        const theadRow = table.querySelector("thead tr");
        const tbody = table.querySelector("tbody") || table.appendChild(document.createElement("tbody"));

        // Enhance header cells with sort handlers
        const ths = Array.from(theadRow.querySelectorAll("th"));
        ths.forEach((th, idx) => {
          const col = store.columns[idx];
          if (!col) return;
          th.classList.add("ra-sortable");
          const ind = el("span", "ra-sort-ind", "");
          th.appendChild(ind);
          th.addEventListener("click", () => {
            if (store.sortCol === col.key) {
              store.sortDir = store.sortDir === 1 ? -1 : store.sortDir === -1 ? 0 : 1;
              if (store.sortDir === 0) store.sortCol = null;
            } else {
              store.sortCol = col.key;
              store.sortDir = 1;
            }
            renderRows();
          });
        });

        if (editable && !theadRow.querySelector(".ra-row-act-head")) {
          const actTh = el("th", "ra-row-act-head", "");
          actTh.style.width = "1%";
          theadRow.appendChild(actTh);
        }

        const updateDiffIndicators = () => {
          const diff = core.computeTableDiff(store.initial, store.current);
          if (diff.hasChanges) {
            dirtyPill.textContent = `${diff.changeCount} pending edit${diff.changeCount > 1 ? "s" : ""}`;
            dirtyPill.classList.add("ra-visible");
            resetBtn.style.display = "inline-flex";
          } else {
            dirtyPill.classList.remove("ra-visible");
            resetBtn.style.display = "none";
          }
          if (typeof onTableChange === "function") onTableChange({ silent: false });
        };

        const openCellEditor = (td, row, col, origVal) => {
          if (row.deleted || col.readonly || td.querySelector(".ra-cell-input")) return;
          const curVal = row.values[col.key] != null ? String(row.values[col.key]) : "";
          let input;
          if (col.type === "select" && col.options.length) {
            input = el("select", "ra-cell-input");
            const opts = col.options.includes(curVal) ? col.options : [curVal, ...col.options];
            opts.forEach((opt) => {
              const o = el("option", "", opt);
              o.value = opt;
              if (opt === curVal) o.selected = true;
              input.appendChild(o);
            });
          } else {
            input = el("input", "ra-cell-input");
            input.type = col.type === "number" ? "number" : "text";
            input.value = curVal;
          }
          td.textContent = "";
          td.appendChild(input);
          input.focus();
          if (input.select) input.select();

          let committed = false;
          const finish = (commit, moveDir = 0) => {
            if (committed) return;
            committed = true;
            if (commit) {
              row.values[col.key] = String(input.value).trim();
              // If new row and first col edited, update rowId if still generic
              if (row.isNew && col.key === store.columns[0].key && row.values[col.key]) {
                const candidate = core.slugify(row.values[col.key]);
                const taken = store.current.rows.some((r) => r !== row && r.rowId === candidate);
                if (!taken) row.rowId = candidate;
              }
            }
            const nextVal = row.values[col.key] != null ? String(row.values[col.key]) : "";
            td.textContent = nextVal;
            const isDirty = !row.isNew && String(origVal).trim() !== nextVal.trim();
            td.classList.toggle("ra-cell-dirty", isDirty);
            td.title = isDirty ? `Original: ${origVal}` : "Click to edit";
            updateDiffIndicators();

            if (moveDir !== 0) {
              const editables = Array.from(tbody.querySelectorAll("td.ra-cell-editable")).filter(
                (cell) => !cell.closest("tr").classList.contains("ra-row-hidden") && !cell.closest("tr").classList.contains("ra-row-deleted")
              );
              const idx = editables.indexOf(td);
              const nextCell = editables[idx + moveDir];
              if (nextCell) nextCell.click();
            }
          };

          input.addEventListener("blur", () => finish(true, 0));
          input.addEventListener("change", () => {
            if (col.type === "select") finish(true, 0);
          });
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish(true, 0);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finish(false, 0);
            } else if (e.key === "Tab") {
              e.preventDefault();
              finish(true, e.shiftKey ? -1 : 1);
            }
          });
        };

        const renderRows = () => {
          // Update sort indicators
          ths.forEach((th, idx) => {
            const col = store.columns[idx];
            const ind = th.querySelector(".ra-sort-ind");
            if (!ind || !col) return;
            if (store.sortCol === col.key) ind.textContent = store.sortDir === 1 ? "▲" : "▼";
            else ind.textContent = "";
          });

          const initById = new Map(store.initial.rows.map((r) => [r.rowId, r]));
          const list = store.current.rows.slice();
          if (store.sortCol && store.sortDir !== 0) {
            const key = store.sortCol;
            const dir = store.sortDir;
            list.sort((a, b) => {
              const av = String(a.values[key] || "");
              const bv = String(b.values[key] || "");
              const an = Number(av), bn = Number(bv);
              if (av !== "" && bv !== "" && !Number.isNaN(an) && !Number.isNaN(bn)) {
                return (an - bn) * dir;
              }
              return av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" }) * dir;
            });
          }

          const q = store.filter.trim().toLowerCase();
          tbody.replaceChildren();
          list.forEach((row) => {
            const orig = initById.get(row.rowId);
            const tr = el("tr");
            tr.setAttribute("data-row-id", row.rowId);
            if (row.isNew) tr.classList.add("ra-row-added");
            if (row.deleted) tr.classList.add("ra-row-deleted");

            const rowText = Object.values(row.values || {}).join(" ").toLowerCase();
            if (q && !rowText.includes(q)) tr.classList.add("ra-row-hidden");

            store.columns.forEach((col) => {
              const td = el("td");
              const val = row.values[col.key] != null ? String(row.values[col.key]) : "";
              td.textContent = val;
              const origVal = orig ? String(orig.values[col.key] ?? "") : "";
              const isDirty = !row.isNew && origVal.trim() !== val.trim();
              if (isDirty) {
                td.classList.add("ra-cell-dirty");
                td.title = `Original: ${origVal}`;
              }
              if (editable && !col.readonly) {
                td.classList.add("ra-cell-editable");
                if (!isDirty) td.title = "Click to edit";
                td.addEventListener("click", (e) => {
                  if (document.body.classList.contains("ra-mode-on")) return;
                  e.stopPropagation();
                  openCellEditor(td, row, col, origVal);
                });
              }
              tr.appendChild(td);
            });

            if (editable) {
              const actTd = el("td", "ra-row-act-cell ra-ui");
              const delBtn = el("button", "ra-btn" + (row.deleted ? "" : " ra-danger"), row.deleted ? "Undo" : "Delete");
              delBtn.type = "button";
              delBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (row.isNew) {
                  store.current.rows = store.current.rows.filter((r) => r !== row);
                } else {
                  row.deleted = !row.deleted;
                }
                renderRows();
                updateDiffIndicators();
              });
              actTd.appendChild(delBtn);
              tr.appendChild(actTd);
            }
            tbody.appendChild(tr);
          });
        };

        filterInput.addEventListener("input", () => {
          store.filter = filterInput.value;
          renderRows();
        });

        if (addBtn) {
          addBtn.addEventListener("click", () => {
            const newId = `new-row-${store.addCounter++}`;
            const values = {};
            store.columns.forEach((c) => {
              values[c.key] = c.type === "select" && c.options.length ? c.options[0] : "";
            });
            const newRow = { rowId: newId, values, deleted: false, isNew: true };
            store.current.rows.push(newRow);
            renderRows();
            updateDiffIndicators();
            const tr = tbody.querySelector(`tr[data-row-id="${CSS.escape(newId)}"]`);
            const firstEditable = tr && tr.querySelector("td.ra-cell-editable");
            if (firstEditable) firstEditable.click();
          });
        }

        resetBtn.addEventListener("click", () => {
          store.current = JSON.parse(JSON.stringify(store.initial));
          renderRows();
          updateDiffIndicators();
        });

        renderRows();
        updateDiffIndicators();
      });
    };

    const getTableDiffs = () => {
      const diffs = [];
      tableStores.forEach((store) => {
        const diff = core.computeTableDiff(store.initial, store.current);
        if (diff.hasChanges) diffs.push(diff);
      });
      return diffs;
    };

    const acknowledgeTableDiffs = () => {
      tableStores.forEach((store) => {
        store.current.rows = store.current.rows.filter((r) => !r.deleted).map((r) => ({ ...r, isNew: false }));
        store.initial = JSON.parse(JSON.stringify(store.current));
      });
    };

    const enhanceAll = (rootEl) => {
      enhanceCompareSliders(rootEl);
      enhanceTestSuites(rootEl);
      enhanceTables(rootEl);
    };

    return {
      enhanceAll,
      getTableDiffs,
      acknowledgeTableDiffs,
      hideSelectionPill,
    };
  };

  root.__ReviewAnnotatorBlocks = { createBlocksController };
})(typeof window !== "undefined" ? window : globalThis);

;
/* review-canvas Adaptive UI — Toolbar/Dock, Popover/Bottom-Sheet, Drawer, Send-to-Agent, SSE Hot-Swap */
(() => {
  if (window.__REVIEW_CANVAS_BOOTED__) return;
  window.__REVIEW_CANVAS_BOOTED__ = true;

  const core = window.__ReviewAnnotatorCore;
  const draw = window.__ReviewAnnotatorDraw;
  const blocksMod = window.__ReviewAnnotatorBlocks;
  if (!core) return;

  const cfg = window.__REVIEW_ANNOTATOR_CONFIG__ || {};
  const bridge = window.__REVIEW_BRIDGE__ || null;
  const isLive = () => Boolean(bridge && typeof bridge.sessionId === "string");
  const bridgeBase =
    bridge && typeof bridge.url === "string"
      ? core.sanitizeBridgeUrl
        ? core.sanitizeBridgeUrl(bridge.url, window.location.origin)
        : ""
      : "";
  const sessionId = (bridge && bridge.sessionId) || "local";

  let reviewId = cfg.reviewId || location.pathname + "::" + document.title;
  let storageKey = "review-canvas::" + reviewId;
  const defaultFps = Number(cfg.defaultFps || 24);
  const tagChoices = cfg.tags || ["UX", "Logic", "Copy", "Bug", "Design", "Question"];

  let workspaceTabs = isLive() && Array.isArray(bridge.tabs) ? bridge.tabs.slice() : [];
  let activeTabId = (isLive() && bridge.activeTab) || (workspaceTabs[0] && workspaceTabs[0].id) || null;
  let multiTabMode = Boolean(isLive() && (bridge.multiTab || workspaceTabs.length > 1));
  const updatedTabs = new Set();
  const tabScrolls = new Map();
  const tabHashes = new Map();
  workspaceTabs.forEach((t) => {
    if (t && t.id && t.hash) tabHashes.set(t.id, t.hash);
  });
  let switchingTab = false;

  const getActiveTabMeta = () => {
    if (!multiTabMode && workspaceTabs.length <= 1) return null;
    return workspaceTabs.find((t) => t.id === activeTabId) || null;
  };

  let state = core.loadState(storageKey);
  let commentMode = false;
  let drawMode = false;
  let drawerOpen = false;
  let sseConnected = false;
  let sending = false;
  let activePopover = null;
  let highlightedEl = null;
  let toastTimer = null;
  let themePopoverOpen = false;
  let themeOpener = null;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PATHS = {
    pin: [
      ["path", { d: "M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z" }],
      ["circle", { cx: "12", cy: "11", r: "2.2" }],
    ],
    draw: [
      ["path", { d: "M12 20h9" }],
      ["path", { d: "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" }],
    ],
    note: [
      ["path", { d: "M12 5v14M5 12h14" }],
    ],
    inbox: [
      ["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
    ],
    palette: [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["path", { d: "M12 3a9 9 0 0 0 0 18V3z", fill: "currentColor", stroke: "none", opacity: "0.28" }],
    ],
    send: [
      ["path", { d: "m22 2-7 20-4-9-9-4Z" }],
      ["path", { d: "M22 2 11 13" }],
    ],
    copy: [
      ["rect", { x: "9", y: "9", width: "13", height: "13", rx: "2" }],
      ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }],
    ],
    system: [
      ["rect", { x: "2", y: "3", width: "20", height: "14", rx: "2" }],
      ["path", { d: "M8 21h8M12 17v4" }],
    ],
    light: [
      ["circle", { cx: "12", cy: "12", r: "4" }],
      ["path", { d: "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" }],
    ],
    dark: [
      ["path", { d: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" }],
    ],
  };

  const svgIcon = (name) => {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "ra-ico");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    (ICON_PATHS[name] || []).forEach(([tag, attrs]) => {
      const node = document.createElementNS(SVG_NS, tag);
      Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
      svg.appendChild(node);
    });
    return svg;
  };

  /* Theme & Curated Palette Controller */
  const themeDefaults = {
    mode: cfg.defaultMode || "system",
    palette: cfg.defaultPalette || "paper",
  };
  let themePrefs = core.loadThemePrefs
    ? core.loadThemePrefs(core.THEME_STORAGE_KEY, themeDefaults)
    : { mode: "system", palette: "paper", custom: false };
  const darkMql =
    typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const getResolvedMode = () =>
    core.resolveThemeMode ? core.resolveThemeMode(themePrefs.mode, Boolean(darkMql && darkMql.matches)) : "light";

  const applyThemeToDom = () => {
    const rootEl = document.documentElement;
    if (!rootEl) return;
    const resolved = getResolvedMode();
    rootEl.setAttribute("data-rc-palette", themePrefs.palette);
    if (themePrefs.custom) {
      rootEl.setAttribute("data-rc-mode", resolved);
      rootEl.setAttribute("data-rc-theme-override", "1");
    } else {
      rootEl.removeAttribute("data-rc-theme-override");
      if (themePrefs.mode === "light" || themePrefs.mode === "dark") {
        rootEl.setAttribute("data-rc-mode", themePrefs.mode);
      } else {
        rootEl.removeAttribute("data-rc-mode");
      }
    }
  };
  applyThemeToDom();

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const save = () => core.saveState(storageKey, state);

  /* Hoist runtime stylesheet into <head> and tag initial author <style> nodes so tab swaps / SSE hot-updates never wipe runtime CSS */
  document.querySelectorAll("style").forEach((s) => {
    if (s.hasAttribute("data-rc-runtime-style")) {
      if (document.head && s.parentNode !== document.head) {
        document.head.appendChild(s);
      }
      return;
    }
    if (!s.hasAttribute("data-rc-hot-style")) {
      s.setAttribute("data-rc-author-style", "1");
    }
  });

  /* Wrap existing document body content into #ra-content-root so SSE/tab updates preserve .ra-ui and runtime style nodes */
  let contentRoot = document.getElementById("ra-content-root");
  if (!contentRoot) {
    contentRoot = el("div");
    contentRoot.id = "ra-content-root";
    const movable = [];
    Array.from(document.body.childNodes).forEach((n) => {
      if (
        n.nodeType === 1 &&
        (n.tagName === "SCRIPT" ||
          n.classList.contains("ra-ui") ||
          n.hasAttribute("data-rc-runtime-style") ||
          n.hasAttribute("data-rc-hot-style"))
      ) {
        return;
      }
      movable.push(n);
    });
    document.body.insertBefore(contentRoot, document.body.firstChild);
    movable.forEach((n) => contentRoot.appendChild(n));
  }

  /* Multi-Tab Live Studio Workspace Bar (shown when >1 tabs or directory workspace) */
  const tabBar = el("nav", "ra-tabbar ra-ui");
  tabBar.setAttribute("aria-label", "Review Workspace Tabs");
  const tabBrand = el("div", "ra-tabbar-brand");
  const tabLiveDot = el("span", "ra-live-dot");
  tabBrand.append(tabLiveDot, el("span", "ra-tabbar-title", "Studio"));
  const tabListEl = el("div", "ra-tablist");
  tabListEl.setAttribute("role", "tablist");
  tabBar.append(tabBrand, tabListEl);
  document.body.insertBefore(tabBar, contentRoot);

  const hoverBox = el("div", "ra-hover-box ra-ui");
  const hoverTag = el("div", "ra-hover-tag");
  hoverBox.appendChild(hoverTag);
  const shapeLayer = el("div", "ra-shape-layer");
  const pinLayer = el("div", "ra-pin-layer");
  const toast = el("div", "ra-toast ra-ui");
  document.body.append(hoverBox, shapeLayer, pinLayer, toast);

  const showToast = (msg) => {
    toast.textContent = msg;
    toast.classList.add("ra-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("ra-show"), 2600);
  };

  /* Toolbar (Floating pill on >=720px, Bottom dock on <720px) */
  const toolbar = el("div", "ra-toolbar ra-ui");
  const modeBtn = el("button");
  modeBtn.type = "button";
  const drawBtn = el("button");
  drawBtn.type = "button";
  const genBtn = el("button", "ra-hide-compact");
  genBtn.type = "button";
  genBtn.append(svgIcon("note"), document.createTextNode("Note"));
  const drawerBtn = el("button");
  drawerBtn.type = "button";
  const themeBtn = el("button", "ra-theme-trigger");
  themeBtn.type = "button";
  themeBtn.title = "Appearance & color palette";
  themeBtn.setAttribute("aria-label", "Appearance and color palette");
  themeBtn.setAttribute("aria-haspopup", "dialog");
  themeBtn.setAttribute("aria-expanded", "false");
  themeBtn.append(el("span", "ra-theme-dot"), svgIcon("palette"));
  const toolbarSep = el("span", "ra-toolbar-sep");
  toolbarSep.setAttribute("aria-hidden", "true");
  const primaryBtn = el("button", "ra-btn-primary");
  primaryBtn.type = "button";
  toolbar.append(modeBtn, drawBtn, genBtn, drawerBtn, themeBtn, toolbarSep, primaryBtn);
  document.body.appendChild(toolbar);

  /* Appearance & Theme Switcher Popover */
  const themePopover = el("div", "ra-theme-popover ra-ui");
  themePopover.setAttribute("role", "dialog");
  themePopover.setAttribute("aria-label", "Appearance and color palette");
  themePopover.appendChild(el("div", "ra-sheet-handle"));

  const tHead = el("div", "ra-theme-head");
  tHead.appendChild(el("span", "ra-theme-title", "Appearance"));
  const tResetBtn = el("button", "ra-theme-reset", "Reset");
  tResetBtn.type = "button";
  tResetBtn.title = "Restore host / system default theme";
  tHead.appendChild(tResetBtn);
  themePopover.appendChild(tHead);

  const tModeSec = el("div");
  tModeSec.appendChild(el("div", "ra-theme-sec-label", "Mode"));
  const tModeSeg = el("div", "ra-mode-seg");
  const modeButtons = {};
  [
    ["system", "System"],
    ["light", "Light"],
    ["dark", "Dark"],
  ].forEach(([mId, mLabel]) => {
    const b = el("button", "ra-mode-btn");
    b.type = "button";
    b.dataset.mode = mId;
    b.append(svgIcon(mId), document.createTextNode(mLabel));
    b.addEventListener("click", () => {
      themePrefs = { ...themePrefs, mode: mId, custom: true };
      applyThemeToDom();
      if (core.saveThemePrefs) core.saveThemePrefs(core.THEME_STORAGE_KEY, themePrefs);
      renderThemeControls();
    });
    modeButtons[mId] = b;
    tModeSeg.appendChild(b);
  });
  tModeSec.appendChild(tModeSeg);
  themePopover.appendChild(tModeSec);

  const tPalSec = el("div");
  tPalSec.appendChild(el("div", "ra-theme-sec-label", "Palette"));
  const tPalGrid = el("div", "ra-palette-grid");
  const paletteCards = {};
  (core.THEME_PALETTES || []).forEach((pal) => {
    const card = el("button", "ra-palette-card");
    card.type = "button";
    card.dataset.palette = pal.id;
    const sw = el("span", "ra-palette-swatch");
    const dot = el("span", "ra-palette-swatch-dot");
    sw.appendChild(dot);
    const meta = el("span", "ra-palette-meta");
    meta.append(el("span", "ra-palette-name", pal.label), el("span", "ra-palette-note", pal.note));
    card.append(sw, meta);
    card.addEventListener("click", () => {
      themePrefs = { ...themePrefs, palette: pal.id, custom: true };
      applyThemeToDom();
      if (core.saveThemePrefs) core.saveThemePrefs(core.THEME_STORAGE_KEY, themePrefs);
      renderThemeControls();
    });
    paletteCards[pal.id] = { card, sw, dot, pal };
    tPalGrid.appendChild(card);
  });
  tPalSec.appendChild(tPalGrid);
  themePopover.appendChild(tPalSec);
  document.body.appendChild(themePopover);

  const renderThemeControls = () => {
    const resolved = getResolvedMode();
    tResetBtn.hidden = !themePrefs.custom;
    Object.entries(modeButtons).forEach(([mId, btn]) => {
      const sel = themePrefs.mode === mId;
      btn.classList.toggle("ra-selected", sel);
      btn.setAttribute("aria-pressed", String(sel));
    });
    Object.entries(paletteCards).forEach(([pId, { card, sw, dot, pal }]) => {
      const sel = themePrefs.palette === pId;
      card.classList.toggle("ra-selected", sel);
      card.setAttribute("aria-pressed", String(sel));
      const [bg, border, accent] = resolved === "dark" ? pal.darkSwatch : pal.lightSwatch;
      sw.style.background = bg;
      sw.style.borderColor = border;
      dot.style.background = accent;
    });
  };
  renderThemeControls();

  tResetBtn.addEventListener("click", () => {
    themePrefs = { ...themeDefaults, custom: false };
    if (core.clearThemePrefs) core.clearThemePrefs(core.THEME_STORAGE_KEY);
    applyThemeToDom();
    renderThemeControls();
    showToast("Restored default theme");
  });

  const setThemePopoverOpen = (open, opener = null) => {
    const next = open != null ? Boolean(open) : !themePopoverOpen;
    if (next) {
      closePopover();
      themeOpener = opener || themeBtn;
      renderThemeControls();
    }
    themePopoverOpen = next;
    themePopover.classList.toggle("ra-from-top", Boolean(themePopoverOpen && opener === dThemeBtn && window.innerWidth >= 720));
        themePopover.classList.toggle("ra-open", themePopoverOpen);
    themeBtn.classList.toggle("ra-open", themePopoverOpen);
    themeBtn.setAttribute("aria-expanded", String(themePopoverOpen));
    if (dThemeBtn) dThemeBtn.setAttribute("aria-expanded", String(themePopoverOpen));
  };

  if (darkMql) {
    const onSchemeChange = () => {
      if (themePrefs.mode === "system") {
        applyThemeToDom();
        renderThemeControls();
      }
    };
    if (typeof darkMql.addEventListener === "function") darkMql.addEventListener("change", onSchemeChange);
    else if (typeof darkMql.addListener === "function") darkMql.addListener(onSchemeChange);
  }

  /* Feedback Drawer */
  const drawer = el("aside", "ra-drawer ra-ui");
  const dHead = el("div", "ra-drawer-head");
  const dTitleWrap = el("div");
  const dTitle = el("h3");
  const dStatusDot = el("span", "ra-live-dot");
  dTitle.append(isLive() ? dStatusDot : document.createTextNode(""), document.createTextNode("Review Feedback"));
  const dSub = el(
    "div",
    "ra-drawer-sub",
    isLive() ? `Live Studio · Session ${sessionId}` : "Standalone / Inline mode · Press C to pin, D to draw"
  );
  dTitleWrap.append(dTitle, dSub);
  const dHeadActions = el("div", "ra-drawer-head-actions");
  const dThemeBtn = el("button", "ra-btn ra-btn-icon");
  dThemeBtn.type = "button";
  dThemeBtn.title = "Appearance & color palette";
  dThemeBtn.setAttribute("aria-label", "Appearance and color palette");
  dThemeBtn.setAttribute("aria-haspopup", "dialog");
  dThemeBtn.setAttribute("aria-expanded", "false");
  dThemeBtn.append(el("span", "ra-theme-dot"), svgIcon("palette"));
  const dClose = el("button", "ra-btn", "Close");
  dClose.type = "button";
  dHeadActions.append(dThemeBtn, dClose);
  dHead.append(dTitleWrap, dHeadActions);

  const dActions = el("div", "ra-drawer-actions");
  const dSend = isLive() ? el("button", "ra-btn ra-send-now", "Send to Agent") : null;
  if (dSend) dSend.type = "button";
  const dCopy = el("button", "ra-btn" + (isLive() ? "" : " ra-save"), "Copy Markdown");
  dCopy.type = "button";
  const dPng = el("button", "ra-btn", "Export PNG Sheet");
  dPng.type = "button";
  const dDlMd = el("button", "ra-btn", ".md");
  dDlMd.type = "button";
  const dDlJson = el("button", "ra-btn", ".json");
  dDlJson.type = "button";
  const dImportBtn = el("button", "ra-btn", "Import");
  dImportBtn.type = "button";
  const dImportFile = el("input");
  Object.assign(dImportFile, { type: "file", accept: ".json,application/json" });
  dImportFile.style.display = "none";
  const dClear = el("button", "ra-btn ra-danger", "Clear");
  dClear.type = "button";
  const dBody = el("div", "ra-drawer-body");

  if (dSend) dActions.append(dSend);
  dActions.append(dCopy, dPng, dDlMd, dDlJson, dImportBtn, dImportFile, dClear);
  drawer.append(dHead, dActions, dBody);
  document.body.appendChild(drawer);

  const closePopover = () => {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  };

  const setVerdict = (itemId, value, label) => {
    if (state.verdicts[itemId] === value) {
      delete state.verdicts[itemId];
      if (state.verdictLabels) delete state.verdictLabels[itemId];
    } else {
      state.verdicts[itemId] = value;
      if (!state.verdictLabels) state.verdictLabels = {};
      state.verdictLabels[itemId] = label || value;
    }
    save();
    refreshAll();
  };

  const blocks = blocksMod
    ? blocksMod.createBlocksController({
        core,
        getState: () => state,
        setVerdict,
        openComposer: (...args) => openComposer(...args),
        onTableChange: ({ silent } = {}) => {
          if (silent) renderPins();
          else refreshAll();
        },
        isLive,
        defaultFps,
      })
    : null;

  const getTableDiffs = () => (blocks ? blocks.getTableDiffs() : []);

  const showMarkdownModal = (md, heading = "Review Feedback Markdown (copy & paste into chat)") => {
    const bg = el("div", "ra-modal-bg ra-ui");
    const box = el("div", "ra-modal");
    box.append(el("strong", "", heading), el("pre", "", md));
    const close = el("button", "ra-btn ra-save", "Close");
    close.type = "button";
    close.style.alignSelf = "flex-end";
    close.addEventListener("click", () => bg.remove());
    box.appendChild(close);
    bg.addEventListener("click", (e) => {
      if (e.target === bg) bg.remove();
    });
    bg.appendChild(box);
    document.body.appendChild(bg);
  };

  const copyMarkdown = async (overridePayload = null) => {
    const payload =
      overridePayload ||
      core.buildFeedbackPayload({
        mode: "batch",
        sessionId,
        tab: getActiveTabMeta(),
        state,
        tableDiffs: getTableDiffs(),
      });
    try {
      await navigator.clipboard.writeText(payload.markdown);
      showToast("Copied feedback Markdown for AI!");
    } catch (_) {
      showMarkdownModal(payload.markdown);
    }
  };

  const sendFeedbackToBridge = async ({ mode = "batch", singleComment = null } = {}) => {
    if (!isLive()) {
      await copyMarkdown();
      return false;
    }
    if (sending) return false;
    const tableDiffs = mode === "batch" ? getTableDiffs() : [];
    const commentsToSend =
      mode === "single-comment" && singleComment
        ? [singleComment]
        : state.comments.filter((c) => !c.sent);
    const verdictsToSend = mode === "batch" ? state.verdicts : {};

    if (!commentsToSend.length && !Object.keys(verdictsToSend).length && !tableDiffs.length) {
      // If everything was already marked sent, allow resending full batch
      if (mode === "batch" && state.comments.length) {
        commentsToSend.push(...state.comments);
      } else {
        showToast("Add a comment, verdict, or table edit before sending");
        return false;
      }
    }

    sending = true;
    refreshToolbar();
    try {
      const attachments = draw ? await draw.renderAnnotatedAttachments(commentsToSend) : [];
      const activeTab = getActiveTabMeta();
      const payload = core.buildFeedbackPayload({
        mode,
        sessionId,
        tab: activeTab,
        state,
        commentsOverride: commentsToSend,
        verdictsOverride: verdictsToSend,
        tableDiffs,
      });

      const res = await fetch(`${bridgeBase}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          mode,
          title: payload.json.title,
          tabId: activeTab ? activeTab.id : null,
          tabLabel: activeTab ? activeTab.label : null,
          markdown: payload.markdown,
          verdicts: verdictsToSend,
          verdictLabels: state.verdictLabels || {},
          tableDiffs,
          comments: commentsToSend,
          attachments,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      commentsToSend.forEach((c) => {
        c.sent = true;
        c.sentAt = new Date().toISOString();
      });
      if (mode === "batch" && blocks && tableDiffs.length) {
        blocks.acknowledgeTableDiffs();
      }
      save();
      refreshAll();
      const pngNote = data.savedPngs && data.savedPngs.length ? ` (+${data.savedPngs.length} PNG)` : "";
      showToast(`Sent to agent${pngNote}!`);
      return true;
    } catch (err) {
      const fallback = core.buildFeedbackPayload({
        mode,
        sessionId,
        state,
        commentsOverride: commentsToSend,
        verdictsOverride: verdictsToSend,
        tableDiffs,
      });
      showToast("Live bridge unreachable — opened Markdown copy fallback");
      showMarkdownModal(fallback.markdown, "Bridge disconnected — copy feedback into agent chat");
      return false;
    } finally {
      sending = false;
      refreshToolbar();
    }
  };

  const upsertComment = (existing, targetInfo, tag, text) => {
    let record = existing;
    if (existing) {
      existing.target = targetInfo;
      existing.tag = tag;
      existing.text = text;
      existing.sent = false;
    } else {
      record = {
        id: "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        createdAt: new Date().toISOString(),
        tag,
        text,
        target: targetInfo,
        sent: false,
      };
      state.comments.push(record);
    }
    save();
    refreshAll();
    return record;
  };

  const launchSketch = (targetEl, targetInfo, existing = null) => {
    if (!draw || !targetEl) return;
    closePopover();
    draw.openSketchModal({
      targetEl,
      targetInfo,
      existing,
      tagChoices,
      isLive: isLive(),
      onSave: ({ target, tag, text }) => {
        upsertComment(existing, target, tag, text);
        showToast(existing ? "Mark updated" : "Added to batch");
      },
      onSendNow: async ({ target, tag, text }) => {
        const rec = upsertComment(existing, target, tag, text);
        await sendFeedbackToBridge({ mode: "single-comment", singleComment: rec });
      },
    });
  };

  const openComposer = (targetInfo, clientX, clientY, existing = null, targetEl = null) => {
    if (themePopoverOpen) setThemePopoverOpen(false);
    closePopover();
    const pop = el("div", "ra-popover ra-ui");
    pop.appendChild(el("div", "ra-sheet-handle"));
    pop.appendChild(el("div", "ra-pop-target", core.formatTargetSummary(targetInfo)));

    if (targetInfo.exactQuote) {
      pop.appendChild(el("div", "ra-pop-quote", `"${targetInfo.exactQuote}"`));
    }

    let chosenTag = existing ? existing.tag || "" : "";
    const tagsRow = el("div", "ra-tags");
    tagChoices.forEach((tag) => {
      const tb = el("button", "ra-tag-btn" + (chosenTag === tag ? " ra-selected" : ""), tag);
      tb.type = "button";
      tb.addEventListener("click", () => {
        chosenTag = chosenTag === tag ? "" : tag;
        tagsRow.querySelectorAll(".ra-tag-btn").forEach((x) => x.classList.toggle("ra-selected", x.textContent === chosenTag));
      });
      tagsRow.appendChild(tb);
    });
    pop.appendChild(tagsRow);

    const ta = el("textarea");
    ta.placeholder = "Describe what you want changed or note why it looks good…";
    ta.value = existing ? existing.text : "";
    pop.appendChild(ta);

    const actions = el("div", "ra-pop-actions");
    const mediaEl = targetEl || (targetInfo.selector ? safeQuery(targetInfo.selector) : null);
    if (draw && mediaEl && core.isMedia(mediaEl)) {
      const sketchBtn = el("button", "ra-btn", "Draw / Circle");
      sketchBtn.type = "button";
      sketchBtn.addEventListener("click", () => launchSketch(mediaEl, targetInfo, existing));
      actions.appendChild(sketchBtn);
    } else {
      actions.appendChild(el("span", "ra-hint", "⌘/Ctrl+Enter"));
    }

    const right = el("div", "ra-pop-actions-right");
    const cancelBtn = el("button", "ra-btn", "Cancel");
    cancelBtn.type = "button";
    const saveBtn = el("button", "ra-btn ra-save", existing ? "Update" : "Add to batch");
    saveBtn.type = "button";
    right.append(cancelBtn, saveBtn);

    let sendNowBtn = null;
    if (isLive()) {
      sendNowBtn = el("button", "ra-btn ra-send-now", "Send now");
      sendNowBtn.type = "button";
      right.appendChild(sendNowBtn);
    }

    actions.appendChild(right);
    pop.appendChild(actions);

    document.body.appendChild(pop);
    if (window.innerWidth >= 720) {
      const pw = 372;
      const ph = pop.offsetHeight || 240;
      pop.style.left = Math.max(12, Math.min(window.innerWidth - pw - 12, (clientX || 40) + 14)) + "px";
      pop.style.top = Math.max(12, Math.min(window.innerHeight - ph - 12, (clientY || 60) + 14)) + "px";
    }
    activePopover = pop;
    ta.focus();

    const commit = (sendImmediately = false) => {
      const text = ta.value.trim();
      if (!text) {
        ta.focus();
        return;
      }
      closePopover();
      const rec = upsertComment(existing, targetInfo, chosenTag, text);
      if (sendImmediately) {
        sendFeedbackToBridge({ mode: "single-comment", singleComment: rec });
      } else {
        showToast(existing ? "Comment updated" : "Added to batch");
      }
    };
    saveBtn.addEventListener("click", () => commit(false));
    if (sendNowBtn) sendNowBtn.addEventListener("click", () => commit(true));
    cancelBtn.addEventListener("click", closePopover);
    ta.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        commit(false);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closePopover();
      }
    });
  };

  const safeQuery = (sel) => {
    if (!sel) return null;
    try {
      return document.querySelector(sel);
    } catch (_) {
      return null;
    }
  };

  const injectVerdictBars = () => {
    contentRoot.querySelectorAll("[data-review-item]").forEach((card) => {
      if (card.hasAttribute("data-review-tests")) return; // Test suites have per-case triage bars
      if (card.querySelector(":scope > .ra-verdict-bar, :scope > .card-head + .ra-verdict-bar")) return;
      if (card.querySelector(".ra-verdict-bar") && card.querySelector(".ra-verdict-bar").closest("[data-review-item]") === card) return;

      const itemId = card.getAttribute("data-review-item");
      const itemLabel = card.getAttribute("data-review-label") || itemId;
      const choices = core.parseVerdictChoices(card.getAttribute("data-review-verdicts"), core.DEFAULT_VERDICTS);
      const bar = el("div", "ra-verdict-bar ra-ui");

      choices.forEach(({ value, label }) => {
        const b = el("button", `ra-vbtn ra-v-${value}`, label);
        b.type = "button";
        b.dataset.verdict = value;
        b.dataset.verdictTarget = itemId;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          setVerdict(itemId, value, label);
        });
        bar.appendChild(b);
      });

      const noteBtn = el("button", "ra-vbtn", "+ Comment");
      noteBtn.type = "button";
      noteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const r = noteBtn.getBoundingClientRect();
        openComposer(
          {
            kind: "element",
            itemId,
            itemLabel,
            targetLabel: "Section note",
            selector: core.cssPath(card),
            src: "",
            quote: "",
          },
          r.left,
          r.bottom + 8,
          null,
          card
        );
      });
      bar.appendChild(noteBtn);

      const anchor = card.querySelector(":scope > .card-head, :scope > header, :scope > h2, :scope > h3") || card.firstElementChild;
      if (anchor && anchor.parentNode === card) anchor.after(bar);
      else card.prepend(bar);
    });
  };

  const focusCommentTarget = (comment) => {
    const t = comment.target;
    if (!t || !t.selector) return;
    const node = safeQuery(t.selector);
    if (!node) {
      showToast("Target element not found on page");
      return;
    }
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    if (node.tagName === "VIDEO" && t.timeSec != null) {
      try {
        node.pause();
        node.currentTime = t.timeSec;
      } catch (_) {}
    }
    if (highlightedEl) highlightedEl.classList.remove("ra-el-highlight");
    node.classList.add("ra-el-highlight");
    highlightedEl = node;
    setTimeout(() => {
      if (highlightedEl === node) node.classList.remove("ra-el-highlight");
    }, 1800);
    const pin = pinLayer.querySelector(`.ra-pin[data-cid="${comment.id}"]`);
    if (pin) {
      pin.classList.remove("ra-pulse");
      void pin.offsetWidth;
      pin.classList.add("ra-pulse");
    }
  };

  const renderPins = () => {
    pinLayer.replaceChildren();
    if (draw) draw.renderShapeOverlays(state.comments, shapeLayer);
    state.comments.forEach((c, idx) => {
      const t = c.target;
      if (!t || !t.selector || t.kind === "general") return;
      const node = safeQuery(t.selector);
      if (!node) return;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const kindCls =
        t.kind === "selection" ? " ra-selection-pin" : t.kind === "element" ? " ra-element-pin" : "";
      const sentCls = c.sent ? " ra-pin-sent" : "";
      const pin = el("button", "ra-pin" + kindCls + sentCls, String(idx + 1));
      pin.type = "button";
      pin.dataset.cid = c.id;
      pin.title = `#${idx + 1} ${core.formatTargetSummary(t)}\n${c.text}`;
      const px = t.xPct != null ? rect.left + (t.xPct / 100) * rect.width : rect.right - 10;
      const py = t.yPct != null ? rect.top + (t.yPct / 100) * rect.height : rect.top + 10;
      pin.style.cssText = `left:${px + window.scrollX}px;top:${py + window.scrollY}px`;
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!drawerOpen) toggleDrawer(true);
        focusCommentTarget(c);
        const card = dBody.querySelector(`[data-cid="${c.id}"]`);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      pinLayer.appendChild(pin);
    });
  };

  const renderDrawer = () => {
    dBody.replaceChildren();
    const vEntries = Object.entries(state.verdicts || {}).filter(([, v]) => v);
    if (vEntries.length) {
      const box = el("div", "ra-section-box");
      box.appendChild(el("div", "ra-section-box-title", "Verdicts"));
      vEntries.forEach(([id, v]) => {
        const lbl = (state.verdictLabels && state.verdictLabels[id]) || v;
        box.appendChild(el("div", "", `${id}: ${lbl}`));
      });
      dBody.appendChild(box);
    }

    const tableDiffs = getTableDiffs();
    if (tableDiffs.length) {
      const box = el("div", "ra-section-box");
      box.appendChild(el("div", "ra-section-box-title", "Pending Table Edits"));
      tableDiffs.forEach((d) => {
        d.edits.forEach((ed) => {
          box.appendChild(el("div", "ra-diff-line", `${d.tableId} · ${ed.rowId}.${ed.col}: ${ed.from} → ${ed.to}`));
        });
        d.added.forEach((a) => {
          box.appendChild(el("div", "ra-diff-line", `+ ${d.tableId} · added row ${a.rowId}`));
        });
        d.deleted.forEach((del) => {
          box.appendChild(el("div", "ra-diff-line", `- ${d.tableId} · deleted row ${del.rowId}`));
        });
      });
      dBody.appendChild(box);
    }

    if (!state.comments.length && !vEntries.length && !tableDiffs.length) {
      dBody.appendChild(
        el(
          "div",
          "ra-empty",
          "No feedback yet. Press C to pin any block/media, D to sketch on images/videos, select text to quote, or edit table cells."
        )
      );
      return;
    }

    state.comments.forEach((c, i) => {
      const t = c.target || {};
      const card = el("div", "ra-comment-card" + (c.sent ? " ra-card-sent" : ""));
      const meta = el("div", "ra-comment-meta");
      card.dataset.cid = c.id;
      const numCls =
        t.kind === "pin"
          ? "ra-num"
          : t.kind === "selection"
            ? "ra-num ra-sel"
            : t.kind === "general"
              ? "ra-num ra-gen"
              : "ra-num ra-el";
      meta.append(
        el("span", numCls, String(i + 1)),
        el("span", "ra-target-title", `${t.itemLabel || "Page"} · ${t.targetLabel || "Note"}`)
      );
      if (c.tag) meta.appendChild(el("span", "ra-tag-pill", c.tag));
      if (c.sent) meta.appendChild(el("span", "ra-sent-pill", "Sent"));
      card.appendChild(meta);

      const det = [];
      if (t.frame != null) det.push(`frame ${t.frame} (${Number(t.timeSec).toFixed(2)}s)`);
      if (t.xPct != null) det.push(`pin (${t.xPct}%, ${t.yPct}%)`);
      if (t.shapes && t.shapes.length) det.push(`${t.shapes.length} mark${t.shapes.length > 1 ? "s" : ""}`);
      if (t.exactQuote) det.push(`"${core.clipText(t.exactQuote, 64)}"`);
      else if (t.quote) det.push(`"${core.clipText(t.quote, 56)}"`);
      if (det.length) card.appendChild(el("div", "ra-target-detail", det.join(" · ")));

      card.appendChild(el("div", "ra-comment-text", c.text));
      const foot = el("div", "ra-comment-foot");
      const mediaEl = t.selector ? safeQuery(t.selector) : null;
      if (draw && mediaEl && core.isMedia(mediaEl)) {
        const dBtn = el("button", "ra-btn", "Draw");
        dBtn.type = "button";
        dBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          launchSketch(mediaEl, t, c);
        });
        foot.appendChild(dBtn);
      }
      if (isLive() && !c.sent) {
        const sendOneBtn = el("button", "ra-btn ra-send-now", "Send now");
        sendOneBtn.type = "button";
        sendOneBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          sendFeedbackToBridge({ mode: "single-comment", singleComment: c });
        });
        foot.appendChild(sendOneBtn);
      }
      const editBtn = el("button", "ra-btn", "Edit");
      editBtn.type = "button";
      const delBtn = el("button", "ra-btn ra-danger", "Delete");
      delBtn.type = "button";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openComposer(t, Math.max(20, window.innerWidth - 780), 80, c, mediaEl);
      });
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.comments = state.comments.filter((x) => x.id !== c.id);
        save();
        refreshAll();
      });
      foot.append(editBtn, delBtn);
      card.appendChild(foot);
      card.addEventListener("click", () => focusCommentTarget(c));
      dBody.appendChild(card);
    });
  };

  const refreshToolbar = () => {
    const compact = window.innerWidth < 720;
    modeBtn.replaceChildren();
    modeBtn.append(svgIcon("pin"), document.createTextNode(commentMode ? (compact ? "Pin: ON" : "Pin: ON (C)") : compact ? "Pin" : "Pin (C)"));
    modeBtn.classList.toggle("ra-btn-on", commentMode && !drawMode);

    drawBtn.replaceChildren();
    drawBtn.append(svgIcon("draw"), document.createTextNode(drawMode ? (compact ? "Draw: ON" : "Draw: ON (D)") : compact ? "Draw" : "Draw (D)"));
    drawBtn.classList.toggle("ra-btn-draw", drawMode);

    const tableEditsCount = getTableDiffs().reduce((sum, d) => sum + d.changeCount, 0);
    const unsentComments = state.comments.filter((c) => !c.sent).length;
    const totalCount =
      (isLive() ? unsentComments : state.comments.length) +
      Object.keys(state.verdicts || {}).length +
      tableEditsCount;

    drawerBtn.replaceChildren();
    drawerBtn.append(svgIcon("inbox"), document.createTextNode(compact ? "List" : "Feedback"));
    if (totalCount > 0) drawerBtn.appendChild(el("span", "ra-badge", String(totalCount)));

    primaryBtn.replaceChildren();
    primaryBtn.disabled = sending;
    if (isLive()) {
      const dot = el("span", "ra-live-dot" + (sseConnected ? "" : " ra-disconnected"));
      primaryBtn.append(dot, document.createTextNode(sending ? "Sending…" : compact ? "Send" : "Send to Agent"));
      dStatusDot.classList.toggle("ra-disconnected", !sseConnected);
      if (dSend) dSend.disabled = sending;
    } else {
      primaryBtn.append(svgIcon("copy"), document.createTextNode(compact ? "Copy" : "Copy for AI"));
    }
  };

  const getTabPendingCount = (tab) => {
    if (!tab) return 0;
    if (tab.id === activeTabId) {
      const unsent = state.comments.filter((c) => !c.sent).length;
      const verdicts = Object.keys(state.verdicts || {}).length;
      const tableEdits = getTableDiffs().reduce((sum, d) => sum + d.changeCount, 0);
      return unsent + verdicts + tableEdits;
    }
    if (!tab.reviewId) return 0;
    const saved = core.loadState("review-canvas::" + tab.reviewId);
    const unsent = (saved.comments || []).filter((c) => !c.sent).length;
    const verdicts = Object.keys(saved.verdicts || {}).length;
    return unsent + verdicts;
  };

  const renderTabBar = () => {
    const show = isLive() && (multiTabMode || workspaceTabs.length > 1);
    tabBar.classList.toggle("ra-tabbar-visible", show);
    document.body.classList.toggle("ra-has-tabbar", show);
    if (!show) return;
    tabLiveDot.classList.toggle("ra-disconnected", !sseConnected);
    tabListEl.replaceChildren();
    workspaceTabs.forEach((tab, idx) => {
      const isActive = tab.id === activeTabId;
      const btn = el("button", "ra-tab" + (isActive ? " ra-tab-active" : ""));
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(isActive));
      btn.dataset.tabId = tab.id;
      btn.title = idx < 9 ? `${tab.title || tab.label} (Alt+${idx + 1})` : tab.title || tab.label;
      btn.appendChild(el("span", "ra-tab-label", tab.label || tab.id));
      const pending = getTabPendingCount(tab);
      if (pending > 0) {
        btn.appendChild(el("span", "ra-tab-count", String(pending)));
      }
      if (!isActive && updatedTabs.has(tab.id)) {
        const dot = el("span", "ra-tab-updated-dot");
        dot.title = "Updated by agent";
        btn.appendChild(dot);
      }
      btn.addEventListener("click", () => {
        if (!isActive) switchToTab(tab.id);
      });
      tabListEl.appendChild(btn);
    });
  };

  const FORBIDDEN_TAGS = new Set([
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "base",
    "meta",
    "link",
    "style",
    "form",
    "portal",
    "noscript",
    "foreignobject",
  ]);
  const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction", "poster", "data"]);

  const sanitizeNodeTree = (node) => {
    if (node.nodeType === 1) {
      const tag = node.localName ? node.localName.toLowerCase() : node.tagName.toLowerCase();
      if (FORBIDDEN_TAGS.has(tag)) {
        node.remove();
        return;
      }
      Array.from(node.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || name === "srcdoc") {
          node.removeAttribute(attr.name);
          return;
        }
        if (URL_ATTRS.has(name)) {
          const safe = core.sanitizeUrlAttr ? core.sanitizeUrlAttr(attr.value) : null;
          if (safe === null) node.removeAttribute(attr.name);
          else if (safe !== attr.value) node.setAttribute(attr.name, safe);
        }
      });
    }
    Array.from(node.childNodes).forEach((child) => sanitizeNodeTree(child));
  };

  const replaceContentSafe = (htmlText) => {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(String(htmlText || ""), "text/html");
    const frag = document.createDocumentFragment();
    Array.from(parsed.body.childNodes).forEach((child) => {
      sanitizeNodeTree(child);
      if (child.parentNode) {
        frag.appendChild(document.importNode(child, true));
      }
    });
    contentRoot.replaceChildren(frag);
  };

  const replaceAuthorStyles = (stylesText) => {
    document.querySelectorAll("style[data-rc-author-style]").forEach((s) => s.remove());
    let styleTag = document.querySelector("style[data-rc-hot-style]");
    const runtimeStyle = document.querySelector("style[data-rc-runtime-style]");
    if (!styleTag) {
      styleTag = document.createElement("style");
      styleTag.setAttribute("data-rc-hot-style", "1");
      if (runtimeStyle && runtimeStyle.parentNode === document.head) {
        document.head.insertBefore(styleTag, runtimeStyle);
      } else {
        document.head.appendChild(styleTag);
      }
    }
    styleTag.textContent = core.sanitizeCss ? core.sanitizeCss(stylesText || "") : "";
  };

  const switchToTab = async (tabId) => {
    if (!isLive() || !tabId || switchingTab || tabId === activeTabId) return;
    switchingTab = true;
    try {
      if (activeTabId) {
        tabScrolls.set(activeTabId, { x: window.scrollX, y: window.scrollY });
      }
      closePopover();
      if (themePopoverOpen) setThemePopoverOpen(false);
      hoverBox.style.display = "none";

      const res = await fetch(`${bridgeBase}/api/tabs/${encodeURIComponent(tabId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok || !data.tab) throw new Error("Invalid tab response");

      const t = data.tab;
      activeTabId = t.id;
      updatedTabs.delete(t.id);
      if (t.hash) tabHashes.set(t.id, t.hash);

      reviewId = t.reviewId || `${sessionId}::${t.id}`;
      storageKey = "review-canvas::" + reviewId;
      state = core.loadState(storageKey);

      if (t.title) document.title = t.title;
      replaceAuthorStyles(t.styles || "");
      replaceContentSafe(t.bodyHtml || "");

      try {
        const url = new URL(window.location.href);
        url.searchParams.set("tab", t.id);
        window.history.replaceState(null, "", url.toString());
      } catch (_) {}

      if (blocks) blocks.enhanceAll(contentRoot);
      injectVerdictBars();
      refreshAll();

      const savedScroll = tabScrolls.get(t.id) || { x: 0, y: 0 };
      requestAnimationFrame(() => window.scrollTo(savedScroll.x, savedScroll.y));
    } catch (err) {
      showToast(`Could not open tab: ${err.message}`);
    } finally {
      switchingTab = false;
    }
  };

  const refreshAll = () => {
    document.body.classList.toggle("ra-mode-on", commentMode || drawMode);
    refreshToolbar();
    renderTabBar();
    document.querySelectorAll(".ra-vbtn[data-verdict-target]").forEach((b) => {
      const targetId = b.dataset.verdictTarget;
      const v = (state.verdicts || {})[targetId] || "";
      b.classList.toggle("ra-active", b.dataset.verdict === v);
    });
    renderPins();
    renderDrawer();
  };

  const toggleDrawer = (force) => {
    drawerOpen = force != null ? force : !drawerOpen;
    drawer.classList.toggle("ra-open", drawerOpen);
  };

  const downloadFile = (name, content, mime) => {
    const a = el("a");
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  /* Unified Pointer hover + click-to-pin / draw */
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return;
      if ((!commentMode && !drawMode) || activePopover) {
        hoverBox.style.display = "none";
        return;
      }
      const target = core.resolveTargetElement(e.target);
      if (
        !target ||
        target.closest("nav") ||
        e.target.closest("a, button, input, select, textarea, [data-review-drag]")
      ) {
        hoverBox.style.display = "none";
        return;
      }
      const r = target.getBoundingClientRect();
      if (target.tagName === "VIDEO" && e.clientY > r.bottom - 44) {
        hoverBox.style.display = "none";
        return;
      }
      hoverBox.style.cssText = `display:block;left:${r.left + window.scrollX}px;top:${r.top + window.scrollY}px;width:${r.width}px;height:${r.height}px`;
      const info = core.describeTarget(target, e.clientX, e.clientY, defaultFps);
      const verb = drawMode && core.isMedia(target) ? "click to draw/circle" : "click to comment";
      hoverTag.textContent = `${info.itemLabel} · ${info.targetLabel} (${verb})`;
    },
    { passive: true }
  );

  document.addEventListener(
    "click",
    (e) => {
      if (core.isUiNode(e.target) || (!commentMode && !drawMode && !e.altKey)) return;
      if (e.target.closest("a, button, input, select, textarea, nav")) return;
      if (e.target.closest("[data-review-drag], .ov-stage") && !e.altKey) return;
      const target = core.resolveTargetElement(e.target);
      if (!target) return;
      const r = target.getBoundingClientRect();
      if (target.tagName === "VIDEO" && e.clientY > r.bottom - 44) return;
      e.preventDefault();
      e.stopPropagation();
      if (target.tagName === "VIDEO") {
        try {
          target.pause();
        } catch (_) {}
      }
      hoverBox.style.display = "none";
      const info = core.describeTarget(target, e.clientX, e.clientY, defaultFps);
      if (drawMode && draw && core.isMedia(target)) launchSketch(target, info);
      else openComposer(info, e.clientX, e.clientY, null, target);
    },
    true
  );

  const togglePin = () => {
    commentMode = !commentMode;
    if (!commentMode) drawMode = false;
    hoverBox.style.display = "none";
    refreshAll();
  };
  const toggleDraw = () => {
    drawMode = !drawMode;
    if (drawMode) commentMode = true;
    hoverBox.style.display = "none";
    refreshAll();
  };

  document.addEventListener("keydown", (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.target && e.target.isContentEditable) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key) && workspaceTabs.length > 1) {
      const idx = Number(e.key) - 1;
      if (workspaceTabs[idx]) {
        e.preventDefault();
        switchToTab(workspaceTabs[idx].id);
        return;
      }
    }
    if (e.key === "c" || e.key === "C") togglePin();
    if (e.key === "d" || e.key === "D") toggleDraw();
    if (e.key === "Escape") {
      if (themePopoverOpen) {
        const opener = themeOpener;
        setThemePopoverOpen(false);
        if (opener && typeof opener.focus === "function") opener.focus();
        return;
      }
      closePopover();
      if (drawerOpen) toggleDrawer(false);
    }
  });

  modeBtn.addEventListener("click", togglePin);
  drawBtn.addEventListener("click", toggleDraw);
  genBtn.addEventListener("click", () =>
    openComposer(
      {
        kind: "general",
        itemId: "general",
        itemLabel: "General",
        targetLabel: "Overall page note",
        selector: "",
        src: "",
        quote: "",
      },
      window.innerWidth - 400,
      window.innerHeight - 280
    )
  );
  themeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setThemePopoverOpen(!themePopoverOpen, themeBtn);
  });
  dThemeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setThemePopoverOpen(!themePopoverOpen, dThemeBtn);
  });
  document.addEventListener("pointerdown", (e) => {
    if (!themePopoverOpen) return;
    if (themePopover.contains(e.target) || themeBtn.contains(e.target) || dThemeBtn.contains(e.target)) return;
    setThemePopoverOpen(false);
  });
  drawerBtn.addEventListener("click", () => toggleDrawer());
  dClose.addEventListener("click", () => toggleDrawer(false));

  primaryBtn.addEventListener("click", () => {
    if (isLive()) sendFeedbackToBridge({ mode: "batch" });
    else copyMarkdown();
  });
  if (dSend) dSend.addEventListener("click", () => sendFeedbackToBridge({ mode: "batch" }));
  dCopy.addEventListener("click", () => copyMarkdown());
  dPng.addEventListener("click", () => draw && draw.exportAnnotatedSheet(state.comments, showToast));
  dDlMd.addEventListener("click", () => {
    const p = core.buildFeedbackPayload({ mode: "batch", sessionId, state, tableDiffs: getTableDiffs() });
    downloadFile("review-feedback.md", p.markdown, "text/markdown");
  });
  dDlJson.addEventListener("click", () => {
    const p = core.buildFeedbackPayload({ mode: "batch", sessionId, state, tableDiffs: getTableDiffs() });
    downloadFile("review-feedback.json", JSON.stringify(p.json, null, 2), "application/json");
  });
  dImportBtn.addEventListener("click", () => dImportFile.click());
  dImportFile.addEventListener("change", async () => {
    const f = dImportFile.files && dImportFile.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data && Array.isArray(data.comments)) {
        state = {
          verdicts: data.verdicts || {},
          verdictLabels: data.verdictLabels || {},
          comments: data.comments,
        };
        save();
        refreshAll();
        showToast(`Imported ${state.comments.length} comments`);
      }
    } catch (_) {
      showToast("Invalid JSON file");
    }
    dImportFile.value = "";
  });
  dClear.addEventListener("click", () => {
    if (!confirm("Clear all verdicts and comments on this review page?")) return;
    state = { verdicts: {}, verdictLabels: {}, comments: [] };
    save();
    refreshAll();
    showToast("Cleared feedback");
  });

  /* Live Studio SSE Hot-Swap */
  const applyHotUpdate = (msg) => {
    const sx = window.scrollX;
    const sy = window.scrollY;
    if (msg.title) document.title = msg.title;
    if (typeof msg.styles === "string") {
      replaceAuthorStyles(msg.styles);
    }
    if (typeof msg.bodyHtml === "string") {
      replaceContentSafe(msg.bodyHtml);
      if (blocks) blocks.enhanceAll(contentRoot);
      injectVerdictBars();
      refreshAll();
    }
    requestAnimationFrame(() => window.scrollTo(sx, sy));
    showToast("Updated by agent");
  };

  if (isLive() && typeof EventSource !== "undefined") {
    let lastHash = null;
    const es = new EventSource(`${bridgeBase}/events`);
    es.addEventListener("ready", (e) => {
      sseConnected = true;
      try {
        const d = JSON.parse(e.data);
        if (d.hash) lastHash = d.hash;
        if (Array.isArray(d.tabs)) {
          workspaceTabs = d.tabs;
          multiTabMode = Boolean(d.multiTab || workspaceTabs.length > 1);
          workspaceTabs.forEach((t) => {
            if (t && t.id && t.hash) tabHashes.set(t.id, t.hash);
          });
          if (!activeTabId && d.activeTab) activeTabId = d.activeTab;
        }
      } catch (_) {}
      refreshToolbar();
      renderTabBar();
    });
    es.addEventListener("tabs", (e) => {
      sseConnected = true;
      try {
        const d = JSON.parse(e.data);
        if (Array.isArray(d.tabs)) {
          workspaceTabs = d.tabs;
          multiTabMode = Boolean(d.multiTab || workspaceTabs.length > 1);
          renderTabBar();
          if (d.selectTab && d.selectTab !== activeTabId) {
            switchToTab(d.selectTab);
          } else if (activeTabId && !workspaceTabs.some((t) => t.id === activeTabId) && workspaceTabs.length) {
            switchToTab(d.activeTab || workspaceTabs[0].id);
          }
        }
      } catch (_) {}
      refreshToolbar();
    });
    es.addEventListener("update", (e) => {
      sseConnected = true;
      try {
        const d = JSON.parse(e.data);
        const targetTabId = d.tabId || activeTabId;
        if (d.tabId && d.label) {
          const match = workspaceTabs.find((t) => t.id === d.tabId);
          if (match) match.label = d.label;
        }
        if (targetTabId && activeTabId && targetTabId !== activeTabId) {
          if (d.hash && tabHashes.get(targetTabId) === d.hash) return;
          if (d.hash) tabHashes.set(targetTabId, d.hash);
          updatedTabs.add(targetTabId);
          renderTabBar();
          showToast(`Updated tab: ${d.label || targetTabId}`);
          return;
        }
        const prevHash = targetTabId ? tabHashes.get(targetTabId) : lastHash;
        if (d.hash && d.hash === prevHash) return;
        lastHash = d.hash || lastHash;
        if (targetTabId && d.hash) tabHashes.set(targetTabId, d.hash);
        applyHotUpdate(d);
      } catch (_) {}
      refreshToolbar();
      renderTabBar();
    });
    es.onerror = () => {
      sseConnected = false;
      refreshToolbar();
      renderTabBar();
    };
  }

  window.addEventListener("resize", () => {
    refreshToolbar();
    renderPins();
  }, { passive: true });
  window.addEventListener("load", renderPins, { passive: true });
  document.addEventListener("loadedmetadata", renderPins, true);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(renderPins).observe(contentRoot);
  }

  if (blocks) blocks.enhanceAll(contentRoot);
  injectVerdictBars();
  refreshAll();
})();
