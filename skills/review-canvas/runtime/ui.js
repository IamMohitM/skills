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
