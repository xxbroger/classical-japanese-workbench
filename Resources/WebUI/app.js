// ============================================================================
// CLASSICAL JAPANESE WORKBENCH — LOCAL SINGLE-USER MAC ENGINE
// ============================================================================

const FALLBACK_STORAGE_KEY = "cj_workbench_mac_local_v1";
const FALLBACK_PREFS_KEY = "cj_workbench_mac_prefs_v1";

const nativeBridge = {
  get isAvailable() {
    return Boolean(
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.workbench
    );
  },
  invoke(action, params = {}) {
    if (!this.isAvailable) return Promise.resolve(null);
    return window.webkit.messageHandlers.workbench.postMessage({ action, ...params });
  },
  loadBootData() {
    return this.invoke("loadBootData");
  },
  saveState(json) {
    return this.invoke("saveState", { json });
  },
  savePrefs(json) {
    return this.invoke("savePrefs", { json });
  },
  updateWindowSubtitle(subtitle) {
    return this.invoke("updateWindowSubtitle", { subtitle });
  },
  exportFile(opts) {
    return this.invoke("exportFile", opts);
  },
  importJsonFile() {
    return this.invoke("importJsonFile");
  },
  importMarkdownFile() {
    return this.invoke("importMarkdownFile");
  },
  revealDataFolder() {
    return this.invoke("revealDataFolder");
  }
};

// ============================================================================
// 1. SCHEMA NORMALIZATION (COMPATIBLE WITH WEBSITE BACKUPS & MERGE FILES)
// ============================================================================

const SAFE_ID_RE = /^[A-Za-z0-9_.:-]+$/;
const SAFE_HL_COLORS = new Set(["amber", "sage", "sky", "rose"]);

function sanitizeSafeId(rawId, fallbackPrefix) {
  const s = String(rawId || "").trim();
  if (s && s.length <= 120 && SAFE_ID_RE.test(s)) return s;
  return `${fallbackPrefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function sanitizeHighlightsArray(rawList) {
  if (!Array.isArray(rawList)) return [];
  return JSON.parse(JSON.stringify(rawList)).map((h, idx) => {
    if (!h || typeof h !== "object") return null;
    h.id = sanitizeSafeId(h.id, `hl${idx + 1}`);
    h.color = SAFE_HL_COLORS.has(h.color) ? h.color : "amber";
    h.layer = (h.layer === "kakikudashi" || h.layer === "english") ? h.layer : "primary";
    return h;
  }).filter(Boolean);
}

function normalizeParagraphSchema(rawPara, docStyle) {
  if (!rawPara) {
    return { id: "p1", label: "第1段", primaryText: "", kakikudashiText: "", englishText: "", sentMeta: [], highlights: [], sourceRef: null };
  }
  const normSourceRef = typeof normalizeParagraphSourceRef === "function" ? normalizeParagraphSourceRef(rawPara.sourceRef) : (rawPara.sourceRef || null);

  if (typeof rawPara.primaryText === "string" && Array.isArray(rawPara.sentMeta)) {
    const pUnits = splitByMaru(rawPara.primaryText);
    const hasExplicitKkRanges = rawPara.sentMeta.some(m => Array.isArray(m && m.kkRanges));

    let kakikudashiText = "";
    let sentMeta = [];

    if (hasExplicitKkRanges) {
      kakikudashiText = typeof rawPara.kakikudashiText === "string"
        ? (docStyle === "wabun" && rawPara.kakikudashiText === rawPara.primaryText ? "" : rawPara.kakikudashiText)
        : "";
      sentMeta = rawPara.sentMeta.map(m => ({
        kkRanges: Array.isArray(m && m.kkRanges) ? JSON.parse(JSON.stringify(m.kkRanges)) : [],
        enRanges: Array.isArray(m && m.enRanges) ? JSON.parse(JSON.stringify(m.enRanges)) : [],
        notes: Array.isArray(m && m.notes) ? JSON.parse(JSON.stringify(m.notes)) : []
      }));
    } else {
      let cursor = 0;
      const kkParts = [];
      sentMeta = rawPara.sentMeta.map(m => {
        const piece = ((m && m.kakikudashi) || "").trim();
        let kkRanges = [];
        if (piece) {
          const s = cursor;
          const e = cursor + piece.length;
          kkParts.push(piece);
          cursor = e;
          kkRanges = [{ start: s, end: e, snapshot: piece }];
        }
        return {
          kkRanges,
          enRanges: Array.isArray(m && m.enRanges) ? JSON.parse(JSON.stringify(m.enRanges)) : [],
          notes: Array.isArray(m && m.notes) ? JSON.parse(JSON.stringify(m.notes)) : []
        };
      });
      kakikudashiText = kkParts.join("");
      if (!kakikudashiText && typeof rawPara.kakikudashiText === "string" && rawPara.kakikudashiText.trim()) {
        kakikudashiText = (docStyle === "wabun" && rawPara.kakikudashiText === rawPara.primaryText) ? "" : rawPara.kakikudashiText;
      }
    }

    while (sentMeta.length < pUnits.length) {
      sentMeta.push({ kkRanges: [], enRanges: [], notes: [] });
    }
    const paraObj = {
      id: sanitizeSafeId(rawPara.id, "p"),
      label: rawPara.label || "第1段",
      primaryText: rawPara.primaryText,
      kakikudashiText,
      englishText: rawPara.englishText || "",
      sentMeta,
      highlights: sanitizeHighlightsArray(rawPara.highlights),
      sourceRef: normSourceRef
    };
    syncLayerSnapshots(paraObj, "kakikudashi");
    syncLayerSnapshots(paraObj, "english");
    syncHighlightSnapshots(paraObj);
    return paraObj;
  }

  // Legacy v5 fallback
  const isLegacyWabun = docStyle === "wabun" && !(rawPara.kanbunText || "").trim();
  const primaryText = isLegacyWabun ? (rawPara.kakikudashiText || "") : (rawPara.kanbunText || "");
  const legacyMeta = isLegacyWabun ? (rawPara.kkMeta || []) : (rawPara.kbMeta || []);
  const kakikudashiText = isLegacyWabun ? "" : (rawPara.kakikudashiText || "");

  const pUnits = splitByMaru(primaryText);
  const slotCount = Math.max(pUnits.length, legacyMeta.length, kakikudashiText.trim() ? 1 : 0);
  const autoKkRanges = buildAutoKkRanges(slotCount, kakikudashiText, legacyMeta);

  const sentMeta = [];
  for (let i = 0; i < slotCount; i++) {
    const lm = legacyMeta[i] || {};
    sentMeta.push({
      kkRanges: autoKkRanges[i] || [],
      enRanges: Array.isArray(lm.enRanges) ? JSON.parse(JSON.stringify(lm.enRanges)) : [],
      notes: Array.isArray(lm.notes) ? JSON.parse(JSON.stringify(lm.notes)) : []
    });
  }

  const paraObj = {
    id: sanitizeSafeId(rawPara.id, "p"),
    label: rawPara.label || "第1段",
    primaryText,
    kakikudashiText,
    englishText: rawPara.englishText || "",
    sentMeta,
    highlights: sanitizeHighlightsArray(rawPara.highlights),
    sourceRef: normSourceRef
  };
  syncLayerSnapshots(paraObj, "kakikudashi");
  syncLayerSnapshots(paraObj, "english");
  syncHighlightSnapshots(paraObj);
  return paraObj;
}

function normalizeFolderPath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return "";
  return rawPath
    .split(/[\/／]/)
    .map(seg => seg.trim())
    .filter(Boolean)
    .join("/");
}

function inferLegacyFolder(rawDoc) {
  if (typeof rawDoc.folder === "string") return normalizeFolderPath(rawDoc.folder);
  const col = String(rawDoc.collection || "").trim();
  const shortTitle = String(rawDoc.title || "").split("—")[0].trim();
  if (col && col !== shortTitle) {
    return normalizeFolderPath(col.replace(/^\d+(?:\.\d+)?\s+/, ""));
  }
  return "";
}

function isBlankPlaceholderParagraph(p) {
  if (!p) return true;
  const hasText = Boolean(
    (p.primaryText || "").trim() ||
    (p.kakikudashiText || "").trim() ||
    (p.englishText || "").trim()
  );
  if (hasText) return false;
  const hasHighlights = Array.isArray(p.highlights) && p.highlights.length > 0;
  const hasNotes = Array.isArray(p.sentMeta) && p.sentMeta.some(m => Array.isArray(m && m.notes) && m.notes.length > 0);
  return !hasHighlights && !hasNotes;
}

function normalizeDocSchema(rawDoc) {
  if (!rawDoc) return null;
  const primaryStyle = PRIMARY_STYLE_LABELS[rawDoc.primaryStyle]
    ? rawDoc.primaryStyle
    : (rawDoc.type === "wabun" ? "wabun" : "kanbun");
  let paragraphs = (rawDoc.paragraphs || []).map(p => normalizeParagraphSchema(p, primaryStyle));
  if (paragraphs.length > 1) {
    const nonBlank = paragraphs.filter(p => !isBlankPlaceholderParagraph(p));
    if (nonBlank.length > 0) {
      paragraphs = nonBlank;
    }
  }
  const anyKk = paragraphs.some(p => (p.kakikudashiText || "").trim().length > 0);
  const explicitKk = typeof rawDoc.hasKakikudashi === "boolean";
  const hasKakikudashi = explicitKk
    ? rawDoc.hasKakikudashi
    : (primaryStyle === "kanbun" && anyKk);
  const folder = inferLegacyFolder(rawDoc);

  const safeDocId = sanitizeSafeId(rawDoc.id, "doc");
  return {
    id: safeDocId,
    orderIndex: rawDoc.orderIndex || 99,
    folder,
    collection: folder || rawDoc.collection || "",
    title: rawDoc.title || safeDocId,
    author: rawDoc.author || "",
    primaryStyle,
    hasKakikudashi,
    _explicitHasKk: explicitKk,
    bookmarkAfterPara: rawDoc.bookmarkAfterPara || null,
    bookmarkLabel: rawDoc.bookmarkLabel || "",
    metadata: rawDoc.metadata || "",
    witnesses: typeof normalizeWitnessesArray === "function" ? normalizeWitnessesArray(rawDoc.witnesses) : (Array.isArray(rawDoc.witnesses) ? rawDoc.witnesses : []),
    paraOrder: rawDoc.paraOrder || paragraphs.map(p => p.id),
    paragraphs
  };
}

function buildDefaultState() {
  return {
    corpus: buildInitialCorpus().map(normalizeDocSchema),
    kunSelections: {},
    folders: ["日本霊異記", "三宝絵"]
  };
}

// ============================================================================
// 2. LOCAL APPLICATION STATE & DISK PERSISTENCE
// ============================================================================

let state = buildDefaultState();
let activeDocId = state.corpus[0].id;
let stageView = "primary"; // "primary" | "kakikudashi"
let activeSelection = null; // { paraId, idx }
let showEnglishProductPane = false;
let showKkSpanMapper = false;
let showFullKkParaEditor = false;
let showEnSpanMapper = false;
let showFullEnParaEditor = false;
let windowMode = "float";
let rubyMode = "full"; // "full" | "hover" | "off"
let jpWritingDirection = "vertical"; // "vertical" | "horizontal"
let kuntenVisible = true;

function setKuntenVisible(visible, skipSave) {
  kuntenVisible = Boolean(visible);
  if (document.body) {
    document.body.classList.toggle("kunten-hidden", !kuntenVisible);
  }
  const sBtn = document.getElementById("kuntenBtnShow");
  const hBtn = document.getElementById("kuntenBtnHide");
  if (sBtn) sBtn.classList.toggle("active", kuntenVisible);
  if (hBtn) hBtn.classList.toggle("active", !kuntenVisible);
  if (!skipSave) saveUiPreferences();
}

function setJpWritingDirection(dir, skipSave) {
  const next = dir === "horizontal" ? "horizontal" : "vertical";
  jpWritingDirection = next;
  if (document.body) {
    document.body.classList.toggle("jp-horizontal", next === "horizontal");
  }
  const vBtn = document.getElementById("dirBtnVertical");
  const hBtn = document.getElementById("dirBtnHorizontal");
  if (vBtn) vBtn.classList.toggle("active", next === "vertical");
  if (hBtn) hBtn.classList.toggle("active", next === "horizontal");
  if (!skipSave) {
    saveUiPreferences();
    // Rebuild the reading canvas cleanly so WebKit resets vertical-rl / horizontal-tb scroll geometry
    if (typeof renderPrimaryStage === "function") {
      renderPrimaryStage();
    }
    requestAnimationFrame(() => {
      const paper = document.getElementById("tategakiPaper");
      if (paper) {
        if (next === "vertical") {
          paper.scrollTop = 0;
          paper.scrollLeft = Math.max(0, paper.scrollWidth - paper.clientWidth);
        } else {
          paper.scrollLeft = 0;
          paper.scrollTop = 0;
        }
      }
      if (typeof updateTategakiScrollCues === "function") updateTategakiScrollCues();
      if (typeof scheduleTategakiSelectionOverlay === "function") scheduleTategakiSelectionOverlay();
      if (typeof searchState !== "undefined" && searchState.query && typeof renderTategakiSearchOverlay === "function") {
        renderTategakiSearchOverlay();
      }
      if (activeSelection && typeof getTategakiActiveSentEl === "function") {
        const el = getTategakiActiveSentEl(activeSelection.paraId, activeSelection.idx);
        if (el) anchorElementInTategakiView(el, null, false);
      }
    });
  }
}
let isScribe = true;
let jpFontSize = 19;
let enFontSize = 16;
let editFontSize = 14.5;
let pendingKkSelectionRange = null;
let pendingEnSelectionRange = null;
let POPOVER_REGISTRY = {};

let saveStateTimer = null;
let savePrefsTimer = null;

function parseStateJsonOrDefault(rawJson) {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && Array.isArray(parsed.corpus) && parsed.corpus.length > 0) {
      return {
        corpus: parsed.corpus.map(normalizeDocSchema),
        kunSelections: parsed.kunSelections || {},
        folders: Array.isArray(parsed.folders) ? parsed.folders.map(normalizeFolderPath).filter(Boolean) : []
      };
    }
  } catch (e) {}
  return null;
}

function setUnsavedErrorBanner(errMsg) {
  let el = document.getElementById("cjwSaveErrorBanner");
  if (!errMsg) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.id = "cjwSaveErrorBanner";
    el.style.cssText = "position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:260;background:#991b1b;color:#fff;padding:8px 14px;border-radius:8px;font-size:12.5px;font-weight:600;box-shadow:0 6px 20px rgba(0,0,0,0.25);display:flex;align-items:center;gap:10px;";
    document.body.appendChild(el);
  }
  el.innerHTML = `<span>⚠ Not saved: ${escapeHtml(errMsg)}</span><button type="button" style="border:1px solid rgba(255,255,255,0.45);background:transparent;color:#fff;border-radius:5px;padding:2px 8px;cursor:pointer;font-size:11.5px;" onclick="persistStateNow()">Retry</button>`;
}

function persistStateNow() {
  const json = JSON.stringify(state);
  if (nativeBridge.isAvailable) {
    nativeBridge.saveState(json)
      .then(() => setUnsavedErrorBanner(""))
      .catch(err => {
        console.error("Failed to save state:", err);
        setUnsavedErrorBanner((err && err.message) || "Could not write workbench_state.json");
      });
  } else {
    try {
      localStorage.setItem(FALLBACK_STORAGE_KEY, json);
      setUnsavedErrorBanner("");
    } catch (e) {
      setUnsavedErrorBanner("Local storage quota exceeded");
    }
  }
}

function saveState() {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null;
    persistStateNow();
  }, (state && Array.isArray(state.corpus) && state.corpus.length > 80) ? 450 : 120);
}

function flushLocalStateSaveNow() {
  if (saveStateTimer) {
    clearTimeout(saveStateTimer);
    saveStateTimer = null;
  }
  persistStateNow();
}

const panelSizes = {
  sidebarWidth: null,
  notesRailWidth: null,
  aiRailWidth: null,
  englishPaneWidth: null,
  cwBottomHeight: null,
  cwLeftWidth: null,
  dictQuickWidth: null,
  dictQuickHeight: null
};

function applyPanelSizes() {
  const root = document.documentElement.style;
  if (panelSizes.sidebarWidth) root.setProperty("--sidebar-width", panelSizes.sidebarWidth + "px");
  else root.removeProperty("--sidebar-width");
  if (panelSizes.notesRailWidth) root.setProperty("--notes-rail-width", panelSizes.notesRailWidth + "px");
  else root.removeProperty("--notes-rail-width");
  if (panelSizes.aiRailWidth) root.setProperty("--ai-rail-width", panelSizes.aiRailWidth + "px");
  else root.removeProperty("--ai-rail-width");
  if (panelSizes.englishPaneWidth) root.setProperty("--en-pane-width", panelSizes.englishPaneWidth + "px");
  else root.removeProperty("--en-pane-width");
  if (panelSizes.cwBottomHeight) root.setProperty("--cw-bottom-height", panelSizes.cwBottomHeight + "px");
  else root.removeProperty("--cw-bottom-height");
  if (panelSizes.cwLeftWidth) root.setProperty("--cw-left-width", panelSizes.cwLeftWidth + "px");
  else root.removeProperty("--cw-left-width");
}

function syncNotesResizerVisibility() {
  const nr = document.getElementById("notesRail");
  const res = document.getElementById("notesRailResizer");
  if (res && nr) res.classList.toggle("hidden", nr.classList.contains("collapsed"));
}

function applyRubyModeClass() {
  document.body.classList.remove("ruby-full", "ruby-hover", "ruby-off");
  document.body.classList.add("ruby-" + (rubyMode || "full"));
}

function setRubyMode(mode) {
  if (mode !== "full" && mode !== "hover" && mode !== "off") return;
  rubyMode = mode;
  applyRubyModeClass();
  saveUiPreferences();
  if (document.getElementById("sidebarSettingsMenu") && document.getElementById("sidebarSettingsMenu").classList.contains("open")) {
    renderSidebarSettingsMenu();
  }
  if (document.getElementById("settingsModal") && document.getElementById("settingsModal").classList.contains("open")) {
    renderSettingsModalBody();
  }
}

function resetPanelLayoutSizes() {
  panelSizes.sidebarWidth = null;
  panelSizes.notesRailWidth = null;
  panelSizes.aiRailWidth = null;
  panelSizes.englishPaneWidth = null;
  panelSizes.cwBottomHeight = null;
  panelSizes.cwLeftWidth = null;
  panelSizes.dictQuickWidth = null;
  panelSizes.dictQuickHeight = null;
  applyPanelSizes();
  saveUiPreferences();
  if (document.getElementById("settingsModal") && document.getElementById("settingsModal").classList.contains("open")) {
    renderSettingsModalBody();
  }
}

function saveUiPreferences() {
  if (savePrefsTimer) clearTimeout(savePrefsTimer);
  savePrefsTimer = setTimeout(() => {
    savePrefsTimer = null;
    const sidebarEl = document.getElementById("sidebar");
    const notesEl = document.getElementById("notesRail");
    const prefs = {
      activeDocId,
      jpFontSize,
      enFontSize,
      editFontSize,
      rubyMode,
      jpWritingDirection,
      autoAllowAiEdits: Boolean(typeof aiState !== "undefined" && aiState.autoAllowEdits),
      pdfCustomPrompt: (typeof aiState !== "undefined" && aiState.pdfOpts) ? (aiState.pdfOpts.customPrompt || "") : "",
      pdfMapNotes: Boolean(typeof aiState !== "undefined" && aiState.pdfOpts && aiState.pdfOpts.mapNotes),
      showEnglishProductPane,
      windowMode,
      sidebarCollapsed: Boolean(sidebarEl && sidebarEl.classList.contains("collapsed")),
      notesCollapsed: Boolean(notesEl && notesEl.classList.contains("collapsed")),
      panelSizes,
      ...(typeof exportSourceViewerPrefs === "function" ? exportSourceViewerPrefs() : {})
    };
    const json = JSON.stringify(prefs);
    if (nativeBridge.isAvailable) {
      nativeBridge.savePrefs(json);
    } else {
      try { localStorage.setItem(FALLBACK_PREFS_KEY, json); } catch (e) {}
    }
  }, 150);
}

function applySavedPreferences(rawPrefsJson) {
  if (!rawPrefsJson) return;
  try {
    const p = JSON.parse(rawPrefsJson);
    if (!p || typeof p !== "object") return;
    if (p.activeDocId && state.corpus.some(d => d.id === p.activeDocId)) {
      activeDocId = p.activeDocId;
    }
    if (typeof p.jpFontSize === "number") {
      jpFontSize = Math.min(26, Math.max(14, p.jpFontSize));
      document.documentElement.style.setProperty("--jp-size", jpFontSize + "px");
    }
    if (typeof p.enFontSize === "number") {
      enFontSize = Math.min(24, Math.max(12, p.enFontSize));
      document.documentElement.style.setProperty("--en-size", enFontSize + "px");
    }
    if (typeof p.editFontSize === "number") {
      editFontSize = Math.min(22, Math.max(11.5, p.editFontSize));
      document.documentElement.style.setProperty("--edit-size", editFontSize + "px");
    }
    if (p.rubyMode === "full" || p.rubyMode === "hover" || p.rubyMode === "off") {
      rubyMode = p.rubyMode;
      applyRubyModeClass();
    }
    if (p.jpWritingDirection === "horizontal" || p.jpWritingDirection === "vertical") {
      setJpWritingDirection(p.jpWritingDirection, true);
    }
    if (typeof p.kuntenVisible === "boolean") {
      setKuntenVisible(p.kuntenVisible, true);
    }
    if (typeof p.autoAllowAiEdits === "boolean" && typeof aiState !== "undefined") {
      aiState.autoAllowEdits = p.autoAllowAiEdits;
    }
    if (typeof aiState !== "undefined" && aiState.pdfOpts) {
      if (typeof p.pdfCustomPrompt === "string") aiState.pdfOpts.customPrompt = p.pdfCustomPrompt;
      if (typeof p.pdfMapNotes === "boolean") aiState.pdfOpts.mapNotes = p.pdfMapNotes;
    }
    if (typeof p.showEnglishProductPane === "boolean") {
      showEnglishProductPane = p.showEnglishProductPane;
      const btn = document.getElementById("enProductToggleBtn");
      if (btn) btn.classList.toggle("active", showEnglishProductPane);
    }
    if (p.windowMode === "float" || p.windowMode === "bottom" || p.windowMode === "left") {
      setWindowMode(p.windowMode, true);
    }
    if (p.sidebarCollapsed) {
      const sb = document.getElementById("sidebar");
      if (sb) sb.classList.add("collapsed");
    }
    if (p.notesCollapsed) {
      const nr = document.getElementById("notesRail");
      const btn = document.getElementById("notesRailToggleBtn");
      if (nr) nr.classList.add("collapsed");
      if (btn) btn.classList.remove("active");
    }
    if (p.panelSizes && typeof p.panelSizes === "object") {
      if (typeof p.panelSizes.sidebarWidth === "number") panelSizes.sidebarWidth = Math.min(520, Math.max(180, p.panelSizes.sidebarWidth));
      if (typeof p.panelSizes.notesRailWidth === "number") panelSizes.notesRailWidth = Math.min(680, Math.max(220, p.panelSizes.notesRailWidth));
      if (typeof p.panelSizes.aiRailWidth === "number") panelSizes.aiRailWidth = Math.min(680, Math.max(270, p.panelSizes.aiRailWidth));
      if (typeof p.panelSizes.englishPaneWidth === "number") panelSizes.englishPaneWidth = Math.min(900, Math.max(220, p.panelSizes.englishPaneWidth));
      if (typeof p.panelSizes.cwBottomHeight === "number") panelSizes.cwBottomHeight = Math.min(720, Math.max(180, p.panelSizes.cwBottomHeight));
      if (typeof p.panelSizes.cwLeftWidth === "number") panelSizes.cwLeftWidth = Math.min(900, Math.max(300, p.panelSizes.cwLeftWidth));
      if (typeof p.panelSizes.dictQuickWidth === "number") panelSizes.dictQuickWidth = Math.min(1400, Math.max(340, p.panelSizes.dictQuickWidth));
      if (typeof p.panelSizes.dictQuickHeight === "number") panelSizes.dictQuickHeight = Math.min(1100, Math.max(260, p.panelSizes.dictQuickHeight));
      applyPanelSizes();
    }
    if (typeof loadSourceViewerPrefs === "function") {
      loadSourceViewerPrefs(p);
    }
    syncNotesResizerVisibility();
  } catch (e) {}
}

function syncNativeWindowSubtitle() {
  const doc = getActiveDoc();
  if (!doc || !nativeBridge.isAvailable) return;
  const crumb = doc.folder ? `${doc.folder.replace(/\//g, " › ")} — ` : "";
  nativeBridge.updateWindowSubtitle(`${crumb}${doc.title}`);
}

window.addEventListener("beforeunload", () => {
  flushLocalStateSaveNow();
});

// ============================================================================
// 3. CORE WORKBENCH RENDERING & ONE-DIRECTIONAL SPAN MAPPING ENGINE
// ============================================================================

function formatNoteTimestamp(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  } catch (e) {
    return "";
  }
}

function isActivelyTypingInNotesRail() {
  const el = document.activeElement;
  if (!el) return false;
  const rail = document.getElementById("notesRail");
  return Boolean(rail && rail.contains(el) && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT"));
}

function getActiveDoc() {
  return state.corpus.find(d => d.id === activeDocId) || state.corpus[0];
}

function getParaUnitsAndMeta(para) {
  const units = splitByMaru(para.primaryText || "");
  para.sentMeta = para.sentMeta || [];
  while (para.sentMeta.length < units.length) {
    para.sentMeta.push({ kkRanges: [], enRanges: [], notes: [] });
  }
  return { units, metaArr: para.sentMeta, meta: para.sentMeta };
}

function getLayerConfig(layerKind) {
  if (layerKind === "kakikudashi") {
    return { textField: "kakikudashiText", rangesField: "kkRanges", sep: "" };
  }
  return { textField: "englishText", rangesField: "enRanges", sep: " " };
}

function syncLayerSnapshots(para, layerKind) {
  const { textField, rangesField } = getLayerConfig(layerKind);
  const full = para[textField] || "";
  (para.sentMeta || []).forEach(m => {
    (m[rangesField] || []).forEach(r => {
      if (r.start === null || r.end === null) return;
      const currentSlice = full.slice(r.start, r.end);
      if (r.snapshot && currentSlice !== r.snapshot) {
        const found = full.indexOf(r.snapshot);
        if (found >= 0) {
          r.start = found;
          r.end = found + r.snapshot.length;
        } else {
          r.start = Math.min(r.start, full.length);
          r.end = Math.min(r.end, full.length);
          r.snapshot = full.slice(r.start, r.end);
        }
      } else {
        r.snapshot = currentSlice;
      }
    });
    m[rangesField] = (m[rangesField] || []).filter(r => r.end > r.start);
  });
}

function mergeRanges(fullText, ranges) {
  const valid = (ranges || [])
    .filter(r => typeof r.start === "number" && typeof r.end === "number" && r.end > r.start)
    .sort((a, b) => a.start - b.start);
  if (!valid.length) return [];
  const out = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i++) {
    const prev = out[out.length - 1];
    const cur = valid[i];
    if (cur.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, cur.end);
      prev.snapshot = fullText.slice(prev.start, prev.end);
    } else {
      out.push({ ...cur, snapshot: fullText.slice(cur.start, cur.end) });
    }
  }
  out[0].snapshot = fullText.slice(out[0].start, out[0].end);
  return out;
}

const KUNTEN_UNI_TO_LABEL = {
  "㆑": "レ", "㆒": "一", "㆓": "二", "㆔": "三", "㆕": "四",
  "㆖": "上", "㆗": "中", "㆘": "下", "㆙": "甲", "㆚": "乙",
  "㆛": "丙", "㆜": "丁", "㆝": "天", "㆞": "地", "㆟": "人"
};

function stripKuntenMarks(str) {
  return String(str || "")
    .replace(/\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)/g, "")
    .replace(/[\u3190-\u319f]+/g, "")
    .replace(/_[ァ-ヶーぁ-ん]+/g, "");
}

function parseFurigana(str) {
  return str.replace(/([\u4e00-\u9faf\u3400-\u4dbf々ヶ]+)(?:（([ぁ-んァ-ヶー・]+)）|\(([ぁ-んァ-ヶー・]+)\))/g, (_, base, r1, r2) => `<ruby>${base}<rt>${r1 || r2}</rt></ruby>`);
}

function parseKunten(html) {
  const tokenRe = /(<ruby>[\s\S]*?<\/ruby>|[^<>\s])((?:(?:\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)|[\u3190-\u319f]+|_[ァ-ヶーぁ-ん]+))+)/g;
  return html.replace(tokenRe, (_, base, marks) => {
    let kaeri = "";
    let okuri = "";
    const partRe = /\^((?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)|([\u3190-\u319f]+)|_([ァ-ヶーぁ-ん]+)/g;
    let pm;
    while ((pm = partRe.exec(marks)) !== null) {
      if (pm[1]) kaeri += pm[1];
      else if (pm[2]) kaeri += pm[2].replace(/[\u3190-\u319f]/g, ch => KUNTEN_UNI_TO_LABEL[ch] || ch);
      else if (pm[3]) okuri += pm[3];
    }
    if (!kaeri && !okuri) return base + marks;
    const maxLen = Math.max(kaeri.length, okuri.length);
    return `<span class="kunten-host" style="--kunten-len:${maxLen}"><span class="kunten-base">${base}</span>${okuri ? `<span class="kunten-okuri">${okuri}</span>` : ""}${kaeri ? `<span class="kunten-kaeri">${kaeri}</span>` : ""}</span>`;
  });
}

function stripParen(str) {
  return stripKuntenMarks(
    String(str || "")
      .replace(/\(\([\s\S]*?\)\)|（（[\s\S]*?））/g, "")
      .replace(/[｜|](?=[^｜|（）()<>《》\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\)))/g, "")
      .replace(/（[^）]+）|\([^)]+\)/g, "")
  );
}

function escapeHtml(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function getSentenceSnippet(rawText, maxLen) {
  const limit = maxLen || 8;
  const clean = stripParen(
    (rawText || "")
      .replace(/\[\[([^|\]]+)[^\]]*\]\]/g, "$1")
      .replace(/\{\{([^|}]+)\|[^}]+\}\}/g, "$1")
  ).replace(/[\s　]+/g, "").trim();
  if (!clean) return "";
  return clean.length > limit ? clean.slice(0, limit) + "…" : clean;
}

function formatWarichuSubcol(text) {
  let out = String(text || "");
  out = out.replace(/(?:［([^］]{1,2})］|\[([^\]]{1,2})\])/g, (_, a, b) => `<span class="warichu-box">${a || b}</span>`);
  out = parseFurigana(out);
  out = parseKunten(out);
  return out;
}

function splitWarichuBalanced(inner) {
  const s = String(inner || "").trim();
  const pipeIdx = s.search(/[|｜]/);
  if (pipeIdx >= 0) {
    return [s.slice(0, pipeIdx).trim(), s.slice(pipeIdx + 1).trim()];
  }
  // Tokenize so boxed sigla like ［考］ or [考] count as 1 balanced visual unit
  const tokens = [];
  const re = /［[^］]{1,2}］|\[[^\]]{1,2}\]|./gu;
  let m;
  while ((m = re.exec(s)) !== null) tokens.push(m[0]);
  if (tokens.length <= 1) return [s, ""];
  const mid = Math.ceil(tokens.length / 2);
  return [tokens.slice(0, mid).join(""), tokens.slice(mid).join("")];
}

function renderWarichuBlock(inner) {
  const [rightCol, leftCol] = splitWarichuBalanced(inner);
  const rHtml = formatWarichuSubcol(rightCol);
  const lHtml = leftCol ? formatWarichuSubcol(leftCol) : "";
  return `<span class="warichu"><span class="warichu-col">${rHtml}</span>${lHtml ? `<span class="warichu-col">${lHtml}</span>` : ""}</span>`;
}

function renderJapaneseRich(raw, regPrefix) {
  if (!raw) return "";
  let html = escapeHtml(raw);

  const warichuSlots = [];
  html = html.replace(/\(\(([\s\S]+?)\)\)|（（([\s\S]+?)））/g, (_, a, b) => {
    const idx = warichuSlots.length;
    warichuSlots.push(renderWarichuBlock(a !== undefined ? a : b));
    return `\uE000WARICHU_${idx}\uE001`;
  });

  let varIdx = 0;
  html = html.replace(/\{\{([^|}]+)\|([^}]+)\}\}/g, (_, surf, note) => {
    const regId = `${regPrefix}_var_${varIdx++}`;
    POPOVER_REGISTRY[regId] = { kind: "variant", surf, note };
    return `<span class="var-span" data-pop="${regId}" title="Click for textual variant / witness note">${parseFurigana(surf)}</span>`;
  });

  let kunIdx = 0;
  html = html.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
    const sigKey = "kun_" + inner;
    const regId = `${regPrefix}_kun_${kunIdx++}`;
    const defaultOpts = inner.split("|");
    const saved = state.kunSelections[sigKey];
    const allOpts = saved && Array.isArray(saved.opts) ? saved.opts : defaultOpts;
    const chosenIdx = saved && typeof saved.idx === "number" ? saved.idx : 0;
    const chosen = allOpts[chosenIdx] || allOpts[0];
    const others = allOpts.filter((_, i) => i !== chosenIdx);
    POPOVER_REGISTRY[regId] = { kind: "kun", sigKey, opts: allOpts, chosenIdx };
    const altText = others.length ? `<span class="kun-alt-inline">〔イ：${others.map(stripParen).join("・")}〕</span>` : "";
    return `<span class="kun-chip" data-pop="${regId}" title="Click to switch kun-reading">${parseFurigana(chosen)}${altText}</span>`;
  });

  html = parseFurigana(html);
  html = parseKunten(html);
  html = html.replace(/〴〵|〳〵|／〃＼/g, m => `<span class="kunoji">${m}</span>`);
  if (warichuSlots.length) {
    html = html.replace(/\uE000WARICHU_(\d+)\uE001/g, (_, idx) => warichuSlots[Number(idx)] || "");
  }
  return html;
}

