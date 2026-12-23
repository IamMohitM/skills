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
