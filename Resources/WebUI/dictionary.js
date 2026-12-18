// ============================================================================
// BUILT-IN OFFLINE MDICT DICTIONARY UI (FLOATING QUICK-LOOK + FULL PANEL)
// ============================================================================

const dictState = {
  dictionaries: [],
  folders: [],
  loadedList: false,
  // Floating quick-look popover state
  popOpen: false,
  popQuery: "",
  popResults: [],
  popActiveDictId: "",
  popEntryView: {}, // { [dictId]: { idx, mode: 'single' | 'split' } }
  popHistory: [],
  popHistIdx: -1,
  // Where the dictionary opens: "dock" (right sidebar) | "float" (the popover above); remembered
  placement: "dock",
  // Sidebar tab state; panelOpen is set by the sidebar (onDictRailVisibility)
  panelOpen: false,
  panelView: "search", // "search" | "manage"
  panelQuery: "",
  panelResults: [],
  panelActiveDictId: "",
  panelEntryView: {}, // { [dictId]: { idx, mode: 'single' | 'split' } }
  panelHistory: [],
  panelHistIdx: -1,
  suggestTimer: null
};

// Listen for `entry://` cross-reference clicks from inside isolated dictionary iframes
window.addEventListener("message", (ev) => {
  const data = ev && ev.data;
  if (!data || data.type !== "dict-entry-jump" || !data.word) return;
  const pop = document.getElementById("dictQuickPopover");
  const fromPopover = Boolean(pop) && Array.from(pop.querySelectorAll("iframe")).some(f => f.contentWindow === ev.source);
  if (fromPopover) {
    performQuickDictLookup(data.word, null, data.dictId || "");
  } else {
    performPanelDictLookup(data.word, data.dictId || "");
  }
});

async function ensureDictListLoaded(forceReload) {
  if (!nativeBridge.isAvailable) return;
  if (dictState.loadedList && !forceReload) return;
  try {
    const res = await nativeBridge.invoke(forceReload ? "dictReload" : "dictList");
    if (res && Array.isArray(res.dictionaries)) {
      dictState.dictionaries = res.dictionaries;
      dictState.folders = Array.isArray(res.folders) ? res.folders : [];
      dictState.loadedList = true;
      updateDictTopbarBadge();
    }
  } catch (err) {
    console.warn("Dictionary list load error:", err);
  }
}

function updateDictTopbarBadge() {
  const btn = document.getElementById("dictPanelToggleBtn");
  if (!btn) return;
  btn.classList.toggle("active", dictState.panelOpen || dictState.popOpen);
}

function cleanSelectedLookupText(raw) {
  return String(raw || "")
    .replace(/\[\[([^|\]]+)(?:\|[^\]]*)?\]\]/g, "$1")
    .replace(/\{\{([^|}]+)(?:\|[^}]*)?\}\}/g, "$1")
    .replace(/[｜|](?=[^｜|（）()<>《》\r\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\)))/g, "")
    .replace(/[（(][ぁ-んァ-ヶー・]+[）)]/g, "")
    .replace(/\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)/g, "")
    .replace(/[\u3190-\u319f]+/g, "")
    .replace(/_[ァ-ヶーぁ-ん]+/g, "")
    .replace(/^[\s。、・「」『』（）()［］[\]【】〈〉《》.,;:!?"']+|[\s。、・「」『』（）()［］[\]【】〈〉《》.,;:!?"']+$/g, "")
    .trim();
}

function getSelectedTextForDict() {
  if (typeof pendingHighlightSelection !== "undefined" && pendingHighlightSelection && pendingHighlightSelection.snapshot) {
    const cleaned = cleanSelectedLookupText(pendingHighlightSelection.snapshot);
    if (cleaned) return cleaned;
  }
  const sel = window.getSelection ? window.getSelection() : null;
  if (sel && !sel.isCollapsed) {
    const cleaned = cleanSelectedLookupText(sel.toString());
    if (cleaned) return cleaned;
  }
  return "";
}

function getSelectionAnchorRect() {
  const sel = window.getSelection ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) return rect;
  }
  const tb = document.getElementById("hlToolbar");
  if (tb && tb.classList.contains("open")) {
    return tb.getBoundingClientRect();
  }
  return null;
}

function captureDictSourceTarget() {
  const doc = typeof getActiveDoc === "function" ? getActiveDoc() : null;
  if (!doc) { dictState.sourceTarget = null; return; }
  if (typeof pendingHighlightSelection !== "undefined" && pendingHighlightSelection && pendingHighlightSelection.paraId) {
    dictState.sourceTarget = {
      docId: doc.id,
      paraId: pendingHighlightSelection.paraId,
      layer: pendingHighlightSelection.layer || "primary",
      start: pendingHighlightSelection.start,
      end: pendingHighlightSelection.end,
      snapshot: pendingHighlightSelection.snapshot || ""
    };
    return;
  }
  // If lookup was invoked while a sentence or highlighted span is selected in DOM, capture it
  const sel = window.getSelection ? window.getSelection() : null;
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    const node = sel.anchorNode;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const hlEl = el && el.closest && el.closest("mark.hl-mark[data-hl-id]");
    const paraEl = el && el.closest && el.closest("[data-para-id]");
    if (hlEl && paraEl) {
      const pId = paraEl.getAttribute("data-para-id");
      const hlId = hlEl.getAttribute("data-hl-id");
      const para = (doc.paragraphs || []).find(p => p.id === pId);
      const hl = para && (para.highlights || []).find(h => h.id === hlId);
      if (hl) {
        dictState.sourceTarget = {
          docId: doc.id,
          paraId: pId,
          layer: hl.layer || "primary",
          start: hl.start,
          end: hl.end,
          snapshot: hl.snapshot || "",
          hlId: hl.id
        };
        return;
      }
    }
  }
  dictState.sourceTarget = null;
}

window.quickLookupPendingSelection = function(ev) {
  if (ev) ev.stopPropagation();
  const rect = getSelectionAnchorRect();
  const word = getSelectedTextForDict();
  captureDictSourceTarget();
  if (typeof hideHlToolbar === "function") hideHlToolbar();
  lookUpInDictionary(word, rect);
};

window.quickLookupActiveSelection = function() {
  const rect = getSelectionAnchorRect();
  const word = getSelectedTextForDict();
  captureDictSourceTarget();
  if (typeof hideHlToolbar === "function") hideHlToolbar();
  lookUpInDictionary(word, rect);
};

// The separate editor window has no sidebar, so the dictionary always floats there
function isDictFloating() {
  return dictState.placement === "float" || (typeof IS_CW_POPOUT !== "undefined" && IS_CW_POPOUT);
}