function syncTopbarControls() {
  const doc = getActiveDoc();
  if (!doc) return;

  if (!doc.hasKakikudashi && stageView === "kakikudashi") {
    stageView = "primary";
  }

  const tabPrim = document.getElementById("tab_primary");
  const tabKk = document.getElementById("tab_kakikudashi");
  const kkToggleBtn = document.getElementById("kkToggleTopbarBtn");
  const typoKkLabel = document.getElementById("typoKkMenuLabel");
  const typoKkBtn = document.getElementById("typoKkMenuBtn");
  const sb = document.getElementById("sidebar");
  const sbBtn = document.getElementById("sidebarToggleBtn");

  if (tabPrim) {
    tabPrim.textContent = "原文";
    tabPrim.classList.toggle("active", stageView === "primary");
  }
  if (tabKk) {
    tabKk.style.display = doc.hasKakikudashi ? "inline-flex" : "none";
    tabKk.classList.toggle("active", stageView === "kakikudashi");
  }
  if (kkToggleBtn) {
    kkToggleBtn.style.display = (!doc.hasKakikudashi && isScribe) ? "inline-flex" : "none";
  }
  if (typoKkLabel) {
    typoKkLabel.textContent = doc.hasKakikudashi ? "Hide 書き下し Layer" : "Enable 書き下し Layer";
  }
  if (typoKkBtn) {
    typoKkBtn.disabled = !isScribe;
  }
  if (sbBtn && sb) {
    sbBtn.classList.toggle("active", !sb.classList.contains("collapsed"));
  }
  syncTypoSizeLabels();
  syncRoleIndicator();
  syncUndoRedoButtons();
}

function syncTypoSizeLabels() {
  const jpEl = document.getElementById("typoJpVal");
  const enEl = document.getElementById("typoEnVal");
  const edEl = document.getElementById("typoEditVal");
  if (jpEl) jpEl.textContent = jpFontSize + "px";
  if (enEl) enEl.textContent = enFontSize + "px";
  if (edEl) edEl.textContent = editFontSize + "px";
}

function syncRoleIndicator() {
  const pill = document.getElementById("rolePill");
  const label = document.getElementById("roleLabel");
  const icon = document.getElementById("roleIcon");
  if (!pill) return;
  pill.className = "tb-btn role-pill " + (isScribe ? "is-scribe" : "is-annotator");
  pill.title = isScribe
    ? "Editing unlocked — click to lock into Read-Only mode"
    : "Read-Only mode active — click to unlock editing";
  if (label) label.textContent = isScribe ? "" : "Read-Only";
  if (icon) {
    icon.innerHTML = isScribe
      ? '<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.6"/><path d="M5.25 7.25V5.1C5.25 3.58 6.48 2.35 8 2.35C9.24 2.35 10.29 3.17 10.63 4.3"/></svg>'
      : '<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.6"/><path d="M5.25 7.25V5.1C5.25 3.58 6.48 2.35 8 2.35C9.52 2.35 10.75 3.58 10.75 5.1V7.25"/></svg>';
  }
}

// ============================================================================
// 4. INSTANT SINGLE-USER UNDO / REDO (NO COLLABORATION CONFIRMATION MODAL)
// ============================================================================

const docUndoHistory = {};

function getDocHistory(docId) {
  if (!docUndoHistory[docId]) {
    docUndoHistory[docId] = { undo: [], redo: [], lastKey: "", lastAt: 0 };
  }
  return docUndoHistory[docId];
}

function pushUndoSnapshot(label, debounceKey) {
  const doc = getActiveDoc();
  if (!doc) return;
  const hist = getDocHistory(doc.id);
  const now = Date.now();
  if (debounceKey && hist.lastKey === debounceKey && (now - hist.lastAt) < 2500) {
    hist.lastAt = now;
    return;
  }
  hist.lastKey = debounceKey || "";
  hist.lastAt = now;
  hist.undo.push({ label: label || "Edit", snapshot: JSON.parse(JSON.stringify(doc)) });
  if (hist.undo.length > 40) hist.undo.shift();
  hist.redo = [];
  syncUndoRedoButtons();
}

function syncUndoRedoButtons() {
  const doc = getActiveDoc();
  const undoBtn = document.getElementById("undoBtn");
  const redoBtn = document.getElementById("redoBtn");
  const hist = doc ? getDocHistory(doc.id) : { undo: [], redo: [] };
  if (undoBtn) {
    undoBtn.disabled = !isScribe || hist.undo.length === 0;
    const top = hist.undo[hist.undo.length - 1];
    undoBtn.title = top ? `Undo: ${top.label} (⌘Z)` : "Nothing to undo";
  }
  if (redoBtn) {
    redoBtn.disabled = !isScribe || hist.redo.length === 0;
    const top = hist.redo[hist.redo.length - 1];
    redoBtn.title = top ? `Redo: ${top.label} (⇧⌘Z)` : "Nothing to redo";
  }
}

function performHistoryAction(action) {
  if (!isScribe) return;
  const doc = getActiveDoc();
  if (!doc) return;
  const hist = getDocHistory(doc.id);
  const fromStack = action === "undo" ? hist.undo : hist.redo;
  const toStack = action === "undo" ? hist.redo : hist.undo;
  if (!fromStack.length) return;

  const entry = fromStack.pop();
  const beforeRollback = JSON.parse(JSON.stringify(doc));
  toStack.push({ label: entry.label, snapshot: beforeRollback });
  hist.lastKey = "";
  hist.lastAt = 0;

  const restored = normalizeDocSchema(entry.snapshot);
  const idx = state.corpus.findIndex(d => d.id === doc.id);
  if (idx >= 0) state.corpus[idx] = restored;

  if (activeSelection && !restored.paragraphs.some(p => p.id === activeSelection.paraId)) {
    activeSelection = null;
    document.getElementById("companionWindow").classList.remove("open");
  }

  saveState();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
  renderNotesRail();
}

function requestUndo() {
  performHistoryAction("undo");
}

function requestRedo() {
  performHistoryAction("redo");
}

window.__nativeMenuUndo = function() {
  const el = document.activeElement;
  const tag = (el && el.tagName) || "";
  if (tag === "TEXTAREA" || tag === "INPUT") {
    document.execCommand("undo");
    return;
  }
  const anyModalOpen = Boolean(document.querySelector(".modal-backdrop.open"));
  if (!anyModalOpen && isScribe) {
    requestUndo();
  }
};

window.__nativeMenuRedo = function() {
  const el = document.activeElement;
  const tag = (el && el.tagName) || "";
  if (tag === "TEXTAREA" || tag === "INPUT") {
    document.execCommand("redo");
    return;
  }
  const anyModalOpen = Boolean(document.querySelector(".modal-backdrop.open"));
  if (!anyModalOpen && isScribe) {
    requestRedo();
  }
};

function setStageView(view) {
  const doc = getActiveDoc();
  if (!doc) return;
  if (view === "kakikudashi" && !doc.hasKakikudashi) return;
  stageView = view;
  syncTopbarControls();
  renderBanner();
  renderPrimaryStage();
}

function buildEnglishProductPaneHtml(doc, fnMap, hlFnMap) {
  if (!doc) return "";
  const enBlocks = (doc.paragraphs || []).map(p => {
    const enHtml = renderEnglishParagraphInteractive(doc, p, fnMap, hlFnMap);
    if (!enHtml) return "";
    return `
      <div class="en-para-block" data-para-id="${p.id}" data-layer="english">
        ${doc.bookmarkAfterPara === p.id ? `<div class="en-para-head"><span class="bookmark-vert" onclick="setBookmark('${p.id}')" title="Click to remove bookmark">🔖 ${escapeHtml(doc.bookmarkLabel)}</span></div>` : ""}
        <div id="en_prod_para_${p.id}">${enHtml}</div>
      </div>
    `;
  }).filter(Boolean).join("");
  return `
    <div class="panel-resizer-v" id="englishPaneResizer" title="Drag to resize English pane (double-click to reset)"></div>
    <div class="english-product-pane" id="englishProductPane">
      <div class="english-product-head">
        <span style="letter-spacing:0.01em;color:var(--ink-muted);">English Translation</span>
        <span style="display:inline-flex;align-items:center;gap:2px;">
          <button type="button" class="tb-btn tb-icon-only" style="width:24px;height:24px;font-size:11px;" onclick="adjustEnFontSize(-1.5)" title="Decrease English text size">A−</button>
          <button type="button" class="tb-btn tb-icon-only" style="width:24px;height:24px;font-size:11px;" onclick="adjustEnFontSize(1.5)" title="Increase English text size">A+</button>
          <button type="button" class="tb-btn tb-icon-only" style="width:24px;height:24px;font-size:12px;" onclick="toggleEnglishProductPane()" title="Hide English pane">✕</button>
        </span>
      </div>
      <div class="english-product-body">${enBlocks}</div>
    </div>
  `;
}

function toggleEnglishProductPane() {
  showEnglishProductPane = !showEnglishProductPane;
  const btn = document.getElementById("enProductToggleBtn");
  if (btn) btn.classList.toggle("active", showEnglishProductPane);

  const host = document.getElementById("primaryCanvasHost");
  const doc = getActiveDoc();
  if (host && doc && document.getElementById("tategakiPaper")) {
    const existingResizer = document.getElementById("englishPaneResizer");
    const existingPane = document.getElementById("englishProductPane");
    if (!showEnglishProductPane) {
      if (existingResizer) existingResizer.remove();
      if (existingPane) existingPane.remove();
    } else if (!existingPane) {
      const { sentMap: fnMap, hlMap: hlFnMap } = buildFootnoteLookupMaps(doc);
      host.insertAdjacentHTML("beforeend", buildEnglishProductPaneHtml(doc, fnMap, hlFnMap));
      bindEnglishPaneResizer();
      applyFocusedNoteHighlights(false);
    }
    requestAnimationFrame(() => {
      updateTategakiScrollCues();
      scheduleTategakiSelectionOverlay();
      if (typeof searchState !== "undefined" && searchState.query) renderTategakiSearchOverlay();
    });
  } else {
    renderPrimaryStage();
  }
  saveUiPreferences();
}

function toggleDocKakikudashiLayer() {
  const doc = getActiveDoc();
  if (!doc) return;
  pushUndoSnapshot(doc.hasKakikudashi ? "Hide 書き下し" : "Enable 書き下し");
  doc.hasKakikudashi = !doc.hasKakikudashi;
  doc._explicitHasKk = true;
  if (!doc.hasKakikudashi && stageView === "kakikudashi") {
    stageView = "primary";
  }
  saveState(doc.id);
  syncTopbarControls();
  renderBanner();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
}

// ============================================================================
// 5. LAYERED LIBRARY SIDEBAR & DRAG-AND-DROP TREE
// ============================================================================

const collapsedLibraryFolders = new Set();
let folderModalState = null;

function getAllLibraryFolderPaths() {
  const set = new Set();
  const addWithAncestors = (raw) => {
    const norm = normalizeFolderPath(raw);
    if (!norm) return;
    const parts = norm.split("/");
    for (let i = 1; i <= parts.length; i++) {
      set.add(parts.slice(0, i).join("/"));
    }
  };
  (state.folders || []).forEach(addWithAncestors);
  (state.corpus || []).forEach(d => addWithAncestors(d.folder));
  return Array.from(set).sort((a, b) => a.localeCompare(b, "ja"));
}

function ensureLibraryFolderRecorded(folderPath) {
  const norm = normalizeFolderPath(folderPath);
  if (!norm) return;
  state.folders = Array.isArray(state.folders) ? state.folders : [];
  if (!state.folders.includes(norm)) {
    state.folders.push(norm);
    saveState();
  }
}

function toggleLibraryFolder(folderPath) {
  if (collapsedLibraryFolders.has(folderPath)) collapsedLibraryFolders.delete(folderPath);
  else collapsedLibraryFolders.add(folderPath);
  renderSidebar();
}

function countTreeNodeDocs(node) {
  let total = node.docs.length;
  node.children.forEach(ch => { total += countTreeNodeDocs(ch); });
  return total;
}

function renderLibraryDocItem(doc) {
  const active = doc.id === activeDocId ? "active" : "";
  const shortTitle = (doc.title || doc.id).split("—")[0].trim();
  const jsId = escapeHtml(doc.id).replace(/'/g, "\\'");
  const libHits = (typeof searchState !== "undefined" && searchState.scope === "library" && searchState.query)
    ? (searchState.libHitCounts.get(doc.id) || 0)
    : 0;
  const hitCls = libHits > 0 ? "lib-search-hit" : "";
  const hitBadge = libHits > 0
    ? `<span class="lib-search-badge" title="${libHits} search match${libHits === 1 ? '' : 'es'}">${libHits}</span>`
    : "";
  const srcBadge = typeof buildSidebarDocSourceBadgeHtml === "function" ? buildSidebarDocSourceBadgeHtml(doc) : "";
  const attachDrawer = typeof buildSidebarDocAttachmentsDrawerHtml === "function" ? buildSidebarDocAttachmentsDrawerHtml(doc) : "";
  return `
    <div class="lib-doc-entry" data-doc-entry="${escapeHtml(doc.id)}">
      <div class="corpus-item ${active} ${hitCls}" draggable="${isScribe ? 'true' : 'false'}" data-doc-id="${escapeHtml(doc.id)}" data-doc-folder="${escapeHtml(doc.folder || '')}" onclick="selectDoc('${jsId}')">
        <div class="corpus-item-top">
          <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(shortTitle)}</span>
          ${srcBadge}
          ${hitBadge}
          ${isScribe ? `<button type="button" class="lib-icon-btn lib-item-edit" draggable="false" onclick="event.stopPropagation(); openEditDocInfoModal('${jsId}')" title="Edit title, folder, or info">✎</button>` : ""}
        </div>
        ${doc.author ? `<div class="corpus-item-sub">${escapeHtml(doc.author)}</div>` : ""}
      </div>
      ${attachDrawer}
    </div>`;
}

function renderLibraryFolderNode(node) {
  const isCollapsed = collapsedLibraryFolders.has(node.path);
  const totalDocs = countTreeNodeDocs(node);
  const jsPath = escapeHtml(node.path).replace(/'/g, "\\'");
  const childFolders = Array.from(node.children.values()).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  const sortedDocs = node.docs.slice().sort((a, b) => ((a.orderIndex || 99) - (b.orderIndex || 99)) || (a.title || "").localeCompare(b.title || "", "ja"));

  const childrenHtml = `<div class="lib-folder-children" data-drop-folder="${escapeHtml(node.path)}">`
    + childFolders.map(renderLibraryFolderNode).join("")
    + sortedDocs.map(renderLibraryDocItem).join("")
    + (totalDocs === 0 && childFolders.length === 0
        ? `<div style="font-size:11px;color:var(--ink-faint);padding:4px 8px;">Empty folder — drop texts here</div>`
        : "")
    + `</div>`;

  return `
    <div class="lib-folder-group ${isCollapsed ? 'is-collapsed' : ''}" data-folder-group="${escapeHtml(node.path)}">
      <div class="lib-folder-row" draggable="${isScribe ? 'true' : 'false'}" data-drag-folder="${escapeHtml(node.path)}" data-drop-folder="${escapeHtml(node.path)}" onclick="toggleLibraryFolder('${jsPath}')">
        <div class="lib-folder-left">
          <span class="lib-folder-caret">${isCollapsed ? "▸" : "▾"}</span>
          <svg class="ui-icon" style="width:13.5px;height:13.5px;opacity:0.65;" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.2C2 3.54 2.54 3 3.2 3H6.1L7.5 4.6H12.8C13.46 4.6 14 5.14 14 5.8V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z"/></svg>
          <span class="lib-folder-name" title="${escapeHtml(node.path)}">${escapeHtml(node.name)}</span>
          <span class="lib-folder-count">${totalDocs}</span>
        </div>
        ${isScribe ? `
          <span class="lib-folder-actions" onclick="event.stopPropagation()">
            <button type="button" class="lib-icon-btn" draggable="false" onclick="openNewDocModal('${jsPath}')" title="Add new text in ${escapeHtml(node.name)}">＋</button>
            <button type="button" class="lib-icon-btn" draggable="false" onclick="openFolderModal('rename', '${jsPath}')" title="Rename or move folder">✎</button>
            <button type="button" class="lib-icon-btn" draggable="false" onclick="removeLibraryFolder('${jsPath}')" title="Remove folder">✕</button>
          </span>
        ` : ""}
      </div>
      ${childrenHtml}
    </div>`;
}

function renderSidebar() {
  const el = document.getElementById("corpusList");
  if (!el) return;
  initLibraryDragAndDrop(el);
  const root = { path: "", name: "", children: new Map(), docs: [] };
  const ensureNode = (folderPath) => {
    const norm = normalizeFolderPath(folderPath);
    if (!norm) return root;
    const parts = norm.split("/");
    let cur = root;
    let built = "";
    for (const seg of parts) {
      built = built ? `${built}/${seg}` : seg;
      if (!cur.children.has(seg)) {
        cur.children.set(seg, { path: built, name: seg, children: new Map(), docs: [] });
      }
      cur = cur.children.get(seg);
    }
    return cur;
  };

  getAllLibraryFolderPaths().forEach(ensureNode);
  (state.corpus || []).forEach(doc => {
    ensureNode(doc.folder).docs.push(doc);
  });

  const topFolders = Array.from(root.children.values()).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  const rootDocs = root.docs.slice().sort((a, b) => ((a.orderIndex || 99) - (b.orderIndex || 99)) || (a.title || "").localeCompare(b.title || "", "ja"));

  const nfBtn = document.getElementById("sbNewFolderBtn");
  const ntBtn = document.getElementById("sbNewTextBtn");
  if (nfBtn) nfBtn.disabled = !isScribe;
  if (ntBtn) ntBtn.disabled = !isScribe;

  let html = `<div class="corpus-group-label" id="libHeaderBar" data-drop-root="1">Library</div>`;

  if (topFolders.length === 0 && rootDocs.length === 0) {
    html += `<div style="font-size:12px;color:var(--ink-faint);padding:12px 8px;line-height:1.5;">Library is empty. Use <strong>Folder</strong> or <strong>Text</strong> at the bottom of the sidebar to add your first text.</div>`;
  } else {
    html += topFolders.map(renderLibraryFolderNode).join("");
    html += `<div class="lib-root-docs-wrap" id="libRootDocsWrap" data-drop-root="1">${rootDocs.map(renderLibraryDocItem).join("")}</div>`;
    html += `<div class="lib-root-dropzone" id="libRootDropZone" data-drop-root="1">↩ Drop here to move to Library root</div>`;
  }
  el.innerHTML = html;
}

let libDndBound = false;
let draggedLibItem = null;
let currentLibDropEl = null;
let libHoverExpandTimer = null;
let libHoverExpandPath = "";

function clearLibDragHighlights() {
  if (currentLibDropEl) {
    currentLibDropEl.classList.remove("lib-drop-over", "lib-attach-drop-before", "lib-attach-drop-after");
    currentLibDropEl = null;
  }
  if (libHoverExpandTimer) {
    clearTimeout(libHoverExpandTimer);
    libHoverExpandTimer = null;
    libHoverExpandPath = "";
  }
}

function setLibDropHighlight(el, clsName) {
  const cls = clsName || "lib-drop-over";
  if (currentLibDropEl === el && el && el.classList.contains(cls)) return;
  if (currentLibDropEl) {
    currentLibDropEl.classList.remove("lib-drop-over", "lib-attach-drop-before", "lib-attach-drop-after");
  }
  currentLibDropEl = el || null;
  if (currentLibDropEl) currentLibDropEl.classList.add(cls);
}

function isValidLibraryDrop(dragItem, targetFolder) {
  if (!dragItem) return false;
  const dest = normalizeFolderPath(targetFolder || "");
  if (dragItem.kind === "doc") {
    return dest !== (dragItem.fromFolder || "");
  }
  if (dragItem.kind === "folder") {
    if (dest === dragItem.path || dest.startsWith(dragItem.path + "/")) return false;
    return dest !== (dragItem.fromParent || "");
  }
  return false;
}

function resolveLibraryDropTarget(ev, containerEl) {
  const t = ev.target;
  if (!t || !t.closest) return null;
  const folderZone = t.closest("[data-drop-folder]");
  if (folderZone) {
    const folderPath = folderZone.getAttribute("data-drop-folder") || "";
    const group = folderZone.closest(".lib-folder-group");
    const row = group ? group.querySelector(":scope > .lib-folder-row") : folderZone;
    return { targetFolder: folderPath, highlightEl: row || folderZone, folderRowEl: row, folderGroupEl: group };
  }
  const rootZone = t.closest("[data-drop-root]");
  if (rootZone) {
    return { targetFolder: "", highlightEl: document.getElementById("libRootDropZone") || rootZone };
  }
  if (t === containerEl) {
    return { targetFolder: "", highlightEl: document.getElementById("libRootDropZone") || document.getElementById("libHeaderBar") };
  }
  return null;
}

function moveDocToLibraryFolder(docId, destFolder) {
  const doc = (state.corpus || []).find(d => d.id === docId);
  if (!doc) return;
  const normDest = normalizeFolderPath(destFolder || "");
  if ((doc.folder || "") === normDest) return;

  const beforeSnap = JSON.parse(JSON.stringify(doc));
  if (doc.id === activeDocId) {
    pushUndoSnapshot(normDest ? `Move to ${normDest}` : "Move to Library root");
  }
  doc.folder = normDest;
  doc.collection = normDest;
  if (normDest) {
    ensureLibraryFolderRecorded(normDest);
    normDest.split("/").forEach((_, i, arr) => collapsedLibraryFolders.delete(arr.slice(0, i + 1).join("/")));
  }
  saveState(doc.id);
  if (typeof relocateDocSourcesInFinderIfNeeded === "function") relocateDocSourcesInFinderIfNeeded(doc);
  renderSidebar();
  renderBanner();
  syncNativeWindowSubtitle();
}

function moveFolderToLibraryParent(oldPath, newParentPath) {
  const normOld = normalizeFolderPath(oldPath);
  const normParent = normalizeFolderPath(newParentPath || "");
  if (!normOld) return;
  if (normParent === normOld || normParent.startsWith(normOld + "/")) return;
  const baseName = normOld.split("/").pop();
  const newPath = normParent ? `${normParent}/${baseName}` : baseName;
  if (newPath === normOld) return;

  state.folders = Array.isArray(state.folders) ? state.folders : [];
  state.folders = state.folders.map(f => {
    if (f === normOld) return newPath;
    if (f.startsWith(normOld + "/")) return newPath + f.slice(oldPath.length);
    return f;
  });
  if (!state.folders.includes(newPath)) state.folders.push(newPath);
  newPath.split("/").forEach((_, i, arr) => collapsedLibraryFolders.delete(arr.slice(0, i + 1).join("/")));

  (state.corpus || []).forEach(d => {
    let moved = false;
    if (d.folder === normOld) {
      d.folder = newPath;
      d.collection = newPath;
      moved = true;
    } else if ((d.folder || "").startsWith(normOld + "/")) {
      d.folder = newPath + d.folder.slice(normOld.length);
      d.collection = d.folder;
      moved = true;
    }
    if (moved && typeof relocateDocSourcesInFinderIfNeeded === "function") {
      relocateDocSourcesInFinderIfNeeded(d);
    }
  });

  saveState();
  renderSidebar();
  renderBanner();
  syncNativeWindowSubtitle();
}

function initLibraryDragAndDrop(containerEl) {
  if (libDndBound || !containerEl) return;
  libDndBound = true;

  function resolveAttachmentDropTarget(ev) {
    const t = ev.target;
    if (!t || !t.closest) return null;
    const rowEl = t.closest(".lib-attach-row[data-attach-id]");
    if (rowEl) {
      const targetDocId = rowEl.getAttribute("data-attach-doc-id") || "";
      const targetWitId = rowEl.getAttribute("data-attach-id") || "";
      const rect = rowEl.getBoundingClientRect();
      const placeAfter = (ev.clientY - rect.top) > rect.height / 2;
      return { targetDocId, targetWitId, placeAfter, highlightEl: rowEl, cls: placeAfter ? "lib-attach-drop-after" : "lib-attach-drop-before" };
    }
    const drawerEl = t.closest(".lib-attach-drawer[data-attach-doc-id]");
    if (drawerEl) {
      const targetDocId = drawerEl.getAttribute("data-attach-doc-id") || "";
      return { targetDocId, targetWitId: "", placeAfter: true, highlightEl: drawerEl, cls: "lib-drop-over" };
    }
    const docEl = t.closest(".corpus-item[data-doc-id]");
    if (docEl) {
      const targetDocId = docEl.getAttribute("data-doc-id") || "";
      return { targetDocId, targetWitId: "", placeAfter: true, highlightEl: docEl, cls: "lib-drop-over" };
    }
    return null;
  }

  containerEl.addEventListener("dragstart", (e) => {
    if (!isScribe) { e.preventDefault(); return; }
    if (e.target.closest && e.target.closest("button, input, textarea, select")) { e.preventDefault(); return; }

    const attachEl = e.target.closest && e.target.closest(".lib-attach-row[data-attach-id]");
    if (attachEl) {
      const docId = attachEl.getAttribute("data-attach-doc-id") || "";
      const witId = attachEl.getAttribute("data-attach-id") || "";
      draggedLibItem = { kind: "attachment", docId, witId };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "attach:" + docId + ":" + witId);
      }
      attachEl.classList.add("is-dragging");
      containerEl.classList.add("is-dragging-lib");
      return;
    }

    const docEl = e.target.closest && e.target.closest(".corpus-item[data-doc-id]");
    if (docEl) {
      const docId = docEl.getAttribute("data-doc-id") || "";
      const fromFolder = normalizeFolderPath(docEl.getAttribute("data-doc-folder") || "");
      draggedLibItem = { kind: "doc", id: docId, fromFolder };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "doc:" + docId);
      }
      docEl.classList.add("is-dragging");
      containerEl.classList.add("is-dragging-lib");
      if (fromFolder) containerEl.classList.add("is-dragging-nested");
      return;
    }

    const folderEl = e.target.closest && e.target.closest(".lib-folder-row[data-drag-folder]");
    if (folderEl) {
      const path = normalizeFolderPath(folderEl.getAttribute("data-drag-folder") || "");
      const fromParent = path.includes("/") ? path.split("/").slice(0, -1).join("/") : "";
      draggedLibItem = { kind: "folder", path, fromParent };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "folder:" + path);
      }
      folderEl.classList.add("is-dragging");
      containerEl.classList.add("is-dragging-lib");
      if (fromParent) containerEl.classList.add("is-dragging-nested");
    }
  });

  containerEl.addEventListener("dragover", (e) => {
    if (!draggedLibItem || !isScribe) return;
    if (draggedLibItem.kind === "attachment") {
      const attTarget = resolveAttachmentDropTarget(e);
      if (!attTarget || (attTarget.targetDocId === draggedLibItem.docId && attTarget.targetWitId === draggedLibItem.witId)) {
        setLibDropHighlight(null);
        return;
      }
      if (!attTarget.targetWitId && attTarget.targetDocId === draggedLibItem.docId && !attTarget.highlightEl.classList.contains("lib-attach-drawer")) {
        setLibDropHighlight(null);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      setLibDropHighlight(attTarget.highlightEl, attTarget.cls);
      return;
    }

    const resolved = resolveLibraryDropTarget(e, containerEl);
    if (!resolved) {
      clearLibDragHighlights();
      return;
    }

    if (resolved.folderGroupEl && resolved.folderGroupEl.classList.contains("is-collapsed")) {
      const hoverPath = resolved.targetFolder;
      if (hoverPath && hoverPath !== libHoverExpandPath && !(draggedLibItem.kind === "folder" && hoverPath === draggedLibItem.path)) {
        if (libHoverExpandTimer) clearTimeout(libHoverExpandTimer);
        libHoverExpandPath = hoverPath;
        libHoverExpandTimer = setTimeout(() => {
          collapsedLibraryFolders.delete(hoverPath);
          if (resolved.folderGroupEl) {
            resolved.folderGroupEl.classList.remove("is-collapsed");
            const caret = resolved.folderRowEl && resolved.folderRowEl.querySelector(".lib-folder-caret");
            if (caret) caret.textContent = "▾";
          }
        }, 500);
      }
    } else if (libHoverExpandTimer) {
      clearTimeout(libHoverExpandTimer);
      libHoverExpandTimer = null;
      libHoverExpandPath = "";
    }

    if (!isValidLibraryDrop(draggedLibItem, resolved.targetFolder)) {
      setLibDropHighlight(null);
      return;
    }

    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    setLibDropHighlight(resolved.highlightEl);
  });

  containerEl.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget || !containerEl.contains(e.relatedTarget)) {
      clearLibDragHighlights();
    }
  });

  containerEl.addEventListener("drop", (e) => {
    if (!draggedLibItem || !isScribe) return;
    const item = draggedLibItem;
    if (item.kind === "attachment") {
      const attTarget = resolveAttachmentDropTarget(e);
      clearLibDragHighlights();
      containerEl.classList.remove("is-dragging-lib", "is-dragging-nested");
      draggedLibItem = null;
      if (!attTarget) return;
      if (attTarget.targetDocId === item.docId && attTarget.targetWitId === item.witId) return;
      if (!attTarget.targetWitId && attTarget.targetDocId === item.docId && !attTarget.highlightEl.classList.contains("lib-attach-drawer")) return;
      e.preventDefault();
      if (typeof moveOrReorderAttachmentFromSidebar === "function") {
        moveOrReorderAttachmentFromSidebar(item.docId, item.witId, attTarget.targetDocId, attTarget.targetWitId, attTarget.placeAfter);
      }
      return;
    }

    const resolved = resolveLibraryDropTarget(e, containerEl);
    clearLibDragHighlights();
    containerEl.classList.remove("is-dragging-lib", "is-dragging-nested");
    draggedLibItem = null;

    if (!resolved || !isValidLibraryDrop(item, resolved.targetFolder)) return;
    e.preventDefault();
    if (item.kind === "doc") {
      moveDocToLibraryFolder(item.id, resolved.targetFolder);
    } else if (item.kind === "folder") {
      moveFolderToLibraryParent(item.path, resolved.targetFolder);
    }
  });

  containerEl.addEventListener("dragend", () => {
    draggedLibItem = null;
    clearLibDragHighlights();
    containerEl.classList.remove("is-dragging-lib", "is-dragging-nested");
    containerEl.querySelectorAll(".is-dragging").forEach(n => n.classList.remove("is-dragging"));
  });
}

function openFolderModal(mode, targetPath) {
  if (!isScribe) return;
  folderModalState = { mode: mode || "create", oldPath: targetPath || "" };
  const isRename = mode === "rename" && targetPath;
  const allPaths = getAllLibraryFolderPaths().filter(p => !isRename || (p !== targetPath && !p.startsWith(targetPath + "/")));
  let defaultParent = "";
  let defaultName = "";
  if (isRename) {
    const parts = targetPath.split("/");
    defaultName = parts.pop() || "";
    defaultParent = parts.join("/");
  }

  const parentOpts = `<option value="">(Top level in Library)</option>` + allPaths.map(p =>
    `<option value="${escapeHtml(p)}" ${p === defaultParent ? "selected" : ""}>${escapeHtml(p.replace(/\//g, " / "))}</option>`
  ).join("");

  document.getElementById("folderModalTitle").textContent = isRename ? `Rename / Move Folder` : `Create Folder`;
  document.getElementById("folderModalBody").innerHTML = `
    <div style="display:grid;grid-template-columns:115px 1fr;gap:8px;align-items:center;font-size:12.5px;">
      <label><strong>Parent Folder</strong></label>
      <select id="fm_parent" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;background:#fff;">${parentOpts}</select>
      <label><strong>Folder Name</strong></label>
      <input id="fm_name" type="text" value="${escapeHtml(defaultName)}" placeholder="e.g. 日本霊異記" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;" onkeydown="if(event.key==='Enter'){event.preventDefault();saveFolderModal();}">
    </div>
    <div style="font-size:11.5px;color:var(--ink-muted);line-height:1.45;">Tip: You can nest folders multiple levels deep (for example, <strong>説話</strong> → <strong>日本霊異記</strong> → texts like <strong>上巻　序</strong>).</div>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button class="btn" onclick="closeFolderModal()">Cancel</button>
      <button class="btn active" onclick="saveFolderModal()">${isRename ? "Save Folder" : "Create Folder"}</button>
    </div>
  `;
  document.getElementById("folderModal").classList.add("open");
  setTimeout(() => {
    const inp = document.getElementById("fm_name");
    if (inp) inp.focus();
  }, 30);
}

function closeFolderModal() {
  folderModalState = null;
  document.getElementById("folderModal").classList.remove("open");
}

function saveFolderModal() {
  if (!folderModalState) return;
  const parent = normalizeFolderPath(document.getElementById("fm_parent").value || "");
  const rawName = normalizeFolderPath(document.getElementById("fm_name").value || "");
  if (!rawName) {
    alert("Please enter a folder name.");
    return;
  }
  const newPath = parent ? `${parent}/${rawName}` : rawName;
  state.folders = Array.isArray(state.folders) ? state.folders : [];

  if (folderModalState.mode === "rename" && folderModalState.oldPath) {
    const oldPath = folderModalState.oldPath;
    if (oldPath !== newPath) {
      state.folders = state.folders.map(f => {
        if (f === oldPath) return newPath;
        if (f.startsWith(oldPath + "/")) return newPath + f.slice(oldPath.length);
        return f;
      });
      if (!state.folders.includes(newPath)) state.folders.push(newPath);
      (state.corpus || []).forEach(d => {
        let moved = false;
        if (d.folder === oldPath) {
          d.folder = newPath;
          d.collection = newPath;
          moved = true;
        } else if ((d.folder || "").startsWith(oldPath + "/")) {
          d.folder = newPath + d.folder.slice(oldPath.length);
          d.collection = d.folder;
          moved = true;
        }
        if (moved && typeof relocateDocSourcesInFinderIfNeeded === "function") {
          relocateDocSourcesInFinderIfNeeded(d);
        }
      });
      saveState();
    }
  } else {
    if (!state.folders.includes(newPath)) state.folders.push(newPath);
    collapsedLibraryFolders.delete(newPath);
    saveState();
  }

  closeFolderModal();
  renderSidebar();
  renderBanner();
  syncNativeWindowSubtitle();
}

