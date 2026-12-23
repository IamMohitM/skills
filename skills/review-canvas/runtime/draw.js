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