// Looks a word up wherever the dictionary currently lives (no word: opens it, ready to type)
function lookUpInDictionary(word, anchorRect) {
  if (isDictFloating()) {
    if (word) performQuickDictLookup(word, anchorRect || null);
    else openQuickDictPopover("", anchorRect || null);
  } else {
    openDictionaryPanel("search", word || "");
  }
}

// Sidebar -> floating window, keeping the word and dictionary on screen
window.popOutDictionary = function() {
  const q = dictState.panelQuery;
  const did = dictState.panelActiveDictId;
  dictState.placement = "float";
  if (isSideRailTabVisible("dict")) {
    if (sideRail.beforeDict) showSideRailTab(sideRail.beforeDict);
    else closeSideRail();
  }
  saveUiPreferences();
  if (q) performQuickDictLookup(q, null, did);
  else openQuickDictPopover("", null);
};

// Floating window -> sidebar
window.dockDictionary = function() {
  const q = dictState.popOpen ? dictState.popQuery : "";
  const did = dictState.popActiveDictId;
  dictState.placement = "dock";
  closeQuickDictPopover();
  openDictionaryPanel("search", q, did);
  saveUiPreferences();
};

// ============================================================================
// 1. FLOATING QUICK-LOOK POPOVER
// ============================================================================

function getDictEntryViewState(isPanel, dictId, entryCount) {
  const map = isPanel ? dictState.panelEntryView : dictState.popEntryView;
  const key = dictId || "_default";
  let st = map[key];
  if (!st) {
    st = { idx: 0, mode: entryCount === 2 ? "split" : "single" };
    map[key] = st;
  }
  if (st.idx < 0 || st.idx >= entryCount) st.idx = 0;
  return st;
}

function renderDictEntryPanes(containerEl, entries, isPanel, dictId, matchedQuery) {
  if (!containerEl) return;
  containerEl.innerHTML = "";
  if (!Array.isArray(entries) || !entries.length) return;

  if (matchedQuery) {
    const note = document.createElement("div");
    note.className = "dict-norm-banner";
    note.textContent = `Matched via「${matchedQuery}」`;
    containerEl.appendChild(note);
  }

  if (entries.length === 1) {
    const frame = document.createElement("iframe");
    frame.className = isPanel ? "dict-entry-frame is-panel" : "dict-entry-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = entries[0].html;
    containerEl.appendChild(frame);
    return;
  }

  const view = getDictEntryViewState(isPanel, dictId, entries.length);
  const rerender = () => renderDictEntryPanes(containerEl, entries, isPanel, dictId, matchedQuery);

  // Compact entry switcher bar so terms with many readings/meanings are effortless to navigate
  const bar = document.createElement("div");
  bar.className = "dict-subentry-bar";

  const pillsWrap = document.createElement("div");
  pillsWrap.className = "dict-subentry-pills";
  entries.forEach((entry, idx) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = (view.mode === "single" && view.idx === idx) ? "dict-subentry-pill active" : "dict-subentry-pill";
    pill.textContent = `${idx + 1}. ${entry.headword}`;
    pill.title = entry.headword;
    pill.addEventListener("click", () => {
      view.idx = idx;
      view.mode = "single";
      rerender();
    });
    pillsWrap.appendChild(pill);
  });
  bar.appendChild(pillsWrap);

  const modeBtn = document.createElement("button");
  modeBtn.type = "button";
  modeBtn.className = view.mode === "split" ? "dict-subentry-mode-btn active" : "dict-subentry-mode-btn";
  modeBtn.textContent = view.mode === "split" ? "Split ✓" : "Split";
  modeBtn.title = view.mode === "split" ? "Switch to single-entry full-height view" : "Show all entries stacked with draggable dividers";
  modeBtn.addEventListener("click", () => {
    view.mode = view.mode === "split" ? "single" : "split";
    rerender();
  });
  bar.appendChild(modeBtn);
  containerEl.appendChild(bar);

  const host = document.createElement("div");
  host.className = (view.mode === "split" && entries.length >= 3) ? "dict-panes-host is-many-split" : "dict-panes-host";
  containerEl.appendChild(host);

  if (view.mode === "single") {
    const entry = entries[view.idx] || entries[0];
    const frame = document.createElement("iframe");
    frame.className = isPanel ? "dict-entry-frame is-panel" : "dict-entry-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = entry.html;
    host.appendChild(frame);
    return;
  }

  const isMany = entries.length >= 3;
  const panes = [];
  entries.forEach((entry, idx) => {
    const pane = document.createElement("div");
    pane.className = "dict-entry-pane";
    if (!isMany) pane.style.flex = "1 1 0px";

    const hdr = document.createElement("div");
    hdr.className = idx > 0 ? "dict-entry-subhead is-splitter" : "dict-entry-subhead";
    const label = document.createElement("span");
    label.textContent = `${idx + 1}. ${entry.headword}`;
    hdr.appendChild(label);

    if (idx > 0) {
      hdr.title = "Drag to resize panels (double-click to reset)";
      const grip = document.createElement("span");
      grip.className = "dict-splitter-grip";
      grip.setAttribute("aria-hidden", "true");
      hdr.appendChild(grip);

      hdr.addEventListener("dblclick", () => {
        const prevPane = panes[idx - 1];
        if (!prevPane) return;
        if (isMany) {
          prevPane.style.flex = "0 0 220px";
          pane.style.flex = "0 0 220px";
        } else {
          const avg = (prevPane.getBoundingClientRect().height + pane.getBoundingClientRect().height) / 2;
          prevPane.style.flex = `${avg} 1 0px`;
          pane.style.flex = `${avg} 1 0px`;
        }
      });

      hdr.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        const prevPane = panes[idx - 1];
        if (!prevPane) return;
        ev.preventDefault();
        ev.stopPropagation();

        const minPaneH = isMany ? 80 : 56;
        const heights = panes.map(p => Math.max(minPaneH, p.getBoundingClientRect().height));
        if (!isMany) {
          panes.forEach((p, i) => { p.style.flex = `${heights[i]} 1 0px`; });
        }

        const startY = ev.clientY;
        const startPrevH = heights[idx - 1];
        const startCurrH = heights[idx];
        const pairSum = startPrevH + startCurrH;

        hdr.classList.add("is-dragging");
        document.body.classList.add("is-resizing-panel");
        document.body.style.cursor = "row-resize";

        const onMove = (me) => {
          const dy = me.clientY - startY;
          if (isMany) {
            const nextPrev = Math.max(minPaneH, startPrevH + dy);
            prevPane.style.flex = `0 0 ${Math.round(nextPrev)}px`;
          } else {
            const nextPrev = Math.max(minPaneH, Math.min(pairSum - minPaneH, startPrevH + dy));
            const nextCurr = pairSum - nextPrev;
            prevPane.style.flex = `${nextPrev} 1 0px`;
            pane.style.flex = `${nextCurr} 1 0px`;
          }
        };
        const onUp = () => {
          hdr.classList.remove("is-dragging");
          document.body.classList.remove("is-resizing-panel");
          document.body.style.cursor = "";
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", onUp);
      });
    }

    const frame = document.createElement("iframe");
    frame.className = isPanel ? "dict-entry-frame is-panel" : "dict-entry-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = entry.html;

    pane.appendChild(hdr);
    pane.appendChild(frame);
    panes.push(pane);
    host.appendChild(pane);
  });
}