function removeLibraryFolder(folderPath) {
  if (!isScribe || !folderPath) return;
  const affectedDocs = (state.corpus || []).filter(d => d.folder === folderPath || (d.folder || "").startsWith(folderPath + "/"));
  const parentPath = folderPath.includes("/") ? folderPath.split("/").slice(0, -1).join("/") : "";
  if (affectedDocs.length > 0) {
    const destLabel = parentPath ? `parent folder "${parentPath}"` : "top level of Library";
    if (!confirm(`Move ${affectedDocs.length} text(s) inside "${folderPath}" to ${destLabel} and remove this folder? (No texts will be deleted.)`)) return;
  }
  state.folders = (state.folders || []).filter(f => f !== folderPath && !f.startsWith(folderPath + "/"));
  if (parentPath && !state.folders.includes(parentPath)) state.folders.push(parentPath);
  affectedDocs.forEach(d => {
    d.folder = parentPath;
    d.collection = parentPath;
    if (typeof relocateDocSourcesInFinderIfNeeded === "function") {
      relocateDocSourcesInFinderIfNeeded(d);
    }
  });
  saveState();
  renderSidebar();
  renderBanner();
  syncNativeWindowSubtitle();
}

function selectDoc(id) {
  activeDocId = id;
  const doc = getActiveDoc();
  if (doc && doc.folder) {
    const parts = doc.folder.split("/");
    for (let i = 1; i <= parts.length; i++) {
      collapsedLibraryFolders.delete(parts.slice(0, i).join("/"));
    }
  }
  activeSelection = null;
  stageView = "primary";
  closePopover();
  closeCompanionWindow();
  syncTopbarControls();
  if (typeof syncSourceTopbarButton === "function") syncSourceTopbarButton();
  if (typeof sourceViewerState !== "undefined" && sourceViewerState.open && typeof renderSourceViewerPane === "function") renderSourceViewerPane();
  if (typeof syncPopoutWindowIfOpen === "function") syncPopoutWindowIfOpen(false);
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  syncNativeWindowSubtitle();
  saveUiPreferences();
  if (typeof searchState !== "undefined" && searchState.query) {
    requestAnimationFrame(() => refreshSearchInCurrentDoc(true));
  }
}

