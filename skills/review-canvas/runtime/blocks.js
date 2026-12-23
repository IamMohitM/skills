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