function positionQuickDictPopover(anchorRect) {
  const pop = document.getElementById("dictQuickPopover");
  if (!pop) return;
  const savedW = (typeof panelSizes !== "undefined" && typeof panelSizes.dictQuickWidth === "number") ? panelSizes.dictQuickWidth : null;
  const savedH = (typeof panelSizes !== "undefined" && typeof panelSizes.dictQuickHeight === "number") ? panelSizes.dictQuickHeight : null;
  const maxW = Math.max(340, window.innerWidth - 28);
  const maxH = Math.max(260, window.innerHeight - 64);
  const popW = Math.round(Math.max(340, Math.min(savedW || 500, maxW)));
  const popH = Math.round(Math.max(260, Math.min(savedH || 460, maxH)));
  pop.style.width = popW + "px";
  pop.style.height = popH + "px";

  const clampTop = (rawTop) => Math.max(54, Math.min(Math.max(54, window.innerHeight - popH - 12), rawTop));
  const clampLeft = (rawLeft) => Math.max(14, Math.min(Math.max(14, window.innerWidth - popW - 14), rawLeft));

  if (anchorRect) {
    let left = anchorRect.left + anchorRect.width / 2 - popW / 2;
    let top = anchorRect.bottom + 10;
    if (top + popH > window.innerHeight - 16) {
      top = Math.max(54, anchorRect.top - popH - 10);
    }
    pop.style.left = Math.round(clampLeft(left)) + "px";
    pop.style.top = Math.round(clampTop(top)) + "px";
  } else if (!pop.dataset.dragged) {
    pop.style.left = Math.round(clampLeft((window.innerWidth - popW) / 2)) + "px";
    pop.style.top = Math.round(clampTop(78)) + "px";
  } else {
    const curLeft = parseFloat(pop.style.left);
    const curTop = parseFloat(pop.style.top);
    if (Number.isFinite(curLeft)) pop.style.left = Math.round(clampLeft(curLeft)) + "px";
    if (Number.isFinite(curTop)) pop.style.top = Math.round(clampTop(curTop)) + "px";
  }
}

function openQuickDictPopover(initialQuery, anchorRect) {
  const pop = document.getElementById("dictQuickPopover");
  if (!pop) return;
  dictState.popOpen = true;
  pop.classList.add("open");
  updateDictTopbarBadge();
  positionQuickDictPopover(anchorRect);
  ensureDictListLoaded(false);
  renderQuickDictPopover();
  const inp = document.getElementById("dictQuickInput");
  if (inp) {
    if (typeof initialQuery === "string") inp.value = initialQuery;
    inp.focus();
    inp.select();
  }
}

window.closeQuickDictPopover = function() {
  const pop = document.getElementById("dictQuickPopover");
  if (pop) pop.classList.remove("open");
  dictState.popOpen = false;
  updateDictTopbarBadge();
};

async function performQuickDictLookup(rawQuery, anchorRect, preferDictId, skipHistoryPush) {
  const query = cleanSelectedLookupText(rawQuery);
  openQuickDictPopover(query, anchorRect);
  dictState.popQuery = query;

  if (!query) {
    dictState.popResults = [];
    renderQuickDictPopover();
    return;
  }

  if (!skipHistoryPush) {
    if (dictState.popHistIdx < dictState.popHistory.length - 1) {
      dictState.popHistory = dictState.popHistory.slice(0, dictState.popHistIdx + 1);
    }
    if (dictState.popHistory[dictState.popHistory.length - 1] !== query) {
      dictState.popHistory.push(query);
      dictState.popHistIdx = dictState.popHistory.length - 1;
    }
  }

  const bodyEl = document.getElementById("dictQuickBody");
  if (bodyEl) {
    bodyEl.innerHTML = `<div class="dict-status-msg">Looking up「${escapeHtml(query)}」…</div>`;
  }

  if (!nativeBridge.isAvailable) {
    dictState.popResults = [];
    renderQuickDictPopover("Built-in MDict lookup is available inside the native macOS app.");
    return;
  }

  try {
    await ensureDictListLoaded(false);
    const res = await nativeBridge.invoke("dictLookup", { query });
    dictState.popResults = (res && Array.isArray(res.results)) ? res.results : [];
    dictState.popEntryView = {};
    if (preferDictId && dictState.popResults.some(r => r.dictId === preferDictId)) {
      dictState.popActiveDictId = preferDictId;
    } else if (!dictState.popResults.some(r => r.dictId === dictState.popActiveDictId)) {
      dictState.popActiveDictId = dictState.popResults[0] ? dictState.popResults[0].dictId : "";
    }
    renderQuickDictPopover();
  } catch (err) {
    dictState.popResults = [];
    renderQuickDictPopover("Lookup error: " + (err && err.message ? err.message : String(err)));
  }
}

function quickDictStepHistory(delta) {
  const next = dictState.popHistIdx + delta;
  if (next < 0 || next >= dictState.popHistory.length) return;
  dictState.popHistIdx = next;
  performQuickDictLookup(dictState.popHistory[next], null, dictState.popActiveDictId, true);
}

function selectQuickDictTab(dictId) {
  dictState.popActiveDictId = dictId;
  renderQuickDictPopover();
}