function renderBanner() {
  const doc = getActiveDoc();
  if (!doc) return;
  const folderCrumb = doc.folder
    ? `<span class="banner-folder-crumb" title="Library folder">${escapeHtml(doc.folder.replace(/\//g, " › "))}</span>`
    : "";
  const hasSource = Boolean((doc.metadata || "").trim());
  const sourceChip = hasSource
    ? `<button type="button" class="banner-source-chip" onclick="toggleWitnessDrawer()" title="Show or hide source &amp; witness notes">Source</button>`
    : "";
  const banner = document.getElementById("paratextBanner");
  banner.innerHTML = `
    <div class="paratext-title-row">
      <div class="paratext-title-main">
        ${folderCrumb}
        <h2>${escapeHtml(doc.title)}</h2>
        ${doc.author ? `<span class="paratext-meta">${escapeHtml(doc.author)}</span>` : ""}
        ${sourceChip}
      </div>
      <div class="paratext-actions">
        ${typeof buildBannerSourceActionsHtml === "function" ? buildBannerSourceActionsHtml(doc) : ""}
        ${isScribe ? `<button type="button" class="tb-btn tb-ghost-action" onclick="openPdfNotesImportModal()" title="Use AI to import editorial notes from a PDF and map them onto this text">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.25H9.6L12.5 5.15V12.75C12.5 13.3 12.05 13.75 11.5 13.75H4C3.45 13.75 3 13.3 3 12.75V3.25C3 2.7 3.45 2.25 4 2.25Z"/><path d="M9.5 2.25V5.25H12.5"/><path d="M5.5 8.5H10.5"/><path d="M5.5 11H8.5"/></svg>
          <span>Import Notes</span>
        </button>` : ""}
        <button type="button" class="tb-btn tb-ghost-action" onclick="openRawTextModal('${stageView === 'kakikudashi' ? 'kakikudashi' : 'primary'}')" title="Paste, edit, or clear raw text (⇧⌘R)">
          <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.5H13"/><path d="M3 6.5H13"/><path d="M3 9.5H10"/><path d="M3 12.5H8"/></svg>
          <span>Raw Text</span>
        </button>
        <div class="topbar-dropdown" id="docActionsDropdown">
          <button type="button" class="tb-btn tb-icon-only" id="docActionsMenuBtn" onclick="toggleDocActionsMenu(event)" title="Text Info &amp; Options">
            <svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/></svg>
          </button>
          <div class="topbar-dropdown-menu" id="docActionsDropdownMenu">
            ${isScribe ? `<button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); openEditDocInfoModal();"><span>Edit Title &amp; Info…</span><span class="dropdown-shortcut">⌘I</span></button>` : ""}
            <button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); openManageSourcesModal();"><span>Attach / Manage Attachments…</span><span class="dropdown-shortcut">⌥⌘O</span></button>
            <button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); revealDocSourcesInFinder();"><span>Show Attachments in Finder</span></button>
            ${isScribe ? `<button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); openPdfExtractModal();"><span>Extract Text from PDF / OCR…</span><span class="dropdown-shortcut">⇧⌘P</span></button>` : ""}
            ${isScribe ? `<button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); toggleDocKakikudashiLayer();"><span>${doc.hasKakikudashi ? "Hide 書き下し Layer" : "Enable 書き下し Layer"}</span><span class="dropdown-shortcut">⇧⌘K</span></button>` : ""}
            <button type="button" class="topbar-dropdown-item" onclick="closeDocActionsMenu(); toggleWitnessDrawer();"><span>Source &amp; Witness Notes</span></button>
            ${isScribe ? `<div class="topbar-dropdown-sep"></div><button type="button" class="topbar-dropdown-item is-danger" onclick="closeDocActionsMenu(); resetDemoData();"><span>Restore Starter Library…</span></button>` : ""}
          </div>
        </div>
      </div>
    </div>
    <div class="witness-drawer" id="witnessDrawer">${escapeHtml(doc.metadata || "No source metadata recorded yet. Choose Edit Title & Info (⌘I) to add bibliographic notes.")}</div>
  `;
}

// ============================================================================
// 7. HIGHLIGHTS, CANVAS RENDERING, SENTENCE EDITOR & SPAN MAPPING
// ============================================================================

const HL_COLORS = [
  { id: "amber", label: "Amber" },
  { id: "sage",  label: "Sage" },
  { id: "sky",   label: "Sky" },
  { id: "rose",  label: "Rose" }
];
let pendingHighlightSelection = null;
let lastHighlightColor = "amber";

function getLayerTextField(layer) {
  if (layer === "kakikudashi") return "kakikudashiText";
  if (layer === "english") return "englishText";
  return "primaryText";
}

function syncHighlightSnapshots(para) {
  if (!para) return;
  para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
  para.highlights.forEach(h => {
    const full = para[getLayerTextField(h.layer)] || "";
    if (typeof h.start !== "number" || typeof h.end !== "number") return;
    const cur = full.slice(h.start, h.end);
    if (h.snapshot && cur !== h.snapshot) {
      const found = full.indexOf(h.snapshot);
      if (found >= 0) {
        h.start = found;
        h.end = found + h.snapshot.length;
      } else {
        h.start = Math.min(h.start, full.length);
        h.end = Math.min(h.end, full.length);
        h.snapshot = full.slice(h.start, h.end);
      }
    } else if (!h.snapshot) {
      h.snapshot = cur;
    }
  });
  para.highlights = para.highlights.filter(h => h.end > h.start);
}

function renderJapaneseRichWithHighlights(raw, regPrefix, paraId, layer, rawOffset, highlights, hlFnMap) {
  if (!raw) return "";
  const relevant = (highlights || [])
    .filter(h => h.layer === layer && h.end > rawOffset && h.start < rawOffset + raw.length)
    .sort((a, b) => a.start - b.start);
  if (!relevant.length) return renderJapaneseRich(raw, regPrefix);

  let out = "";
  let pos = 0;
  relevant.forEach((h, hi) => {
    const s = Math.max(0, h.start - rawOffset);
    const e = Math.min(raw.length, h.end - rawOffset);
    if (e <= pos || e <= s) return;
    if (s > pos) out += renderJapaneseRich(raw.slice(pos, s), `${regPrefix}_pre_${hi}`);
    const sliceHtml = renderJapaneseRich(raw.slice(s, e), `${regPrefix}_hl_${hi}`);
    const fnNum = hlFnMap && hlFnMap[h.id];
    const badgeHtml = fnNum ? `<span class="fn-badge hl-fn-${h.color || 'amber'}" onclick="focusFootnote(event, ${fnNum})">${fnNum}</span>` : "";
    const cmHtml = h.comment ? `<span class="comment-badge" onclick="focusComment(event, '${h.id}')">💬</span>` : "";
    out += `<mark class="hl-mark hl-${h.color || 'amber'}" data-hl-id="${h.id}" onclick="onHighlightClick(event, '${paraId}', '${h.id}')">${sliceHtml}</mark>${badgeHtml}${cmHtml}`;
    pos = e;
  });
  if (pos < raw.length) out += renderJapaneseRich(raw.slice(pos), `${regPrefix}_tail`);
  return out;
}

function renderEnglishSliceWithHighlights(slice, sliceStart, paraId, highlights, hlFnMap) {
  if (!slice) return "";
  const relevant = (highlights || [])
    .filter(h => h.layer === "english" && h.end > sliceStart && h.start < sliceStart + slice.length)
    .sort((a, b) => a.start - b.start);
  if (!relevant.length) return escapeHtml(slice);

  let out = "";
  let pos = 0;
  relevant.forEach(h => {
    const s = Math.max(0, h.start - sliceStart);
    const e = Math.min(slice.length, h.end - sliceStart);
    if (e <= pos || e <= s) return;
    if (s > pos) out += escapeHtml(slice.slice(pos, s));
    const fnNum = hlFnMap && hlFnMap[h.id];
    const badgeHtml = fnNum ? `<span class="fn-badge hl-fn-${h.color || 'amber'}" onclick="focusFootnote(event, ${fnNum})">${fnNum}</span>` : "";
    const cmHtml = h.comment ? `<span class="comment-badge" onclick="focusComment(event, '${h.id}')">💬</span>` : "";
    out += `<mark class="hl-mark hl-${h.color || 'amber'}" data-hl-id="${h.id}" onclick="onHighlightClick(event, '${paraId}', '${h.id}')">${escapeHtml(slice.slice(s, e))}</mark>${badgeHtml}${cmHtml}`;
    pos = e;
  });
  if (pos < slice.length) out += escapeHtml(slice.slice(pos));
  return out;
}

function renderPrimaryStage() {
  POPOVER_REGISTRY = {};
  const doc = getActiveDoc();
  const host = document.getElementById("primaryCanvasHost");
  if (!doc || !host) return;

  const prevPaper = document.getElementById("tategakiPaper");
  const prevEnBody = document.querySelector("#englishProductPane .english-product-body");
  const sameDocAndView = host.dataset.renderedDocId === doc.id && host.dataset.renderedStageView === stageView;
  const savedScrollFromRight = (sameDocAndView && prevPaper)
    ? Math.max(0, (prevPaper.scrollWidth - prevPaper.clientWidth) - prevPaper.scrollLeft)
    : 0;
  const savedEnScrollTop = (sameDocAndView && prevEnBody) ? prevEnBody.scrollTop : null;

  const { sentMap: fnMap, hlMap: hlFnMap } = buildFootnoteLookupMaps(doc);
  let parasHtml = "";

  for (const p of doc.paragraphs) {
    syncLayerSnapshots(p, "kakikudashi");
    syncLayerSnapshots(p, "english");
    syncHighlightSnapshots(p);
    const isBookmarked = doc.bookmarkAfterPara === p.id;
    const { units } = getParaUnitsAndMeta(p);

    let sentsHtml = "";
    if (stageView === "kakikudashi") {
      sentsHtml = renderKakikudashiParagraphInteractive(doc, p, fnMap, hlFnMap);
    } else if (units.length > 0) {
      sentsHtml = units.map((u, idx) => {
        const isActive = activeSelection &&
          activeSelection.paraId === p.id &&
          activeSelection.idx === idx;
        const fnBadges = (fnMap[`${p.id}:${idx}`] || [])
          .map(fn => `<span class="fn-badge" onclick="focusFootnote(event, ${fn.num})">${fn.num}</span>`)
          .join("");
        return `<span class="doc-sent ${isActive ? 'active-sent' : ''}" data-para="${p.id}" data-idx="${idx}" data-raw-start="${u.start}" data-raw-end="${u.end}" onclick="onPrimarySentClick(event, '${p.id}', ${idx})">${renderJapaneseRichWithHighlights(u.text, `main_${p.id}_${idx}`, p.id, "primary", u.start, p.highlights, hlFnMap)}${fnBadges}</span>`;
      }).join("");
    }

    if (sentsHtml) {
      const folioChipHtml = typeof buildParagraphSourceBadgeHtml === "function" ? buildParagraphSourceBadgeHtml(doc, p) : "";
      parasHtml += `
        <div class="tategaki-para" data-para-id="${p.id}" data-layer="${stageView}">
          ${folioChipHtml}
          ${isBookmarked ? `<span class="bookmark-vert" onclick="setBookmark('${p.id}')" title="Click to remove bookmark">🔖</span>` : ""}
          ${sentsHtml}
        </div>
      `;
    }
  }

  const enPaneHtml = showEnglishProductPane ? buildEnglishProductPaneHtml(doc, fnMap, hlFnMap) : "";

  host.dataset.renderedDocId = doc.id;
  host.dataset.renderedStageView = stageView;
  host.innerHTML = `
    <div class="tategaki-primary-wrap" id="tategakiPrimaryWrap">
      <div class="tategaki-fade-left" id="tategakiFadeLeft"><span class="tategaki-scroll-pill">←</span></div>
      <div class="tategaki-fade-right" id="tategakiFadeRight"></div>
      <div class="tategaki-paper" id="tategakiPaper"><div class="tategaki-content" id="tategakiContent"><div class="tategaki-search-overlay" id="tategakiSearchOverlay" aria-hidden="true"></div><div class="tategaki-sel-overlay" id="tategakiSelOverlay" aria-hidden="true"></div>${parasHtml}</div></div>
    </div>
    ${enPaneHtml}
  `;
  bindEnglishPaneResizer();

  const paper = document.getElementById("tategakiPaper");
  if (paper) {
    const applyTargetScroll = () => {
      const maxS = Math.max(0, paper.scrollWidth - paper.clientWidth);
      paper.scrollLeft = Math.max(0, Math.min(maxS, maxS - savedScrollFromRight));
      updateTategakiScrollCues();
    };
    applyTargetScroll();
    requestAnimationFrame(() => {
      if (paper.isConnected) applyTargetScroll();
    });
    paper.addEventListener("wheel", (e) => {
      if (jpWritingDirection === "horizontal") return;
      // Outer scroll container is standard horizontal-tb LTR (right edge = start of vertical text).
      // Let native horizontal trackpad swipes pass straight through; translate vertical wheel/scroll into leftward reading.
      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      if (absY >= 1 && absY > absX * 1.6) {
        paper.scrollLeft -= e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    paper.addEventListener("scroll", updateTategakiScrollCues, { passive: true });
  }
  if (savedEnScrollTop !== null && savedEnScrollTop !== 0) {
    const enBody = document.querySelector("#englishProductPane .english-product-body");
    if (enBody) enBody.scrollTop = savedEnScrollTop;
  }

  if (!isActivelyTypingInNotesRail()) renderNotesRail();
  applyFocusedNoteHighlights(false);
  if (typeof searchState !== "undefined" && searchState.query) {
    requestAnimationFrame(() => refreshSearchInCurrentDoc(false));
  }
}

function updateTategakiScrollCues() {
  const paper = document.getElementById("tategakiPaper");
  const fadeLeft = document.getElementById("tategakiFadeLeft");
  const fadeRight = document.getElementById("tategakiFadeRight");
  if (!paper || !fadeLeft || !fadeRight) return;
  const maxScroll = Math.max(0, paper.scrollWidth - paper.clientWidth);
  if (maxScroll <= 4) {
    fadeLeft.classList.remove("visible");
    fadeRight.classList.remove("visible");
    return;
  }
  fadeLeft.classList.toggle("visible", paper.scrollLeft > 6);
  fadeRight.classList.toggle("visible", paper.scrollLeft < maxScroll - 6);
}

let tategakiSelOverlayRaf = 0;
function scheduleTategakiSelectionOverlay() {
  if (tategakiSelOverlayRaf) return;
  tategakiSelOverlayRaf = requestAnimationFrame(() => {
    tategakiSelOverlayRaf = 0;
    updateTategakiSelectionOverlay();
  });
}

function updateTategakiSelectionOverlay() {
  const overlay = document.getElementById("tategakiSelOverlay");
  const content = document.getElementById("tategakiContent");
  if (!overlay || !content) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    if (overlay.childElementCount) overlay.innerHTML = "";
    return;
  }
  const range = sel.getRangeAt(0);
  if (!range.intersectsNode(content)) {
    if (overlay.childElementCount) overlay.innerHTML = "";
    return;
  }

  const cr = content.getBoundingClientRect();
  const fontSize = parseFloat(getComputedStyle(content).fontSize) || 22;
  const rawRects = [];
  const subRange = document.createRange();
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue ? node.nodeValue.length : 0;
    if (len === 0) continue;
    const parentEl = node.parentElement;
    if (!parentEl || !parentEl.closest(".doc-sent")) continue;
    if (parentEl.closest(".fn-badge, .comment-badge, .bookmark-vert, rt, .kunten-kaeri, .kunten-okuri")) continue;
    try {
      if (range.comparePoint(node, 0) > 0 || range.comparePoint(node, len) < 0) continue;
    } catch (_) {
      continue;
    }
    const startOff = (node === range.startContainer) ? range.startOffset : 0;
    const endOff = (node === range.endContainer) ? range.endOffset : len;
    if (endOff <= startOff) continue;
    if (!node.nodeValue.slice(startOff, endOff).replace(/\s+/g, "")) continue;

    subRange.setStart(node, startOff);
    subRange.setEnd(node, endOff);
    const rects = subRange.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.width < 1 || r.height < 1) continue;
      rawRects.push({
        left: r.left - cr.left,
        right: r.right - cr.left,
        top: r.top - cr.top,
        bottom: r.bottom - cr.top,
        cx: ((r.left + r.right) / 2) - cr.left
      });
    }
  }

  if (!rawRects.length) {
    if (overlay.childElementCount) overlay.innerHTML = "";
    return;
  }

  // Group rects by vertical column center and merge touching segments into clean uniform bars.
  const colTolerance = Math.max(8, fontSize * 0.45);
  const columns = [];
  for (const r of rawRects) {
    let col = columns.find(c => Math.abs(c.cx - r.cx) <= colTolerance);
    if (!col) {
      col = { cx: r.cx, rects: [] };
      columns.push(col);
    }
    col.rects.push(r);
  }

  const merged = [];
  const padX = 2.5;
  const padY = 1.5;
  const mergeGap = 6;
  for (const col of columns) {
    col.rects.sort((a, b) => a.top - b.top);
    let cur = null;
    for (const r of col.rects) {
      if (!cur) {
        cur = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      } else if (r.top <= cur.bottom + mergeGap) {
        cur.left = Math.min(cur.left, r.left);
        cur.right = Math.max(cur.right, r.right);
        cur.bottom = Math.max(cur.bottom, r.bottom);
      } else {
        merged.push(cur);
        cur = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }
    }
    if (cur) merged.push(cur);
  }

  const frag = document.createDocumentFragment();
  for (const m of merged) {
    const div = document.createElement("div");
    div.className = "tategaki-sel-rect";
    div.style.left = `${(m.left - padX).toFixed(1)}px`;
    div.style.top = `${(m.top - padY).toFixed(1)}px`;
    div.style.width = `${(m.right - m.left + padX * 2).toFixed(1)}px`;
    div.style.height = `${(m.bottom - m.top + padY * 2).toFixed(1)}px`;
    frag.appendChild(div);
  }
  overlay.innerHTML = "";
  overlay.appendChild(frag);
}

document.addEventListener("selectionchange", scheduleTategakiSelectionOverlay);
window.addEventListener("resize", () => {
  updateTategakiScrollCues();
  scheduleTategakiSelectionOverlay();
  if (typeof searchState !== "undefined" && searchState.query) {
    renderTategakiSearchOverlay();
  }
});

// ============================================================================
// TOPBAR SEARCH (CURRENT DOCUMENT & ENTIRE LIBRARY)
// ============================================================================
const searchState = {
  query: "",
  scope: "doc",
  docHits: [],
  activeHitIdx: -1,
  libHitCounts: new Map()
};

let topbarSearchDebounceTimer = null;

const KYUJITAI_FOLD_MAP = {
  "亞":"亜","惡":"悪","壓":"圧","圍":"囲","爲":"為","醫":"医","壹":"壱","稻":"稲","飮":"飲","隱":"隠",
  "營":"営","榮":"栄","衞":"衛","驛":"駅","悅":"悦","閱":"閲","圓":"円","緣":"縁","艷":"艶","鹽":"塩",
  "奧":"奥","應":"応","橫":"横","歐":"欧","毆":"殴","黃":"黄","溫":"温","穩":"穏","焰":"炎","燄":"炎",
  "假":"仮","價":"価","畫":"画","會":"会","壞":"壊","懷":"懐","繪":"絵","擴":"拡","殼":"殻","覺":"覚",
  "學":"学","嶽":"岳","樂":"楽","勸":"勧","卷":"巻","歡":"歓","罐":"缶","觀":"観","關":"関","陷":"陥",
  "顏":"顔","歸":"帰","氣":"気","龜":"亀","僞":"偽","戲":"戯","犧":"犠","舊":"旧","據":"拠","擧":"挙",
  "虛":"虚","峽":"峡","挾":"挟","狹":"狭","鄕":"郷","曉":"暁","區":"区","驅":"駆","勳":"勲","薰":"薫",
  "徑":"径","惠":"恵","溪":"渓","經":"経","繼":"継","莖":"茎","螢":"蛍","輕":"軽","鷄":"鶏","雞":"鶏",
  "藝":"芸","擊":"撃","缺":"欠","儉":"倹","劍":"剣","劔":"剣","圈":"圏","檢":"検","權":"権","獻":"献",
  "縣":"県","險":"険","顯":"顕","驗":"験","嚴":"厳","效":"効","廣":"広","恆":"恒","鑛":"鉱","號":"号",
  "國":"国","黑":"黒","旣":"既","敎":"教","恠":"怪","屆":"届","碎":"砕","濟":"済","齋":"斎","劑":"剤",
  "櫻":"桜","雜":"雑","參":"参","慘":"惨","棧":"桟","蠶":"蚕","贊":"賛","讚":"賛","殘":"残","絲":"糸",
  "齒":"歯","兒":"児","辭":"辞","濕":"湿","實":"実","寫":"写","釋":"釈","壽":"寿","收":"収","從":"従",
  "澁":"渋","獸":"獣","縱":"縦","肅":"粛","處":"処","敍":"叙","敘":"叙","將":"将","稱":"称","燒":"焼",
  "證":"証","乘":"乗","剩":"剰","壤":"壌","孃":"嬢","條":"条","淨":"浄","狀":"状","疊":"畳","讓":"譲",
  "釀":"醸","囑":"嘱","觸":"触","寢":"寝","愼":"慎","晉":"晋","眞":"真","盡":"尽","圖":"図","粹":"粋",
  "醉":"酔","穗":"穂","隨":"随","髓":"髄","數":"数","樞":"枢","瀨":"瀬","聲":"声","靜":"静","齊":"斉",
  "攝":"摂","竊":"窃","專":"専","戰":"戦","淺":"浅","潛":"潜","纖":"繊","踐":"践","錢":"銭","禪":"禅",
  "雙":"双","壯":"壮","搜":"捜","插":"挿","巢":"巣","爭":"争","瘦":"痩","總":"総","莊":"荘","裝":"装",
  "騷":"騒","增":"増","憎":"憎","臟":"臓","藏":"蔵","屬":"属","續":"続","舍":"舎","咒":"呪","聰":"聡",
  "墮":"堕","體":"体","對":"対","帶":"帯","滯":"滞","臺":"台","瀧":"滝","擇":"択","澤":"沢","單":"単",
  "擔":"担","膽":"胆","團":"団","彈":"弾","斷":"断","癡":"痴","遲":"遅","晝":"昼","蟲":"虫","鑄":"鋳",
  "廳":"庁","徵":"徴","聽":"聴","鎭":"鎮","遞":"逓","鐵":"鉄","轉":"転","點":"点","傳":"伝","黨":"党",
  "盜":"盗","燈":"灯","當":"当","鬪":"闘","獨":"独","讀":"読","德":"徳","敕":"勅","顚":"顛","繩":"縄",
  "貳":"弐","惱":"悩","腦":"脳","霸":"覇","廢":"廃","拜":"拝","賣":"売","麥":"麦","發":"発","髮":"髪",
  "拔":"抜","蠻":"蛮","祕":"秘","濱":"浜","拂":"払","佛":"仏","變":"変","邊":"辺","邉":"辺","辨":"弁",
  "瓣":"弁","辯":"弁","舖":"舗","步":"歩","寶":"宝","豐":"豊","沒":"没","飜":"翻","晚":"晩","戶":"戸",
  "每":"毎","戾":"戻","竝":"並","萬":"万","滿":"満","默":"黙","彌":"弥","藥":"薬","譯":"訳","豫":"予",
  "餘":"余","與":"与","譽":"誉","搖":"揺","樣":"様","謠":"謡","來":"来","賴":"頼","亂":"乱","覽":"覧",
  "畧":"略","龍":"竜","兩":"両","獵":"猟","綠":"緑","淚":"涙","壘":"塁","勵":"励","禮":"礼","隸":"隷",
  "靈":"霊","齡":"齢","戀":"恋","爐":"炉","勞":"労","樓":"楼","祿":"禄","錄":"録","灣":"湾","曆":"暦",
  "裡":"裏","﨑":"崎","髙":"高","濵":"浜"
};

function foldKanjiForSearch(str) {
  let out = "";
  for (const ch of String(str || "")) {
    out += KYUJITAI_FOLD_MAP[ch] || ch;
  }
  return out;
}

function normalizeForSearch(str) {
  return foldKanjiForSearch(
    stripKuntenMarks(String(str || ""))
      .replace(/[｜|](?=[^｜|（）()<>《》\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\)))/g, "")
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(/《[^》]*》/g, "")
      .replace(/［[^］]*］/g, "")
      .replace(/\{[^}]*\}/g, "")
  ).toLowerCase();
}

function countSubstringOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

function countDocSearchHits(doc, qLower) {
  if (!doc || !qLower) return 0;
  let total = 0;
  total += countSubstringOccurrences(String(doc.title || "").toLowerCase(), qLower);
  total += countSubstringOccurrences(String(doc.author || "").toLowerCase(), qLower);
  for (const p of (doc.paragraphs || [])) {
    total += countSubstringOccurrences(normalizeForSearch(p.primaryText), qLower);
    if (p.kakikudashiText) total += countSubstringOccurrences(normalizeForSearch(p.kakikudashiText), qLower);
    if (p.englishText) total += countSubstringOccurrences(String(p.englishText).toLowerCase(), qLower);
    for (const h of (p.highlights || [])) {
      if (h.note && h.note.text) total += countSubstringOccurrences(String(h.note.text).toLowerCase(), qLower);
      if (h.comment && h.comment.text) total += countSubstringOccurrences(String(h.comment.text).toLowerCase(), qLower);
    }
    for (const m of (p.sentMeta || p.sentenceMeta || [])) {
      for (const n of (m && m.notes || [])) {
        if (n && n.text) total += countSubstringOccurrences(String(n.text).toLowerCase(), qLower);
      }
    }
  }
  return total;
}

function focusTopbarSearch() {
  const inp = document.getElementById("topbarSearchInput");
  if (!inp) return;
  inp.focus();
  inp.select();
}

function setSearchScope(scope) {
  if (scope !== "doc" && scope !== "library") return;
  searchState.scope = scope;
  const docBtn = document.getElementById("searchScopeDocBtn");
  const libBtn = document.getElementById("searchScopeLibBtn");
  const inp = document.getElementById("topbarSearchInput");
  if (docBtn) docBtn.classList.toggle("active", scope === "doc");
  if (libBtn) libBtn.classList.toggle("active", scope === "library");
  if (inp) inp.placeholder = scope === "library" ? "Search library… (⌘F)" : "Search text… (⌘F)";
  if (searchState.query) {
    runTopbarSearch(true);
  } else if (searchState.libHitCounts.size > 0) {
    searchState.libHitCounts.clear();
    renderSidebar();
  }
}

function onTopbarSearchInput(val) {
  const trimmed = String(val || "").trim();
  searchState.query = trimmed;
  if (topbarSearchDebounceTimer) clearTimeout(topbarSearchDebounceTimer);
  topbarSearchDebounceTimer = setTimeout(() => {
    topbarSearchDebounceTimer = null;
    runTopbarSearch(true);
  }, 110);
}

function onTopbarSearchKeydown(ev) {
  if (ev.key === "Enter") {
    ev.preventDefault();
    if (topbarSearchDebounceTimer) {
      clearTimeout(topbarSearchDebounceTimer);
      topbarSearchDebounceTimer = null;
      runTopbarSearch(true);
      return;
    }
    if (searchState.docHits.length > 0) {
      stepSearchHit(ev.shiftKey ? -1 : 1);
    } else if (searchState.scope === "library" && searchState.libHitCounts.size > 0) {
      for (const [docId] of searchState.libHitCounts.entries()) {
        if (docId !== activeDocId) {
          selectDoc(docId);
          break;
        }
      }
    }
  } else if (ev.key === "Escape") {
    ev.preventDefault();
    clearTopbarSearch();
    ev.target.blur();
  }
}

function clearTopbarSearch() {
  if (topbarSearchDebounceTimer) {
    clearTimeout(topbarSearchDebounceTimer);
    topbarSearchDebounceTimer = null;
  }
  const hadLibHits = searchState.libHitCounts.size > 0;
  searchState.query = "";
  searchState.docHits = [];
  searchState.activeHitIdx = -1;
  searchState.libHitCounts.clear();
  const inp = document.getElementById("topbarSearchInput");
  if (inp) inp.value = "";
  const overlay = document.getElementById("tategakiSearchOverlay");
  if (overlay) overlay.innerHTML = "";
  renderNoteSearchHighlights();
  updateTopbarSearchUi();
  if (hadLibHits) renderSidebar();
}

function collectTategakiSearchHits(qLower) {
  const content = document.getElementById("tategakiContent");
  if (!content || !qLower) return [];
  const chars = [];
  let surface = "";
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = node.nodeValue || "";
    if (!text.length) continue;
    const parentEl = node.parentElement;
    if (!parentEl || !parentEl.closest(".doc-sent")) continue;
    if (parentEl.closest(".fn-badge, .comment-badge, .bookmark-vert, rt, .kunten-kaeri, .kunten-okuri")) continue;
    for (let i = 0; i < text.length; i++) {
      chars.push({ node, offset: i });
      const ch = text[i];
      surface += (KYUJITAI_FOLD_MAP[ch] || ch).toLowerCase();
    }
  }
  const hits = [];
  let pos = 0;
  while ((pos = surface.indexOf(qLower, pos)) !== -1) {
    const endIdx = pos + qLower.length - 1;
    if (endIdx < chars.length) {
      hits.push({
        kind: "text",
        startNode: chars[pos].node,
        startOffset: chars[pos].offset,
        endNode: chars[endIdx].node,
        endOffset: chars[endIdx].offset + 1
      });
    }
    pos += qLower.length;
  }
  return hits;
}

function collectNoteSearchHits(qLower) {
  const doc = getActiveDoc();
  if (!doc || !qLower) return [];
  const hits = [];
  const allFns = buildDocumentFootnotes(doc);
  allFns.forEach(fn => {
    const txt = String((fn.note && fn.note.text) || "").toLowerCase();
    if (txt && txt.includes(qLower)) {
      hits.push({
        kind: "note",
        tab: "notes",
        cardId: `fn_card_${fn.num}`,
        fnNum: fn.num
      });
    }
  });
  const allCms = buildDocumentComments(doc);
  allCms.forEach(cm => {
    const txt = String((cm.comment && cm.comment.text) || "").toLowerCase();
    if (txt && txt.includes(qLower)) {
      hits.push({
        kind: "note",
        tab: "comments",
        cardId: `cm_card_${cm.hlId}`,
        hlId: cm.hlId
      });
    }
  });
  return hits;
}

function renderNoteSearchHighlights() {
  const body = document.getElementById("notesRailBody");
  if (!body) return;
  const hitCardIds = new Set();
  let activeCardId = null;
  searchState.docHits.forEach((h, i) => {
    if (h.kind === "note" && h.cardId) {
      hitCardIds.add(h.cardId);
      if (i === searchState.activeHitIdx) activeCardId = h.cardId;
    }
  });
  body.querySelectorAll(".fn-card").forEach(card => {
    card.classList.toggle("note-search-hit", hitCardIds.has(card.id));
    card.classList.toggle("note-search-current", Boolean(activeCardId && card.id === activeCardId));
  });
}

function renderTategakiSearchOverlay() {
  const overlay = document.getElementById("tategakiSearchOverlay");
  const content = document.getElementById("tategakiContent");
  if (!overlay || !content) return;
  const textHits = searchState.docHits.filter(h => h.kind === "text");
  if (!textHits.length) {
    overlay.innerHTML = "";
    return;
  }
  const cr = content.getBoundingClientRect();
  const subRange = document.createRange();
  const frag = document.createDocumentFragment();
  const padX = 2.5;
  const padY = 1.5;
  for (let i = 0; i < searchState.docHits.length; i++) {
    const h = searchState.docHits[i];
    if (h.kind !== "text") continue;
    if (!h.startNode.isConnected || !h.endNode.isConnected) continue;
    try {
      subRange.setStart(h.startNode, h.startOffset);
      subRange.setEnd(h.endNode, h.endOffset);
    } catch (_) {
      continue;
    }
    const rects = subRange.getClientRects();
    const isCur = i === searchState.activeHitIdx;
    for (let j = 0; j < rects.length; j++) {
      const r = rects[j];
      if (r.width < 1 || r.height < 1) continue;
      const div = document.createElement("div");
      div.className = isCur ? "tategaki-search-hit is-current" : "tategaki-search-hit";
      if (isCur && j === 0) div.dataset.currentHit = "1";
      div.style.left = `${(r.left - cr.left - padX).toFixed(1)}px`;
      div.style.top = `${(r.top - cr.top - padY).toFixed(1)}px`;
      div.style.width = `${(r.width + padX * 2).toFixed(1)}px`;
      div.style.height = `${(r.height + padY * 2).toFixed(1)}px`;
      frag.appendChild(div);
    }
  }
  overlay.innerHTML = "";
  overlay.appendChild(frag);
}

function jumpToActiveSearchHit(smooth = true) {
  const hit = searchState.docHits[searchState.activeHitIdx];
  if (!hit) return;
  if (hit.kind === "note") {
    const rail = document.getElementById("notesRail");
    if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
    if (hit.tab && notesRailTab !== hit.tab) {
      setNotesRailTab(hit.tab);
    }
    renderNoteSearchHighlights();
    requestAnimationFrame(() => {
      const card = document.getElementById(hit.cardId);
      const body = document.getElementById("notesRailBody");
      if (card && body) {
        const br = body.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        if (br.height > 0) {
          const deltaY = (cr.top + cr.height / 2) - (br.top + br.height / 2);
          const maxTop = Math.max(0, body.scrollHeight - body.clientHeight);
          const nextTop = Math.max(0, Math.min(maxTop, body.scrollTop + deltaY));
          body.scrollTo({ top: nextTop, behavior: smooth ? "smooth" : "auto" });
        }
      }
    });
    return;
  }
  const paper = document.getElementById("tategakiPaper");
  const overlay = document.getElementById("tategakiSearchOverlay");
  if (!paper || !overlay) return;
  const curEl = overlay.querySelector(".tategaki-search-hit.is-current");
  if (!curEl) return;
  const pr = paper.getBoundingClientRect();
  const tr = curEl.getBoundingClientRect();
  if (jpWritingDirection === "horizontal") {
    if (pr.height <= 0) return;
    const deltaY = ((tr.top + tr.height / 2) - pr.top) - (pr.height / 2);
    if (Math.abs(deltaY) > 2) {
      const maxTop = Math.max(0, paper.scrollHeight - paper.clientHeight);
      const nextTop = Math.max(0, Math.min(maxTop, paper.scrollTop + deltaY));
      if (smooth) paper.scrollTo({ top: nextTop, behavior: "smooth" });
      else paper.scrollTop = nextTop;
    }
    return;
  }
  if (pr.width <= 0) return;
  const delta = ((tr.left + tr.width / 2) - pr.left) - (pr.width / 2);
  if (Math.abs(delta) > 2) {
    const maxS = Math.max(0, paper.scrollWidth - paper.clientWidth);
    const nextLeft = Math.max(0, Math.min(maxS, paper.scrollLeft + delta));
    if (smooth) paper.scrollTo({ left: nextLeft, behavior: "smooth" });
    else paper.scrollLeft = nextLeft;
  }
  updateTategakiScrollCues();
}

function stepSearchHit(delta) {
  if (!searchState.docHits.length) return;
  const n = searchState.docHits.length;
  searchState.activeHitIdx = (searchState.activeHitIdx + delta + n) % n;
  renderTategakiSearchOverlay();
  renderNoteSearchHighlights();
  jumpToActiveSearchHit(true);
  updateTopbarSearchUi();
}

function updateTopbarSearchUi() {
  const meta = document.getElementById("topbarSearchMeta");
  const nav = document.getElementById("topbarSearchNav");
  const clearBtn = document.getElementById("topbarSearchClearBtn");
  const hasQuery = Boolean(searchState.query);
  if (clearBtn) clearBtn.style.display = hasQuery ? "inline-flex" : "none";
  if (!hasQuery) {
    if (meta) { meta.textContent = ""; meta.className = "topbar-search-meta"; }
    if (nav) nav.style.display = "none";
    return;
  }
  const docHitCount = searchState.docHits.length;
  if (docHitCount > 0) {
    if (meta) {
      meta.textContent = `${searchState.activeHitIdx + 1}/${docHitCount}`;
      meta.className = "topbar-search-meta";
    }
    if (nav) nav.style.display = docHitCount > 1 ? "inline-flex" : "none";
  } else if (searchState.scope === "library" && searchState.libHitCounts.size > 0) {
    const nDocs = searchState.libHitCounts.size;
    if (meta) {
      meta.textContent = `${nDocs} ${nDocs === 1 ? "text" : "texts"}`;
      meta.className = "topbar-search-meta is-lib-hit";
    }
    if (nav) nav.style.display = "none";
  } else {
    if (meta) {
      meta.textContent = "0";
      meta.className = "topbar-search-meta is-empty";
    }
    if (nav) nav.style.display = "none";
  }
}

function refreshSearchInCurrentDoc(autoJump = false) {
  const qLower = foldKanjiForSearch(searchState.query).toLowerCase();
  if (!qLower) {
    searchState.docHits = [];
    searchState.activeHitIdx = -1;
    renderTategakiSearchOverlay();
    renderNoteSearchHighlights();
    updateTopbarSearchUi();
    return;
  }
  searchState.docHits = [
    ...collectTategakiSearchHits(qLower),
    ...collectNoteSearchHits(qLower)
  ];
  if (searchState.docHits.length > 0) {
    if (autoJump || searchState.activeHitIdx < 0 || searchState.activeHitIdx >= searchState.docHits.length) {
      searchState.activeHitIdx = 0;
    }
  } else {
    searchState.activeHitIdx = -1;
  }
  renderTategakiSearchOverlay();
  renderNoteSearchHighlights();
  if (autoJump && searchState.docHits.length > 0) {
    requestAnimationFrame(() => jumpToActiveSearchHit(true));
  }
  updateTopbarSearchUi();
}

function runTopbarSearch(autoJump = true) {
  const qLower = foldKanjiForSearch(searchState.query).toLowerCase();
  if (!qLower) {
    clearTopbarSearch();
    return;
  }

  refreshSearchInCurrentDoc(autoJump);

  if (searchState.scope === "library") {
    searchState.libHitCounts.clear();
    for (const doc of (state.corpus || [])) {
      const cnt = countDocSearchHits(doc, qLower);
      if (cnt > 0) {
        searchState.libHitCounts.set(doc.id, cnt);
        if (doc.folder) {
          const parts = doc.folder.split("/");
          for (let i = 1; i <= parts.length; i++) {
            collapsedLibraryFolders.delete(parts.slice(0, i).join("/"));
          }
        }
      }
    }
    renderSidebar();
    updateTopbarSearchUi();

    if (searchState.docHits.length === 0 && searchState.libHitCounts.size > 0) {
      const sb = document.getElementById("sidebar");
      if (sb && sb.classList.contains("collapsed")) {
        toggleSidebar();
      }
      requestAnimationFrame(() => {
        const firstHitEl = document.querySelector("#corpusList .corpus-item.lib-search-hit");
        if (firstHitEl) firstHitEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  } else if (searchState.libHitCounts.size > 0) {
    searchState.libHitCounts.clear();
    renderSidebar();
  }
}

function renderKakikudashiParagraphInteractive(doc, para, fnMap, hlFnMap) {
  const kk = para.kakikudashiText || "";
  if (!kk.trim()) return "";

  const { units, metaArr } = getParaUnitsAndMeta(para);
  const bounds = new Set([0, kk.length]);
  units.forEach((_, idx) => {
    const m = metaArr[idx];
    (m && m.kkRanges || []).forEach(r => {
      if (r.start !== null && r.end !== null) {
        bounds.add(Math.max(0, Math.min(kk.length, r.start)));
        bounds.add(Math.max(0, Math.min(kk.length, r.end)));
      }
    });
  });

  const sorted = Array.from(bounds).sort((a, b) => a - b);
  let html = "";
  let lastMappedIdx = -1;
  let unmappedSentCounter = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b <= a) continue;
    const slice = kk.slice(a, b);
    const owners = [];
    units.forEach((_, idx) => {
      const m = metaArr[idx];
      if ((m && m.kkRanges || []).some(r => r.start <= a && r.end >= b)) owners.push(idx);
    });
    if (owners.length > 0) lastMappedIdx = owners[owners.length - 1];
    const isUnmapped = owners.length === 0;

    if (isUnmapped && slice.trim()) {
      const subUnits = splitByMaru(slice);
      if (subUnits.length > 0) {
        subUnits.forEach((su, suIdx) => {
          const absStart = a + su.start;
          const absEnd = a + su.end;
          const targetIdx = units.length > 0
            ? Math.min(units.length - 1, Math.max(0, lastMappedIdx + 1 + unmappedSentCounter))
            : 0;
          unmappedSentCounter++;
          html += `<span class="doc-sent kk-unassigned" data-para="${para.id}" data-owners="" data-raw-start="${absStart}" data-raw-end="${absEnd}" onclick="onKakikudashiSpanClick(event, '${para.id}', ${targetIdx}, true)">${renderJapaneseRichWithHighlights(su.text, `kkmain_${para.id}_${i}_${suIdx}`, para.id, "kakikudashi", absStart, para.highlights, hlFnMap)}</span>`;
        });
        continue;
      }
    }

    const targetIdx = !isUnmapped
      ? owners[0]
      : Math.min(Math.max(0, units.length - 1), lastMappedIdx + 1);
    const isActive = activeSelection && activeSelection.paraId === para.id && owners.includes(activeSelection.idx);
    const unassignedCls = isUnmapped && slice.trim() ? "kk-unassigned" : "";

    const ownerSnips = owners.map(x => getSentenceSnippet(units[x] && units[x].text, 10)).filter(Boolean).join(" / ");

    const endFns = owners.filter(idx => {
      const rs = metaArr[idx].kkRanges || [];
      return rs.length > 0 && rs[rs.length - 1].end === b;
    }).flatMap(idx => (fnMap && fnMap[`${para.id}:${idx}`]) || [])
      .map(fn => `<span class="fn-badge" onclick="focusFootnote(event, ${fn.num})">${fn.num}</span>`)
      .join("");

    html += `<span class="doc-sent ${isActive ? 'active-sent' : ''} ${unassignedCls}" data-para="${para.id}" data-owners="${owners.join(',')}" data-raw-start="${a}" data-raw-end="${b}" onclick="onKakikudashiSpanClick(event, '${para.id}', ${targetIdx}, ${isUnmapped ? 'true' : 'false'})">${renderJapaneseRichWithHighlights(slice, `kkmain_${para.id}_${i}`, para.id, "kakikudashi", a, para.highlights, hlFnMap)}${endFns}</span>`;
  }
  return html;
}

function renderEnglishParagraphInteractive(doc, para, fnMap, hlFnMap) {
  const en = para.englishText || "";
  if (!en.trim()) return "";

  const { units, metaArr } = getParaUnitsAndMeta(para);
  const bounds = new Set([0, en.length]);
  units.forEach((_, idx) => {
    const m = metaArr[idx];
    (m && m.enRanges || []).forEach(r => {
      if (r.start !== null && r.end !== null) {
        bounds.add(Math.max(0, Math.min(en.length, r.start)));
        bounds.add(Math.max(0, Math.min(en.length, r.end)));
      }
    });
  });

  const sorted = Array.from(bounds).sort((a, b) => a - b);
  let html = "";
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b <= a) continue;
    const slice = en.slice(a, b);
    const owners = [];
    units.forEach((_, idx) => {
      const m = metaArr[idx];
      if ((m && m.enRanges || []).some(r => r.start <= a && r.end >= b)) owners.push(idx);
    });
    const targetIdx = owners.length > 0 ? owners[0] : 0;
    const isActive = activeSelection && activeSelection.paraId === para.id && owners.includes(activeSelection.idx);
    const unassignedCls = owners.length === 0 && slice.trim() ? "en-unassigned" : "";
    const ownerSnips = owners.map(x => getSentenceSnippet(units[x] && units[x].text, 10)).filter(Boolean).join(" / ");
    const endFns = owners.filter(idx => {
      const rs = metaArr[idx].enRanges || [];
      return rs.length > 0 && rs[rs.length - 1].end === b;
    }).flatMap(idx => (fnMap && fnMap[`${para.id}:${idx}`]) || [])
      .map(fn => `<span class="fn-badge" onclick="focusFootnote(event, ${fn.num})">${fn.num}</span>`)
      .join("");

    html += `<span class="doc-sent ${isActive ? 'active-sent' : ''} ${unassignedCls}" data-para="${para.id}" data-owners="${owners.join(',')}" data-raw-start="${a}" data-raw-end="${b}" onclick="onPrimarySentClick(event, '${para.id}', ${targetIdx})">${renderEnglishSliceWithHighlights(slice, a, para.id, para.highlights, hlFnMap)}${endFns}</span>`;
  }
  return html;
}

function flushAnyPendingDankuEdits() {
  document.querySelectorAll("textarea[data-dirty-danku='1']").forEach(ta => {
    const paraId = ta.getAttribute("data-para-id");
    const sIdx = Number(ta.getAttribute("data-start-idx"));
    const doc = getActiveDoc();
    const para = doc && doc.paragraphs.find(p => p.id === paraId);
    if (para) {
      ta.dataset.dirtyDanku = "0";
      commitPrimarySliceReplacement(para, sIdx, ta.value, false);
    }
  });
}

function syncActiveSentenceHighlightInPlace() {
  const host = document.getElementById("primaryCanvasHost");
  if (!host) return;
  const selPara = activeSelection ? activeSelection.paraId : null;
  const selIdxStr = activeSelection ? String(activeSelection.idx) : null;
  host.querySelectorAll(".doc-sent").forEach(el => {
    let isActive = false;
    if (selPara && el.dataset.para === selPara) {
      if (el.dataset.idx !== undefined) {
        isActive = el.dataset.idx === selIdxStr;
      } else if (el.dataset.owners) {
        isActive = el.dataset.owners.split(",").includes(selIdxStr);
      }
    }
    el.classList.toggle("active-sent", isActive);
  });
  if (!isActivelyTypingInNotesRail()) renderNotesRail();
  applyFocusedNoteHighlights(false);
}

function getTategakiActiveSentEl(paraId, idx) {
  const paper = document.getElementById("tategakiPaper");
  if (!paper) return null;
  if (paraId !== undefined && idx !== undefined) {
    const direct = paper.querySelector(`.doc-sent[data-para="${paraId}"][data-idx="${idx}"]`);
    if (direct) return direct;
    const idxStr = String(idx);
    const candidates = paper.querySelectorAll(`.doc-sent[data-para="${paraId}"][data-owners]`);
    for (const el of candidates) {
      if (el.dataset.owners.split(",").includes(idxStr)) return el;
    }
  }
  return paper.querySelector(".doc-sent.active-sent");
}

function captureTategakiVisualX(el) {
  const paper = document.getElementById("tategakiPaper");
  if (!paper || !el || !paper.contains(el)) return null;
  const pr = paper.getBoundingClientRect();
  const tr = el.getBoundingClientRect();
  return (tr.left + tr.width / 2) - pr.left;
}

function anchorElementInTategakiView(targetEl, prevRelX, smooth = false) {
  if (!targetEl) return;
  const align = (useSmooth) => {
    const paper = document.getElementById("tategakiPaper");
    if (!paper || !paper.isConnected || !targetEl.isConnected || !paper.contains(targetEl)) return;
    const pr = paper.getBoundingClientRect();
    const tr = targetEl.getBoundingClientRect();
    if (jpWritingDirection === "horizontal") {
      if (pr.height <= 0) return;
      const deltaY = ((tr.top + tr.height / 2) - pr.top) - (pr.height / 2);
      if (Math.abs(deltaY) > 2) {
        const maxTop = Math.max(0, paper.scrollHeight - paper.clientHeight);
        const nextTop = Math.max(0, Math.min(maxTop, paper.scrollTop + deltaY));
        if (useSmooth) paper.scrollTo({ top: nextTop, behavior: "smooth" });
        else paper.scrollTop = nextTop;
      }
      return;
    }
    if (pr.width <= 0) return;
    const currentRelX = (tr.left + tr.width / 2) - pr.left;
    const margin = Math.min(72, pr.width * 0.2);
    const desiredRelX = (typeof prevRelX === "number" && Number.isFinite(prevRelX))
      ? Math.max(margin, Math.min(pr.width - margin, prevRelX))
      : pr.width / 2;
    const delta = currentRelX - desiredRelX;
    if (Math.abs(delta) > 2) {
      const maxS = Math.max(0, paper.scrollWidth - paper.clientWidth);
      const nextLeft = Math.max(0, Math.min(maxS, paper.scrollLeft + delta));
      if (useSmooth) {
        paper.scrollTo({ left: nextLeft, behavior: "smooth" });
      } else {
        paper.scrollLeft = nextLeft;
      }
    }
    updateTategakiScrollCues();
  };
  if (smooth) {
    requestAnimationFrame(() => align(true));
  } else {
    // Align across two frames so WebKit vertical-rl column reflow after dock open/close has settled.
    requestAnimationFrame(() => {
      align(false);
      requestAnimationFrame(() => align(false));
    });
  }
}

function centerActiveNoteInRail() {
  const body = document.getElementById("notesRailBody");
  if (!body) return;
  const activeCards = body.querySelectorAll(".fn-card.active-fn");
  if (!activeCards.length) return;
  const first = activeCards[0];
  const last = activeCards[activeCards.length - 1];
  const br = body.getBoundingClientRect();
  if (br.height <= 0) return;
  const fr = first.getBoundingClientRect();
  const lr = last.getBoundingClientRect();
  const groupHeight = lr.bottom - fr.top;
  const targetCenterY = (groupHeight <= br.height * 0.85)
    ? (fr.top + lr.bottom) / 2
    : (fr.top + fr.height / 2);
  const deltaY = targetCenterY - (br.top + br.height / 2);
  const maxScrollTop = Math.max(0, body.scrollHeight - body.clientHeight);
  const targetTop = Math.max(0, Math.min(maxScrollTop, body.scrollTop + deltaY));
  body.scrollTo({ top: targetTop, behavior: "smooth" });
}

function deselectAllCanvasSelections() {
  const hadSentence = Boolean(activeSelection);
  hideHlToolbar();
  closePopover();
  if (focusedNoteTarget) {
    focusedNoteTarget = null;
    clearLinkedNoteHighlights();
  }
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) sel.removeAllRanges();
  if (hadSentence) {
    closeCompanionWindow();
  }
}

function onPrimarySentClick(ev, paraId, idx) {
  if (ev && ev.target && (ev.target.closest("[data-pop]") || ev.target.closest("[data-hl-id]"))) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
  if (activeSelection && activeSelection.paraId === paraId && activeSelection.idx === idx) {
    deselectAllCanvasSelections();
    return;
  }
  hideHlToolbar();
  closePopover();
  flushAnyPendingDankuEdits();

  const cw = document.getElementById("companionWindow");
  const wasOpen = Boolean(cw && cw.classList.contains("open"));
  const clickedEl = (ev && ev.target && ev.target.closest && ev.target.closest("#tategakiPaper .doc-sent"))
    || getTategakiActiveSentEl(paraId, idx);

  activeSelection = { paraId, idx };
  pendingKkSelectionRange = null;
  pendingEnSelectionRange = null;

  syncActiveSentenceHighlightInPlace();
  if (cw) cw.classList.add("open");
  renderCompanionWindow();
  if (typeof onParagraphActivatedSyncSource === "function") {
    onParagraphActivatedSyncSource(paraId);
  }

  // Center both the clicked sentence in the text window and its highlighted note(s) in the notes panel.
  if (clickedEl) {
    anchorElementInTategakiView(clickedEl, null, wasOpen);
  }
  requestAnimationFrame(() => centerActiveNoteInRail());
}

function onKakikudashiSpanClick(ev, paraId, idx, isUnmapped) {
  if (ev && ev.target && (ev.target.closest("[data-pop]") || ev.target.closest("[data-hl-id]"))) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
  if (activeSelection && activeSelection.paraId === paraId && activeSelection.idx === idx) {
    deselectAllCanvasSelections();
    return;
  }
  if (isUnmapped) showKkSpanMapper = true;
  onPrimarySentClick(ev, paraId, idx);
}

function closeCompanionWindow() {
  flushAnyPendingDankuEdits();
  const cw = document.getElementById("companionWindow");
  const wasOpen = Boolean(cw && cw.classList.contains("open"));
  const prevActiveEl = activeSelection
    ? getTategakiActiveSentEl(activeSelection.paraId, activeSelection.idx)
    : null;
  const prevRelX = captureTategakiVisualX(prevActiveEl);

  activeSelection = null;
  pendingKkSelectionRange = null;
  pendingEnSelectionRange = null;
  if (cw) cw.classList.remove("open");
  syncActiveSentenceHighlightInPlace();

  if (wasOpen && prevActiveEl) {
    anchorElementInTategakiView(prevActiveEl, prevRelX);
  }
}

document.addEventListener("click", (e) => {
  const target = e.target;
  if (!target || !target.closest) return;
  if (!target.closest("#primaryCanvasHost") && !target.closest(".primary-stage")) return;
  if (target.closest(".doc-sent, mark[data-hl-id], .fn-badge, .comment-badge, [data-pop], button, a, input, textarea, select, #paratextBanner, #companionWindow, #notesRail, #popover, #hlToolbar, #dictQuickPopover, #dictPanelModal")) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
  deselectAllCanvasSelections();
});

function setWindowMode(mode, skipSave) {
  const prevActiveEl = activeSelection
    ? getTategakiActiveSentEl(activeSelection.paraId, activeSelection.idx)
    : null;
  const prevRelX = captureTategakiVisualX(prevActiveEl);

  windowMode = mode;
  const win = document.getElementById("companionWindow");
  const stageBody = document.getElementById("stageBody");
  win.classList.remove("mode-float", "mode-bottom", "mode-left");
  win.classList.add("mode-" + mode);
  if (mode !== "float") {
    win.style.top = ""; win.style.left = ""; win.style.right = ""; win.style.bottom = ""; win.style.margin = ""; win.style.width = ""; win.style.height = "";
  }
  stageBody.classList.toggle("dock-left", mode === "left");
  ["float", "bottom", "left"].forEach(m => {
    const el = document.getElementById("winMode_" + m);
    if (el) el.classList.toggle("active", m === mode);
  });
  if (!skipSave) saveUiPreferences();
  if (prevActiveEl && win.classList.contains("open")) {
    anchorElementInTategakiView(prevActiveEl, prevRelX);
  }
}

function renderCompanionWindow() {
  if (!activeSelection) return;
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === activeSelection.paraId);
  if (!para) return;
  syncLayerSnapshots(para, "kakikudashi");
  syncLayerSnapshots(para, "english");

  const { units, metaArr } = getParaUnitsAndMeta(para);
  if (units.length === 0) return;
  if (activeSelection.idx >= units.length) activeSelection.idx = units.length - 1;

  const idx = activeSelection.idx;
  const sentMeta = metaArr[idx];

  document.getElementById("cwTitleText").textContent = doc.title.split("—")[0].trim();

  const cards = [];
  cards.push(renderPrimarySentenceCard(doc, para, units, idx));
  if (doc.hasKakikudashi) {
    cards.push(renderOptionalKakikudashiCard(doc, para, idx, sentMeta));
  }
  cards.push(renderEnglishProductCard(doc, para, idx, sentMeta));

  const srcAnchorBar = typeof buildCompanionSourceAnchorBarHtml === "function" ? buildCompanionSourceAnchorBarHtml(doc, para) : "";
  document.getElementById("cwBody").innerHTML = `${srcAnchorBar}<div class="cw-layers-grid">${cards.join("")}</div>`;

  attachSpanMapperSelectionListener("kkMapperBox", "assignKkSelBtn", "appendKkSelBtn", "kakikudashi");
  attachSpanMapperSelectionListener("enMapperBox", "assignEnSelBtn", "appendEnSelBtn", "english");
}

function renderPrimarySentenceCard(doc, para, units, idx) {
  const sentText = units[idx] ? units[idx].text : "";
  const previewId = `cw_prev_prim_${para.id}`;
  const taId = `cw_ta_prim_${para.id}`;
  const applyBtnId = `cw_danku_btn_${para.id}`;

  let editorHtml = "";
  if (isScribe) {
    editorHtml = `
      <div class="layer-editor-wrap">
        <div class="markup-toolbar">
          <span class="markup-group">
            <button type="button" class="markup-btn" onclick="wrapPrimaryMarkup('${taId}', '${para.id}', ${idx}, 'ruby')">+振仮名</button>
            <button type="button" class="markup-btn" onclick="wrapPrimaryMarkup('${taId}', '${para.id}', ${idx}, 'kun')">+訓読</button>
            <button type="button" class="markup-btn" onclick="wrapPrimaryMarkup('${taId}', '${para.id}', ${idx}, 'var')">+校異</button>
            <button type="button" class="markup-btn" onclick="wrapPrimaryMarkup('${taId}', '${para.id}', ${idx}, 'warichu')">+割注</button>
          </span>
          <span class="markup-group">
            <button type="button" class="markup-btn danku-pending" id="${applyBtnId}" style="display:none;" onclick="applyPrimarySentenceEdit('${taId}', '${para.id}', ${idx})">⚡ Apply</button>
          </span>
        </div>
        <textarea
          id="${taId}"
          class="layer-textarea jp-input"
          data-para-id="${para.id}"
          data-start-idx="${idx}"
          data-orig-start="${units[idx] ? units[idx].start : 0}"
          data-orig-end="${units[idx] ? units[idx].end : 0}"
          data-dirty-danku="0"
          oninput="onPrimarySentenceInput('${taId}', '${previewId}', '${applyBtnId}', '${para.id}', ${idx})"
          onchange="if(this.dataset.dirtyDanku==='1' && !hasUnbalancedInlineDelimiters(this.value)){applyPrimarySentenceEdit('${taId}','${para.id}',${idx});}"
          onkeydown="if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault();applyPrimarySentenceEdit('${taId}','${para.id}',${idx});}"
        >${escapeHtml(sentText)}</textarea>
      </div>
    `;
  }

  return `
    <div class="layer-card is-primary-card">
      <div class="layer-card-head">
        <span>原文</span>
      </div>
      <div class="cw-tategaki-preview" id="${previewId}">${renderJapaneseRich(sentText, `cw_prim_${para.id}_${idx}`)}</div>
      ${editorHtml}
    </div>
  `;
}

function renderOptionalKakikudashiCard(doc, para, idx, sentMeta) {
  const kkFull = para.kakikudashiText || "";
  const ranges = (sentMeta && sentMeta.kkRanges) || [];
  const assignedText = ranges.map(r => kkFull.slice(r.start, r.end)).join(" … ");
  const previewId = `cw_prev_kk_${para.id}`;
  const taId = `cw_ta_kk_${para.id}`;

  const hasUnmappedKk = ranges.length === 0 && kkFull.trim().length > 0;
  const mapperOpen = showKkSpanMapper || hasUnmappedKk || ranges.length > 1;

  let editorHtml = "";
  if (isScribe && ranges.length <= 1) {
    editorHtml = `
      <div class="layer-editor-wrap">
        <div class="markup-toolbar">
          <span class="markup-group">
            <button type="button" class="markup-btn" onclick="wrapKakikudashiMarkup('${taId}', '${previewId}', '${para.id}', ${idx}, 'ruby')">+振仮名</button>
            <button type="button" class="markup-btn" onclick="wrapKakikudashiMarkup('${taId}', '${previewId}', '${para.id}', ${idx}, 'kun')">+訓読</button>
            <button type="button" class="markup-btn" onclick="wrapKakikudashiMarkup('${taId}', '${previewId}', '${para.id}', ${idx}, 'var')">+校異</button>
            <button type="button" class="markup-btn" onclick="wrapKakikudashiMarkup('${taId}', '${previewId}', '${para.id}', ${idx}, 'warichu')">+割注</button>
          </span>
        </div>
        <textarea
          id="${taId}"
          class="layer-textarea jp-input"
          placeholder="Write 書き下し for this sentence, or highlight & map from the full paragraph below..."
          oninput="onDirectSpanInput('${para.id}', ${idx}, 'kakikudashi', this.value, '${previewId}')"
        >${escapeHtml(assignedText)}</textarea>
      </div>
    `;
  } else if (ranges.length > 1) {
    editorHtml = `<div style="font-size:11.5px;color:var(--ink-muted);">Multiple discontinuous spans linked — adjust below or edit Full Para.</div>`;
  }

  return `
    <div class="layer-card">
      <div class="layer-card-head" style="display:flex;justify-content:space-between;align-items:center;">
        <span>書き下し Kakikudashi</span>
        ${isScribe ? `<button type="button" class="btn btn-sm" id="cwAiKkBtn" onclick="aiDraftForActiveSentence('kakikudashi')" title="Generate 書き下し for this sentence with AI">✦ AI Draft</button>` : ""}
      </div>
      <div class="cw-tategaki-preview" id="${previewId}">${assignedText ? renderJapaneseRich(assignedText, `cw_kk_${para.id}_${idx}`) : `<span style="color:var(--ink-faint);font-size:13px;">（未紐付・未入力）</span>`}</div>
      ${editorHtml}
      <div>
        <span class="en-mapper-toggle" onclick="toggleKkSpanMapper()">
          ${mapperOpen ? "▾ Hide Kakikudashi paragraph mapping" : "▸ Map or adjust span in full Kakikudashi paragraph"}
        </span>
      </div>
      ${mapperOpen ? `
        <div class="en-mapper-wrap">
          <div class="en-mapper-head">
            <span>Highlight passage in full 書き下し to map here:</span>
            <span style="display:inline-flex;gap:4px;flex-wrap:wrap;">
              ${isScribe ? `
                <button type="button" class="btn btn-sm amber" id="assignKkSelBtn" onclick="assignSelectedSpan('kakikudashi', false)" disabled>🔗 Map Selection</button>
                <button type="button" class="btn btn-sm" id="appendKkSelBtn" onclick="assignSelectedSpan('kakikudashi', true)" disabled title="Append discontinuous span">+ Span</button>
                ${ranges.length > 0 ? `<button type="button" class="btn btn-sm" onclick="clearSpanAssignment('${para.id}', ${idx}, 'kakikudashi')">✕ Unlink</button>` : ""}
                <button type="button" class="btn btn-sm ${showFullKkParaEditor ? 'active' : ''}" onclick="toggleFullKkParaEditor()">✎ Full Para</button>
              ` : ""}
            </span>
          </div>
          <div class="en-mapper-box jp-mapper" id="kkMapperBox" data-total-len="${kkFull.length}">${renderParagraphSpanMapperBox(para, idx, "kakikudashi")}</div>
          ${showFullKkParaEditor && isScribe ? `
            <div>
              <div style="font-size:11px;color:var(--ink-muted);margin-bottom:3px;">Full Paragraph 書き下し Editor:</div>
              <textarea class="layer-textarea jp-input" style="min-height:85px;" oninput="onFullParaLayerInput('${para.id}', 'kakikudashi', this.value)">${escapeHtml(kkFull)}</textarea>
            </div>
          ` : ""}
        </div>
      ` : ""}
    </div>
  `;
}

function renderEnglishProductCard(doc, para, idx, sentMeta) {
  const en = para.englishText || "";
  const ranges = (sentMeta && sentMeta.enRanges) || [];
  const assignedText = ranges.map(r => en.slice(r.start, r.end)).join(" … ");

  const hasUnlinkedBulkEn = ranges.length === 0 && en.trim().length > 0;
  const mapperOpen = showEnSpanMapper || hasUnlinkedBulkEn || ranges.length > 1;

  let mainEditorHtml = "";
  if (!isScribe) {
    mainEditorHtml = assignedText
      ? `<div class="cw-en-preview">${escapeHtml(assignedText)}</div>`
      : `<div style="font-size:12.5px;color:var(--ink-faint);font-style:italic;">No English translation yet.</div>`;
  } else if (ranges.length <= 1) {
    mainEditorHtml = `
      <textarea
        class="layer-textarea en-input"
        placeholder="Write English translation for this sentence..."
        oninput="onDirectSpanInput('${para.id}', ${idx}, 'english', this.value, null)"
      >${escapeHtml(assignedText)}</textarea>
    `;
  } else {
    mainEditorHtml = `<div class="cw-en-preview" title="Multiple discontinuous spans assigned — adjust below">${escapeHtml(assignedText)}</div>`;
  }

  return `
    <div class="layer-card is-product-card">
      <div class="layer-card-head" style="display:flex;justify-content:space-between;align-items:center;">
        <span>English Translation</span>
        ${isScribe ? `<button type="button" class="btn btn-sm" id="cwAiEnBtn" onclick="aiDraftForActiveSentence('english')" title="Draft English translation for this sentence with AI">✦ AI Draft</button>` : ""}
      </div>
      ${mainEditorHtml}
      <div>
        <span class="en-mapper-toggle" onclick="toggleEnSpanMapper()">
          ${mapperOpen ? "▾ Hide paragraph span mapping" : "▸ Map or adjust span in full English paragraph"}
        </span>
      </div>
      ${mapperOpen ? `
        <div class="en-mapper-wrap">
          <div class="en-mapper-head">
            <span>Highlight words in paragraph to map here:</span>
            <span style="display:inline-flex;gap:4px;flex-wrap:wrap;">
              ${isScribe ? `
                <button type="button" class="btn btn-sm amber" id="assignEnSelBtn" onclick="assignSelectedSpan('english', false)" disabled>🔗 Map Selection</button>
                <button type="button" class="btn btn-sm" id="appendEnSelBtn" onclick="assignSelectedSpan('english', true)" disabled title="Append discontinuous clause">+ Span</button>
                ${ranges.length > 0 ? `<button type="button" class="btn btn-sm" onclick="clearSpanAssignment('${para.id}', ${idx}, 'english')">✕ Unlink</button>` : ""}
                <button type="button" class="btn btn-sm ${showFullEnParaEditor ? 'active' : ''}" onclick="toggleFullEnParaEditor()">✎ Full Para</button>
              ` : ""}
            </span>
          </div>
          <div class="en-mapper-box" id="enMapperBox" data-total-len="${en.length}">${renderParagraphSpanMapperBox(para, idx, "english")}</div>
          ${showFullEnParaEditor && isScribe ? `
            <div>
              <div style="font-size:11px;color:var(--ink-muted);margin-bottom:3px;">Full Paragraph English:</div>
              <textarea class="layer-textarea en-input" style="min-height:85px;" oninput="onFullParaLayerInput('${para.id}', 'english', this.value)">${escapeHtml(en)}</textarea>
            </div>
          ` : ""}
        </div>
      ` : ""}
    </div>
  `;
}

function toggleKkSpanMapper() {
  showKkSpanMapper = !showKkSpanMapper;
  renderCompanionWindow();
}

function toggleFullKkParaEditor() {
  showFullKkParaEditor = !showFullKkParaEditor;
  renderCompanionWindow();
}

function toggleEnSpanMapper() {
  showEnSpanMapper = !showEnSpanMapper;
  renderCompanionWindow();
}

function toggleFullEnParaEditor() {
  showFullEnParaEditor = !showFullEnParaEditor;
  renderCompanionWindow();
}

function formatSmartRubyInsertion(fullVal, selStart, rawSel) {
  const needMarker = Boolean(
    rawSel &&
    !/^[｜|]/.test(rawSel) &&
    ((selStart > 0 && /[一-龯㐀-䶿々ヶ]/.test(fullVal[selStart - 1])) ||
      /[^一-龯㐀-䶿々ヶ]/.test(rawSel))
  );
  if (needMarker) {
    return { rep: `｜${rawSel}（）`, caretOffset: rawSel.length + 2 };
  }
  return { rep: `${rawSel}（）`, caretOffset: rawSel.length + 1 };
}

function wrapKakikudashiMarkup(taId, previewId, paraId, idx, kind) {
  const ta = document.getElementById(taId);
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const rawSel = ta.value.substring(s, e);
  let rep = rawSel;
  let caretPos = null;
  if (kind === "ruby") {
    const r = formatSmartRubyInsertion(ta.value, s, rawSel);
    rep = r.rep;
    caretPos = s + r.caretOffset;
  } else {
    const sel = rawSel || "字";
    if (kind === "kun") rep = `[[${sel}|別訓]]`;
    if (kind === "var") rep = `{{${sel}|校異注}}`;
    if (kind === "warichu") rep = rawSel ? `((${rawSel}))` : `((［考］右行|左行))`;
  }
  ta.value = ta.value.substring(0, s) + rep + ta.value.substring(e);
  ta.focus();
  if (caretPos !== null) ta.setSelectionRange(caretPos, caretPos);
  onDirectSpanInput(paraId, idx, "kakikudashi", ta.value, previewId);
}

function wrapPrimaryMarkup(taId, paraId, idx, kind) {
  const ta = document.getElementById(taId);
  if (!ta) return;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const rawSel = ta.value.substring(s, e);
  let rep = rawSel;
  let caretPos = null;
  if (kind === "ruby") {
    const r = formatSmartRubyInsertion(ta.value, s, rawSel);
    rep = r.rep;
    caretPos = s + r.caretOffset;
  } else {
    const sel = rawSel || "字";
    if (kind === "kun") rep = `[[${sel}|別訓]]`;
    if (kind === "var") rep = `{{${sel}|校異注}}`;
    if (kind === "warichu") rep = rawSel ? `((${rawSel}))` : `((［考］右行|左行))`;
  }
  ta.value = ta.value.substring(0, s) + rep + ta.value.substring(e);
  ta.focus();
  if (caretPos !== null) ta.setSelectionRange(caretPos, caretPos);
  onPrimarySentenceInput(taId, `cw_prev_prim_${paraId}`, `cw_danku_btn_${paraId}`, paraId, idx);
}

function hasUnbalancedInlineDelimiters(str) {
  const s = String(str || "");
  let paren = 0, brace = 0, bracket = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i], next = s[i + 1] || "";
    if (ch === "{" && next === "{") { brace++; i++; continue; }
    if (ch === "}" && next === "}") { if (brace === 0) return true; brace--; i++; continue; }
    if (ch === "[" && next === "[") { bracket++; i++; continue; }
    if (ch === "]" && next === "]") { if (bracket === 0) return true; bracket--; i++; continue; }
    if (ch === "(" || ch === "（") { paren++; continue; }
    if (ch === ")" || ch === "）") { if (paren === 0) return true; paren--; continue; }
  }
  return paren !== 0 || brace !== 0 || bracket !== 0;
}

function onPrimarySentenceInput(taId, previewId, applyBtnId, paraId, idx) {
  const ta = document.getElementById(taId);
  if (!ta) return;
  const val = ta.value;
  const prev = document.getElementById(previewId);
  if (prev) prev.innerHTML = renderJapaneseRich(val, `cw_prim_${paraId}_${idx}`);

  const newUnits = splitByMaru(val);
  const doc = getActiveDoc();
  const para = doc.paragraphs.find(p => p.id === paraId);
  const { units: currentAllUnits } = getParaUnitsAndMeta(para);
  const origEnd = Number(ta.dataset.origEnd);
  const hasFollowing = !Number.isNaN(origEnd)
    ? origEnd < (para.primaryText || "").length
    : idx < currentAllUnits.length - 1;
  const endsWithMaru = /。[」』]*\s*$/.test(val);
  const unbalanced = hasUnbalancedInlineDelimiters(val);
  const willChangeSegmentation = unbalanced || (newUnits.length !== 1) || (hasFollowing && !endsWithMaru);

  ta.dataset.dirtyDanku = willChangeSegmentation ? "1" : "0";

  const applyBtn = document.getElementById(applyBtnId);
  if (applyBtn) {
    applyBtn.style.display = willChangeSegmentation ? "inline-block" : "none";
    if (willChangeSegmentation) {
      applyBtn.textContent = unbalanced
        ? `Unclosed ( ) / {{ }}`
        : (!endsWithMaru && hasFollowing
          ? `⚡ Apply Merge`
          : `⚡ Apply (${newUnits.length} sents)`);
    }
  }

  if (!willChangeSegmentation) {
    commitPrimarySliceReplacement(para, idx, val, false, ta);
  }
}

function applyPrimarySentenceEdit(taId, paraId, idx) {
  const ta = document.getElementById(taId);
  if (!ta) return;
  ta.dataset.dirtyDanku = "0";
  const doc = getActiveDoc();
  const para = doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  commitPrimarySliceReplacement(para, idx, ta.value, true, ta);
}

function commitPrimarySliceReplacement(para, idx, replacementText, fullReRender, taEl) {
  pushUndoSnapshot(fullReRender ? "Edit sentence punctuation" : "Edit original text", fullReRender ? null : `prim_${para.id}_${idx}`);
  const { units, metaArr } = getParaUnitsAndMeta(para);
  if (units.length === 0 && !taEl) {
    para.primaryText = replacementText;
    saveState(activeDocId);
    if (fullReRender) { renderPrimaryStage(); renderCompanionWindow(); }
    return;
  }

  const oldRaw = para.primaryText || "";
  const pinnedStart = taEl && taEl.dataset && taEl.dataset.origStart !== undefined ? Number(taEl.dataset.origStart) : NaN;
  const pinnedEnd = taEl && taEl.dataset && taEl.dataset.origEnd !== undefined ? Number(taEl.dataset.origEnd) : NaN;
  const charStart = !Number.isNaN(pinnedStart) ? pinnedStart : (units[idx] ? units[idx].start : 0);
  const charEnd = !Number.isNaN(pinnedEnd) ? pinnedEnd : (units[idx] ? units[idx].end : oldRaw.length);
  const nextRaw = oldRaw.slice(0, charStart) + replacementText + oldRaw.slice(charEnd);
  if (taEl && taEl.dataset && !fullReRender) {
    taEl.dataset.origStart = String(charStart);
    taEl.dataset.origEnd = String(charStart + replacementText.length);
  }

  const oldCount = units.length;
  const newUnits = splitByMaru(nextRaw);
  const delta = newUnits.length - oldCount;

  para.primaryText = nextRaw;

  if (delta > 0) {
    const baseMeta = metaArr[idx] || { kkRanges: [], enRanges: [], notes: [] };
    const extras = [];
    for (let k = 0; k < delta; k++) {
      extras.push({
        kkRanges: JSON.parse(JSON.stringify(baseMeta.kkRanges || [])),
        enRanges: JSON.parse(JSON.stringify(baseMeta.enRanges || [])),
        notes: []
      });
    }
    metaArr.splice(idx + 1, 0, ...extras);
  } else if (delta < 0) {
    const removeCount = Math.abs(delta);
    const mergedSlots = metaArr.slice(idx, idx + removeCount + 1);
    const combinedKkRanges = [];
    const combinedEnRanges = [];
    const combinedNotes = [];
    mergedSlots.forEach(s => {
      (s.kkRanges || []).forEach(r => combinedKkRanges.push(r));
      (s.enRanges || []).forEach(r => combinedEnRanges.push(r));
      (s.notes || []).forEach(n => combinedNotes.push(n));
    });
    metaArr.splice(idx, removeCount + 1, {
      kkRanges: mergeRanges(para.kakikudashiText || "", combinedKkRanges),
      enRanges: mergeRanges(para.englishText || "", combinedEnRanges),
      notes: combinedNotes
    });
  }

  saveState(activeDocId);

  if (fullReRender) {
    if (activeSelection && activeSelection.paraId === para.id) {
      activeSelection.idx = Math.min(Math.max(0, newUnits.length - 1), idx);
    }
    renderPrimaryStage();
    renderCompanionWindow();
  } else if (stageView === "primary") {
    const bgSpan = document.querySelector(`.doc-sent[data-para="${para.id}"][data-idx="${idx}"]`);
    if (bgSpan && newUnits[idx]) {
      const doc = getActiveDoc();
      const { sentMap: fnMap, hlMap: hlFnMap } = buildFootnoteLookupMaps(doc);
      const fnBadges = (fnMap[`${para.id}:${idx}`] || [])
        .map(fn => `<span class="fn-badge" onclick="focusFootnote(event, ${fn.num})" title="Jump to Editorial Note ${fn.num}">${fn.num}</span>`)
        .join("");
      bgSpan.innerHTML = `${renderJapaneseRichWithHighlights(newUnits[idx].text, `main_${para.id}_${idx}`, para.id, "primary", newUnits[idx].start, para.highlights, hlFnMap)}${fnBadges}`;
    }
  }
}

function onDirectSpanInput(paraId, idx, layerKind, newVal, previewId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  pushUndoSnapshot(layerKind === "kakikudashi" ? "Edit 書き下し" : "Edit English", `span_${paraId}_${idx}_${layerKind}`);
  const { metaArr } = getParaUnitsAndMeta(para);
  const m = metaArr[idx];
  if (!m) return;

  const { textField, rangesField, sep } = getLayerConfig(layerKind);
  para[textField] = para[textField] || "";
  const ranges = m[rangesField] || [];

  if (ranges.length === 1) {
    const r = ranges[0];
    const oldStart = r.start;
    const oldEnd = r.end;

    if (newVal === "") {
      const sharedElsewhere = metaArr.some((other, oi) =>
        oi !== idx && (other[rangesField] || []).some(sp => sp.start === oldStart && sp.end === oldEnd)
      );
      if (sharedElsewhere) {
        m[rangesField] = [];
      } else {
        let rmStart = oldStart;
        let rmEnd = oldEnd;
        if (sep === " ") {
          if (rmStart > 0 && para[textField][rmStart - 1] === " " && (rmEnd === para[textField].length || para[textField][rmEnd] === " ")) {
            rmStart -= 1;
          } else if (rmStart === 0 && rmEnd < para[textField].length && para[textField][rmEnd] === " ") {
            rmEnd += 1;
          }
        }
        const removedLen = rmEnd - rmStart;
        para[textField] = para[textField].slice(0, rmStart) + para[textField].slice(rmEnd);
        m[rangesField] = [];
        metaArr.forEach((item, oi) => {
          if (oi === idx) return;
          (item[rangesField] || []).forEach(sp => {
            if (sp.start >= rmEnd) {
              sp.start -= removedLen;
              sp.end -= removedLen;
              sp.snapshot = para[textField].slice(sp.start, sp.end);
            }
          });
        });
      }
    } else {
      const delta = newVal.length - (oldEnd - oldStart);
      para[textField] = para[textField].slice(0, oldStart) + newVal + para[textField].slice(oldEnd);
      metaArr.forEach(item => {
        (item[rangesField] || []).forEach(span => {
          if (span === r || (span.start === oldStart && span.end === oldEnd)) {
            span.end = oldStart + newVal.length;
            span.snapshot = newVal;
          } else if (span.start >= oldEnd) {
            span.start += delta;
            span.end += delta;
            span.snapshot = para[textField].slice(span.start, span.end);
          }
        });
      });
    }
  } else if (ranges.length === 0 && newVal.length > 0) {
    let insertPos = para[textField].length;
    let foundPrev = false;
    for (let p = idx - 1; p >= 0; p--) {
      const prs = (metaArr[p] && metaArr[p][rangesField]) || [];
      if (prs.length > 0) {
        insertPos = prs[prs.length - 1].end;
        foundPrev = true;
        break;
      }
    }
    if (!foundPrev) {
      for (let f = idx + 1; f < metaArr.length; f++) {
        const frs = (metaArr[f] && metaArr[f][rangesField]) || [];
        if (frs.length > 0) {
          insertPos = frs[0].start;
          break;
        }
      }
    }

    const needLead = sep === " " && insertPos > 0 && !/\s/.test(para[textField][insertPos - 1]);
    const needTrail = sep === " " && insertPos < para[textField].length && !/\s/.test(para[textField][insertPos]);
    const prefix = needLead ? " " : "";
    const suffix = needTrail ? " " : "";
    const inserted = prefix + newVal + suffix;

    para[textField] = para[textField].slice(0, insertPos) + inserted + para[textField].slice(insertPos);
    metaArr.forEach((item, oi) => {
      if (oi === idx) return;
      (item[rangesField] || []).forEach(sp => {
        if (sp.start >= insertPos) {
          sp.start += inserted.length;
          sp.end += inserted.length;
          sp.snapshot = para[textField].slice(sp.start, sp.end);
        }
      });
    });

    const spanStart = insertPos + prefix.length;
    m[rangesField] = [{
      start: spanStart,
      end: spanStart + newVal.length,
      snapshot: newVal
    }];
  }

  saveState(activeDocId);

  if (previewId) {
    const prev = document.getElementById(previewId);
    if (prev) {
      prev.innerHTML = newVal
        ? renderJapaneseRich(newVal, `cw_kk_${para.id}_${idx}`)
        : `<span style="color:var(--ink-faint);font-size:13px;">（未紐付・未入力）</span>`;
    }
  }

  const mapperId = layerKind === "kakikudashi" ? "kkMapperBox" : "enMapperBox";
  const mapperBox = document.getElementById(mapperId);
  if (mapperBox) {
    mapperBox.dataset.totalLen = para[textField].length;
    mapperBox.innerHTML = renderParagraphSpanMapperBox(para, idx, layerKind);
  }

  if (layerKind === "kakikudashi" && stageView === "kakikudashi") {
    renderPrimaryStage();
  } else if (layerKind === "english") {
    const prodParaEl = document.getElementById(`en_prod_para_${para.id}`);
    if (prodParaEl) {
      const { sentMap, hlMap } = buildFootnoteLookupMaps(doc);
      prodParaEl.innerHTML = renderEnglishParagraphInteractive(doc, para, sentMap, hlMap);
    }
  }
}

function renderParagraphSpanMapperBox(para, activeIdx, layerKind) {
  const { textField, rangesField } = getLayerConfig(layerKind);
  const full = para[textField] || "";
  if (!full) {
    const label = layerKind === "kakikudashi" ? "書き下し" : "English";
    return `<span style="color:var(--ink-faint);font-style:italic;">Paragraph has no ${label} text yet — type above or click "✎ Full Para" to paste a full paragraph.</span>`;
  }

  const { units, metaArr } = getParaUnitsAndMeta(para);
  const bounds = new Set([0, full.length]);
  units.forEach((_, i) => {
    const m = metaArr[i];
    (m && m[rangesField] || []).forEach(r => {
      bounds.add(Math.max(0, Math.min(full.length, r.start)));
      bounds.add(Math.max(0, Math.min(full.length, r.end)));
    });
  });

  const sorted = Array.from(bounds).sort((a, b) => a - b);
  let html = "";
  for (let k = 0; k < sorted.length - 1; k++) {
    const a = sorted[k], b = sorted[k + 1];
    if (b <= a) continue;
    const owners = [];
    units.forEach((_, i) => {
      const rs = (metaArr[i] && metaArr[i][rangesField]) || [];
      if (rs.some(r => r.start <= a && r.end >= b)) owners.push(i);
    });
    const isActive = owners.includes(activeIdx);
    const cls = isActive ? "en-seg-active" : (owners.length ? "en-seg-other" : "");
    const ownerSnips = owners.map(i => getSentenceSnippet(units[i] && units[i].text, 10)).filter(Boolean).join(" / ");
    const titleAttr = ownerSnips ? `title="${escapeHtml('Mapped to: ' + ownerSnips)}"` : "";
    html += `<span class="${cls}" data-char-start="${a}" data-char-end="${b}" ${titleAttr}>${escapeHtml(full.slice(a, b))}</span>`;
  }
  return html;
}

function resolveMapperCharOffset(box, node, offset) {
  if (!node) return 0;
  if (node.nodeType === Node.TEXT_NODE) {
    const sp = node.parentElement && node.parentElement.closest("[data-char-start]");
    return sp ? Number(sp.dataset.charStart) + offset : 0;
  }
  const kids = Array.from(node.childNodes);
  if (offset < kids.length) {
    const child = kids[offset];
    const sp = child.nodeType === 1
      ? (child.matches("[data-char-start]") ? child : child.querySelector("[data-char-start]"))
      : (child.parentElement && child.parentElement.closest("[data-char-start]"));
    if (sp) return Number(sp.dataset.charStart);
  }
  return Number(box.dataset.totalLen || 0);
}

function attachSpanMapperSelectionListener(boxId, assignBtnId, appendBtnId, layerKind) {
  const box = document.getElementById(boxId);
  if (!box) return;
  const checkSel = () => {
    const sel = window.getSelection();
    const assignBtn = document.getElementById(assignBtnId);
    const appendBtn = document.getElementById(appendBtnId);
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return;

    let s = resolveMapperCharOffset(box, range.startContainer, range.startOffset);
    let e = resolveMapperCharOffset(box, range.endContainer, range.endOffset);
    if (s > e) { const t = s; s = e; e = t; }
    if (e > s) {
      if (layerKind === "kakikudashi") pendingKkSelectionRange = { start: s, end: e };
      else pendingEnSelectionRange = { start: s, end: e };
      if (assignBtn) assignBtn.disabled = false;
      if (appendBtn) appendBtn.disabled = false;
    }
  };
  box.addEventListener("mouseup", checkSel);
  box.addEventListener("keyup", checkSel);
}

function assignSelectedSpan(layerKind, appendMode) {
  const pending = layerKind === "kakikudashi" ? pendingKkSelectionRange : pendingEnSelectionRange;
  if (!isScribe || !activeSelection || !pending) return;
  const doc = getActiveDoc();
  const para = doc.paragraphs.find(p => p.id === activeSelection.paraId);
  if (!para) return;
  pushUndoSnapshot(layerKind === "kakikudashi" ? "Map 書き下し span" : "Map English span");

  const { idx } = activeSelection;
  const { metaArr } = getParaUnitsAndMeta(para);
  const m = metaArr[idx];
  const { textField, rangesField } = getLayerConfig(layerKind);
  const full = para[textField] || "";

  const newSpan = {
    start: pending.start,
    end: pending.end,
    snapshot: full.slice(pending.start, pending.end)
  };

  m[rangesField] = appendMode
    ? mergeRanges(full, [...(m[rangesField] || []), newSpan])
    : [newSpan];

  if (layerKind === "kakikudashi") pendingKkSelectionRange = null;
  else pendingEnSelectionRange = null;
  window.getSelection().removeAllRanges();
  saveState(activeDocId);
  if ((layerKind === "kakikudashi" && stageView === "kakikudashi") || (layerKind === "english" && showEnglishProductPane)) {
    renderPrimaryStage();
  }
  renderCompanionWindow();
}

function clearSpanAssignment(paraId, idx, layerKind) {
  const doc = getActiveDoc();
  const para = doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  pushUndoSnapshot(layerKind === "kakikudashi" ? "Unlink 書き下し span" : "Unlink English span");
  const { metaArr } = getParaUnitsAndMeta(para);
  const { rangesField } = getLayerConfig(layerKind);
  if (metaArr[idx]) metaArr[idx][rangesField] = [];
  saveState(activeDocId);
  if ((layerKind === "kakikudashi" && stageView === "kakikudashi") || (layerKind === "english" && showEnglishProductPane)) {
    renderPrimaryStage();
  }
  renderCompanionWindow();
}

function onFullParaLayerInput(paraId, layerKind, val) {
  const doc = getActiveDoc();
  const para = doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  pushUndoSnapshot(layerKind === "kakikudashi" ? "Edit full 書き下し paragraph" : "Edit full English paragraph", `full_${paraId}_${layerKind}`);
  const { textField } = getLayerConfig(layerKind);
  para[textField] = val;
  syncLayerSnapshots(para, layerKind);
  saveState(activeDocId);

  const mapperId = layerKind === "kakikudashi" ? "kkMapperBox" : "enMapperBox";
  const mapperBox = document.getElementById(mapperId);
  if (mapperBox && activeSelection) {
    mapperBox.dataset.totalLen = val.length;
    mapperBox.innerHTML = renderParagraphSpanMapperBox(para, activeSelection.idx, layerKind);
  }
  if (layerKind === "kakikudashi" && stageView === "kakikudashi") {
    renderPrimaryStage();
  } else if (layerKind === "english") {
    const prodParaEl = document.getElementById(`en_prod_para_${para.id}`);
    if (prodParaEl) {
      const { sentMap, hlMap } = buildFootnoteLookupMaps(doc);
      prodParaEl.innerHTML = renderEnglishParagraphInteractive(doc, para, sentMap, hlMap);
    }
  }
}

function reconcileMetaBySimilarity(oldUnits, newUnits, oldMeta) {
  const used = new Set();
  return newUnits.map((nu, ni) => {
    let matchIdx = oldUnits.findIndex((ou, oi) => !used.has(oi) && ou.text === nu.text);
    if (matchIdx < 0) {
      const probe = nu.text.slice(0, Math.min(8, nu.text.length - 1));
      if (probe.length >= 3) {
        matchIdx = oldUnits.findIndex((ou, oi) => !used.has(oi) && (ou.text.includes(probe) || nu.text.includes(ou.text.slice(0, 5))));
      }
    }
    if (matchIdx >= 0 && oldMeta[matchIdx]) {
      used.add(matchIdx);
      return JSON.parse(JSON.stringify(oldMeta[matchIdx]));
    }
    if (oldMeta[ni] && !used.has(ni)) {
      used.add(ni);
      return JSON.parse(JSON.stringify(oldMeta[ni]));
    }
    return { kkRanges: [], enRanges: [], notes: [] };
  });
}

// ============================================================================
// 8. PERSISTENT EDITORIAL NOTES & PERSONAL COMMENTS PANEL
// ============================================================================

function resolveHighlightSentenceIdx(para, hl) {
  const { units, metaArr } = getParaUnitsAndMeta(para);
  if (!units.length) return 0;
  if (hl.layer === "primary") {
    const found = units.findIndex(u => hl.start >= u.start && hl.start < u.end);
    return found >= 0 ? found : units.length - 1;
  }
  const rangesField = hl.layer === "kakikudashi" ? "kkRanges" : "enRanges";
  const found = metaArr.findIndex(m => (m[rangesField] || []).some(r => hl.start >= r.start && hl.start < r.end));
  if (found >= 0) return found;
  const fullLen = Math.max(1, (para[getLayerTextField(hl.layer)] || "").length);
  return Math.min(units.length - 1, Math.floor((hl.start / fullLen) * units.length));
}

function buildDocumentFootnotes(doc) {
  if (!doc) return [];
  const st = getPrimaryStyleInfo(doc.primaryStyle);
  const layerRank = { primary: 1, kakikudashi: 2, english: 3 };
  const layerShort = { primary: st.short, kakikudashi: "書き下し", english: "EN" };
  const list = [];
  let num = 1;

  (doc.paragraphs || []).forEach(p => {
    syncHighlightSnapshots(p);
    const { units, metaArr } = getParaUnitsAndMeta(p);
    const entries = [];

    const maxCount = Math.max(units.length, metaArr.length);
    for (let si = 0; si < maxCount; si++) {
      const notes = (metaArr[si] && metaArr[si].notes) || [];
      const snippet = getSentenceSnippet(units[si] && units[si].text, 8);
      notes.forEach((n, ni) => {
        entries.push({
          kind: "sentence",
          paraId: p.id,
          paraLabel: p.label,
          sentIdx: si,
          order: 0,
          offset: ni,
          snippet,
          layerLabel: "",
          noteIdx: ni,
          note: n
        });
      });
    }

    (p.highlights || []).forEach(h => {
      if (!h.note) return;
      const si = resolveHighlightSentenceIdx(p, h);
      const rawSnap = (p[getLayerTextField(h.layer)] || "").slice(h.start, h.end) || h.snapshot || "";
      const snippet = h.layer === "english"
        ? (rawSnap.length > 22 ? rawSnap.slice(0, 22).trim() + "…" : rawSnap)
        : getSentenceSnippet(rawSnap, 10);
      entries.push({
        kind: "highlight",
        paraId: p.id,
        paraLabel: p.label,
        sentIdx: si,
        order: layerRank[h.layer] || 1,
        offset: h.start || 0,
        layer: h.layer,
        layerLabel: layerShort[h.layer] || "",
        color: h.color || "amber",
        hlId: h.id,
        highlight: h,
        snippet,
        note: h.note
      });
    });

    entries.sort((a, b) => (a.sentIdx - b.sentIdx) || (a.order - b.order) || (a.offset - b.offset));
    entries.forEach(e => list.push({ num: num++, ...e }));
  });
  return list;
}

function buildFootnoteLookupMaps(doc) {
  const sentMap = {};
  const hlMap = {};
  buildDocumentFootnotes(doc).forEach(fn => {
    if (fn.kind === "highlight") {
      hlMap[fn.hlId] = fn.num;
    } else {
      const key = `${fn.paraId}:${fn.sentIdx}`;
      if (!sentMap[key]) sentMap[key] = [];
      sentMap[key].push(fn);
    }
  });
  return { sentMap, hlMap };
}

let notesRailTab = "notes";

function setNotesRailTab(tab) {
  notesRailTab = (tab === "comments") ? "comments" : "notes";
  renderNotesRail();
}

function buildDocumentComments(doc) {
  if (!doc) return [];
  const layerRank = { primary: 1, kakikudashi: 2, english: 3 };
  const list = [];
  (doc.paragraphs || []).forEach(p => {
    syncHighlightSnapshots(p);
    const entries = [];
    (p.highlights || []).forEach(h => {
      if (!h.comment) return;
      const si = resolveHighlightSentenceIdx(p, h);
      const rawSnap = (p[getLayerTextField(h.layer)] || "").slice(h.start, h.end) || h.snapshot || "";
      const snippet = h.layer === "english"
        ? (rawSnap.length > 26 ? rawSnap.slice(0, 26).trim() + "…" : rawSnap)
        : getSentenceSnippet(rawSnap, 12);
      entries.push({
        paraId: p.id,
        sentIdx: si,
        order: layerRank[h.layer] || 1,
        offset: h.start || 0,
        layer: h.layer,
        color: h.color || "comment",
        hlId: h.id,
        snippet,
        comment: h.comment
      });
    });
    entries.sort((a, b) => (a.sentIdx - b.sentIdx) || (a.order - b.order) || (a.offset - b.offset));
    entries.forEach(e => list.push(e));
  });
  return list;
}

function toggleNotesRail() {
  const rail = document.getElementById("notesRail");
  const btn = document.getElementById("notesRailToggleBtn");
  if (!rail) return;
  const collapsed = rail.classList.toggle("collapsed");
  if (btn) btn.classList.toggle("active", !collapsed);
  syncNotesResizerVisibility();
  saveUiPreferences();
}

function renderCardTimestampRow(itemObj, timeId) {
  const rawAuthor = (itemObj && itemObj.author || "").trim();
  if (!rawAuthor || rawAuthor === "Member") return "";
  return `
    <div style="font-size:11px;color:var(--ink-muted);display:flex;align-items:center;gap:6px;">
      <span><strong>${escapeHtml(rawAuthor)}</strong></span>
    </div>
  `;
}

function renderNotesRail() {
  const body = document.getElementById("notesRailBody");
  const countEl = document.getElementById("notesRailCount");
  const cmCountEl = document.getElementById("commentsRailCount");
  const subEl = document.getElementById("notesRailSub");
  const tabNotes = document.getElementById("railTabNotes");
  const tabComments = document.getElementById("railTabComments");
  if (!body) return;
  const doc = getActiveDoc();
  if (!doc) return;
  const footnotes = buildDocumentFootnotes(doc);
  const comments = buildDocumentComments(doc);
  if (countEl) countEl.textContent = String(footnotes.length);
  if (cmCountEl) cmCountEl.textContent = String(comments.length);
  if (tabNotes) tabNotes.classList.toggle("active", notesRailTab === "notes");
  if (tabComments) tabComments.classList.toggle("active", notesRailTab === "comments");
  if (subEl) {
    subEl.textContent = notesRailTab === "comments"
      ? "Private study comments · excluded from exports"
      : "Exported as Word & Markdown footnotes";
  }

  if (notesRailTab === "comments") {
    if (comments.length === 0) {
      body.innerHTML = `<div style="font-size:12.5px;color:var(--ink-faint);line-height:1.6;padding:12px 6px;">No private comments on this text yet.<br><br>Drag-select any word or phrase and click <strong>Comment</strong> to leave a personal note (excluded from exports).</div>`;
      return;
    }
    body.innerHTML = comments.map(cm => {
      const c = cm.comment;
      const isActive = Boolean(activeSelection && activeSelection.paraId === cm.paraId && activeSelection.idx === cm.sentIdx);
      const cardId = `cm_card_${cm.hlId}`;
      const taId = `cm_ta_${cm.hlId}`;
      const timeId = `cm_time_${cm.hlId}`;
      const layerKey = cm.layer || "primary";
      const layerDisplay = cm.layer === "primary" ? "原文" : (cm.layer === "kakikudashi" ? "書き下し" : "English");
      const termHtml = cm.snippet ? `<span class="fn-term-chip hl-chip-${cm.color || 'comment'}">${escapeHtml(cm.snippet)}</span>` : "";
      const linkCall = `highlightLinkedTextForNote('highlight', '${cm.paraId}', ${cm.sentIdx}, '${cm.hlId}', '${cm.layer}', null, true)`;
      const jumpCall = `jumpToFootnoteHighlight('${cm.paraId}', '${cm.hlId}', '${cm.layer}')`;
      const isFocused = Boolean(focusedNoteTarget && focusedNoteTarget.hlId === cm.hlId);
      return `
        <div class="fn-card fn-layer-${layerKey} ${isActive ? 'active-fn' : ''} ${isFocused ? 'note-card-focused' : ''}" id="${cardId}" onclick="if (!event.target.closest('.fn-del-btn')) { ${linkCall}; }">
          <div class="fn-card-top">
            <span class="fn-card-jump" onclick="event.stopPropagation(); ${jumpCall}" title="Jump to ${escapeHtml(layerDisplay)}${cm.snippet ? ': ' + escapeHtml(cm.snippet) : ''}">
              <span class="fn-layer-badge layer-${layerKey}">${layerDisplay}</span>
              ${termHtml}
            </span>
            ${isScribe ? `<button class="fn-del-btn" onclick="event.stopPropagation(); deleteHighlightComment('${cm.paraId}', '${cm.hlId}')" title="Delete comment">✕</button>` : ""}
          </div>
          ${renderCardTimestampRow(c, timeId)}
          ${isScribe ? `
            <textarea id="${taId}" class="fn-textarea" rows="1" placeholder="Write personal study comment (not exported)..." onfocus="${linkCall}" oninput="autoSizeNoteTextarea(this); onInlineCommentChange('${cm.paraId}', '${cm.hlId}', this.value, '${timeId}')">${escapeHtml(c.text || '')}</textarea>
          ` : `
            <div style="font-size:12.5px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(c.text || '')}</div>
          `}
        </div>
      `;
    }).join("");
    autoSizeAllNoteTextareas();
    requestAnimationFrame(autoSizeAllNoteTextareas);
    return;
  }

  if (footnotes.length === 0) {
    body.innerHTML = `<div style="font-size:12.5px;color:var(--ink-faint);line-height:1.6;padding:12px 6px;">No editorial notes on this text yet.<br><br>Click any sentence and press <strong>+ Add Note</strong>, or drag-select any word or phrase to highlight and add a note.</div>`;
    return;
  }

  body.innerHTML = footnotes.map(fn => {
    const n = fn.note;
    const isHl = fn.kind === "highlight";
    const isActive = Boolean(activeSelection && activeSelection.paraId === fn.paraId && activeSelection.idx === fn.sentIdx);
    const cardId = `fn_card_${fn.num}`;
    const taId = `fn_ta_${fn.num}`;
    const timeId = `fn_time_${fn.num}`;
    const layerKey = isHl ? (fn.layer || "primary") : "sentence";
    const layerDisplay = isHl
      ? (fn.layer === "primary" ? "原文" : (fn.layer === "kakikudashi" ? "書き下し" : "English"))
      : "Sentence";
    const termHtml = isHl
      ? (fn.snippet ? `<span class="fn-term-chip hl-chip-${fn.color || 'amber'}">${escapeHtml(fn.snippet)}</span>` : "")
      : (fn.snippet ? `<span class="fn-sent-snippet">${escapeHtml(fn.snippet)}</span>` : "");
    const jumpCall = isHl
      ? `jumpToFootnoteHighlight('${fn.paraId}', '${fn.hlId}', '${fn.layer}')`
      : `jumpToFootnoteSentence('${fn.paraId}', ${fn.sentIdx})`;
    const delCall = isHl
      ? `deleteHighlightNote('${fn.paraId}', '${fn.hlId}')`
      : `deleteFootnote('${fn.paraId}', ${fn.sentIdx}, ${fn.noteIdx})`;
    const inputCall = isHl
      ? `onInlineHighlightNoteChange('${fn.paraId}', '${fn.hlId}', this.value, '${timeId}')`
      : `onInlineNoteFieldChange('${fn.paraId}', ${fn.sentIdx}, ${fn.noteIdx}, this.value, '${timeId}')`;
    const linkCall = isHl
      ? `highlightLinkedTextForNote('highlight', '${fn.paraId}', ${fn.sentIdx}, '${fn.hlId}', '${fn.layer}', ${fn.num}, true)`
      : `highlightLinkedTextForNote('sentence', '${fn.paraId}', ${fn.sentIdx}, '', '', ${fn.num}, false)`;
    const isFocused = Boolean(focusedNoteTarget && focusedNoteTarget.num === fn.num);
    return `
      <div class="fn-card fn-layer-${layerKey} ${isActive ? 'active-fn' : ''} ${isFocused ? 'note-card-focused' : ''}" id="${cardId}" onclick="if (!event.target.closest('.fn-del-btn')) { ${linkCall}; }">
        <div class="fn-card-top">
          <span class="fn-card-jump" onclick="event.stopPropagation(); ${jumpCall}" title="Jump to ${escapeHtml(layerDisplay)}${fn.snippet ? ': ' + escapeHtml(fn.snippet) : ''}">
            <span class="fn-num-tag">[${fn.num}]</span>
            <span class="fn-layer-badge layer-${layerKey}">${layerDisplay}</span>
            ${termHtml}
          </span>
          ${isScribe ? `<button class="fn-del-btn" onclick="event.stopPropagation(); ${delCall}" title="${isHl ? 'Delete note (keeps color highlight)' : 'Delete note'}">✕</button>` : ""}
        </div>
        ${renderCardTimestampRow(n, timeId)}
        ${isScribe ? `
          <textarea id="${taId}" class="fn-textarea" rows="1" placeholder="Write editorial note..." onfocus="${linkCall}" oninput="autoSizeNoteTextarea(this); ${inputCall}">${escapeHtml(n.text || '')}</textarea>
        ` : `
          <div style="font-size:12.5px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(n.text || '')}</div>
        `}
      </div>
    `;
  }).join("");
  autoSizeAllNoteTextareas();
  requestAnimationFrame(autoSizeAllNoteTextareas);
}

function autoSizeNoteTextarea(ta) {
  if (!ta) return;
  ta.style.height = "0px";
  ta.style.height = Math.max(30, ta.scrollHeight) + "px";
}

let _notesRailResizeObserver = null;
let _notesRailResizeRaf = 0;
function autoSizeAllNoteTextareas() {
  const body = document.getElementById("notesRailBody");
  if (!body) return;
  const tas = Array.from(body.querySelectorAll(".fn-textarea"));
  if (tas.length) {
    // Batch reset -> measure -> apply so all note cards resize in a single layout pass
    for (let i = 0; i < tas.length; i++) tas[i].style.height = "0px";
    const heights = tas.map(ta => Math.max(30, ta.scrollHeight));
    for (let i = 0; i < tas.length; i++) tas[i].style.height = heights[i] + "px";
  }
  if (!_notesRailResizeObserver && typeof ResizeObserver !== "undefined") {
    _notesRailResizeObserver = new ResizeObserver(() => {
      if (_notesRailResizeRaf) cancelAnimationFrame(_notesRailResizeRaf);
      _notesRailResizeRaf = requestAnimationFrame(() => {
        _notesRailResizeRaf = 0;
        autoSizeAllNoteTextareas();
      });
    });
    _notesRailResizeObserver.observe(body);
  }
}

function addFootnoteForActiveSentence() {
  if (!activeSelection) return;
  if (!isScribe) {
    alert("Unlock editing in the top bar to add a note.");
    return;
  }
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === activeSelection.paraId);
  if (!para) return;
  const { metaArr } = getParaUnitsAndMeta(para);
  const targetIdx = activeSelection.idx;
  const m = metaArr[targetIdx];
  if (!m) return;
  pushUndoSnapshot("Add editorial note");
  m.notes = m.notes || [];
  const nowMs = Date.now();
  m.notes.push({
    createdAt: nowMs,
    updatedAt: nowMs,
    text: ""
  });
  const newNoteIdx = m.notes.length - 1;
  saveState(activeDocId);

  notesRailTab = "notes";
  const rail = document.getElementById("notesRail");
  if (rail && rail.classList.contains("collapsed")) toggleNotesRail();

  renderPrimaryStage();
  renderNotesRail();

  const allFns = buildDocumentFootnotes(doc);
  const created = allFns.find(f => f.kind === "sentence" && f.paraId === para.id && f.sentIdx === targetIdx && f.noteIdx === newNoteIdx);
  if (created) {
    const card = document.getElementById(`fn_card_${created.num}`);
    const ta = document.getElementById(`fn_ta_${created.num}`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
    if (ta) ta.focus();
  }
}

function onInlineNoteFieldChange(paraId, sentIdx, noteIdx, value, timeElId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  const { metaArr } = getParaUnitsAndMeta(para);
  const n = metaArr[sentIdx] && metaArr[sentIdx].notes && metaArr[sentIdx].notes[noteIdx];
  if (!n) return;
  pushUndoSnapshot("Edit editorial note", `note_${paraId}_${sentIdx}_${noteIdx}`);
  n.text = value;
  n.updatedAt = Date.now();
  if (timeElId) {
    const el = document.getElementById(timeElId);
    if (el) el.textContent = formatNoteTimestamp(n.updatedAt);
  }
  saveState(activeDocId);
}

function onInlineHighlightNoteChange(paraId, hlId, value, timeElId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl || !hl.note) return;
  pushUndoSnapshot("Edit highlight note", `hlnote_${paraId}_${hlId}`);
  hl.note.text = value;
  hl.note.updatedAt = Date.now();
  if (timeElId) {
    const el = document.getElementById(timeElId);
    if (el) el.textContent = formatNoteTimestamp(hl.note.updatedAt);
  }
  saveState(activeDocId);
}

function deleteFootnote(paraId, sentIdx, noteIdx) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  if (!para) return;
  const { metaArr } = getParaUnitsAndMeta(para);
  if (!metaArr[sentIdx] || !metaArr[sentIdx].notes) return;
  pushUndoSnapshot("Delete editorial note");
  metaArr[sentIdx].notes.splice(noteIdx, 1);
  saveState(activeDocId);
  renderPrimaryStage();
  renderNotesRail();
}

function deleteHighlightNote(paraId, hlId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;
  pushUndoSnapshot("Delete highlight note");
  hl.note = null;
  saveState(activeDocId);
  renderPrimaryStage();
  renderNotesRail();
}

function onInlineCommentChange(paraId, hlId, value, timeElId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl || !hl.comment) return;
  pushUndoSnapshot("Edit comment", `hlcomment_${paraId}_${hlId}`);
  hl.comment.text = value;
  hl.comment.updatedAt = Date.now();
  if (timeElId) {
    const el = document.getElementById(timeElId);
    if (el) el.textContent = formatNoteTimestamp(hl.comment.updatedAt);
  }
  saveState(activeDocId);
}

function deleteHighlightComment(paraId, hlId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;
  pushUndoSnapshot("Delete comment");
  hl.comment = null;
  if (hl.color === "comment" && !hl.note) {
    para.highlights = (para.highlights || []).filter(h => h.id !== hlId);
  }
  saveState(activeDocId);
  renderPrimaryStage();
  renderNotesRail();
}

function addCommentToHighlight(paraId, hlId) {
  if (!isScribe) return;
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;
  pushUndoSnapshot("Add comment");
  const nowMs = Date.now();
  hl.comment = { createdAt: nowMs, updatedAt: nowMs, text: "" };
  closePopover();
  saveState(activeDocId);
  notesRailTab = "comments";
  const rail = document.getElementById("notesRail");
  if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
  renderPrimaryStage();
  renderNotesRail();
  const card = document.getElementById(`cm_card_${hlId}`);
  const ta = document.getElementById(`cm_ta_${hlId}`);
  if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
  if (ta) ta.focus();
}

function focusFootnote(ev, num) {
  ev.stopPropagation();
  notesRailTab = "notes";
  const rail = document.getElementById("notesRail");
  if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
  renderNotesRail();
  const card = document.getElementById(`fn_card_${num}`);
  if (card) {
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("flash-fn");
    setTimeout(() => card.classList.remove("flash-fn"), 1200);
  }
}

function focusComment(ev, hlId) {
  ev.stopPropagation();
  notesRailTab = "comments";
  const rail = document.getElementById("notesRail");
  if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
  renderNotesRail();
  const card = document.getElementById(`cm_card_${hlId}`);
  if (card) {
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("flash-fn");
    setTimeout(() => card.classList.remove("flash-fn"), 1200);
  }
}

let focusedNoteTarget = null;

function clearLinkedNoteHighlights() {
  document.querySelectorAll(".doc-sent.note-linked-sent").forEach(el => el.classList.remove("note-linked-sent"));
  document.querySelectorAll("mark.hl-mark.note-linked-hl").forEach(el => el.classList.remove("note-linked-hl"));
  document.querySelectorAll(".fn-card.note-card-focused").forEach(el => el.classList.remove("note-card-focused"));
}

function applyFocusedNoteHighlights(shouldScroll) {
  clearLinkedNoteHighlights();
  if (!focusedNoteTarget) return;
  const t = focusedNoteTarget;
  const card = t.num ? document.getElementById(`fn_card_${t.num}`) : document.getElementById(`cm_card_${t.hlId}`);
  if (card) card.classList.add("note-card-focused");

  if (t.kind === "highlight" && t.hlId) {
    const marks = document.querySelectorAll(`mark[data-hl-id="${t.hlId}"]`);
    marks.forEach(m => m.classList.add("note-linked-hl"));
    if (shouldScroll && marks[0]) {
      marks[0].scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  } else if (t.kind === "sentence") {
    const idxStr = String(t.sentIdx);
    const matched = [];
    document.querySelectorAll(`.doc-sent[data-para="${t.paraId}"]`).forEach(el => {
      const directIdx = el.getAttribute("data-idx");
      const ownersAttr = el.getAttribute("data-owners");
      const owners = ownersAttr ? ownersAttr.split(",") : [];
      if (directIdx === idxStr || owners.includes(idxStr)) {
        el.classList.add("note-linked-sent");
        matched.push(el);
      }
    });
    if (shouldScroll && matched[0]) {
      matched[0].scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }
}

function highlightLinkedTextForNote(kind, paraId, sentIdx, hlId, layer, num, allowSwitchView) {
  const doc = getActiveDoc();
  if (!doc) return;
  focusedNoteTarget = { kind, paraId, sentIdx, hlId, layer, num };
  let switched = false;
  if (allowSwitchView && kind === "highlight") {
    if (layer === "kakikudashi" && doc.hasKakikudashi && stageView !== "kakikudashi") {
      stageView = "kakikudashi";
      syncTopbarControls();
      renderBanner();
      switched = true;
    } else if (layer === "primary" && stageView !== "primary") {
      stageView = "primary";
      syncTopbarControls();
      renderBanner();
      switched = true;
    } else if (layer === "english" && !showEnglishProductPane) {
      showEnglishProductPane = true;
      const btn = document.getElementById("enProductToggleBtn");
      if (btn) btn.classList.toggle("active", true);
      switched = true;
    }
  }
  if (switched) renderPrimaryStage();
  applyFocusedNoteHighlights(true);
}

document.addEventListener("mousedown", (e) => {
  if (focusedNoteTarget && !e.target.closest("#notesRail")) {
    focusedNoteTarget = null;
    clearLinkedNoteHighlights();
  }
});

function jumpToFootnoteSentence(paraId, sentIdx) {
  flushAnyPendingDankuEdits();
  focusedNoteTarget = { kind: "sentence", paraId, sentIdx, hlId: "", layer: "", num: null };
  activeSelection = { paraId, idx: sentIdx };
  pendingKkSelectionRange = null;
  pendingEnSelectionRange = null;
  renderPrimaryStage();
  document.getElementById("companionWindow").classList.add("open");
  renderCompanionWindow();
  const activeEl = document.querySelector(".doc-sent.active-sent");
  if (activeEl) activeEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
}

function jumpToFootnoteHighlight(paraId, hlId, layer) {
  const doc = getActiveDoc();
  if (!doc) return;
  const fns = buildDocumentFootnotes(doc);
  const hit = fns.find(f => f.kind === "highlight" && f.hlId === hlId);
  focusedNoteTarget = { kind: "highlight", paraId, sentIdx: hit ? hit.sentIdx : 0, hlId, layer, num: hit ? hit.num : null };
  if (layer === "kakikudashi" && doc.hasKakikudashi && stageView !== "kakikudashi") {
    stageView = "kakikudashi";
    syncTopbarControls();
    renderBanner();
  } else if (layer === "primary" && stageView !== "primary") {
    stageView = "primary";
    syncTopbarControls();
    renderBanner();
  } else if (layer === "english" && !showEnglishProductPane) {
    showEnglishProductPane = true;
    const btn = document.getElementById("enProductToggleBtn");
    if (btn) btn.classList.toggle("active", true);
  }
  renderPrimaryStage();
  const mark = document.querySelector(`mark[data-hl-id="${hlId}"]`);
  if (mark) {
    mark.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    mark.classList.add("flash-hl");
    setTimeout(() => mark.classList.remove("flash-hl"), 1400);
  }
}

// ============================================================================
// 9. DRAG-SELECT HIGHLIGHT TOOLBAR & POPOVERS
// ============================================================================

function extractCleanSelectionText(range) {
  const frag = range.cloneContents();
  frag.querySelectorAll("rt, .fn-badge, .comment-badge, .kun-alt-inline, .bookmark-vert").forEach(el => el.remove());
  return frag.textContent || "";
}

function findRawSpanForSurface(fullRaw, surface, hintStart, hintEnd, isEnglish) {
  const target = isEnglish ? surface : stripKuntenMarks(surface).replace(/[\s　]+/g, "");
  if (!target) return null;
  const hs = Math.max(0, typeof hintStart === "number" ? hintStart : 0);
  const he = Math.min(fullRaw.length, typeof hintEnd === "number" ? hintEnd : fullRaw.length);

  if (isEnglish) {
    const localIdx = fullRaw.slice(hs, he).indexOf(target);
    if (localIdx >= 0) return { start: hs + localIdx, end: hs + localIdx + target.length };
    const globalIdx = fullRaw.indexOf(target);
    if (globalIdx >= 0) return { start: globalIdx, end: globalIdx + target.length };
    return null;
  }

  const mapSlice = (baseOffset, slice) => {
    const chars = [];
    const rawPos = [];
    let i = 0;
    while (i < slice.length) {
      const ch = slice[i];
      if ((ch === "｜" || ch === "|") && /^[^｜|（）()<>《》\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\))/.test(slice.slice(i + 1))) {
        i++; continue;
      }
      if (ch === "（" || ch === "(") {
        const close = slice.indexOf(ch === "（" ? "）" : ")", i + 1);
        if (close > i) { i = close + 1; continue; }
      }
      if (ch === "^") {
        const km = slice.slice(i).match(/^\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)/);
        if (km) { i += km[0].length; continue; }
      }
      if (ch >= "\u3190" && ch <= "\u319f") { i++; continue; }
      if (ch === "_") {
        const om = slice.slice(i).match(/^_[ァ-ヶーぁ-ん]+/);
        if (om) { i += om[0].length; continue; }
      }
      if (ch === "{" && slice[i + 1] === "{") {
        const bar = slice.indexOf("|", i + 2);
        const endB = slice.indexOf("}}", i + 2);
        if (bar > i && endB > bar) {
          for (let j = i + 2; j < bar; j++) {
            if ((slice[j] === "｜" || slice[j] === "|") && /^[^｜|（）()<>《》\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\))/.test(slice.slice(j + 1, bar))) { continue; }
            if (slice[j] === "（") { const cl = slice.indexOf("）", j + 1); if (cl > j && cl < bar) { j = cl; continue; } }
            chars.push(slice[j]); rawPos.push(baseOffset + j);
          }
          i = endB + 2; continue;
        }
      }
      if (ch === "[" && slice[i + 1] === "[") {
        const endK = slice.indexOf("]]", i + 2);
        if (endK > i) {
          const inner = slice.slice(i + 2, endK);
          const saved = state.kunSelections["kun_" + inner];
          const opts = (saved && Array.isArray(saved.opts)) ? saved.opts : inner.split("|");
          const chosen = opts[(saved && typeof saved.idx === "number") ? saved.idx : 0] || opts[0] || "";
          const cleanChosen = stripParen(chosen);
          for (let k = 0; k < cleanChosen.length; k++) { chars.push(cleanChosen[k]); rawPos.push(baseOffset + i); }
          i = endK + 2; continue;
        }
      }
      if (!/[\s　]/.test(ch)) { chars.push(ch); rawPos.push(baseOffset + i); }
      i++;
    }
    const surfStr = chars.join("");
    const found = surfStr.indexOf(target);
    if (found < 0) return null;
    let rStart = rawPos[found];
    if (rStart > 0 && (fullRaw[rStart - 1] === "｜" || fullRaw[rStart - 1] === "|") && /^[^｜|（）()<>《》\n]+(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\))/.test(fullRaw.slice(rStart))) {
      rStart -= 1;
    }
    let rEnd = rawPos[found + target.length - 1] + 1;
    let ext = true;
    while (ext && rEnd < fullRaw.length) {
      ext = false;
      const rem = fullRaw.slice(rEnd);
      const fm = rem.match(/^(?:（[ぁ-んァ-ヶー・]+）|\([ぁ-んァ-ヶー・]+\))/);
      if (fm) { rEnd += fm[0].length; ext = true; continue; }
      const km = rem.match(/^\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)/);
      if (km) { rEnd += km[0].length; ext = true; continue; }
      const um = rem.match(/^[\u3190-\u319f]+/);
      if (um) { rEnd += um[0].length; ext = true; continue; }
      const om = rem.match(/^_[ァ-ヶーぁ-ん]+/);
      if (om) { rEnd += om[0].length; ext = true; continue; }
    }
    if (fullRaw[rStart] === "[" && fullRaw[rStart + 1] === "[") {
      const endK = fullRaw.indexOf("]]", rStart);
      if (endK >= 0) rEnd = Math.max(rEnd, endK + 2);
    }
    if (fullRaw[rEnd] === "（") {
      const cl = fullRaw.indexOf("）", rEnd + 1);
      if (cl > rEnd) rEnd = cl + 1;
    }
    return { start: rStart, end: Math.min(fullRaw.length, rEnd) };
  };

  return mapSlice(hs, fullRaw.slice(hs, he)) || mapSlice(0, fullRaw);
}

function showHlToolbar(rect) {
  const tb = document.getElementById("hlToolbar");
  if (!tb) return;
  const swatches = HL_COLORS.map(c =>
    `<button type="button" class="hl-swatch sw-${c.id}" onclick="createHighlightFromPending('${c.id}', 'highlight')" title="Highlight (${c.label})"></button>`
  ).join("");
  tb.innerHTML = `
    <button type="button" class="hl-tb-btn is-dict" onclick="quickLookupPendingSelection(event)" title="Quick look up in built-in dictionaries (⌘D)">Lookup</button>
    ${swatches}
    <button type="button" class="hl-tb-btn" onclick="createHighlightFromPending(lastHighlightColor, 'note')" title="Highlight and add an Editorial Note (exported as footnote)">+ Note</button>
    <button type="button" class="hl-tb-btn" onclick="createHighlightFromPending('comment', 'comment')" title="Add a personal study comment (not exported)">Comment</button>
  `;
  tb.classList.add("open");
  const x = Math.max(12, Math.min(window.innerWidth - 370, rect.left + rect.width / 2 - 170));
  const y = Math.max(54, rect.top - 42);
  tb.style.left = x + "px";
  tb.style.top = y + "px";
}

function hideHlToolbar() {
  pendingHighlightSelection = null;
  const tb = document.getElementById("hlToolbar");
  if (tb) tb.classList.remove("open");
}

function createHighlightFromPending(color, mode) {
  if (!isScribe || !pendingHighlightSelection) return;
  const { paraId, layer, start, end, snapshot } = pendingHighlightSelection;
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  if (!para) { hideHlToolbar(); return; }

  const isNote = mode === "note" || mode === true;
  const isComment = mode === "comment";
  if (!isComment && color && color !== "comment") lastHighlightColor = color;
  const appliedColor = isComment ? "comment" : (color || lastHighlightColor || "amber");

  pushUndoSnapshot(isComment ? "Add comment" : (isNote ? "Highlight & add note" : "Highlight term"));
  para.highlights = para.highlights || [];
  const nowMs = Date.now();
  const newId = "hl_" + nowMs + "_" + Math.floor(Math.random() * 10000);
  para.highlights.push({
    id: newId,
    layer,
    start,
    end,
    snapshot,
    color: appliedColor,
    note: isNote ? { createdAt: nowMs, updatedAt: nowMs, text: "" } : null,
    comment: isComment ? { createdAt: nowMs, updatedAt: nowMs, text: "" } : null
  });

  window.getSelection().removeAllRanges();
  hideHlToolbar();
  saveState(activeDocId);

  if (isNote || isComment) {
    notesRailTab = isComment ? "comments" : "notes";
    const rail = document.getElementById("notesRail");
    if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
  }
  renderPrimaryStage();
  renderNotesRail();

  if (isNote) {
    const created = buildDocumentFootnotes(doc).find(f => f.kind === "highlight" && f.hlId === newId);
    if (created) {
      const card = document.getElementById(`fn_card_${created.num}`);
      const ta = document.getElementById(`fn_ta_${created.num}`);
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      if (ta) ta.focus();
    }
  } else if (isComment) {
    const card = document.getElementById(`cm_card_${newId}`);
    const ta = document.getElementById(`cm_ta_${newId}`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
    if (ta) ta.focus();
  }
}

let activePopoverHlId = null;

function onHighlightClick(ev, paraId, hlId) {
  ev.stopPropagation();
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
  const popEl = document.getElementById("popover");
  if ((activePopoverHlId === hlId && popEl && popEl.classList.contains("open")) || (focusedNoteTarget && focusedNoteTarget.hlId === hlId)) {
    closePopover();
    focusedNoteTarget = null;
    clearLinkedNoteHighlights();
    return;
  }
  hideHlToolbar();
  activePopoverHlId = hlId;
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;

  const fn = buildDocumentFootnotes(doc).find(f => f.kind === "highlight" && f.hlId === hlId);
  if (fn) {
    notesRailTab = "notes";
    const rail = document.getElementById("notesRail");
    if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
    renderNotesRail();
    const card = document.getElementById(`fn_card_${fn.num}`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("flash-fn");
      setTimeout(() => card.classList.remove("flash-fn"), 1200);
    }
  } else if (hl.comment) {
    notesRailTab = "comments";
    const rail = document.getElementById("notesRail");
    if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
    renderNotesRail();
    const card = document.getElementById(`cm_card_${hlId}`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("flash-fn");
      setTimeout(() => card.classList.remove("flash-fn"), 1200);
    }
  }

  const sentIdx = resolveHighlightSentenceIdx(para, hl);
  const rawText = (para[getLayerTextField(hl.layer)] || "").slice(hl.start, hl.end) || hl.snapshot;
  const disp = hl.layer === "english" ? rawText : stripParen(rawText);
  const pop = document.getElementById("popover");
  const swatches = HL_COLORS.map(c =>
    `<button type="button" class="hl-swatch sw-${c.id}" style="${hl.color === c.id ? 'box-shadow:0 0 0 2px #233b5d;' : 'border-color:#c2b9a7;'}" onclick="setHighlightColor('${paraId}', '${hlId}', '${c.id}')" title="Change to ${c.label}"></button>`
  ).join("");

  pop.innerHTML = `
    <div class="popover-title">
      <span>${hl.color === 'comment' ? 'Comment' : 'Highlight'}</span>
      <span style="cursor:pointer" onclick="closePopover()">✕</span>
    </div>
    <div style="font-family:${hl.layer === 'english' ? 'var(--font-en)' : 'var(--font-jp)'};font-size:14.5px;font-weight:700;margin-bottom:8px;">「${escapeHtml(disp)}」</div>
    ${isScribe ? `<div style="display:flex;align-items:center;gap:6px;margin-bottom:9px;">${swatches}</div>` : ""}
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      ${!hl.note && isScribe ? `<button class="btn btn-sm active" onclick="addNoteToHighlight('${paraId}', '${hlId}')">+ Add Note</button>` : ""}
      ${!hl.comment && isScribe ? `<button class="btn btn-sm" onclick="addCommentToHighlight('${paraId}', '${hlId}')">💬 Comment</button>` : ""}
      <button class="btn btn-sm" onclick="closePopover();jumpToFootnoteSentence('${paraId}', ${sentIdx})">✎ Edit Sentence</button>
      ${isScribe ? `<button class="btn btn-sm" style="color:var(--scribe);border-color:#daa298;" onclick="removeHighlight('${paraId}', '${hlId}')">Remove</button>` : ""}
    </div>
  `;
  positionPopover(ev, pop);
}

function setHighlightColor(paraId, hlId, color) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;
  lastHighlightColor = color;
  pushUndoSnapshot("Change highlight color");
  hl.color = color;
  saveState(activeDocId);
  closePopover();
  renderPrimaryStage();
  renderNotesRail();
}

function addNoteToHighlight(paraId, hlId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  const hl = para && (para.highlights || []).find(h => h.id === hlId);
  if (!hl) return;
  pushUndoSnapshot("Add note to highlight");
  const nowMs = Date.now();
  hl.note = { createdAt: nowMs, updatedAt: nowMs, text: "" };
  saveState(activeDocId);
  closePopover();
  notesRailTab = "notes";
  const rail = document.getElementById("notesRail");
  if (rail && rail.classList.contains("collapsed")) toggleNotesRail();
  renderPrimaryStage();
  renderNotesRail();
  const created = buildDocumentFootnotes(doc).find(f => f.kind === "highlight" && f.hlId === hlId);
  if (created) {
    const card = document.getElementById(`fn_card_${created.num}`);
    const ta = document.getElementById(`fn_ta_${created.num}`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
    if (ta) ta.focus();
  }
}

function removeHighlight(paraId, hlId) {
  const doc = getActiveDoc();
  const para = doc && doc.paragraphs.find(p => p.id === paraId);
  if (!para || !Array.isArray(para.highlights)) return;
  pushUndoSnapshot("Remove highlight");
  para.highlights = para.highlights.filter(h => h.id !== hlId);
  saveState(activeDocId);
  closePopover();
  renderPrimaryStage();
  renderNotesRail();
}

document.addEventListener("mouseup", (ev) => {
  if (!isScribe) return;
  const tb = document.getElementById("hlToolbar");
  if (tb && tb.contains(ev.target)) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    const paraWrap = startEl && startEl.closest("[data-para-id][data-layer]");
    const endParaWrap = endEl && endEl.closest("[data-para-id][data-layer]");
    if (!paraWrap || paraWrap !== endParaWrap) return;

    const paraId = paraWrap.getAttribute("data-para-id");
    const layer = paraWrap.getAttribute("data-layer");
    const surface = extractCleanSelectionText(range).trim();
    if (!surface) return;

    const doc = getActiveDoc();
    const para = doc && doc.paragraphs.find(p => p.id === paraId);
    if (!para) return;

    const sentSpan = startEl.closest("[data-raw-start]");
    const endSentSpan = endEl.closest("[data-raw-end]");
    const hintStart = sentSpan ? Number(sentSpan.getAttribute("data-raw-start")) : 0;
    const hintEnd = endSentSpan ? Number(endSentSpan.getAttribute("data-raw-end")) : undefined;

    const fullRaw = para[getLayerTextField(layer)] || "";
    const span = findRawSpanForSurface(fullRaw, surface, hintStart, hintEnd, layer === "english");
    if (!span || span.end <= span.start) return;

    pendingHighlightSelection = {
      paraId,
      layer,
      start: span.start,
      end: span.end,
      snapshot: fullRaw.slice(span.start, span.end)
    };
    const rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) showHlToolbar(rect);
  }, 10);
});

document.addEventListener("mousedown", (ev) => {
  const tb = document.getElementById("hlToolbar");
  if (tb && tb.classList.contains("open") && !tb.contains(ev.target)) hideHlToolbar();
});

(function initDraggableWindow() {
  const win = document.getElementById("companionWindow");
  const header = document.getElementById("cwHeader");
  let dragging = false, offsetX = 0, offsetY = 0, parentRect = null;

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    parentRect = null;
    document.body.classList.remove("cw-dragging");
  };

  header.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || windowMode !== "float" || e.target.closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
    hideHlToolbar();
    hideNoteHoverPopup();

    const parent = win.offsetParent || document.body;
    parentRect = parent.getBoundingClientRect();
    const rect = win.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;

    win.style.width = Math.round(rect.width) + "px";
    win.style.right = "auto";
    win.style.bottom = "auto";
    win.style.margin = "0";
    win.style.left = Math.round(rect.left - parentRect.left) + "px";
    win.style.top = Math.round(rect.top - parentRect.top) + "px";

    dragging = true;
    document.body.classList.add("cw-dragging");
  });

  document.addEventListener("mousemove", (e) => {
    if (!dragging || !parentRect) return;
    e.preventDefault();
    const minLeft = 8 - win.offsetWidth + 120;
    const maxLeft = Math.max(8, parentRect.width - 120);
    const maxTop = Math.max(8, parentRect.height - 48);
    const nextLeft = Math.max(Math.min(8, minLeft), Math.min(maxLeft, (e.clientX - parentRect.left) - offsetX));
    const nextTop = Math.max(8, Math.min(maxTop, (e.clientY - parentRect.top) - offsetY));
    win.style.left = Math.round(nextLeft) + "px";
    win.style.top = Math.round(nextTop) + "px";
  });

  document.addEventListener("mouseup", stopDrag);
  window.addEventListener("blur", stopDrag);
})();

function toggleExportMenu(ev) {
  if (ev) ev.stopPropagation();
  closeTypoMenu();
  closeDocActionsMenu();
  const menu = document.getElementById("exportDropdownMenu");
  const btn = document.getElementById("exportMenuBtn");
  if (!menu) return;
  const willOpen = !menu.classList.contains("open");
  menu.classList.toggle("open", willOpen);
  if (btn) btn.classList.toggle("active", willOpen);
}

function closeExportMenu() {
  const menu = document.getElementById("exportDropdownMenu");
  const btn = document.getElementById("exportMenuBtn");
  if (menu) menu.classList.remove("open");
  if (btn) btn.classList.remove("active");
}

function toggleTypoMenu(ev) {
  if (ev) ev.stopPropagation();
  closeExportMenu();
  closeDocActionsMenu();
  const menu = document.getElementById("typoDropdownMenu");
  const btn = document.getElementById("typoMenuBtn");
  if (!menu) return;
  const willOpen = !menu.classList.contains("open");
  syncTypoSizeLabels();
  menu.classList.toggle("open", willOpen);
  if (btn) btn.classList.toggle("active", willOpen);
}

function closeTypoMenu() {
  const menu = document.getElementById("typoDropdownMenu");
  const btn = document.getElementById("typoMenuBtn");
  if (menu) menu.classList.remove("open");
  if (btn) btn.classList.remove("active");
}

function toggleDocActionsMenu(ev) {
  if (ev) ev.stopPropagation();
  closeExportMenu();
  closeTypoMenu();
  const menu = document.getElementById("docActionsDropdownMenu");
  const btn = document.getElementById("docActionsMenuBtn");
  if (!menu) return;
  const willOpen = !menu.classList.contains("open");
  menu.classList.toggle("open", willOpen);
  if (btn) btn.classList.toggle("active", willOpen);
}

function closeDocActionsMenu() {
  const menu = document.getElementById("docActionsDropdownMenu");
  const btn = document.getElementById("docActionsMenuBtn");
  if (menu) menu.classList.remove("open");
  if (btn) btn.classList.remove("active");
}

function renderSidebarSettingsMenu() {
  const menu = document.getElementById("sidebarSettingsMenu");
  if (!menu) return;
  menu.innerHTML = `
    <div class="settings-pop-row">
      <span class="settings-pop-label">振仮名 Furigana</span>
      <div class="settings-pop-seg">
        <button type="button" class="${rubyMode === 'full' ? 'active' : ''}" onclick="setRubyMode('full')">All</button>
        <button type="button" class="${rubyMode === 'hover' ? 'active' : ''}" onclick="setRubyMode('hover')">Hover</button>
        <button type="button" class="${rubyMode === 'off' ? 'active' : ''}" onclick="setRubyMode('off')">Off</button>
      </div>
    </div>
    <div class="settings-pop-row">
      <span class="settings-pop-label">Editor Dock</span>
      <div class="settings-pop-seg">
        <button type="button" class="${windowMode === 'float' ? 'active' : ''}" onclick="setWindowMode('float'); renderSidebarSettingsMenu();">Float</button>
        <button type="button" class="${windowMode === 'bottom' ? 'active' : ''}" onclick="setWindowMode('bottom'); renderSidebarSettingsMenu();">Bottom</button>
        <button type="button" class="${windowMode === 'left' ? 'active' : ''}" onclick="setWindowMode('left'); renderSidebarSettingsMenu();">Left</button>
      </div>
    </div>
    <div class="settings-pop-row">
      <span class="settings-pop-label">Editing</span>
      <div class="settings-pop-seg">
        <button type="button" class="${isScribe ? 'active' : ''}" onclick="if(!isScribe){toggleRole(); renderSidebarSettingsMenu();}">Unlocked</button>
        <button type="button" class="${!isScribe ? 'active' : ''}" onclick="if(isScribe){toggleRole(); renderSidebarSettingsMenu();}">Read-Only</button>
      </div>
    </div>
    <div class="settings-pop-row">
      <span class="settings-pop-label">AI Edits</span>
      <div class="settings-pop-seg">
        <button type="button" class="${!(typeof aiState !== 'undefined' && aiState.autoAllowEdits) ? 'active' : ''}" onclick="setAutoAllowAiEdits(false)">Confirm</button>
        <button type="button" class="${(typeof aiState !== 'undefined' && aiState.autoAllowEdits) ? 'active' : ''}" onclick="setAutoAllowAiEdits(true)">Auto-Allow</button>
      </div>
    </div>
    <div class="topbar-dropdown-sep"></div>
    <button type="button" class="topbar-dropdown-item" onclick="closeSidebarSettingsMenu(); openSettingsModal();">
      <span>AI Keys &amp; All Settings…</span>
      <span class="dropdown-shortcut">⌘,</span>
    </button>
    <button type="button" class="topbar-dropdown-item" onclick="closeSidebarSettingsMenu(); if(window.openDictionaryPanel) openDictionaryPanel('manage');">
      <span>Manage Dictionaries…</span>
      <span class="dropdown-shortcut">⌥⌘D</span>
    </button>
    <button type="button" class="topbar-dropdown-item" onclick="closeSidebarSettingsMenu(); resetPanelLayoutSizes();">
      <span>Reset Panel Widths</span>
    </button>
    <button type="button" class="topbar-dropdown-item" onclick="closeSidebarSettingsMenu(); revealDataFolder();">
      <span>Reveal Local Data Folder</span>
      <span class="dropdown-shortcut">⇧⌘D</span>
    </button>
  `;
}

function toggleSidebarSettingsMenu(ev) {
  if (ev) ev.stopPropagation();
  closeExportMenu();
  closeTypoMenu();
  closeDocActionsMenu();
  const menu = document.getElementById("sidebarSettingsMenu");
  const btn = document.getElementById("sidebarSettingsBtn");
  if (!menu || !btn) return;
  const willOpen = !menu.classList.contains("open");
  if (!willOpen) {
    closeSidebarSettingsMenu();
    return;
  }
  renderSidebarSettingsMenu();
  menu.classList.add("open");
  btn.classList.add("active");
  const rect = btn.getBoundingClientRect();
  const left = Math.max(10, Math.min(window.innerWidth - 280, rect.right - 268 < 10 ? 10 : rect.right - 268));
  const bottom = Math.max(12, window.innerHeight - rect.top + 8);
  menu.style.left = left + "px";
  menu.style.bottom = bottom + "px";
}

function closeSidebarSettingsMenu() {
  const menu = document.getElementById("sidebarSettingsMenu");
  const btn = document.getElementById("sidebarSettingsBtn");
  if (menu) menu.classList.remove("open");
  if (btn) btn.classList.remove("active");
}

window.openSettingsModal = function() {
  closeSidebarSettingsMenu();
  if (typeof ensureDictListLoaded === "function") {
    ensureDictListLoaded(false).then(renderSettingsModalBody);
  }
  if (typeof ensureAiConfigLoaded === "function") {
    ensureAiConfigLoaded(false).then(renderSettingsModalBody);
  }
  renderSettingsModalBody();
  const modal = document.getElementById("settingsModal");
  if (modal) modal.classList.add("open");
};

window.closeSettingsModal = function() {
  if (typeof closeAiModelPicker === "function") closeAiModelPicker();
  const modal = document.getElementById("settingsModal");
  if (modal) modal.classList.remove("open");
};

function renderSettingsModalBody() {
  const body = document.getElementById("settingsModalBody");
  if (!body) return;
  const prevScrollTop = body.scrollTop;
  const dictCount = (typeof dictState !== "undefined" && Array.isArray(dictState.dictionaries))
    ? `${dictState.dictionaries.filter(d => d.enabled).length} of ${dictState.dictionaries.length} enabled`
    : "Local MDict (.mdx / .mdd)";
  const aiSectionHtml = (typeof buildAiSettingsSectionHtml === "function") ? buildAiSettingsSectionHtml() : "";

  body.innerHTML = `
    ${aiSectionHtml}
    <div class="settings-section-title">Reading &amp; Typography</div>
    <div class="settings-card-group">
      <div class="settings-card-row">
        <div>
          <strong>Furigana Display (振仮名)</strong>
          <div class="settings-card-sub">Show ruby readings above kanji always, on hover, or hidden</div>
        </div>
        <div class="seg-control">
          <button type="button" class="${rubyMode === 'full' ? 'active' : ''}" onclick="setRubyMode('full')">All</button>
          <button type="button" class="${rubyMode === 'hover' ? 'active' : ''}" onclick="setRubyMode('hover')">Hover</button>
          <button type="button" class="${rubyMode === 'off' ? 'active' : ''}" onclick="setRubyMode('off')">Off</button>
        </div>
      </div>
      <div class="settings-card-row">
        <span>Japanese Text Size (原文 / 書き下し)</span>
        <div class="typo-stepper">
          <button type="button" onclick="adjustFontSize(-1.5); renderSettingsModalBody();">−</button>
          <span>${jpFontSize}px</span>
          <button type="button" onclick="adjustFontSize(1.5); renderSettingsModalBody();">+</button>
        </div>
      </div>
      <div class="settings-card-row">
        <span>English Translation Size</span>
        <div class="typo-stepper">
          <button type="button" onclick="adjustEnFontSize(-1.5); renderSettingsModalBody();">−</button>
          <span>${enFontSize}px</span>
          <button type="button" onclick="adjustEnFontSize(1.5); renderSettingsModalBody();">+</button>
        </div>
      </div>
      <div class="settings-card-row">
        <span>Sentence Editor Size</span>
        <div class="typo-stepper">
          <button type="button" onclick="adjustEditFontSize(-1.5); renderSettingsModalBody();">−</button>
          <span>${editFontSize}px</span>
          <button type="button" onclick="adjustEditFontSize(1.5); renderSettingsModalBody();">+</button>
        </div>
      </div>
    </div>

    <div class="settings-section-title">Workspace &amp; Layout</div>
    <div class="settings-card-group">
      <div class="settings-card-row">
        <div>
          <strong>Sentence Editor Placement</strong>
          <div class="settings-card-sub">Floating window or docked split pane</div>
        </div>
        <div class="seg-control">
          <button type="button" class="${windowMode === 'float' ? 'active' : ''}" onclick="setWindowMode('float'); renderSettingsModalBody();">Float</button>
          <button type="button" class="${windowMode === 'bottom' ? 'active' : ''}" onclick="setWindowMode('bottom'); renderSettingsModalBody();">Bottom</button>
          <button type="button" class="${windowMode === 'left' ? 'active' : ''}" onclick="setWindowMode('left'); renderSettingsModalBody();">Left</button>
        </div>
      </div>
      <div class="settings-card-row">
        <div>
          <strong>Panel Dimensions &amp; Text Sizes</strong>
          <div class="settings-card-sub">Restore default splitter widths and font sizes</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm" onclick="resetAllFontSizes(); renderSettingsModalBody();">Reset Fonts</button>
          <button type="button" class="btn btn-sm" onclick="resetPanelLayoutSizes();">Reset Panels</button>
        </div>
      </div>
    </div>

    ${typeof buildSourceLibrarySettingsSectionHtml === "function" ? buildSourceLibrarySettingsSectionHtml() : ""}

    <div class="settings-section-title">Dictionaries &amp; Local Storage</div>
    <div class="settings-card-group">
      <div class="settings-card-row">
        <div>
          <strong>Built-in Offline Dictionaries</strong>
          <div class="settings-card-sub">${escapeHtml(dictCount)}</div>
        </div>
        <button type="button" class="btn btn-sm" onclick="closeSettingsModal(); if(window.openDictionaryPanel) openDictionaryPanel('manage');">Manage Dictionaries…</button>
      </div>
      <div class="settings-card-row">
        <div>
          <strong>Local App Data &amp; Daily Backups</strong>
          <div class="settings-card-sub">~/Library/Application Support/ClassicalJapaneseWorkbench</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm" onclick="exportJsonBackup();">Save Backup…</button>
          <button type="button" class="btn btn-sm" onclick="revealDataFolder();">Show in Finder</button>
        </div>
      </div>
    </div>
  `;
  body.scrollTop = prevScrollTop;
}

document.addEventListener("mousedown", (e) => {
  if (!e.target.closest("#exportDropdown")) closeExportMenu();
  if (!e.target.closest("#typoDropdown")) closeTypoMenu();
  if (!e.target.closest("#docActionsDropdown")) closeDocActionsMenu();
  if (!e.target.closest("#sidebarSettingsMenu") && !e.target.closest("#sidebarSettingsBtn")) closeSidebarSettingsMenu();
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    focusTopbarSearch();
    return;
  }
  if (e.key === "Escape") {
    const docMenu = document.getElementById("docActionsDropdownMenu");
    const typoMenu = document.getElementById("typoDropdownMenu");
    const sbSettings = document.getElementById("sidebarSettingsMenu");
    const settingsModal = document.getElementById("settingsModal");
    const aiConfirm = document.getElementById("aiEditConfirmModal");
    const pdfModal = document.getElementById("pdfExtractModal");
    const pdfNotesModal = document.getElementById("pdfNotesImportModal");
    const docxModal = document.getElementById("docxExportModal");
    const manageSrcModal = document.getElementById("manageSourcesModal");
    if (aiConfirm && aiConfirm.classList.contains("open")) resolveAiEditConfirmation('cancel');
    else if (document.getElementById("exportDropdownMenu").classList.contains("open")) closeExportMenu();
    else if (typoMenu && typoMenu.classList.contains("open")) closeTypoMenu();
    else if (docMenu && docMenu.classList.contains("open")) closeDocActionsMenu();
    else if (sbSettings && sbSettings.classList.contains("open")) closeSidebarSettingsMenu();
    else if (manageSrcModal && manageSrcModal.classList.contains("open")) closeManageSourcesModal();
    else if (settingsModal && settingsModal.classList.contains("open")) closeSettingsModal();
    else if (docxModal && docxModal.classList.contains("open")) closeDocxExportModal();
    else if (pdfNotesModal && pdfNotesModal.classList.contains("open")) closePdfNotesImportModal();
    else if (pdfModal && pdfModal.classList.contains("open")) closePdfExtractModal();
    else if (document.getElementById("noteHoverPopup") && document.getElementById("noteHoverPopup").classList.contains("open")) hideNoteHoverPopup();
    else if (document.getElementById("popover").classList.contains("open")) closePopover();
    else if (document.getElementById("hlToolbar").classList.contains("open")) hideHlToolbar();
    else if (document.getElementById("folderModal").classList.contains("open")) closeFolderModal();
    else if (document.getElementById("editDocInfoModal").classList.contains("open")) closeEditDocInfoModal();
    else if (document.getElementById("rawTextModal").classList.contains("open")) closeRawTextModal();
    else if (document.getElementById("newDocModal").classList.contains("open")) closeNewDocModal();
    else if (document.getElementById("svMetomPopover") && document.getElementById("svMetomPopover").classList.contains("open")) closeMetomPopover();
    else if (typeof sourceViewerState !== "undefined" && sourceViewerState.inspectMode && typeof toggleSourceKuzushijiInspectMode === "function") toggleSourceKuzushijiInspectMode(false);
    else if (searchState.query) clearTopbarSearch();
    else if (activeSelection) closeCompanionWindow();
    return;
  }

  // Fallback keyboard Undo/Redo when running outside native macOS menu responder
  if (!window.__IS_NATIVE_MAC_APP__) {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    const inField = tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT";
    const anyModalOpen = Boolean(document.querySelector(".modal-backdrop.open"));
    if (!inField && !anyModalOpen && isScribe) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) requestRedo();
        else requestUndo();
      } else if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        requestRedo();
      }
    }
  }
});

// ============================================================================
// 2-SECOND HOVER COMPLETE NOTE POPUP
// ============================================================================
const noteHoverState = {
  timer: null,
  hideTimer: null,
  targetEl: null,
  targetKey: "",
  x: 0,
  y: 0,
  overPopup: false
};

function resolveHoverNoteTarget(rawEl) {
  if (!rawEl || !rawEl.closest) return null;
  if (!rawEl.closest("#primaryCanvasHost")) return null;
  const badge = rawEl.closest(".fn-badge");
  if (badge) {
    const num = parseInt(badge.textContent, 10);
    if (Number.isFinite(num)) return { kind: "badge", el: badge, key: `badge:${num}`, num };
  }
  const mark = rawEl.closest("mark.hl-mark[data-hl-id]");
  if (mark) {
    const hlId = mark.getAttribute("data-hl-id") || "";
    if (hlId) return { kind: "hl", el: mark, key: `hl:${hlId}`, hlId };
  }
  const sent = rawEl.closest(".doc-sent[data-para]");
  if (sent) {
    const paraId = sent.dataset.para || "";
    const start = sent.dataset.rawStart !== undefined ? Number(sent.dataset.rawStart) : null;
    const end = sent.dataset.rawEnd !== undefined ? Number(sent.dataset.rawEnd) : null;
    const idx = sent.dataset.idx !== undefined ? Number(sent.dataset.idx) : null;
    const owners = sent.dataset.owners ? sent.dataset.owners.split(",").filter(Boolean).map(Number) : [];
    const paraWrap = sent.closest("[data-layer]");
    const layer = (paraWrap && paraWrap.getAttribute("data-layer")) || stageView || "primary";
    return {
      kind: "sent",
      el: sent,
      key: `sent:${paraId}:${layer}:${start}:${end}:${idx}`,
      paraId,
      layer,
      start,
      end,
      idx,
      owners
    };
  }
  return null;
}

function collectNotesForHoverTarget(target) {
  const doc = getActiveDoc();
  if (!doc || !target) return [];
  const allFns = buildDocumentFootnotes(doc);
  const allCms = buildDocumentComments(doc);
  const items = [];
  const seenKeys = new Set();

  const pushFn = (fn) => {
    if (!fn || !fn.note || !String(fn.note.text || "").trim()) return;
    const k = `fn:${fn.num}`;
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    items.push({
      kind: "note",
      num: fn.num,
      layer: fn.kind === "highlight" ? (fn.layer || "primary") : "sentence",
      snippet: fn.snippet || "",
      color: fn.color || "amber",
      text: fn.note.text
    });
  };

  const pushCm = (cm) => {
    if (!cm || !cm.comment || !String(cm.comment.text || "").trim()) return;
    const k = `cm:${cm.hlId}`;
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    items.push({
      kind: "comment",
      num: null,
      layer: cm.layer || "primary",
      snippet: cm.snippet || "",
      color: cm.color || "comment",
      text: cm.comment.text
    });
  };

  if (target.kind === "badge") {
    const match = allFns.find(f => f.num === target.num);
    if (match) pushFn(match);
  } else if (target.kind === "hl") {
    const fn = allFns.find(f => f.kind === "highlight" && f.hlId === target.hlId);
    if (fn) pushFn(fn);
    const cm = allCms.find(c => c.hlId === target.hlId);
    if (cm) pushCm(cm);
  } else if (target.kind === "sent") {
    const para = (doc.paragraphs || []).find(p => p.id === target.paraId);
    const sentIndices = new Set();
    if (target.idx !== null && Number.isFinite(target.idx)) sentIndices.add(target.idx);
    (target.owners || []).forEach(i => { if (Number.isFinite(i)) sentIndices.add(i); });

    if (para && target.start !== null && target.end !== null) {
      const overlappingHlIds = new Set(
        (para.highlights || [])
          .filter(h => (h.layer || "primary") === target.layer && h.end > target.start && h.start < target.end)
          .map(h => h.id)
      );
      allFns.forEach(fn => {
        if (fn.paraId === target.paraId && fn.kind === "highlight" && overlappingHlIds.has(fn.hlId)) {
          pushFn(fn);
        }
      });
      allCms.forEach(cm => {
        if (cm.paraId === target.paraId && overlappingHlIds.has(cm.hlId)) {
          pushCm(cm);
        }
      });
    }
    if (sentIndices.size > 0) {
      allFns.forEach(fn => {
        if (fn.paraId !== target.paraId) return;
        if (fn.kind === "sentence" && sentIndices.has(fn.sentIdx)) {
          pushFn(fn);
        } else if (fn.kind === "highlight" && fn.layer !== target.layer && sentIndices.has(fn.sentIdx)) {
          pushFn(fn);
        }
      });
    }
  }
  return items;
}

function showNoteHoverPopup(target, x, y) {
  const popup = document.getElementById("noteHoverPopup");
  if (!popup) return;
  const items = collectNotesForHoverTarget(target);
  if (!items.length) return;

  const titleLabel = items.length === 1
    ? (items[0].kind === "comment" ? "Study Comment" : `Editorial Note [${items[0].num}]`)
    : `${items.length} Notes on This Passage`;

  const bodyHtml = items.map(it => {
    const layerDisplay = it.layer === "primary" ? "原文" : (it.layer === "kakikudashi" ? "書き下し" : (it.layer === "english" ? "English" : "Sentence"));
    const badgeHtml = it.kind === "comment"
      ? `<span class="note-hover-num">💬 Comment</span>`
      : `<span class="note-hover-num">[${it.num}]</span>`;
    const termHtml = it.snippet
      ? `<span class="fn-term-chip hl-chip-${escapeHtml(it.color || 'amber')}">${escapeHtml(it.snippet)}</span>`
      : "";
    return `
      <div class="note-hover-item">
        <div class="note-hover-item-meta">
          ${badgeHtml}
          <span class="fn-layer-badge layer-${escapeHtml(it.layer)}">${layerDisplay}</span>
          ${termHtml}
        </div>
        <div class="note-hover-text">${escapeHtml(it.text)}</div>
      </div>
    `;
  }).join("");

  popup.innerHTML = `
    <div class="note-hover-head">
      <span>${titleLabel}</span>
      <button type="button" class="note-hover-close" onclick="hideNoteHoverPopup()" title="Close">✕</button>
    </div>
    <div class="note-hover-body">${bodyHtml}</div>
  `;

  popup.style.left = "0px";
  popup.style.top = "0px";
  popup.classList.add("open");
  popup.setAttribute("aria-hidden", "false");

  const pw = popup.offsetWidth || 360;
  const ph = popup.offsetHeight || 180;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 12;
  let left = x + 14;
  let top = y + 14;
  if (left + pw > vw - pad) left = Math.max(pad, x - pw - 14);
  if (top + ph > vh - pad) top = Math.max(pad, y - ph - 14);
  left = Math.max(pad, Math.min(vw - pw - pad, left));
  top = Math.max(pad, Math.min(vh - ph - pad, top));
  popup.style.left = `${Math.round(left)}px`;
  popup.style.top = `${Math.round(top)}px`;
}

function hideNoteHoverPopup() {
  if (noteHoverState.timer) { clearTimeout(noteHoverState.timer); noteHoverState.timer = null; }
  if (noteHoverState.hideTimer) { clearTimeout(noteHoverState.hideTimer); noteHoverState.hideTimer = null; }
  noteHoverState.targetEl = null;
  noteHoverState.targetKey = "";
  noteHoverState.overPopup = false;
  const popup = document.getElementById("noteHoverPopup");
  if (popup) {
    popup.classList.remove("open");
    popup.setAttribute("aria-hidden", "true");
  }
}

(function initNoteHoverListeners() {
  const isBlockingPopupOpen = () => Boolean(
    document.querySelector(".modal-backdrop.open")
    || (document.getElementById("popover") && document.getElementById("popover").classList.contains("open"))
    || (document.getElementById("hlToolbar") && document.getElementById("hlToolbar").classList.contains("open"))
  );

  document.addEventListener("mousemove", (ev) => {
    const popup = document.getElementById("noteHoverPopup");
    if (popup && popup.contains(ev.target)) {
      noteHoverState.overPopup = true;
      if (noteHoverState.hideTimer) { clearTimeout(noteHoverState.hideTimer); noteHoverState.hideTimer = null; }
      return;
    }
    noteHoverState.overPopup = false;

    if (ev.buttons !== 0 || isBlockingPopupOpen()) {
      if (noteHoverState.timer) { clearTimeout(noteHoverState.timer); noteHoverState.timer = null; }
      if (popup && popup.classList.contains("open") && isBlockingPopupOpen()) hideNoteHoverPopup();
      return;
    }

    const resolved = resolveHoverNoteTarget(ev.target);
    if (!resolved) {
      if (noteHoverState.timer) { clearTimeout(noteHoverState.timer); noteHoverState.timer = null; }
      noteHoverState.targetEl = null;
      noteHoverState.targetKey = "";
      if (popup && popup.classList.contains("open") && !noteHoverState.hideTimer) {
        noteHoverState.hideTimer = setTimeout(() => {
          noteHoverState.hideTimer = null;
          if (!noteHoverState.overPopup) hideNoteHoverPopup();
        }, 260);
      }
      return;
    }

    if (noteHoverState.hideTimer) { clearTimeout(noteHoverState.hideTimer); noteHoverState.hideTimer = null; }
    noteHoverState.x = ev.clientX;
    noteHoverState.y = ev.clientY;

    if (resolved.key !== noteHoverState.targetKey) {
      if (noteHoverState.timer) { clearTimeout(noteHoverState.timer); noteHoverState.timer = null; }
      noteHoverState.targetEl = resolved.el;
      noteHoverState.targetKey = resolved.key;
      noteHoverState.timer = setTimeout(() => {
        noteHoverState.timer = null;
        if (!isBlockingPopupOpen() && noteHoverState.targetKey === resolved.key && resolved.el.isConnected) {
          showNoteHoverPopup(resolved, noteHoverState.x, noteHoverState.y);
        }
      }, 2000);
    }
  }, { passive: true });

  document.addEventListener("mousedown", (ev) => {
    const popup = document.getElementById("noteHoverPopup");
    if (popup && popup.contains(ev.target)) return;
    hideNoteHoverPopup();
  });

  document.addEventListener("wheel", (ev) => {
    const popup = document.getElementById("noteHoverPopup");
    if (popup && popup.contains(ev.target)) return;
    hideNoteHoverPopup();
  }, { passive: true });
})();

document.addEventListener("click", (ev) => {
  const trigger = ev.target.closest("[data-pop]");
  const pop = document.getElementById("popover");
  if (trigger) {
    ev.stopPropagation();
    const entry = POPOVER_REGISTRY[trigger.getAttribute("data-pop")];
    if (!entry) return;
    if (entry.kind === "kun") showKunPopover(ev, entry);
    else if (entry.kind === "variant") showVariantPopover(ev, entry);
    return;
  }
  if (pop.classList.contains("open") && !pop.contains(ev.target)) closePopover();
});

function showKunPopover(ev, entry) {
  const pop = document.getElementById("popover");
  const encodedSig = encodeURIComponent(entry.sigKey);
  const encodedOpts = encodeURIComponent(JSON.stringify(entry.opts));
  const chips = entry.opts.map((opt, idx) =>
    `<button class="chip-opt ${idx === entry.chosenIdx ? 'selected' : ''}" onclick="selectKunOpt('${encodedSig}', '${encodedOpts}', ${idx})">${parseFurigana(escapeHtml(opt))} ${idx === entry.chosenIdx ? '✓' : ''}</button>`
  ).join("");

  pop.innerHTML = `
    <div class="popover-title">
      <span>訓読候補 Kun-Reading Selector</span>
      <span style="cursor:pointer" onclick="closePopover()">✕</span>
    </div>
    <div class="chip-options">${chips}</div>
    ${isScribe ? `
      <div class="popover-add">
        <input type="text" id="newKunInput" placeholder="Add reading, e.g. 来（きた）りき" onkeydown="if(event.key==='Enter'){event.preventDefault();addKunOpt('${encodedSig}','${encodedOpts}');}">
        <button class="btn btn-sm active" onclick="addKunOpt('${encodedSig}', '${encodedOpts}')">+ Add</button>
      </div>
    ` : `<div style="font-size:11.5px;color:var(--ink-muted);">Unlock editing to change active reading.</div>`}
  `;
  positionPopover(ev, pop);
}

function selectKunOpt(encodedSig, encodedOpts, idx) {
  if (!isScribe) return;
  const sigKey = decodeURIComponent(encodedSig);
  const opts = JSON.parse(decodeURIComponent(encodedOpts));
  state.kunSelections[sigKey] = { opts, idx };
  saveState();
  closePopover();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
}

function addKunOpt(encodedSig, encodedOpts) {
  const input = document.getElementById("newKunInput");
  const val = input ? input.value.trim() : "";
  if (!val) return;
  const sigKey = decodeURIComponent(encodedSig);
  const opts = JSON.parse(decodeURIComponent(encodedOpts));
  opts.push(val);
  state.kunSelections[sigKey] = { opts, idx: opts.length - 1 };
  saveState();
  closePopover();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
}

function showVariantPopover(ev, entry) {
  const pop = document.getElementById("popover");
  pop.innerHTML = `
    <div class="popover-title">
      <span>校異・伝本 Textual Apparatus</span>
      <span style="cursor:pointer" onclick="closePopover()">✕</span>
    </div>
    <div style="font-family:var(--font-jp);font-size:16px;font-weight:700;margin-bottom:6px;">底本表記：「${parseFurigana(escapeHtml(entry.surf))}」</div>
    <div style="line-height:1.55;color:var(--ink);">${escapeHtml(entry.note)}</div>
  `;
  positionPopover(ev, pop);
}

function positionPopover(ev, pop) {
  pop.classList.add("open");
  const cx = ev ? ev.clientX : window.innerWidth / 2;
  const cy = ev ? ev.clientY : window.innerHeight / 3;
  pop.style.left = Math.min(window.innerWidth - 375, Math.max(16, cx - 130)) + "px";
  pop.style.top = Math.min(window.innerHeight - 220, Math.max(16, cy + 14)) + "px";
}

function closePopover() {
  activePopoverHlId = null;
  document.getElementById("popover").classList.remove("open");
}

function adjustFontSize(delta) {
  jpFontSize = Math.min(26, Math.max(14, jpFontSize + delta));
  document.documentElement.style.setProperty("--jp-size", jpFontSize + "px");
  syncTypoSizeLabels();
  requestAnimationFrame(updateTategakiScrollCues);
  saveUiPreferences();
}

function adjustEnFontSize(delta) {
  enFontSize = Math.min(24, Math.max(12, enFontSize + delta));
  document.documentElement.style.setProperty("--en-size", enFontSize + "px");
  syncTypoSizeLabels();
  saveUiPreferences();
}

function adjustEditFontSize(delta) {
  editFontSize = Math.min(22, Math.max(11.5, editFontSize + delta));
  document.documentElement.style.setProperty("--edit-size", editFontSize + "px");
  syncTypoSizeLabels();
  saveUiPreferences();
}

function resetAllFontSizes() {
  jpFontSize = 19;
  enFontSize = 16;
  editFontSize = 14.5;
  document.documentElement.style.setProperty("--jp-size", jpFontSize + "px");
  document.documentElement.style.setProperty("--en-size", enFontSize + "px");
  document.documentElement.style.setProperty("--edit-size", editFontSize + "px");
  syncTypoSizeLabels();
  requestAnimationFrame(updateTategakiScrollCues);
  saveUiPreferences();
}

function toggleRole() {
  isScribe = !isScribe;
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  if (activeSelection) renderCompanionWindow();
  renderNotesRail();
}

function setBookmark(paraId) {
  const doc = getActiveDoc();
  if (!doc) return;
  const today = new Date().toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });
  doc.bookmarkAfterPara = doc.bookmarkAfterPara === paraId ? null : paraId;
  doc.bookmarkLabel = `Bookmarked ${today}`;
  saveState(activeDocId);
  renderPrimaryStage();
}

function toggleWitnessDrawer() {
  const el = document.getElementById("witnessDrawer");
  if (el) el.classList.toggle("open");
}

function toggleSidebar() {
  document.getElementById("sidebar").classList.toggle("collapsed");
  syncTopbarControls();
  requestAnimationFrame(updateTategakiScrollCues);
  saveUiPreferences();
}

function resetDemoData() {
  if (!confirm("Restore the starter sample library? Any unsaved custom texts or edits not backed up to JSON will be replaced.")) return;
  state = buildDefaultState();
  activeDocId = state.corpus[0].id;
  activeSelection = null;
  stageView = "primary";
  flushLocalStateSaveNow();
  closeCompanionWindow();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  syncNativeWindowSubtitle();
  saveUiPreferences();
}

// ============================================================================
// 10. RAW TEXT FEED MODAL, NEW TEXT MODAL & EDIT INFO MODAL
// ============================================================================

let rawModalLayer = "primary";
let rawModalDrafts = {};
let rawModalStyle = "kanbun";

function getDocRawTextForLayer(doc, layer) {
  const paras = (doc.paragraphs || []).map(p => {
    if (layer === "primary") return (p.primaryText || "").trim();
    if (layer === "kakikudashi") return (p.kakikudashiText || "").trim();
    return (p.englishText || "").trim();
  });
  while (paras.length > 0 && paras[paras.length - 1] === "") paras.pop();
  return paras.join("\n\n");
}

let rawPdfDrawerOpen = false;
let rawPdfStatusMsg = "";
let rawModalPendingNotes = { primary: [], kakikudashi: [], english: [] };

function setRawPdfStatus(msg) {
  rawPdfStatusMsg = String(msg || "");
  renderRawTextModal();
}

function setRawModalPendingPdfNotes(layer, buckets, appendMode) {
  if (!rawModalPendingNotes[layer]) rawModalPendingNotes[layer] = [];
  if (appendMode) {
    rawModalPendingNotes[layer].push(...(buckets || []));
  } else {
    rawModalPendingNotes[layer] = Array.isArray(buckets) ? buckets.slice() : [];
  }
}

function clearRawModalPendingPdfNotes(layer) {
  rawModalPendingNotes[layer] = [];
  renderRawTextModal();
}

function toggleRawPdfDrawer() {
  const ta = document.getElementById("rawTextArea");
  if (ta) rawModalDrafts[rawModalLayer] = ta.value;
  rawPdfDrawerOpen = !rawPdfDrawerOpen;
  if (rawPdfDrawerOpen && typeof ensureAiConfigLoaded === "function") {
    ensureAiConfigLoaded(false).then(() => renderRawTextModal());
  }
  renderRawTextModal();
}

function openRawTextModal(explicitLayer) {
  flushAnyPendingDankuEdits();
  const doc = getActiveDoc();
  if (!doc) return;
  rawModalStyle = doc.primaryStyle || "kanbun";
  rawModalDrafts = {
    primary: getDocRawTextForLayer(doc, "primary"),
    kakikudashi: getDocRawTextForLayer(doc, "kakikudashi"),
    english: getDocRawTextForLayer(doc, "english")
  };
  rawModalPendingNotes = { primary: [], kakikudashi: [], english: [] };
  rawPdfStatusMsg = "";
  rawModalLayer = explicitLayer || (stageView === "kakikudashi" ? "kakikudashi" : "primary");
  renderRawTextModal();
  document.getElementById("rawTextModal").classList.add("open");
}

function closeRawTextModal() {
  if (typeof aiState !== "undefined" && aiState.pdfExtracting) return;
  document.getElementById("rawTextModal").classList.remove("open");
}

function switchRawTextLayer(layer) {
  const ta = document.getElementById("rawTextArea");
  if (ta) rawModalDrafts[rawModalLayer] = ta.value;
  rawModalLayer = layer;
  renderRawTextModal();
}

function splitRawChunks(str) {
  const trimmed = (str || "").trim();
  if (!trimmed) return [];
  return trimmed.split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);
}

function computeRawStatsText(layer, val) {
  const chunks = splitRawChunks(val);
  if (chunks.length === 0) return "Empty (0 paragraphs)";
  if (layer === "english") {
    const words = chunks.join(" ").split(/\s+/).filter(Boolean).length;
    return `${chunks.length} paragraph${chunks.length === 1 ? "" : "s"} · ${words} words`;
  }
  const sents = chunks.reduce((sum, c) => sum + splitByMaru(c).length, 0);
  return `${chunks.length} paragraph${chunks.length === 1 ? "" : "s"} · ${sents} 「。」 sentence${sents === 1 ? "" : "s"}`;
}

function updateRawTextStats() {
  const ta = document.getElementById("rawTextArea");
  if (!ta) return;
  rawModalDrafts[rawModalLayer] = ta.value;
  const el = document.getElementById("rawStatsLabel");
  if (el) el.textContent = computeRawStatsText(rawModalLayer, ta.value);
}

function clearRawTextLayer() {
  const ta = document.getElementById("rawTextArea");
  if (!ta) return;
  ta.value = "";
  rawModalDrafts[rawModalLayer] = "";
  rawModalPendingNotes[rawModalLayer] = [];
  updateRawTextStats();
  ta.focus();
}

function mergeRawLineBreaks() {
  const ta = document.getElementById("rawTextArea");
  if (!ta) return;
  const joiner = rawModalLayer === "english" ? " " : "";
  const cleaned = ta.value
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n+/)
    .map(p => p.split("\n").map(l => l.trim()).filter(Boolean).join(joiner))
    .filter(Boolean)
    .join("\n\n");
  ta.value = cleaned;
  rawModalDrafts[rawModalLayer] = cleaned;
  updateRawTextStats();
}

function renderRawPdfDrawerHtml(layer, currentVal) {
  if (!rawPdfDrawerOpen || !isScribe || typeof aiState === "undefined") return "";
  const info = aiState.pdfInfo;
  const opts = aiState.pdfOpts || {};
  const prov = typeof getActiveProviderInfo === "function" ? getActiveProviderInfo() : { name: "AI", selectedModel: "" };
  const extracting = Boolean(aiState.pdfExtracting);
  const layerLabel = layer === "kakikudashi" ? "書き下し" : (layer === "english" ? "English" : "原文");
  const hasExisting = Boolean(String(currentVal || "").trim());
  const insertMode = (opts.rawInsertMode === "append" && hasExisting) ? "append" : "replace";

  return `
    <div class="raw-pdf-drawer" id="rawPdfExtractDrawer">
      <div class="raw-pdf-file-row">
        <div style="min-width:0;">
          <div style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            ${info ? escapeHtml(info.filename) : "Extract directly into this " + layerLabel + " field from a PDF"}
          </div>
          <div style="font-size:11px;color:var(--ink-muted);">
            ${info ? `${info.pageCount} pages · ${escapeHtml(prov.name)} (${escapeHtml(prov.selectedModel)})` : `Choose a PDF to transcribe with ${escapeHtml(prov.name)} (${escapeHtml(prov.selectedModel)})`}
          </div>
        </div>
        <button type="button" class="btn btn-sm" onclick="choosePdfForRawModal()" ${extracting ? "disabled" : ""}>${info ? "Change PDF…" : "Choose PDF…"}</button>
      </div>
      ${info ? `
        <div class="pdf-opts-row" style="margin-top:8px;">
          <span style="font-size:11.5px;color:var(--ink-muted);">All ${info.pageCount} page${info.pageCount === 1 ? "" : "s"} (1 page at a time)</span>
          ${layer !== "english" ? `<label class="pdf-opt-chk"><input type="checkbox" id="rawPdfOptFurigana" ${opts.keepFurigana ? "checked" : ""} onchange="onRawPdfOptionChanged()"> Keep Furigana</label>` : ""}
          <label class="pdf-opt-chk is-highlight" title="Extract headnotes, footnotes, or commentary from the PDF and attach them to this layer when you click Apply Changes">
            <input type="checkbox" id="rawPdfOptMapNotes" ${opts.mapNotes ? "checked" : ""} onchange="onRawPdfOptionChanged()">
            <span>Map PDF Notes to Text</span>
          </label>
          ${hasExisting ? `
            <select id="rawPdfInsertModeSel" class="pdf-dest-select" style="flex:0 0 auto;height:25px;font-size:11.5px;" onchange="onRawPdfOptionChanged()" title="Whether to replace or append to existing text in this tab">
              <option value="replace" ${insertMode === "replace" ? "selected" : ""}>Replace current text</option>
              <option value="append" ${insertMode === "append" ? "selected" : ""}>Append to current text</option>
            </select>
          ` : ""}
        </div>
        <div class="pdf-custom-prompt-wrap" style="margin-top:8px;">
          <div class="pdf-custom-prompt-head">
            <label for="rawPdfCustomPromptTa"><strong>Custom Prompt / Instructions</strong> <span style="font-weight:400;color:var(--ink-faint);">(optional)</span></label>
            ${opts.customPrompt ? `<button type="button" class="ai-link-btn" onclick="clearRawPdfCustomPrompt()">Clear</button>` : ""}
          </div>
          <textarea id="rawPdfCustomPromptTa" class="pdf-custom-prompt-ta" rows="2" placeholder="e.g. Skip modern translation at the bottom; keep historical kana orthography; preserve collation variants as {{base|variant}}…" oninput="onRawPdfOptionChanged()" ${extracting ? "disabled" : ""}>${escapeHtml(opts.customPrompt || "")}</textarea>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;">
          <span style="font-size:11.5px;color:var(--accent);font-weight:500;">${escapeHtml(rawPdfStatusMsg || "")}</span>
          <span style="display:inline-flex;gap:6px;align-items:center;">
            ${extracting ? `<button type="button" class="btn btn-sm" style="color:var(--scribe);border-color:#daa298;" onclick="stopPdfAiExtraction()">■ Stop</button>` : ""}
            ${(!extracting && aiState.rawPdfResume && aiState.rawPdfResume.path === info.path && aiState.rawPdfResume.layer === layer && aiState.rawPdfResume.pageNum > 1 && aiState.rawPdfResume.pageNum <= info.pageCount) ? `<button type="button" class="btn btn-sm" onclick="runRawModalPdfExtraction('${layer}', ${aiState.rawPdfResume.pageNum})">↻ Resume from p. ${aiState.rawPdfResume.pageNum}</button>` : ""}
            <button type="button" class="btn btn-sm active" onclick="runRawModalPdfExtraction('${layer}')" ${extracting ? "disabled" : ""}>
              ${extracting ? "Extracting…" : `✦ Extract into ${layerLabel}`}
            </button>
          </span>
        </div>
      ` : ""}
    </div>
  `;
}

function renderRawTextModal() {
  const doc = getActiveDoc();
  if (!doc) return;
  const val = rawModalDrafts[rawModalLayer] || "";
  const placeholderMap = {
    primary: "Paste raw 原文 text here. Leave a blank line between paragraphs. Every 「。」 becomes a clickable sentence.",
    kakikudashi: "Paste 書き下し (Kakikudashi) here with blank lines between paragraphs, or leave empty if not needed.",
    english: "Paste or edit the English translation here. Leave a blank line between paragraphs."
  };
  const pendingCount = (rawModalPendingNotes[rawModalLayer] || []).reduce((s, b) => s + (b.notes ? b.notes.length : 0), 0);
  const layerLabel = rawModalLayer === "kakikudashi" ? "書き下し" : (rawModalLayer === "english" ? "English" : "原文");

  document.getElementById("rawModalTitle").textContent = `Raw Text — ${doc.title.split("—")[0].trim()}`;

  document.getElementById("rawModalBody").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div class="seg-control primary-picker">
          <button class="${rawModalLayer === 'primary' ? 'active' : ''}" onclick="switchRawTextLayer('primary')">原文</button>
          <button class="${rawModalLayer === 'kakikudashi' ? 'active' : ''}" onclick="switchRawTextLayer('kakikudashi')">書き下し</button>
          <button class="${rawModalLayer === 'english' ? 'active' : ''}" onclick="switchRawTextLayer('english')">English</button>
        </div>
      </div>
      <span id="rawStatsLabel" style="font-size:12px;font-weight:600;color:var(--accent);">${computeRawStatsText(rawModalLayer, val)}</span>
    </div>
    <div style="font-size:12px;color:var(--ink-muted);line-height:1.5;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <span>Separate paragraphs with a <strong>blank line</strong>. Switch tabs above to paste, extract from PDF, or clear layers before clicking Apply.</span>
      <span style="display:inline-flex;gap:5px;flex-wrap:wrap;">
        ${isScribe ? `<button type="button" class="btn btn-sm raw-pdf-toggle-btn ${rawPdfDrawerOpen ? 'active' : ''}" onclick="toggleRawPdfDrawer()" title="Use AI to extract text &amp; notes from a PDF directly into this ${layerLabel} field">✦ Extract from PDF</button>
        <button type="button" class="btn btn-sm" onclick="mergeRawLineBreaks()" title="Join single line breaks inside paragraphs while keeping blank lines as paragraph breaks">↩ Merge Line Breaks</button>
        <button type="button" class="btn btn-sm" style="color:var(--scribe);border-color:#daa298;" onclick="clearRawTextLayer()" title="Clear all text in this tab">🧹 Clear This Layer</button>` : ""}
      </span>
    </div>
    ${renderRawPdfDrawerHtml(rawModalLayer, val)}
    ${pendingCount > 0 ? `
      <div class="raw-pdf-notes-banner">
        <span><strong>${pendingCount}</strong> mapped PDF note${pendingCount === 1 ? "" : "s"} queued for <strong>${layerLabel}</strong> — will attach on Apply Changes.</span>
        <button type="button" class="ai-link-btn" onclick="clearRawModalPendingPdfNotes('${rawModalLayer}')">Discard Notes</button>
      </div>
    ` : ""}
    <textarea id="rawTextArea" style="min-height:${rawPdfDrawerOpen ? '200px' : '285px'};font-family:${rawModalLayer === 'english' ? 'var(--font-en)' : 'var(--font-jp)'};font-size:${rawModalLayer === 'english' ? '15px' : '15.5px'};" placeholder="${escapeHtml(placeholderMap[rawModalLayer])}" oninput="updateRawTextStats()" ${!isScribe ? 'readonly' : ''}>${escapeHtml(val)}</textarea>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <span style="font-size:11.5px;color:var(--ink-muted);">Editorial notes and mapped spans on unchanged sentences are preserved automatically.</span>
      <span style="display:inline-flex;gap:8px;">
        <button class="btn" onclick="closeRawTextModal()">Cancel</button>
        ${isScribe ? `<button class="btn active" onclick="applyRawTextModal()">Apply Changes</button>` : ""}
      </span>
    </div>
  `;
}

function applyRawTextModal() {
  const doc = getActiveDoc();
  if (!doc) return;
  pushUndoSnapshot("Feed / Edit Raw Text");
  const ta = document.getElementById("rawTextArea");
  if (ta) rawModalDrafts[rawModalLayer] = ta.value;

  const primChunks = splitRawChunks(rawModalDrafts.primary);
  const kkChunks = splitRawChunks(rawModalDrafts.kakikudashi);
  const enChunks = splitRawChunks(rawModalDrafts.english);

  const maxLen = Math.max(1, primChunks.length, kkChunks.length, enChunks.length);
  const oldParas = doc.paragraphs || [];
  const getLayerRawText = (pObj, layer) => layer === "kakikudashi"
    ? (pObj.kakikudashiText || "")
    : (layer === "english" ? (pObj.englishText || "") : (pObj.primaryText || ""));

  // Pool all existing highlights & notes across paragraphs so splitting/merging paragraphs never loses notes.
  const oldHighlightsPool = [];
  oldParas.forEach((op, origParaIdx) => {
    (op.highlights || []).forEach(h => {
      const layer = h.layer || "primary";
      const origRaw = getLayerRawText(op, layer);
      const snap = (h.snapshot && String(h.snapshot).trim())
        ? h.snapshot
        : ((typeof h.start === "number" && typeof h.end === "number" && h.end > h.start) ? origRaw.slice(h.start, h.end) : "");
      oldHighlightsPool.push({
        hl: JSON.parse(JSON.stringify(h)),
        origParaIdx,
        layer,
        snap
      });
    });
  });

  const nextParas = [];
  for (let i = 0; i < maxLen; i++) {
    const existing = oldParas[i];
    const pId = existing ? existing.id : `p${i + 1}`;
    const pLabel = existing ? existing.label : `第${i + 1}段`;
    const newPrim = primChunks[i] || "";
    const newKk = kkChunks[i] || "";
    const newEn = enChunks[i] || "";

    const oldPrimUnits = existing ? splitByMaru(existing.primaryText) : [];
    const newPrimUnits = splitByMaru(newPrim);
    const sentMeta = existing
      ? reconcileMetaBySimilarity(oldPrimUnits, newPrimUnits, existing.sentMeta || [])
      : newPrimUnits.map(() => ({ kkRanges: [], enRanges: [], notes: [] }));

    while (sentMeta.length < newPrimUnits.length) {
      sentMeta.push({ kkRanges: [], enRanges: [], notes: [] });
    }

    const pObj = {
      id: pId,
      label: pLabel,
      primaryText: newPrim,
      kakikudashiText: newKk,
      englishText: newEn,
      sentMeta,
      highlights: []
    };
    syncLayerSnapshots(pObj, "kakikudashi");
    syncLayerSnapshots(pObj, "english");
    nextParas.push(pObj);
  }

  // Relocate every existing highlight/note to its matching paragraph & offset after paragraphing edits.
  const searchCursors = new Map();
  const locateInPara = (pIdx, layer, snap, preferredStart) => {
    const raw = getLayerRawText(nextParas[pIdx], layer);
    if (!raw || !snap) return null;
    const cursorKey = `${pIdx}:${layer}`;
    const curPos = searchCursors.get(cursorKey) || 0;
    if (typeof preferredStart === "number" && preferredStart >= 0 && raw.slice(preferredStart, preferredStart + snap.length) === snap) {
      searchCursors.set(cursorKey, preferredStart + snap.length);
      return { start: preferredStart, end: preferredStart + snap.length };
    }
    const nearIdx = raw.indexOf(snap, curPos);
    if (nearIdx >= 0) {
      searchCursors.set(cursorKey, nearIdx + snap.length);
      return { start: nearIdx, end: nearIdx + snap.length };
    }
    const anyIdx = raw.indexOf(snap);
    if (anyIdx >= 0) {
      return { start: anyIdx, end: anyIdx + snap.length };
    }
    if (typeof findRawSpanForSurface === "function") {
      const isEn = layer === "english";
      const sp = findRawSpanForSurface(raw, snap, curPos, raw.length, isEn)
        || findRawSpanForSurface(raw, snap, 0, raw.length, isEn);
      if (sp && sp.end > sp.start) {
        searchCursors.set(cursorKey, sp.end);
        return sp;
      }
    }
    return null;
  };

  oldHighlightsPool.forEach(({ hl, origParaIdx, layer, snap }) => {
    let placed = false;
    if (snap) {
      if (origParaIdx < nextParas.length) {
        const hit = locateInPara(origParaIdx, layer, snap, hl.start);
        if (hit) {
          hl.start = hit.start;
          hl.end = hit.end;
          hl.snapshot = getLayerRawText(nextParas[origParaIdx], layer).slice(hit.start, hit.end);
          nextParas[origParaIdx].highlights.push(hl);
          placed = true;
        }
      }
      if (!placed) {
        for (let pi = 0; pi < nextParas.length; pi++) {
          if (pi === origParaIdx) continue;
          const hit = locateInPara(pi, layer, snap, null);
          if (hit) {
            hl.start = hit.start;
            hl.end = hit.end;
            hl.snapshot = getLayerRawText(nextParas[pi], layer).slice(hit.start, hit.end);
            nextParas[pi].highlights.push(hl);
            placed = true;
            break;
          }
        }
      }
    }
    if (!placed && (hl.note || hl.comment)) {
      const fallbackIdx = Math.min(origParaIdx, nextParas.length - 1);
      nextParas[fallbackIdx].highlights.push(hl);
    }
  });

  nextParas.forEach(pObj => syncHighlightSnapshots(pObj));

  // Attach any mapped PDF notes extracted inside the Raw Text modal to their exact target layer.
  let attachedPdfNotes = 0;
  if (typeof attachExtractedPdfNotesToParagraph === "function") {
    ["primary", "kakikudashi", "english"].forEach(layer => {
      const buckets = rawModalPendingNotes[layer] || [];
      buckets.forEach(b => {
        if (!b || !Array.isArray(b.notes) || !b.notes.length) return;
        const targetP = nextParas[Math.min(Math.max(0, b.paraIdx || 0), nextParas.length - 1)];
        if (targetP) {
          attachedPdfNotes += attachExtractedPdfNotesToParagraph(targetP, b.notes, layer);
        }
      });
    });
  }
  rawModalPendingNotes = { primary: [], kakikudashi: [], english: [] };
  rawPdfStatusMsg = "";

  doc.primaryStyle = rawModalStyle;
  doc.hasKakikudashi = kkChunks.length > 0;
  doc._explicitHasKk = true;
  if (!doc.hasKakikudashi && stageView === "kakikudashi") stageView = "primary";
  else if (rawModalLayer === "kakikudashi" && doc.hasKakikudashi) stageView = "kakikudashi";
  else if (rawModalLayer === "english" && typeof showEnglishProductPane !== "undefined" && !showEnglishProductPane && enChunks.length > 0) {
    showEnglishProductPane = true;
  }
  doc.paragraphs = nextParas;
  activeSelection = null;

  saveState(doc.id);
  closeRawTextModal();
  closeCompanionWindow();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  if (attachedPdfNotes > 0) {
    setNotesRailTab("notes");
    renderNotesRail();
  }
}