function renderQuickDictPopover(overrideMsg) {
  const pop = document.getElementById("dictQuickPopover");
  if (!pop) return;

  const canBack = dictState.popHistIdx > 0;
  const canFwd = dictState.popHistIdx >= 0 && dictState.popHistIdx < dictState.popHistory.length - 1;
  const inp = document.getElementById("dictQuickInput");
  if (inp && document.activeElement !== inp) {
    inp.value = dictState.popQuery || "";
  }

  const backBtn = document.getElementById("dictQuickBackBtn");
  const fwdBtn = document.getElementById("dictQuickFwdBtn");
  if (backBtn) backBtn.disabled = !canBack;
  if (fwdBtn) fwdBtn.disabled = !canFwd;

  const tabsEl = document.getElementById("dictQuickTabs");
  const bodyEl = document.getElementById("dictQuickBody");
  if (!tabsEl || !bodyEl) return;

  if (overrideMsg) {
    tabsEl.innerHTML = "";
    bodyEl.innerHTML = `<div class="dict-status-msg">${escapeHtml(overrideMsg)}</div>`;
    return;
  }

  if (!dictState.popQuery) {
    tabsEl.innerHTML = "";
    const count = dictState.dictionaries.filter(d => d.enabled).length;
    bodyEl.innerHTML = `<div class="dict-status-msg">Type a Classical Japanese word above and press Enter (${count} local ${count === 1 ? "dictionary" : "dictionaries"} active).</div>`;
    return;
  }

  if (!dictState.popResults.length) {
    tabsEl.innerHTML = "";
    const enabledCount = dictState.dictionaries.filter(d => d.enabled).length;
    const hint = enabledCount === 0
      ? `No active dictionaries configured. Put the dictionary back in the sidebar and choose <strong>Manage</strong> to add your dictionary folder.`
      : `No exact entry found for「${escapeHtml(dictState.popQuery)}」across ${enabledCount} active dictionaries. Try shortening inflected endings (e.g., verb/adjective stem) or dock the dictionary in the sidebar for suggestions as you type.`;
    bodyEl.innerHTML = `<div class="dict-status-msg">${hint}</div>`;
    return;
  }

  renderDictResultTabs("quick");

  const activeGroup = dictState.popResults.find(r => r.dictId === dictState.popActiveDictId) || dictState.popResults[0];
  renderDictEntryPanes(bodyEl, activeGroup.entries, false, activeGroup.dictId, activeGroup.matchedQuery || "");
}

function flashDictButton(id, text) {
  const btn = document.getElementById(id);
  if (!btn || btn.dataset.flashing) return;
  const label = btn.textContent;
  btn.dataset.flashing = "1";
  btn.textContent = text;
  setTimeout(() => { btn.textContent = label; delete btn.dataset.flashing; }, 1600);
}

function copyDictEntryToClipboardOrNote(mode, source) {
  const results = source === "panel" ? dictState.panelResults : dictState.popResults;
  const activeId = source === "panel" ? dictState.panelActiveDictId : dictState.popActiveDictId;
  const query = source === "panel" ? dictState.panelQuery : dictState.popQuery;
  const group = results.find(r => r.dictId === activeId) || results[0];
  if (!group || !group.entries.length) return;

  const viewMap = source === "panel" ? dictState.panelEntryView : dictState.popEntryView;
  const viewSt = viewMap && viewMap[group.dictId];
  const activeEntry = (viewSt && group.entries[viewSt.idx]) ? group.entries[viewSt.idx] : group.entries[0];

  // Extract clean readable plain text from the active entry HTML
  const tmp = document.createElement("div");
  tmp.innerHTML = activeEntry.html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");
  const plain = (tmp.textContent || "").replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const excerpt = plain.length > 420 ? plain.slice(0, 420).trim() + "…" : plain;
  const citation = `『${group.dictName}』「${activeEntry.headword || query}」: ${excerpt}`;

  if (mode === "copy") {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(citation).catch(() => {});
    }
    if (source === "panel") flashDictButton("dictPanelCopyBtn", "Copied ✓");
    return;
  }

  // Pin as an Editorial Note directly on the looked-up word/highlight (or active sentence as fallback)
  const doc = typeof getActiveDoc === "function" ? getActiveDoc() : null;
  if (!doc) return;
  if (typeof isScribe !== "undefined" && !isScribe) {
    alert("Editing is currently locked. Unlock editing in the top bar to insert a note.");
    return;
  }

  const nowMs = Date.now();
  let pinned = false;
  const st = dictState.sourceTarget;
  if (st && st.docId === doc.id && st.paraId && typeof st.start === "number" && typeof st.end === "number" && st.end > st.start) {
    const para = (doc.paragraphs || []).find(p => p.id === st.paraId);
    if (para) {
      if (typeof pushUndoSnapshot === "function") pushUndoSnapshot("Add dictionary note", "");
      para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
      const layer = (st.layer === "kakikudashi" || st.layer === "english") ? st.layer : "primary";
      const existingHl = (st.hlId && para.highlights.find(h => h.id === st.hlId))
        || para.highlights.find(h => (h.layer || "primary") === layer && h.start === st.start && h.end === st.end);
      if (existingHl) {
        if (existingHl.note && String(existingHl.note.text || "").trim()) {
          existingHl.note.text = `${existingHl.note.text.trim()}\n\n${citation}`;
          existingHl.note.updatedAt = nowMs;
        } else {
          existingHl.note = { createdAt: nowMs, updatedAt: nowMs, text: citation };
        }
      } else {
        const rawLayer = layer === "kakikudashi" ? (para.kakikudashiText || "") : (layer === "english" ? (para.englishText || "") : (para.primaryText || ""));
        const newId = `hl_dict_${nowMs}_${Math.floor(Math.random() * 10000)}`;
        para.highlights.push({
          id: newId,
          layer,
          start: st.start,
          end: st.end,
          snapshot: st.snapshot || rawLayer.slice(st.start, st.end),
          color: "amber",
          note: { createdAt: nowMs, updatedAt: nowMs, text: citation },
          comment: null
        });
        st.hlId = newId;
      }
      if (typeof syncHighlightSnapshots === "function") syncHighlightSnapshots(para);
      pinned = true;
    }
  }

  // If lookup was typed manually without a text selection, try matching the looked-up word in the current layer
  if (!pinned && query && typeof findRawSpanForSurface === "function") {
    const curLayer = (typeof stageView === "string" && stageView === "kakikudashi" && doc.hasKakikudashi) ? "kakikudashi" : "primary";
    for (const para of (doc.paragraphs || [])) {
      const rawLayer = curLayer === "kakikudashi" ? (para.kakikudashiText || "") : (para.primaryText || "");
      const span = rawLayer ? findRawSpanForSurface(rawLayer, query, 0, rawLayer.length, false) : null;
      if (span && span.end > span.start) {
        if (typeof pushUndoSnapshot === "function") pushUndoSnapshot("Add dictionary note", "");
        para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
        const existingHl = para.highlights.find(h => (h.layer || "primary") === curLayer && h.start === span.start && h.end === span.end);
        if (existingHl) {
          if (existingHl.note && String(existingHl.note.text || "").trim()) {
            existingHl.note.text = `${existingHl.note.text.trim()}\n\n${citation}`;
            existingHl.note.updatedAt = nowMs;
          } else {
            existingHl.note = { createdAt: nowMs, updatedAt: nowMs, text: citation };
          }
        } else {
          para.highlights.push({
            id: `hl_dict_${nowMs}_${Math.floor(Math.random() * 10000)}`,
            layer: curLayer,
            start: span.start,
            end: span.end,
            snapshot: rawLayer.slice(span.start, span.end),
            color: "amber",
            note: { createdAt: nowMs, updatedAt: nowMs, text: citation },
            comment: null
          });
        }
        if (typeof syncHighlightSnapshots === "function") syncHighlightSnapshots(para);
        pinned = true;
        break;
      }
    }
  }

  if (!pinned) {
    const targetSel = (typeof activeSelection !== "undefined" && activeSelection)
      ? activeSelection
      : (doc.paragraphs[0] ? { paraId: doc.paragraphs[0].id, idx: 0 } : null);
    if (!targetSel) return;
    const para = doc.paragraphs.find(p => p.id === targetSel.paraId);
    if (!para) return;
    if (typeof pushUndoSnapshot === "function") pushUndoSnapshot("Add dictionary note", "");
    const { meta } = getParaUnitsAndMeta(para);
    const m = meta[targetSel.idx];
    if (!m) return;
    if (!Array.isArray(m.notes)) m.notes = [];
    m.notes.push({ text: citation, updatedAt: nowMs });
  }

  // From the sidebar, stay on the dictionary entry and confirm on the button; from the floating
  // window, show the new note
  if (source === "panel") {
    flashDictButton("dictPanelNoteBtn", "Added to Notes ✓");
  } else {
    showSideRailTab("notes");
  }
  if (typeof setNotesRailTab === "function") setNotesRailTab("notes");
  if (typeof saveState === "function") saveState(doc.id);
  if (typeof renderPrimaryStage === "function") renderPrimaryStage();
  if (typeof renderNotesRail === "function") renderNotesRail();
}