let newDocDrafts = { primary: "", kakikudashi: "", english: "" };
let newDocActiveTab = "primary";
let editingInfoDocId = null;

function buildFolderDatalistHtml(datalistId) {
  const opts = getAllLibraryFolderPaths().map(p => `<option value="${escapeHtml(p)}"></option>`).join("");
  return `<datalist id="${datalistId}">${opts}</datalist>`;
}

function openNewDocModal(prefillFolder) {
  if (!isScribe) return;
  newDocDrafts = { primary: "", kakikudashi: "", english: "" };
  newDocActiveTab = "primary";
  const activeDoc = getActiveDoc();
  const initialFolder = typeof prefillFolder === "string" ? prefillFolder : (activeDoc && activeDoc.folder ? activeDoc.folder : "");
  document.getElementById("newDocModalBody").innerHTML = `
    ${buildFolderDatalistHtml("nd_folder_list")}
    <div style="display:grid;grid-template-columns:130px 1fr;gap:8px;align-items:center;font-size:12.5px;">
      <label><strong>Title</strong></label>
      <input id="nd_title" type="text" placeholder="e.g. 上巻　序" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>Folder</strong></label>
      <input id="nd_folder" list="nd_folder_list" type="text" value="${escapeHtml(initialFolder)}" placeholder="e.g. 日本霊異記 or 物語/伊勢物語 (leave blank for top level)" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>Author / Date</strong></label>
      <input id="nd_author" type="text" placeholder="e.g. 景戒 Kyōkai (early 9th c.)" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>書き下し</strong></label>
      <div>
        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12px;">
          <input type="checkbox" id="nd_has_kk" checked onchange="renderNewDocTabs()">
          Include 書き下し layer
        </label>
      </div>
      <label><strong>Source Info</strong></label>
      <input id="nd_meta" type="text" placeholder="Edition, manuscript witness, or citation..." style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
    </div>
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <span style="font-size:12px;font-weight:700;">Initial Raw Text (blank line separates paragraphs):</span>
        <div class="seg-control primary-picker" id="nd_tabs"></div>
      </div>
      <textarea id="nd_text" style="min-height:150px;" oninput="newDocDrafts[newDocActiveTab]=this.value" placeholder="Paste text here..."></textarea>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn" onclick="importMarkdownFromNewDocModal()" title="Create a new text directly from a Markdown (.md) file">Import .md File…</button>
      <div style="display:flex;gap:8px;">
        <button class="btn" onclick="closeNewDocModal()">Cancel</button>
        <button class="btn active" onclick="createNewDocFromModal()">Create Text</button>
      </div>
    </div>
  `;
  renderNewDocTabs();
  document.getElementById("newDocModal").classList.add("open");
  setTimeout(() => {
    const titleEl = document.getElementById("nd_title");
    if (titleEl) titleEl.focus();
  }, 30);
}

function switchNewDocTab(tab) {
  const ta = document.getElementById("nd_text");
  if (ta) newDocDrafts[newDocActiveTab] = ta.value;
  newDocActiveTab = tab;
  renderNewDocTabs();
}

function renderNewDocTabs() {
  const hasKk = document.getElementById("nd_has_kk").checked;
  if (!hasKk && newDocActiveTab === "kakikudashi") newDocActiveTab = "primary";

  const tabsHost = document.getElementById("nd_tabs");
  tabsHost.innerHTML = `
    <button type="button" class="${newDocActiveTab === 'primary' ? 'active' : ''}" onclick="switchNewDocTab('primary')">原文</button>
    ${hasKk ? `<button type="button" class="${newDocActiveTab === 'kakikudashi' ? 'active' : ''}" onclick="switchNewDocTab('kakikudashi')">書き下し</button>` : ""}
    <button type="button" class="${newDocActiveTab === 'english' ? 'active' : ''}" onclick="switchNewDocTab('english')">English</button>
  `;

  const ta = document.getElementById("nd_text");
  if (ta) {
    ta.value = newDocDrafts[newDocActiveTab] || "";
    ta.style.fontFamily = newDocActiveTab === "english" ? "var(--font-en)" : "var(--font-jp)";
    ta.placeholder = newDocActiveTab === "english"
      ? "Paste English translation draft here (blank line between paragraphs)..."
      : (newDocActiveTab === "primary"
          ? "Paste 原文 text here (blank line between paragraphs)..."
          : "Paste 書き下し here (blank line between paragraphs)...");
  }
}