// ============================================================================
// 2. DICTIONARY TAB IN THE RIGHT SIDEBAR (SEARCH + MANAGE)
// ============================================================================

window.toggleDictionaryPanel = function() {
  if (isDictFloating()) {
    if (dictState.popOpen) closeQuickDictPopover();
    else openQuickDictPopover(dictState.popQuery, null);
  } else if (dictState.panelOpen) {
    closeSideRail();
  } else {
    openDictionaryPanel("search");
  }
};

// Called by the sidebar (app.js) whenever its tabs change
function onDictRailVisibility(visible) {
  const wasOpen = dictState.panelOpen;
  dictState.panelOpen = visible;
  updateDictTopbarBadge();
  if (!visible || wasOpen) return;
  // Leave an entry that is already there alone, so coming back to the tab keeps the reading place
  const body = document.getElementById("dictPanelBody");
  if (body && !body.firstElementChild) {
    renderDictionaryPanel();
    ensureDictListLoaded(false).then(() => { if (!dictState.panelQuery) renderDictionaryPanel(); });
  }
}

function openDictionaryPanel(view, initialQuery, preferDictId) {
  const query = typeof initialQuery === "string" ? initialQuery.trim() : "";
  const viewChanged = Boolean(view) && view !== dictState.panelView;
  if (view) dictState.panelView = view;
  showSideRailTab("dict");
  if (viewChanged) renderDictionaryPanel();

  ensureDictListLoaded(false).then(() => {
    if (query) {
      performPanelDictLookup(query, preferDictId || "");
    } else if (dictState.panelView === "search") {
      const inp = document.getElementById("dictPanelSearchInput");
      if (inp) { inp.focus(); inp.select(); }
    } else {
      renderDictionaryPanel();
    }
  });
}

function setDictPanelView(view) {
  dictState.panelView = view;
  renderDictionaryPanel();
  if (view === "search") {
    const inp = document.getElementById("dictPanelSearchInput");
    if (inp) inp.focus();
  }
}

function onDictPanelSearchInput(val) {
  const cleaned = cleanSelectedLookupText(val);
  if (dictState.suggestTimer) clearTimeout(dictState.suggestTimer);
  const sugBox = document.getElementById("dictSuggestList");
  if (!cleaned || !nativeBridge.isAvailable) {
    if (sugBox) { sugBox.innerHTML = ""; sugBox.classList.remove("open"); }
    return;
  }
  dictState.suggestTimer = setTimeout(async () => {
    try {
      const res = await nativeBridge.invoke("dictSuggest", { prefix: cleaned, limit: 16 });
      const list = (res && Array.isArray(res.suggestions)) ? res.suggestions : [];
      if (!sugBox) return;
      if (!list.length) {
        sugBox.innerHTML = "";
        sugBox.classList.remove("open");
        return;
      }
      sugBox.innerHTML = list.map(w =>
        `<button type="button" class="dict-suggest-item" onmousedown="pickDictSuggestion('${escapeHtml(w).replace(/'/g, "\\'")}')">${escapeHtml(w)}</button>`
      ).join("");
      sugBox.classList.add("open");
    } catch (err) {
      // ignore
    }
  }, 140);
}

function pickDictSuggestion(word) {
  const sugBox = document.getElementById("dictSuggestList");
  if (sugBox) { sugBox.innerHTML = ""; sugBox.classList.remove("open"); }
  const inp = document.getElementById("dictPanelSearchInput");
  if (inp) inp.value = word;
  performPanelDictLookup(word);
}