function closeNewDocModal() {
  document.getElementById("newDocModal").classList.remove("open");
}

async function importMarkdownFromNewDocModal() {
  const folderEl = document.getElementById("nd_folder");
  const chosenFolder = folderEl ? normalizeFolderPath(folderEl.value || "") : "";
  closeNewDocModal();
  if (typeof triggerImportMarkdown === "function") {
    await triggerImportMarkdown(chosenFolder);
  }
}

function createNewDocFromModal() {
  const ta = document.getElementById("nd_text");
  if (ta) newDocDrafts[newDocActiveTab] = ta.value;

  const folder = normalizeFolderPath(document.getElementById("nd_folder").value || "");
  const title = (document.getElementById("nd_title").value || "").trim();
  const author = (document.getElementById("nd_author").value || "").trim();
  const primaryStyle = "kanbun";
  const hasKakikudashi = document.getElementById("nd_has_kk").checked;
  const metadata = (document.getElementById("nd_meta").value || "").trim();

  if (!title) {
    alert("Please enter a Title.");
    return;
  }

  let rawId = "doc_" + Date.now().toString(36);
  while (state.corpus.some(d => d.id === rawId)) {
    rawId = "doc_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 10000).toString(36);
  }

  const primChunks = splitRawChunks(newDocDrafts.primary);
  const kkChunks = hasKakikudashi ? splitRawChunks(newDocDrafts.kakikudashi) : [];
  const enChunks = splitRawChunks(newDocDrafts.english);
  const maxLen = Math.max(1, primChunks.length, kkChunks.length, enChunks.length);

  const paragraphs = [];
  for (let i = 0; i < maxLen; i++) {
    const pText = primChunks[i] || "";
    const kkText = kkChunks[i] || "";
    const pUnits = splitByMaru(pText);
    const sentMeta = [];
    for (let s = 0; s < pUnits.length; s++) {
      sentMeta.push({ kkRanges: [], enRanges: [], notes: [] });
    }
    paragraphs.push({
      id: `p${i + 1}`,
      label: `第${i + 1}段`,
      primaryText: pText,
      kakikudashiText: kkText,
      englishText: enChunks[i] || "",
      sentMeta
    });
  }

  const newDoc = normalizeDocSchema({
    id: rawId,
    orderIndex: state.corpus.length + 1,
    folder,
    collection: folder,
    title,
    author,
    primaryStyle,
    hasKakikudashi,
    bookmarkAfterPara: null,
    bookmarkLabel: "",
    metadata,
    paragraphs
  });

  if (folder) {
    ensureLibraryFolderRecorded(folder);
    folder.split("/").forEach((_, idx, arr) => collapsedLibraryFolders.delete(arr.slice(0, idx + 1).join("/")));
  }

  const existingIdx = state.corpus.findIndex(d => d.id === rawId);
  if (existingIdx >= 0) state.corpus[existingIdx] = newDoc;
  else state.corpus.push(newDoc);

  activeDocId = rawId;
  activeSelection = null;
  stageView = "primary";

  flushLocalStateSaveNow();
  closeNewDocModal();
  closeCompanionWindow();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  syncNativeWindowSubtitle();
  saveUiPreferences();
}

function openEditDocInfoModal(targetId) {
  if (!isScribe) return;
  const doc = targetId ? state.corpus.find(d => d.id === targetId) : getActiveDoc();
  if (!doc) return;
  editingInfoDocId = doc.id;
  document.getElementById("editDocInfoTitle").textContent = `Edit Text Title & Info — ${doc.id}`;
  document.getElementById("editDocInfoBody").innerHTML = `
    ${buildFolderDatalistHtml("ed_folder_list")}
    <div style="display:grid;grid-template-columns:120px 1fr;gap:8px;align-items:center;font-size:12.5px;">
      <label><strong>ID</strong></label>
      <div style="font-family:ui-monospace,SFMono-Regular,monospace;color:var(--ink-muted);padding:4px 2px;">${escapeHtml(doc.id)}</div>
      <label><strong>Folder</strong></label>
      <input id="ed_folder" list="ed_folder_list" type="text" value="${escapeHtml(doc.folder || '')}" placeholder="e.g. 日本霊異記 or 物語/伊勢物語 (leave blank for top level)" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>Title</strong></label>
      <input id="ed_title" type="text" value="${escapeHtml(doc.title || '')}" placeholder="e.g. 上巻　序" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>Author / Date</strong></label>
      <input id="ed_author" type="text" value="${escapeHtml(doc.author || '')}" style="padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      <label><strong>書き下し</strong></label>
      <div>
        <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12px;">
          <input type="checkbox" id="ed_has_kk" ${doc.hasKakikudashi ? 'checked' : ''}>
          Include 書き下し layer
        </label>
      </div>
      <label><strong>Attachments</strong></label>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="font-size:12px;color:var(--ink-muted);">${Array.isArray(doc.witnesses) && doc.witnesses.length ? `${doc.witnesses.length} attached file(s)` : 'None attached yet'}</span>
        <button type="button" class="btn btn-sm" onclick="openManageSourcesModal('${escapeHtml(doc.id).replace(/'/g, "\\'")}')">Manage Attachments…</button>
        <button type="button" class="btn btn-sm" onclick="revealDocSourcesInFinder('${escapeHtml(doc.id).replace(/'/g, "\\'")}')">Show in Finder</button>
      </div>
      <label style="align-self:start;padding-top:6px;"><strong>Source Info</strong></label>
      <textarea id="ed_meta" style="min-height:95px;font-family:var(--font-ui);font-size:13px;line-height:1.5;" placeholder="Edition, manuscript witness, or citation...">${escapeHtml(doc.metadata || '')}</textarea>
    </div>
    <div style="font-size:11.5px;color:var(--ink-muted);">Tip: Use <code>/</code> in Folder to create nested subfolders (for example, <code>日本霊異記/上巻</code>).</div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
      ${state.corpus.length > 1
        ? `<button class="btn" style="color:var(--scribe);border-color:#daa298;" onclick="deleteDocFromEditModal()">🗑 Delete Text</button>`
        : `<span></span>`}
      <span style="display:inline-flex;gap:8px;">
        <button class="btn" onclick="closeEditDocInfoModal()">Cancel</button>
        <button class="btn active" onclick="saveEditDocInfoModal()">Save</button>
      </span>
    </div>
  `;
  document.getElementById("editDocInfoModal").classList.add("open");
}

function closeEditDocInfoModal() {
  editingInfoDocId = null;
  document.getElementById("editDocInfoModal").classList.remove("open");
}

function deleteDocFromEditModal() {
  const doc = editingInfoDocId ? state.corpus.find(d => d.id === editingInfoDocId) : null;
  if (!doc || state.corpus.length <= 1) return;
  if (!confirm(`Delete "${doc.title}" from your local library?`)) return;
  state.corpus = state.corpus.filter(d => d.id !== doc.id);
  if (activeDocId === doc.id) {
    activeDocId = state.corpus[0].id;
    activeSelection = null;
    stageView = "primary";
    closeCompanionWindow();
  }
  flushLocalStateSaveNow();
  closeEditDocInfoModal();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  syncNativeWindowSubtitle();
  saveUiPreferences();
}

function saveEditDocInfoModal() {
  const doc = editingInfoDocId ? state.corpus.find(d => d.id === editingInfoDocId) : getActiveDoc();
  if (!doc) return;
  const title = (document.getElementById("ed_title").value || "").trim();
  if (!title) {
    alert("Title cannot be empty.");
    return;
  }
  const folder = normalizeFolderPath(document.getElementById("ed_folder").value || "");
  const pathChanged = (doc.folder || "") !== folder || (doc.title || "") !== title;
  if (doc.id === activeDocId) pushUndoSnapshot("Edit text info");
  doc.folder = folder;
  doc.collection = folder;
  doc.title = title;
  doc.author = (document.getElementById("ed_author").value || "").trim();
  doc.hasKakikudashi = document.getElementById("ed_has_kk").checked;
  doc._explicitHasKk = true;
  doc.metadata = (document.getElementById("ed_meta").value || "").trim();
  if (folder) {
    ensureLibraryFolderRecorded(folder);
    folder.split("/").forEach((_, idx, arr) => collapsedLibraryFolders.delete(arr.slice(0, idx + 1).join("/")));
  }
  if (doc.id === activeDocId && !doc.hasKakikudashi && stageView === "kakikudashi") stageView = "primary";

  saveState(doc.id);
  if (pathChanged && typeof relocateDocSourcesInFinderIfNeeded === "function") {
    relocateDocSourcesInFinderIfNeeded(doc);
  }
  closeEditDocInfoModal();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
  syncNativeWindowSubtitle();
}

// ============================================================================
// 11. BOOTSTRAP
// ============================================================================

async function bootWorkbench() {
  if (nativeBridge.isAvailable) {
    try {
      const boot = await nativeBridge.loadBootData();
      if (boot) {
        const loadedState = parseStateJsonOrDefault(boot.stateJson);
        if (loadedState) {
          state = loadedState;
          activeDocId = state.corpus[0].id;
        } else if (boot.stateFileExists) {
          let backupName = "";
          try {
            const bk = await nativeBridge.invoke("backupCorruptState");
            backupName = (bk && bk.backupName) || "";
          } catch (_) {}
          alert(
            "Your saved workbench_state.json could not be read cleanly.\n\n"
            + (backupName ? `A copy was preserved as ${backupName} in your local data folder. ` : "")
            + "Use Export ▾ → Reveal Local Data Folder to inspect or restore a backup from Backups/."
          );
        } else {
          persistStateNow();
        }
        if (boot.prefsJson) {
          applySavedPreferences(boot.prefsJson);
        }
      }
    } catch (err) {
      console.error("Native boot load failed, using default starter state:", err);
    }
  } else {
    const fallbackState = parseStateJsonOrDefault(localStorage.getItem(FALLBACK_STORAGE_KEY));
    if (fallbackState) {
      state = fallbackState;
      activeDocId = state.corpus[0].id;
    }
    applySavedPreferences(localStorage.getItem(FALLBACK_PREFS_KEY));
  }

  if (!state.corpus.some(d => d.id === activeDocId) && state.corpus.length > 0) {
    activeDocId = state.corpus[0].id;
  }

  if (typeof initSourceLibrarySystem === "function") {
    initSourceLibrarySystem();
  }
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  syncNativeWindowSubtitle();
  initStaticPanelResizers();
}

function attachDragResizer(handleEl, opts) {
  if (!handleEl || handleEl.dataset.resizerBound) return;
  handleEl.dataset.resizerBound = "1";

  handleEl.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startY = ev.clientY;
    const startVal = opts.getStart();
    handleEl.classList.add("is-dragging");
    document.body.classList.add("is-resizing-panel");
    document.body.style.cursor = opts.cursor || "col-resize";

    const onMove = (moveEv) => {
      const dx = moveEv.clientX - startX;
      const dy = moveEv.clientY - startY;
      opts.onDrag(startVal, dx, dy);
    };
    const onUp = () => {
      handleEl.classList.remove("is-dragging");
      document.body.classList.remove("is-resizing-panel");
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      saveUiPreferences();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  handleEl.addEventListener("dblclick", () => {
    if (opts.onReset) {
      opts.onReset();
      applyPanelSizes();
      saveUiPreferences();
    }
  });
}

function bindEnglishPaneResizer() {
  const handle = document.getElementById("englishPaneResizer");
  const pane = document.getElementById("englishProductPane");
  const host = document.getElementById("primaryCanvasHost");
  if (!handle || !pane || !host) return;
  attachDragResizer(handle, {
    cursor: "col-resize",
    getStart: () => pane.getBoundingClientRect().width,
    onDrag: (startW, dx) => {
      const maxW = Math.max(260, Math.round(host.getBoundingClientRect().width * 0.76));
      const next = Math.round(Math.min(maxW, Math.max(220, startW - dx)));
      panelSizes.englishPaneWidth = next;
      applyPanelSizes();
    },
    onReset: () => { panelSizes.englishPaneWidth = null; }
  });
}

function initStaticPanelResizers() {
  const sbHandle = document.getElementById("sidebarResizer");
  const sb = document.getElementById("sidebar");
  if (sbHandle && sb) {
    attachDragResizer(sbHandle, {
      cursor: "col-resize",
      getStart: () => sb.getBoundingClientRect().width,
      onDrag: (startW, dx) => {
        panelSizes.sidebarWidth = Math.round(Math.min(520, Math.max(180, startW + dx)));
        applyPanelSizes();
      },
      onReset: () => { panelSizes.sidebarWidth = null; }
    });
  }

  const nrHandle = document.getElementById("notesRailResizer");
  const nr = document.getElementById("notesRail");
  if (nrHandle && nr) {
    attachDragResizer(nrHandle, {
      cursor: "col-resize",
      getStart: () => nr.getBoundingClientRect().width,
      onDrag: (startW, dx) => {
        panelSizes.notesRailWidth = Math.round(Math.min(680, Math.max(220, startW - dx)));
        applyPanelSizes();
      },
      onReset: () => { panelSizes.notesRailWidth = null; }
    });
  }

  const cwHandle = document.getElementById("cwDockResizer");
  const cw = document.getElementById("companionWindow");
  const stage = document.getElementById("stageBody");
  if (cwHandle && cw && stage) {
    attachDragResizer(cwHandle, {
      cursor: "move",
      getStart: () => {
        const r = cw.getBoundingClientRect();
        return windowMode === "left" ? r.width : r.height;
      },
      onDrag: (startVal, dx, dy) => {
        const sr = stage.getBoundingClientRect();
        if (windowMode === "left") {
          document.body.style.cursor = "col-resize";
          const maxW = Math.max(340, Math.round(sr.width * 0.78));
          panelSizes.cwLeftWidth = Math.round(Math.min(maxW, Math.max(300, startVal + dx)));
        } else if (windowMode === "bottom") {
          document.body.style.cursor = "row-resize";
          const maxH = Math.max(220, Math.round(sr.height * 0.78));
          panelSizes.cwBottomHeight = Math.round(Math.min(maxH, Math.max(180, startVal - dy)));
        }
        applyPanelSizes();
      },
      onReset: () => {
        if (windowMode === "left") panelSizes.cwLeftWidth = null;
        else if (windowMode === "bottom") panelSizes.cwBottomHeight = null;
      }
    });
  }

  const aiHandle = document.getElementById("aiAgentResizer");
  const aiRail = document.getElementById("aiAgentRail");
  if (aiHandle && aiRail) {
    attachDragResizer(aiHandle, {
      cursor: "col-resize",
      getStart: () => aiRail.getBoundingClientRect().width,
      onDrag: (startW, dx) => {
        panelSizes.aiRailWidth = Math.round(Math.min(680, Math.max(270, startW - dx)));
        applyPanelSizes();
      },
      onReset: () => { panelSizes.aiRailWidth = null; }
    });
  }

  syncNotesResizerVisibility();
  initFramelessWindowDrag();
}

function initFramelessWindowDrag() {
  if (!nativeBridge.isAvailable) return;
  const dragZones = document.querySelectorAll("header.topbar, .sidebar-header");
  const interactiveSel = "button, a, input, select, textarea, label, .seg-control, .topbar-dropdown";

  dragZones.forEach((zone) => {
    if (!zone || zone.dataset.winDragBound) return;
    zone.dataset.winDragBound = "1";

    zone.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || ev.detail > 1) return;
      if (ev.target && ev.target.closest && ev.target.closest(interactiveSel)) return;
      nativeBridge.invoke("startWindowDrag");
    });

    zone.addEventListener("dblclick", (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest(interactiveSel)) return;
      nativeBridge.invoke("zoomWindow");
    });
  });
}

bootWorkbench();