async function performPanelDictLookup(rawQuery, preferDictId, skipHistoryPush) {
  const sugBox = document.getElementById("dictSuggestList");
  if (sugBox) { sugBox.innerHTML = ""; sugBox.classList.remove("open"); }

  const query = cleanSelectedLookupText(rawQuery);
  dictState.panelView = "search";
  dictState.panelQuery = query;

  if (!query) {
    dictState.panelResults = [];
    renderDictionaryPanel();
    return;
  }

  if (!skipHistoryPush) {
    if (dictState.panelHistIdx < dictState.panelHistory.length - 1) {
      dictState.panelHistory = dictState.panelHistory.slice(0, dictState.panelHistIdx + 1);
    }
    if (dictState.panelHistory[dictState.panelHistory.length - 1] !== query) {
      dictState.panelHistory.push(query);
      dictState.panelHistIdx = dictState.panelHistory.length - 1;
    }
  }

  renderDictionaryPanel("Looking up「" + query + "」…");

  if (!nativeBridge.isAvailable) {
    dictState.panelResults = [];
    renderDictionaryPanel("Built-in MDict lookup is available inside the native macOS app.");
    return;
  }

  try {
    await ensureDictListLoaded(false);
    const res = await nativeBridge.invoke("dictLookup", { query });
    dictState.panelResults = (res && Array.isArray(res.results)) ? res.results : [];
    dictState.panelEntryView = {};
    if (preferDictId && dictState.panelResults.some(r => r.dictId === preferDictId)) {
      dictState.panelActiveDictId = preferDictId;
    } else if (!dictState.panelResults.some(r => r.dictId === dictState.panelActiveDictId)) {
      dictState.panelActiveDictId = dictState.panelResults[0] ? dictState.panelResults[0].dictId : "";
    }
    renderDictionaryPanel();
  } catch (err) {
    dictState.panelResults = [];
    renderDictionaryPanel("Lookup error: " + (err && err.message ? err.message : String(err)));
  }
}

function panelDictStepHistory(delta) {
  const next = dictState.panelHistIdx + delta;
  if (next < 0 || next >= dictState.panelHistory.length) return;
  dictState.panelHistIdx = next;
  performPanelDictLookup(dictState.panelHistory[next], dictState.panelActiveDictId, true);
}

function selectPanelDictTab(dictId) {
  dictState.panelActiveDictId = dictId;
  renderDictionaryPanel();
}

async function dictAddFolderAction() {
  if (!nativeBridge.isAvailable) return;
  const res = await nativeBridge.invoke("dictAddFolder");
  if (res && Array.isArray(res.dictionaries)) {
    dictState.dictionaries = res.dictionaries;
    dictState.folders = Array.isArray(res.folders) ? res.folders : [];
    dictState.loadedList = true;
    renderDictionaryPanel();
  }
}

async function dictRemoveFolderAction(path) {
  if (!nativeBridge.isAvailable) return;
  const res = await nativeBridge.invoke("dictRemoveFolder", { path });
  if (res && Array.isArray(res.dictionaries)) {
    dictState.dictionaries = res.dictionaries;
    dictState.folders = Array.isArray(res.folders) ? res.folders : [];
    renderDictionaryPanel();
  }
}

async function dictToggleEnabledAction(id, enabled) {
  if (!nativeBridge.isAvailable) return;
  const res = await nativeBridge.invoke("dictToggleEnabled", { id, enabled });
  if (res && Array.isArray(res.dictionaries)) {
    dictState.dictionaries = res.dictionaries;
    renderDictionaryPanel();
  }
}

async function dictMoveAction(id, direction) {
  if (!nativeBridge.isAvailable) return;
  const res = await nativeBridge.invoke("dictMove", { id, direction });
  if (res && Array.isArray(res.dictionaries)) {
    dictState.dictionaries = res.dictionaries;
    renderDictionaryPanel();
  }
}

// Puts one dictionary before/after another in the priority order (drag and drop)
async function dictReorderAction(dragId, targetId, placeAfter) {
  if (!dragId || !targetId || dragId === targetId || !nativeBridge.isAvailable) return;
  const before = dictState.dictionaries;
  const dragged = before.find(d => d.id === dragId);
  const next = before.filter(d => d.id !== dragId);
  const at = next.findIndex(d => d.id === targetId);
  if (!dragged || at < 0) return;
  next.splice(placeAfter ? at + 1 : at, 0, dragged);
  if (next.every((d, i) => d.id === before[i].id)) return;

  dictState.dictionaries = next;
  applyDictOrderToViews();
  try {
    const res = await nativeBridge.invoke("dictReorder", { ids: next.map(d => d.id) });
    if (res && Array.isArray(res.dictionaries)) dictState.dictionaries = res.dictionaries;
  } catch (err) {
    console.warn("Dictionary reorder failed:", err);
    dictState.dictionaries = before;
  }
  applyDictOrderToViews();
}

// Shows results already on screen in the current dictionary order
function applyDictOrderToViews() {
  const rank = new Map(dictState.dictionaries.map((d, i) => [d.id, i]));
  const byRank = (a, b) => (rank.has(a.dictId) ? rank.get(a.dictId) : 999) - (rank.has(b.dictId) ? rank.get(b.dictId) : 999);
  dictState.popResults.sort(byRank);
  dictState.panelResults.sort(byRank);
  if (dictState.panelView === "manage") renderDictionaryPanel();
  else renderDictResultTabs("panel");
  if (dictState.popOpen) renderDictResultTabs("quick");
}

// The row of dictionary names above an entry; drag a name to change its priority
function renderDictResultTabs(kind) {
  const isPanel = kind === "panel";
  const tabsEl = document.getElementById(isPanel ? "dictPanelResultTabs" : "dictQuickTabs");
  if (!tabsEl) return;
  const results = isPanel ? dictState.panelResults : dictState.popResults;
  const activeId = isPanel ? dictState.panelActiveDictId : dictState.popActiveDictId;
  const selectFn = isPanel ? "selectPanelDictTab" : "selectQuickDictTab";
  tabsEl.innerHTML = results.map(r => {
    const active = r.dictId === activeId ? "active" : "";
    const cnt = r.entries.length > 1 ? ` <span class="dict-pill-cnt">${r.entries.length}</span>` : "";
    return `<button type="button" class="dict-tab-pill ${active}" data-dict-sort-id="${escapeHtml(r.dictId)}" title="${escapeHtml(r.dictName)} (drag to change the order)" onclick="${selectFn}('${escapeHtml(r.dictId)}')">${escapeHtml(r.dictName)}${cnt}</button>`;
  }).join("");
}

// Drag to reorder: rows in Manage (by the ⠿ handle) and the dictionary names above an entry
(function initDictDragSort() {
  let drag = null;

  const clearMarks = () => document.querySelectorAll(".dict-drop-before, .dict-drop-after")
    .forEach(el => el.classList.remove("dict-drop-before", "dict-drop-after"));

  const end = (commit) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    clearMarks();
    d.el.classList.remove("is-dict-dragging");
    if (!d.started) return;
    document.body.classList.remove("is-resizing-panel", "is-dict-sorting");
    // The browser sends a click after the drop; it must not also select the name
    const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    if (commit && d.targetId) dictReorderAction(d.id, d.targetId, d.after);
  };

  document.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0 || !ev.target.closest) return;
    const el = ev.target.closest("[data-dict-sort-id]");
    if (!el) return;
    const isRow = el.classList.contains("dict-mgr-row");
    if (isRow && !ev.target.closest(".dict-drag-handle")) return;
    if (isRow) ev.preventDefault();
    drag = { el, isRow, id: el.dataset.dictSortId, x: ev.clientX, y: ev.clientY, started: false, targetId: "", after: false };
  });

  window.addEventListener("mousemove", (ev) => {
    if (!drag) return;
    if (!drag.started) {
      if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 5) return;
      drag.started = true;
      drag.el.classList.add("is-dict-dragging");
      document.body.classList.add("is-resizing-panel", "is-dict-sorting");
    }
    ev.preventDefault();
    const list = drag.el.parentElement;
    if (!list) { end(false); return; }
    // Long lists scroll when the pointer nears their edge
    const scroller = drag.isRow ? list.closest(".dict-mgr-wrap") : list;
    if (scroller) {
      const sr = scroller.getBoundingClientRect();
      if (ev.clientY < sr.top + 28) scroller.scrollTop -= 12;
      else if (ev.clientY > sr.bottom - 28) scroller.scrollTop += 12;
    }
    clearMarks();
    drag.targetId = "";
    const hit = document.elementFromPoint(ev.clientX, ev.clientY);
    const over = hit && hit.closest && hit.closest("[data-dict-sort-id]");
    if (!over || over === drag.el || over.parentElement !== list) return;
    const r = over.getBoundingClientRect();
    drag.after = drag.isRow ? ev.clientY > r.top + r.height / 2 : ev.clientX > r.left + r.width / 2;
    drag.targetId = over.dataset.dictSortId;
    over.classList.add(drag.after ? "dict-drop-after" : "dict-drop-before");
  });

  window.addEventListener("mouseup", () => end(true));
  window.addEventListener("blur", () => end(false));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && drag && drag.started) { ev.stopImmediatePropagation(); end(false); }
  }, true);
})();

async function dictReloadAction() {
  await ensureDictListLoaded(true);
  renderDictionaryPanel();
}

function renderDictionaryPanel(loadingMsg) {
  const body = document.getElementById("dictPanelBody");
  if (!body) return;

  const searchTabBtn = document.getElementById("dictPanelTabSearch");
  const manageTabBtn = document.getElementById("dictPanelTabManage");
  if (searchTabBtn) searchTabBtn.classList.toggle("active", dictState.panelView === "search");
  if (manageTabBtn) manageTabBtn.classList.toggle("active", dictState.panelView === "manage");

  const enabledCount = dictState.dictionaries.filter(d => d.enabled).length;
  const countBadge = document.getElementById("dictPanelCountBadge");
  if (countBadge) countBadge.textContent = dictState.dictionaries.length ? `${enabledCount}/${dictState.dictionaries.length}` : "";

  if (dictState.panelView === "manage") {
    const folderRows = dictState.folders.length
      ? dictState.folders.map(f => `
          <div class="dict-folder-row">
            <span class="dict-folder-path" title="${escapeHtml(f)}">${escapeHtml(f)}</span>
            <button type="button" class="btn btn-sm" onclick="dictRemoveFolderAction('${escapeHtml(f).replace(/'/g, "\\'")}')">Remove</button>
          </div>
        `).join("")
      : `<div class="dict-status-msg" style="padding:10px 4px;">No external dictionary folders linked yet. Click <strong>+ Add Dictionary Folder…</strong> to link a folder of <code>.mdx</code>/<code>.mdd</code> files (read-only).</div>`;

    const dictRows = dictState.dictionaries.length
      ? dictState.dictionaries.map((d, idx) => `
          <div class="dict-mgr-row ${d.enabled ? "" : "is-disabled"}" data-dict-sort-id="${escapeHtml(d.id)}">
            <span class="dict-drag-handle" title="Drag to reorder" aria-hidden="true">⠿</span>
            <label class="dict-mgr-check">
              <input type="checkbox" ${d.enabled ? "checked" : ""} onchange="dictToggleEnabledAction('${escapeHtml(d.id)}', this.checked)">
              ${d.iconUrl ? `<img class="dict-mgr-icon" src="${escapeHtml(d.iconUrl)}" alt="">` : `<span class="dict-mgr-icon-fallback">辞</span>`}
              <span class="dict-mgr-text">
                <span class="dict-mgr-name" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</span>
                <span class="dict-mgr-meta">${Number(d.entries || 0).toLocaleString()} entries${d.hasMdd ? " · MDD" : ""}${d.hasCss ? " · CSS" : ""}</span>
              </span>
            </label>
            <div class="dict-mgr-actions">
              <button type="button" class="btn btn-sm" ${idx === 0 ? "disabled" : ""} onclick="dictMoveAction('${escapeHtml(d.id)}', -1)" title="Move up">↑</button>
              <button type="button" class="btn btn-sm" ${idx === dictState.dictionaries.length - 1 ? "disabled" : ""} onclick="dictMoveAction('${escapeHtml(d.id)}', 1)" title="Move down">↓</button>
            </div>
          </div>
        `).join("")
      : `<div class="dict-status-msg">No <code>.mdx</code> dictionaries found yet.</div>`;

    body.innerHTML = `
      <div class="dict-mgr-wrap">
        <div class="dict-mgr-toolbar">
          <button type="button" class="btn active" onclick="dictAddFolderAction()">+ Add Dictionary Folder…</button>
          <button type="button" class="btn" onclick="dictReloadAction()">↻ Rescan</button>
          <span class="dict-mgr-note">Strictly read-only — source dictionary files are never modified.</span>
        </div>
        <div class="dict-mgr-section-label">Linked Folders</div>
        <div class="dict-folder-list">${folderRows}</div>
        <div class="dict-mgr-section-label">Loaded Dictionaries (drag to reorder; top = highest priority)</div>
        <div class="dict-mgr-list">${dictRows}</div>
      </div>
    `;
    return;
  }

  // Search view
  const typingInSearch = document.activeElement && document.activeElement.id === "dictPanelSearchInput";
  const canBack = dictState.panelHistIdx > 0;
  const canFwd = dictState.panelHistIdx >= 0 && dictState.panelHistIdx < dictState.panelHistory.length - 1;

  body.innerHTML = `
    <div class="dict-panel-searchbar">
      <button type="button" class="btn btn-sm" ${canBack ? "" : "disabled"} onclick="panelDictStepHistory(-1)" title="Back">←</button>
      <button type="button" class="btn btn-sm" ${canFwd ? "" : "disabled"} onclick="panelDictStepHistory(1)" title="Forward">→</button>
      <div class="dict-search-input-wrap">
        <input type="text" id="dictPanelSearchInput" class="dict-search-input" value="${escapeHtml(dictState.panelQuery || "")}" placeholder="Search ${enabledCount} dictionaries…" oninput="onDictPanelSearchInput(this.value)" onkeydown="if(event.key==='Enter'){performPanelDictLookup(this.value);}">
        <div class="dict-suggest-list" id="dictSuggestList"></div>
      </div>
      <button type="button" class="btn active" onclick="performPanelDictLookup(document.getElementById('dictPanelSearchInput').value)">Search</button>
    </div>
    <div class="dict-panel-tabs" id="dictPanelResultTabs"></div>
    <div class="dict-panel-entries" id="dictPanelEntries"></div>
    <div class="dict-panel-footer">
      <button type="button" class="btn btn-sm" id="dictPanelCopyBtn" onclick="copyDictEntryToClipboardOrNote('copy', 'panel')" ${dictState.panelResults.length ? "" : "disabled"}>Copy Excerpt</button>
      <button type="button" class="btn btn-sm" id="dictPanelNoteBtn" title="Add this entry as a note on the word you looked up, or the active sentence" onclick="copyDictEntryToClipboardOrNote('note', 'panel')" ${dictState.panelResults.length ? "" : "disabled"}>+ Add to Note</button>
    </div>
  `;

  if (typingInSearch) {
    const inp = document.getElementById("dictPanelSearchInput");
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }

  const entriesEl = document.getElementById("dictPanelEntries");

  if (loadingMsg) {
    entriesEl.innerHTML = `<div class="dict-status-msg">${escapeHtml(loadingMsg)}</div>`;
    return;
  }

  if (!dictState.panelQuery) {
    entriesEl.innerHTML = `<div class="dict-status-msg">Enter a word above to search across ${enabledCount} enabled offline MDict dictionaries, or select a word in the text and press ⌘D. <strong>Manage</strong> chooses folders and the order of dictionaries.</div>`;
    return;
  }

  if (!dictState.panelResults.length) {
    entriesEl.innerHTML = `<div class="dict-status-msg">No exact match for「${escapeHtml(dictState.panelQuery)}」. Start typing in the search bar to see live prefix suggestions from your dictionaries.</div>`;
    return;
  }

  renderDictResultTabs("panel");

  const activeGroup = dictState.panelResults.find(r => r.dictId === dictState.panelActiveDictId) || dictState.panelResults[0];
  renderDictEntryPanes(entriesEl, activeGroup.entries, true, activeGroup.dictId, activeGroup.matchedQuery || "");
}

// ============================================================================
// 3. DRAGGABLE & 8-EDGE RESIZABLE QUICK-LOOK POPOVER + SHORTCUTS
// ============================================================================

(function initDictQuickPopoverDrag() {
  document.addEventListener("DOMContentLoaded", () => {
    const pop = document.getElementById("dictQuickPopover");
    const head = document.getElementById("dictQuickHeader");
    if (!pop || !head) return;

    let dragging = false;
    let dx = 0;
    let dy = 0;

    let resizeState = null;
    const RESIZE_CURSORS = {
      n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize",
      ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize"
    };

    head.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || ev.target.closest("button, input")) return;
      dragging = true;
      const r = pop.getBoundingClientRect();
      dx = ev.clientX - r.left;
      dy = ev.clientY - r.top;
      pop.dataset.dragged = "1";
      document.body.classList.add("is-resizing-panel");
      document.body.style.cursor = "move";
      ev.preventDefault();
    });

    pop.querySelectorAll(".dict-resize-handle").forEach((handle) => {
      handle.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        const dir = handle.getAttribute("data-resize") || "";
        if (!dir) return;
        const r = pop.getBoundingClientRect();
        resizeState = {
          dir,
          startX: ev.clientX,
          startY: ev.clientY,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height
        };
        pop.dataset.dragged = "1";
        document.body.classList.add("is-resizing-panel");
        document.body.style.cursor = RESIZE_CURSORS[dir] || "default";
        ev.preventDefault();
        ev.stopPropagation();
      });
    });

    window.addEventListener("mousemove", (ev) => {
      if (resizeState) {
        const { dir, startX, startY, left, top, right, bottom, width, height } = resizeState;
        const mdx = ev.clientX - startX;
        const mdy = ev.clientY - startY;
        const minW = 340;
        const minH = 260;
        const pad = 10;
        const topMin = 48;

        let nextLeft = left;
        let nextTop = top;
        let nextW = width;
        let nextH = height;

        if (dir.includes("e")) {
          const maxW = Math.max(minW, window.innerWidth - pad - left);
          nextW = Math.max(minW, Math.min(maxW, width + mdx));
        }
        if (dir.includes("w")) {
          const maxW = Math.max(minW, right - pad);
          nextW = Math.max(minW, Math.min(maxW, width - mdx));
          nextLeft = right - nextW;
        }
        if (dir.includes("s")) {
          const maxH = Math.max(minH, window.innerHeight - pad - top);
          nextH = Math.max(minH, Math.min(maxH, height + mdy));
        }
        if (dir.includes("n")) {
          const maxH = Math.max(minH, bottom - topMin);
          nextH = Math.max(minH, Math.min(maxH, height - mdy));
          nextTop = bottom - nextH;
        }

        pop.style.left = Math.round(nextLeft) + "px";
        pop.style.top = Math.round(nextTop) + "px";
        pop.style.width = Math.round(nextW) + "px";
        pop.style.height = Math.round(nextH) + "px";
        return;
      }
      if (!dragging) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 180, ev.clientX - dx));
      const ny = Math.max(48, Math.min(window.innerHeight - 100, ev.clientY - dy));
      pop.style.left = Math.round(nx) + "px";
      pop.style.top = Math.round(ny) + "px";
    });

    const finishInteraction = () => {
      const wasResizing = Boolean(resizeState);
      const wasDragging = dragging;
      dragging = false;
      resizeState = null;
      if (wasResizing || wasDragging) {
        document.body.classList.remove("is-resizing-panel");
        document.body.style.cursor = "";
      }
      if (wasResizing && typeof panelSizes !== "undefined") {
        const r = pop.getBoundingClientRect();
        if (r.width >= 340 && r.height >= 260) {
          panelSizes.dictQuickWidth = Math.round(r.width);
          panelSizes.dictQuickHeight = Math.round(r.height);
          if (typeof saveUiPreferences === "function") saveUiPreferences();
        }
      }
    };
    window.addEventListener("mouseup", finishInteraction);
    window.addEventListener("blur", finishInteraction);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (dictState.popOpen) {
        closeQuickDictPopover();
        ev.stopPropagation();
      }
    }
  });
})();
