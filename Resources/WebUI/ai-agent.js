// ============================================================================
// MULTI-PROVIDER IN-APP AI AGENT, PDF EXTRACTOR, EDIT REMINDER & RUN UNDO
// ============================================================================

const aiState = {
  panelOpen: false,
  running: false,
  abortRequested: false,
  autoAllowEdits: false,
  allowRemainingInCurrentRun: false,
  configLoaded: false,
  activeProvider: "gemini",
  customBaseURL: "http://localhost:11434/v1",
  antigravityPath: "",
  antigravityDetectedPath: "",
  providers: [],
  fetchedModelsByProvider: {}, // providerId -> string[] (persisted across config reloads)
  openModelPicker: null, // { scope: 'settings' | 'agent', providerId: string, filter: string, liveCount: number | null }
  messages: [], // UI transcript: { id, role, text, toolLogs: [], runId, modelBadge }
  conversationHistory: [], // API turns: { role, text }
  runCheckpoints: {}, // runId -> { id, label, timestamp, beforeStateJson, beforeActiveDocId, edits: [], reverted: false }
  latestEditableRunId: null,
  // PDF extraction modal state
  pdfInfo: null,
  pdfExtracting: false,
  pdfExtractedDraft: null,
  pdfOpts: {
    startPage: 1,
    endPage: 3,
    keepFurigana: true,
    mapNotes: false,
    destTarget: "",
    destLayer: "primary",
    customPrompt: ""
  },
  // Pending edit confirmation promise resolver
  pendingConfirmResolver: null
};

// ============================================================================
// 1. CONFIG & KEYCHAIN MANAGEMENT
// ============================================================================

async function ensureAiConfigLoaded(force) {
  if (!nativeBridge.isAvailable) return;
  if (aiState.configLoaded && !force) return;
  try {
    const cfg = await nativeBridge.invoke("aiGetConfig");
    applyAiConfigPayload(cfg);
  } catch (err) {
    console.warn("Failed to load AI config:", err);
  }
}

function applyAiConfigPayload(cfg) {
  if (!cfg || typeof cfg !== "object") return;
  if (cfg.activeProvider) aiState.activeProvider = cfg.activeProvider;
  if (typeof cfg.customBaseURL === "string") aiState.customBaseURL = cfg.customBaseURL;
  if (typeof cfg.antigravityPath === "string") aiState.antigravityPath = cfg.antigravityPath;
  if (typeof cfg.antigravityDetectedPath === "string") aiState.antigravityDetectedPath = cfg.antigravityDetectedPath;
  if (Array.isArray(cfg.providers)) {
    aiState.providers = cfg.providers.map(p => {
      const live = aiState.fetchedModelsByProvider[p.id];
      if (Array.isArray(live) && live.length) {
        return { ...p, presetModels: Array.from(new Set([...live, ...(p.presetModels || [])])) };
      }
      return p;
    });
  }
  aiState.configLoaded = true;
  renderAiAgentHeaderControls();
}

function getActiveProviderInfo() {
  return aiState.providers.find(p => p.id === aiState.activeProvider) || aiState.providers[0] || {
    id: "gemini",
    name: "Google Gemini",
    requiresKey: true,
    hasKey: false,
    selectedModel: "gemini-3.6-flash",
    presetModels: ["gemini-3.6-flash"],
    supportsVision: true
  };
}

function setAutoAllowAiEdits(val) {
  aiState.autoAllowEdits = Boolean(val);
  if (typeof saveUiPreferences === "function") saveUiPreferences();
  renderAiAgentHeaderControls();
  if (document.getElementById("settingsModal") && document.getElementById("settingsModal").classList.contains("open")) {
    if (typeof renderSettingsModalBody === "function") renderSettingsModalBody();
  }
  if (document.getElementById("sidebarSettingsMenu") && document.getElementById("sidebarSettingsMenu").classList.contains("open")) {
    if (typeof renderSidebarSettingsMenu === "function") renderSidebarSettingsMenu();
  }
}

async function onChangeAiProvider(providerId) {
  aiState.activeProvider = providerId;
  if (nativeBridge.isAvailable) {
    const cfg = await nativeBridge.invoke("aiUpdatePrefs", { activeProvider: providerId });
    applyAiConfigPayload(cfg);
  }
  if (document.getElementById("settingsModal") && document.getElementById("settingsModal").classList.contains("open")) {
    if (typeof renderSettingsModalBody === "function") renderSettingsModalBody();
  }
}

async function onChangeAiModel(providerId, modelStr) {
  const clean = String(modelStr || "").trim();
  if (!clean) return;
  if (nativeBridge.isAvailable) {
    const cfg = await nativeBridge.invoke("aiUpdatePrefs", { provider: providerId, model: clean });
    applyAiConfigPayload(cfg);
  }
}

async function saveAiProviderKeyFromSettings(providerId) {
  const keyInp = document.getElementById(`ai_key_inp_${providerId}`);
  const modelInp = document.getElementById(`ai_model_inp_${providerId}`);
  const customUrlInp = document.getElementById("ai_custom_url_inp");
  const agyPathInp = document.getElementById("ai_antigravity_path_inp");
  const cliPathInp = document.getElementById(`ai_cli_path_inp_${providerId}`);
  const statusEl = document.getElementById(`ai_key_status_${providerId}`);

  const rawKey = keyInp ? keyInp.value.trim() : "";
  const modelVal = modelInp ? modelInp.value.trim() : "";
  const customBaseURL = customUrlInp ? customUrlInp.value.trim() : undefined;
  const antigravityPath = agyPathInp ? agyPathInp.value.trim() : undefined;
  const cliPath = cliPathInp ? cliPathInp.value.trim() : undefined;

  if (!nativeBridge.isAvailable) return;
  try {
    let cfg;
    if (rawKey) {
      cfg = await nativeBridge.invoke("aiSaveKey", {
        provider: providerId,
        key: rawKey,
        model: modelVal || undefined,
        customBaseURL,
        antigravityPath
      });
      if (keyInp) keyInp.value = "";
    } else {
      cfg = await nativeBridge.invoke("aiUpdatePrefs", {
        provider: providerId,
        model: modelVal || undefined,
        customBaseURL,
        antigravityPath,
        cliPath
      });
    }
    applyAiConfigPayload(cfg);
    if (typeof renderSettingsModalBody === "function") renderSettingsModalBody();
    if (statusEl) statusEl.textContent = "Saved";
  } catch (err) {
    alert("Could not save AI settings: " + (err.message || err));
  }
}

async function clearAiProviderKeyFromSettings(providerId) {
  if (!nativeBridge.isAvailable) return;
  const cfg = await nativeBridge.invoke("aiDeleteKey", { provider: providerId });
  applyAiConfigPayload(cfg);
  if (typeof renderSettingsModalBody === "function") renderSettingsModalBody();
}

function getModelsForProvider(providerId) {
  const p = aiState.providers.find(x => x.id === providerId);
  const live = aiState.fetchedModelsByProvider[providerId] || [];
  const presets = (p && Array.isArray(p.presetModels)) ? p.presetModels : [];
  const selected = (p && p.selectedModel) ? [p.selectedModel] : [];
  return Array.from(new Set([...live, ...presets, ...selected].filter(Boolean)));
}

function ensureGlobalModelDropdownEl() {
  let dd = document.getElementById("aiGlobalModelDropdown");
  if (!dd) {
    dd = document.createElement("div");
    dd.id = "aiGlobalModelDropdown";
    dd.className = "ai-model-dropdown";
    document.body.appendChild(dd);
  }
  return dd;
}

window.openAiModelPicker = function(scope, providerId, ev) {
  if (ev) ev.stopPropagation();
  const live = aiState.fetchedModelsByProvider[providerId];
  aiState.openModelPicker = {
    scope,
    providerId,
    filter: "",
    liveCount: Array.isArray(live) && live.length ? live.length : null
  };
  renderOpenAiModelPickerDropdown();
};

window.toggleAiModelPicker = function(scope, providerId, ev) {
  if (ev) ev.stopPropagation();
  if (aiState.openModelPicker && aiState.openModelPicker.scope === scope && aiState.openModelPicker.providerId === providerId) {
    closeAiModelPicker();
    return;
  }
  openAiModelPicker(scope, providerId, ev);
};

window.filterAiModelPicker = function(scope, providerId, queryStr) {
  const live = aiState.fetchedModelsByProvider[providerId];
  aiState.openModelPicker = {
    scope,
    providerId,
    filter: String(queryStr || "").trim().toLowerCase(),
    liveCount: Array.isArray(live) && live.length ? live.length : null
  };
  renderOpenAiModelPickerDropdown();
};

window.closeAiModelPicker = function() {
  aiState.openModelPicker = null;
  const dd = document.getElementById("aiGlobalModelDropdown");
  if (dd) {
    dd.classList.remove("open");
    dd.innerHTML = "";
  }
};

window.pickAiModelFromDropdown = async function(scope, providerId, modelId, ev) {
  if (ev) ev.stopPropagation();
  closeAiModelPicker();
  const p = aiState.providers.find(x => x.id === providerId);
  if (p) p.selectedModel = modelId;
  const inp = scope === "settings"
    ? document.getElementById(`ai_model_inp_${providerId}`)
    : document.getElementById("aiAgentModelInput");
  if (inp) inp.value = modelId;
  await onChangeAiModel(providerId, modelId);
  if (scope === "settings" && typeof renderSettingsModalBody === "function") {
    renderSettingsModalBody();
  }
};

function renderOpenAiModelPickerDropdown() {
  const dd = ensureGlobalModelDropdownEl();
  const st = aiState.openModelPicker;
  if (!st) {
    dd.classList.remove("open");
    return;
  }
  const anchor = st.scope === "settings"
    ? document.getElementById(`ai_model_combo_${st.providerId}`)
    : document.getElementById("aiAgentModelCombo");
  if (!anchor) {
    dd.classList.remove("open");
    return;
  }

  const p = aiState.providers.find(x => x.id === st.providerId);
  const currentModel = (p && p.selectedModel) || "";
  const allModels = getModelsForProvider(st.providerId);
  const filtered = st.filter
    ? allModels.filter(m => m.toLowerCase().includes(st.filter))
    : allModels;

  const headerText = st.liveCount
    ? `${st.liveCount} live models from API${st.filter ? ` · ${filtered.length} matching` : ""}`
    : `Preset models (${filtered.length}) · click Models to fetch live list`;

  const itemsHtml = filtered.length
    ? filtered.map(m => {
        const active = m === currentModel;
        const safeP = escapeHtml(st.providerId).replace(/'/g, "\\'");
        const safeM = escapeHtml(m).replace(/'/g, "\\'");
        return `<button type="button" class="ai-model-dd-item ${active ? "active" : ""}" onmousedown="event.preventDefault();" onclick="pickAiModelFromDropdown('${st.scope}', '${safeP}', '${safeM}', event)"><span>${escapeHtml(m)}</span>${active ? `<span class="ai-model-dd-check">${UI_ICONS.check}</span>` : ""}</button>`;
      }).join("")
    : `<div class="ai-model-dd-empty">No matching models — you can still type any custom model ID and press Save.</div>`;

  dd.innerHTML = `<div class="ai-model-dd-head">${escapeHtml(headerText)}</div><div class="ai-model-dd-list">${itemsHtml}</div>`;
  dd.classList.add("open");

  const rect = anchor.getBoundingClientRect();
  const ddWidth = Math.max(250, Math.min(340, rect.width + 48));
  const left = Math.max(10, Math.min(window.innerWidth - ddWidth - 10, rect.left));
  const spaceBelow = window.innerHeight - rect.bottom - 14;
  const spaceAbove = rect.top - 14;
  dd.style.width = ddWidth + "px";
  dd.style.left = left + "px";
  if (spaceBelow >= 170 || spaceBelow >= spaceAbove) {
    dd.style.top = (rect.bottom + 4) + "px";
    dd.style.bottom = "auto";
    dd.style.maxHeight = Math.min(280, Math.max(140, spaceBelow)) + "px";
  } else {
    dd.style.top = "auto";
    dd.style.bottom = (window.innerHeight - rect.top + 4) + "px";
    dd.style.maxHeight = Math.min(280, Math.max(140, spaceAbove)) + "px";
  }
}

document.addEventListener("mousedown", (ev) => {
  if (!aiState.openModelPicker) return;
  if (ev.target && ev.target.closest && ev.target.closest(".ai-model-combo, #aiGlobalModelDropdown, .ai-fetch-models-btn")) return;
  closeAiModelPicker();
});

window.addEventListener("resize", () => {
  if (aiState.openModelPicker) renderOpenAiModelPickerDropdown();
});

async function fetchLiveModelsForProvider(providerId, btnEl) {
  if (!nativeBridge.isAvailable) return;
  const origText = btnEl ? btnEl.textContent : "";
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "Fetching…"; }
  try {
    // If the user pasted a key into the input box but hasn't clicked Save yet, save it automatically first
    const keyInp = document.getElementById(`ai_key_inp_${providerId}`);
    const customUrlInp = document.getElementById("ai_custom_url_inp");
    const typedKey = keyInp ? keyInp.value.trim() : "";
    if (typedKey) {
      const savedCfg = await nativeBridge.invoke("aiSaveKey", {
        provider: providerId,
        key: typedKey,
        customBaseURL: customUrlInp ? customUrlInp.value.trim() : undefined
      });
      if (keyInp) keyInp.value = "";
      applyAiConfigPayload(savedCfg);
    }

    const res = await nativeBridge.invoke("aiFetchModels", { provider: providerId });
    if (res && Array.isArray(res.models) && res.models.length) {
      aiState.fetchedModelsByProvider[providerId] = res.models;
      const p = aiState.providers.find(x => x.id === providerId);
      if (p) {
        p.presetModels = Array.from(new Set([...res.models, ...(p.presetModels || [])]));
      }
      renderAiAgentHeaderControls();
      if (typeof renderSettingsModalBody === "function") renderSettingsModalBody();
      // Immediately open the scrollable model picker so the user sees the fetched list
      openAiModelPicker("settings", providerId);
    } else {
      alert("No models were returned by this provider.");
    }
  } catch (err) {
    alert("Could not fetch live models: " + (err.message || err));
  } finally {
    const freshBtn = btnEl && btnEl.isConnected ? btnEl : null;
    if (freshBtn) { freshBtn.disabled = false; freshBtn.textContent = origText || "Models"; }
  }
}

// ============================================================================
// 2. EDIT CONFIRMATION POP-UP & VS CODE-STYLE RUN CHECKPOINT UNDO
// ============================================================================

function beginAiRunCheckpoint(label) {
  const runId = "airun_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
  aiState.allowRemainingInCurrentRun = false;
  const beforeDocs = {};
  (state.corpus || []).forEach(d => { beforeDocs[d.id] = JSON.stringify(d); });
  aiState.runCheckpoints[runId] = {
    id: runId,
    label: label || "AI Run",
    timestamp: Date.now(),
    beforeDocs,
    touchedBeforeDocs: {},
    touchedAfterDocs: {},
    createdDocIds: [],
    beforeActiveDocId: activeDocId,
    edits: [],
    reverted: false
  };
  return runId;
}

function finalizeAiRunCheckpoint(runId) {
  const cp = aiState.runCheckpoints[runId];
  if (!cp) return;
  if (cp.edits.length === 0) {
    delete aiState.runCheckpoints[runId];
    return;
  }
  const curById = {};
  (state.corpus || []).forEach(d => { curById[d.id] = JSON.stringify(d); });
  Object.keys(curById).forEach(id => {
    if (!(id in cp.beforeDocs)) {
      cp.createdDocIds.push(id);
      cp.touchedAfterDocs[id] = curById[id];
    } else if (curById[id] !== cp.beforeDocs[id]) {
      cp.touchedBeforeDocs[id] = cp.beforeDocs[id];
      cp.touchedAfterDocs[id] = curById[id];
    }
  });
  Object.keys(cp.beforeDocs).forEach(id => {
    if (!(id in curById)) {
      cp.touchedBeforeDocs[id] = cp.beforeDocs[id];
    }
  });
  cp.beforeDocs = null;

  aiState.latestEditableRunId = runId;
  renderAiRunUndoBanner();
  renderAiAgentTranscript();
}

window.undoAiRunChanges = function(runId) {
  const targetId = runId || aiState.latestEditableRunId;
  if (!targetId || !aiState.runCheckpoints[targetId]) return;
  const cp = aiState.runCheckpoints[targetId];
  if (cp.reverted) return;

  const modifiedSince = [];
  Object.keys(cp.touchedAfterDocs || {}).forEach(id => {
    const cur = (state.corpus || []).find(d => d.id === id);
    if (cur && JSON.stringify(cur) !== cp.touchedAfterDocs[id]) {
      modifiedSince.push((cur.title || id).split("—")[0].trim());
    }
  });
  if (modifiedSince.length > 0) {
    const ok = confirm(
      `You have edited ${modifiedSince.join(", ")} since this AI run finished.\n\nReverting will discard your later changes to those document(s) only (all other texts in your library stay untouched). Continue?`
    );
    if (!ok) return;
  }

  if (typeof pushUndoSnapshot === "function") {
    pushUndoSnapshot("Revert AI run", "");
  }

  if (Array.isArray(cp.createdDocIds) && cp.createdDocIds.length > 0) {
    const createdSet = new Set(cp.createdDocIds);
    state.corpus = (state.corpus || []).filter(d => !createdSet.has(d.id));
  }

  Object.keys(cp.touchedBeforeDocs || {}).forEach(id => {
    try {
      const restoredDoc = normalizeDocSchema(JSON.parse(cp.touchedBeforeDocs[id]));
      const idx = (state.corpus || []).findIndex(d => d.id === id);
      if (idx >= 0) {
        carryMemosOver(state.corpus[idx], restoredDoc);
        state.corpus[idx] = restoredDoc;
      }
      else state.corpus.push(restoredDoc);
    } catch (_) {}
  });

  if (!state.corpus.some(d => d.id === activeDocId)) {
    if (cp.beforeActiveDocId && state.corpus.some(d => d.id === cp.beforeActiveDocId)) {
      activeDocId = cp.beforeActiveDocId;
    } else if (state.corpus[0]) {
      activeDocId = state.corpus[0].id;
    }
  }

  cp.reverted = true;
  if (aiState.latestEditableRunId === targetId) {
    aiState.latestEditableRunId = null;
  }

  if (activeSelection) {
    const curDoc = getActiveDoc();
    if (!curDoc || !curDoc.paragraphs.some(p => p.id === activeSelection.paraId)) {
      activeSelection = null;
      const cw = document.getElementById("companionWindow");
      if (cw) cw.classList.remove("open");
    }
  }

  flushLocalStateSaveNow();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  if (activeSelection) renderCompanionWindow();
  renderNotesRail();
  renderAiRunUndoBanner();
  renderAiAgentTranscript();
};

window.dismissAiRunUndoBanner = function() {
  aiState.latestEditableRunId = null;
  renderAiRunUndoBanner();
};

function renderAiRunUndoBanner() {
  const bar = document.getElementById("aiRunUndoBar");
  if (!bar) return;
  const runId = aiState.latestEditableRunId;
  const cp = runId ? aiState.runCheckpoints[runId] : null;
  if (!cp || cp.reverted || cp.edits.length === 0) {
    bar.classList.remove("open");
    bar.innerHTML = "";
    return;
  }
  const count = cp.edits.length;
  const summary = cp.edits[cp.edits.length - 1].summary || cp.label;
  bar.innerHTML = `
    <div class="ai-undo-bar-left">
      <span class="ai-sparkle-dot">${UI_ICONS.ai}</span>
      <span><strong>AI edited ${count} ${count === 1 ? "item" : "items"}</strong> in this run (${escapeHtml(summary)})</span>
    </div>
    <div class="ai-undo-bar-actions">
      <button type="button" class="ai-undo-btn" onclick="undoAiRunChanges('${escapeHtml(cp.id)}')">${UI_ICONS.undo} Undo All Changes in Run</button>
      <button type="button" class="ai-keep-btn" onclick="dismissAiRunUndoBanner()">Keep</button>
    </div>
  `;
  bar.classList.add("open");
}

function requestAiEditPermission({ title, targetLabel, beforePreview, afterPreview }) {
  if (aiState.autoAllowEdits || aiState.allowRemainingInCurrentRun) {
    return Promise.resolve(true);
  }
  const modal = document.getElementById("aiEditConfirmModal");
  const body = document.getElementById("aiEditConfirmBody");
  if (!modal || !body) {
    return Promise.resolve(confirm(`${title}\n\nTarget: ${targetLabel}\n\nAllow AI to edit this text?`));
  }

  const trimPrev = (s) => {
    const str = String(s || "").trim();
    if (!str) return "(empty)";
    return str.length > 420 ? str.slice(0, 420) + "…" : str;
  };

  body.innerHTML = `
    <div style="font-size:13px;line-height:1.55;color:var(--ink);">
      The AI agent is requesting permission to modify text in your workspace:
    </div>
    <div class="ai-confirm-meta">
      <div><strong>Action:</strong> ${escapeHtml(title || "Edit text")}</div>
      <div><strong>Target:</strong> ${escapeHtml(targetLabel || "Active document")}</div>
    </div>
    <div class="ai-confirm-diff">
      <div class="ai-diff-col is-before">
        <div class="ai-diff-head">Current</div>
        <div class="ai-diff-text">${escapeHtml(trimPrev(beforePreview))}</div>
      </div>
      <div class="ai-diff-col is-after">
        <div class="ai-diff-head">Proposed by AI</div>
        <div class="ai-diff-text">${escapeHtml(trimPrev(afterPreview))}</div>
      </div>
    </div>
    <label class="ai-confirm-auto-row">
      <input type="checkbox" id="aiConfirmAutoAllowChk" ${aiState.autoAllowEdits ? "checked" : ""}>
      <span>Automatically allow AI edits without reminders (can be changed anytime in Settings)</span>
    </label>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
      <button type="button" class="btn" onclick="resolveAiEditConfirmation('cancel')">Cancel</button>
      <button type="button" class="btn" onclick="resolveAiEditConfirmation('run')">Allow All in This Run</button>
      <button type="button" class="btn btn-primary" onclick="resolveAiEditConfirmation('once')">Allow Edit</button>
    </div>
  `;
  modal.classList.add("open");

  return new Promise((resolve) => {
    aiState.pendingConfirmResolver = resolve;
  });
}

window.resolveAiEditConfirmation = function(decision) {
  const chk = document.getElementById("aiConfirmAutoAllowChk");
  if (chk && chk.checked && decision !== "cancel") {
    setAutoAllowAiEdits(true);
  }
  if (decision === "run") {
    aiState.allowRemainingInCurrentRun = true;
  }
  const modal = document.getElementById("aiEditConfirmModal");
  if (modal) modal.classList.remove("open");
  const resolver = aiState.pendingConfirmResolver;
  aiState.pendingConfirmResolver = null;
  if (resolver) resolver(decision !== "cancel");
};

// ============================================================================
// 3. SYSTEM PROMPT & AGENT TOOLS (FULL APP + MDICT AWARENESS)
// ============================================================================

function buildWorkbenchSystemPrompt() {
  const doc = getActiveDoc();
  let activeContext = "No document currently open.";
  if (doc) {
    let selInfo = "None (user is viewing the full document).";
    if (activeSelection) {
      const para = doc.paragraphs.find(p => p.id === activeSelection.paraId);
      if (para) {
        const { units, meta } = getParaUnitsAndMeta(para);
        const u = units[activeSelection.idx];
        const m = meta[activeSelection.idx];
        const kkTxt = ((m && m.kkRanges) || []).map(r => (para.kakikudashiText || "").slice(r.start, r.end)).join(" … ");
        const enTxt = ((m && m.enRanges) || []).map(r => (para.englishText || "").slice(r.start, r.end)).join(" … ");
        selInfo = `Paragraph "${para.id}", Sentence index ${activeSelection.idx}:\n  原文: ${u ? u.text : ""}\n  書き下し: ${kkTxt || "(empty)"}\n  English: ${enTxt || "(empty)"}`;
      }
    }
    activeContext = [
      `Active Document ID: "${doc.id}"`,
      `Title: "${doc.title}"`,
      `Folder: "${doc.folder || "(root)"}"`,
      `Author: "${doc.author || ""}"`,
      `Has 書き下し Layer Enabled: ${Boolean(doc.hasKakikudashi)}`,
      `Paragraph Count: ${doc.paragraphs.length}`,
      `Active Selected Sentence: ${selInfo}`
    ].join("\n");
  }

  return `You are the built-in philological AI scholar and workspace agent inside **Classical Japanese Workbench** (a native macOS application for reading, parsing, annotating, and translating premodern Japanese & Kanbun texts: setsuwa, nikki, monogatari, waka, kambun prefaces, engi, etc.).

### 1. Complete Knowledge of Classical Japanese Workbench Architecture
- **Library Tree**: Texts live in nested folders (e.g., "日本霊異記" or "日本霊異記/上巻"). Each document has \`id\`, \`title\`, \`folder\`, \`author\`, \`metadata\` (source/witness details), \`hasKakikudashi\` (boolean), and \`paragraphs[]\`.
- **Three-Layer Text Pipeline**:
  1. \`primaryText\` (**原文**): Rendered vertically (*tategaki*, right-to-left). Automatically splits into numbered sentences on \`。\` (\`sentIdx\` is 0-based within each paragraph \`paraId\`).
  2. \`kakikudashiText\` (**書き下し**, optional): Rendered vertically when \`hasKakikudashi\` is true. Can be edited per-sentence or per-paragraph.
  3. \`englishText\` (**English Translation**): Scholarly English prose aligned to sentences/paragraphs.
- **Inline Philological Markup Syntax** (supported in \`primaryText\` and \`kakikudashiText\`):
  - **Furigana / Ruby**: \`漢字（ふりがな）\` or \`漢字(ふりがな)\` immediately after the kanji compound (e.g., \`日本（にほん）霊異記（りょういき）\`). When furigana applies only to part of a consecutive kanji run (or to a mixed kanji+kana span), place \`｜\` right before the ruby base (e.g., \`二百三十六｜歳（さい）\`, \`比丘｜斎食（さいじき）\`).
  - **Kanbun 返り点 (Kaeriten)**: Place \`^レ\`, \`^一\`, \`^二\`, \`^三\`, \`^四\`, \`^上\`, \`^中\`, \`^下\`, \`^甲\`, \`^乙\`, \`^丙\`, \`^丁\`, \`^天\`, \`^地\`, \`^人\`, or compound marks like \`^一レ\`, \`^上レ\` (or Unicode Kanbun marks \`㆑\`–\`㆟\`) immediately after the kanji (rendered at its bottom-left).
  - **Kanbun 送り仮名 (Okurigana)**: Place \`_カタカナ\` (or \`_ひらがな\`), e.g. \`_ズ\`, \`_テ\`, \`_ナリ\`, \`_ク\`, immediately after the kanji (rendered at its bottom-right). Kaeriten and okurigana can combine in either order on the same kanji, e.g., \`不_ズ^レ知_ラ\` or \`不^レ_ズ知_ラ\`.
  - **Kun-reading alternatives**: \`[[reading1|reading2]]\` (e.g., \`[[イニシヘ|ムカシ]]\`).
  - **Textual / Witness Variants**: \`{{base text|witness or collation note}}\` (e.g., \`{{諸楽|興福寺本「平城」}}\`).
  - **Inline Warichū (割注 / double-column split notes)**: \`((right-column|left-column))\` or \`((auto-split))\` (e.g., \`((［考］恐有|脱字))\` or \`((［考］燒|恐悅))\`). Boxed sigla like \`［考］\`, \`［校］\`, \`［注］\` inside \`((...))\` automatically render with a square frame. Never put 割注 in plain single parentheses \`（...）\`.
- **Annotations**:
  - **Notes (\`kind: "note"\`)**: Formal scholarly footnotes exported sequentially into Word (\`.docx\`) and Markdown (\`.md\`).
  - **Comments (\`kind: "comment"\`)**: Personal study memos excluded from exports.
- **Built-in Offline MDict Dictionaries**: You can query the user's local Japanese dictionaries (*Nihon Kokugo Daijiten*, *Kōjien*, *Daijirin*, *Digital Daijisen*, *Kanken Kanji Jiten*, etc.) via \`lookup_dictionary\`. Always look up Classical Japanese vocabulary or kanji readings when helpful!

### 2. Current Workspace State
${activeContext}

### 3. Tool-Calling Protocol
Whenever you need to inspect texts, query dictionaries, or edit/create content in the app, emit one or more \`<tool_call>\` blocks containing valid JSON:
<tool_call>
{"tool": "TOOL_NAME", "args": { ... }}
</tool_call>

Available tools:
1. \`get_workspace_overview\` — args: \`{}\`
   Lists all folders and documents in the Library.
2. \`read_document\` — args: \`{"docId": "optional (defaults to active doc)"}\`
   Returns full paragraphs, \`paraId\`, 0-based \`sentIdx\` sentences of 原文, mapped 書き下し, English, notes, and comments. Always call \`read_document\` before editing a document if you haven't seen its exact \`paraId\` and text yet!
3. \`lookup_dictionary\` — args: \`{"query": "headword (kana or kanji)"}\`
   Looks up \`query\` in the user's local offline MDict dictionaries and returns definitions.
4. \`update_sentence\` — args: \`{"docId": "optional", "paraId": "p1", "sentIdx": 0, "primary": "optional new 原文 sentence", "kakikudashi": "optional 書き下し for this sentence", "english": "optional English translation for this sentence"}\`
   Updates a specific sentence's layers and automatically maintains character span mappings.
5. \`update_paragraph\` — args: \`{"docId": "optional", "paraId": "p1", "primaryText": "optional", "kakikudashiText": "optional", "englishText": "optional"}\`
   Updates full paragraph text layers (and automatically links 1-to-1 sentence spans when sentence counts match on \`。\`).
6. \`add_note\` — args: \`{"docId": "optional", "paraId": "p1", "sentIdx": 0, "kind": "note" | "comment", "text": "footnote or comment content"}\`
   Attaches an editorial footnote (\`"note"\`) or study comment (\`"comment"\`) to a sentence.
7. \`create_document\` — args: \`{"title": "Title", "folder": "optional folder path", "author": "optional", "metadata": "optional", "hasKakikudashi": false, "paragraphs": [{"primaryText": "...", "kakikudashiText": "", "englishText": ""}]}\`
   Creates a new document in the Library and selects it.
8. \`update_document_info\` — args: \`{"docId": "optional", "title": "optional", "folder": "optional", "author": "optional", "metadata": "optional", "hasKakikudashi": true}\`
   Updates document metadata or enables/disables the 書き下し layer.
9. \`map_layer_spans\` — args: \`{"docId": "optional", "paraId": "p1", "layer": "kakikudashi" | "english", "mappings": [{"sentIdx": 0, "text": "exact substring from that paragraph's existing kakikudashiText or englishText"}]}\`
   Non-destructively links each 原文 sentence (\`sentIdx\`) to its corresponding substring inside the EXISTING \`kakikudashiText\` or \`englishText\` WITHOUT modifying the text or disturbing pinned PDF notes/highlights. Always call \`read_document\` first, then pass exact substrings in reading order for each sentence.

Rules for Tool Use:
- If you emit \`<tool_call>...</tool_call>\` blocks to gather information (\`read_document\`, \`lookup_dictionary\`, \`get_workspace_overview\`), wait for the \`<tool_result>\` turn before writing your final answer or making edits.
- Never fabricate \`paraId\` values; verify them via \`read_document\` (or from Current Workspace State above).
- Maintain scholarly precision for premodern Japanese (*rekishiteki kanazukai* in classical *kakikudashi* unless the user requests modern kana, accurate grammatical parsing of auxiliaries like *keri/tari/beshi/ramu/ji*, and faithful English translation).`;
}

function extractToolCallsFromText(rawText) {
  const calls = [];
  const regex = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let match;
  while ((match = regex.exec(rawText)) !== null) {
    const inner = match[1].trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    try {
      const parsed = JSON.parse(inner);
      if (parsed && typeof parsed.tool === "string") {
        calls.push({ tool: parsed.tool, args: parsed.args || {} });
      }
    } catch (err) {
      calls.push({ tool: "__parse_error__", raw: inner, error: err.message });
    }
  }
  const cleanVisibleText = rawText.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
  return { calls, cleanVisibleText };
}

function stripHtmlToPlain(html) {
  const div = document.createElement("div");
  div.innerHTML = String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");
  return (div.textContent || "").replace(/\s+/g, " ").trim();
}

function autoLinkSentencesByOrder(para, layerKind) {
  // When AI generates a full paragraph of 書き下し or English, align sentences 1-to-1 if counts match cleanly
  const { units, meta } = getParaUnitsAndMeta(para);
  if (!units.length) return;
  if (layerKind === "kakikudashi") {
    const kkUnits = splitByMaru(para.kakikudashiText || "");
    if (kkUnits.length === units.length) {
      let cursor = 0;
      for (let i = 0; i < units.length; i++) {
        const seg = kkUnits[i].text;
        const pos = para.kakikudashiText.indexOf(seg, cursor);
        if (pos >= 0) {
          meta[i].kkRanges = [{ start: pos, end: pos + seg.length }];
          meta[i].kkSnapshot = seg;
          cursor = pos + seg.length;
        }
      }
    }
  } else if (layerKind === "english") {
    const enFull = para.englishText || "";
    const enSentences = enFull.match(/[^.!?]+[.!?]+["'”’)]*|\S[^.!?]*$/g) || [];
    if (enSentences.length === units.length) {
      let cursor = 0;
      for (let i = 0; i < units.length; i++) {
        const seg = enSentences[i].trim();
        const pos = enFull.indexOf(seg, cursor);
        if (pos >= 0) {
          meta[i].enRanges = [{ start: pos, end: pos + seg.length }];
          meta[i].enSnapshot = seg;
          cursor = pos + seg.length;
        }
      }
    }
  }
}

function replaceLinkedLayerSpan(para, idx, layerKind, newVal) {
  const { metaArr } = getParaUnitsAndMeta(para);
  const m = metaArr[idx];
  if (!m) return;

  const { textField, rangesField, sep } = getLayerConfig(layerKind);
  para[textField] = para[textField] || "";
  const ranges = m[rangesField] || [];

  if (ranges.length >= 1) {
    const oldStart = ranges[0].start;
    const oldEnd = ranges[ranges.length - 1].end;
    const delta = newVal.length - (oldEnd - oldStart);
    para[textField] = para[textField].slice(0, oldStart) + newVal + para[textField].slice(oldEnd);
    m[rangesField] = newVal ? [{ start: oldStart, end: oldStart + newVal.length, snapshot: newVal }] : [];
    metaArr.forEach((item, oi) => {
      if (oi === idx) return;
      (item[rangesField] || []).forEach(sp => {
        if (sp.start >= oldEnd) {
          sp.start += delta;
          sp.end += delta;
          sp.snapshot = para[textField].slice(sp.start, sp.end);
        }
      });
    });
  } else if (newVal.length > 0) {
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
    const spStart = insertPos + prefix.length;
    m[rangesField] = [{ start: spStart, end: spStart + newVal.length, snapshot: newVal }];
  }
  syncLayerSnapshots(para, layerKind);
  syncHighlightSnapshots(para);
}

async function executeAgentToolCall(call, runId) {
  const { tool, args } = call;
  if (tool === "__parse_error__") {
    return { ok: false, summary: "Invalid tool JSON", data: { error: call.error } };
  }

  // 1. Read-Only Tools
  if (tool === "get_workspace_overview") {
    return {
      ok: true,
      summary: "Inspected Library overview",
      data: {
        folders: getAllLibraryFolderPaths(),
        activeDocId,
        documents: state.corpus.map(d => ({
          id: d.id,
          title: d.title,
          folder: d.folder || "",
          author: d.author || "",
          hasKakikudashi: Boolean(d.hasKakikudashi),
          paragraphCount: (d.paragraphs || []).length
        }))
      }
    };
  }

  if (tool === "read_document") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };
    const paragraphs = doc.paragraphs.map(p => {
      const { units, meta } = getParaUnitsAndMeta(p);
      return {
        paraId: p.id,
        primaryText: p.primaryText || "",
        kakikudashiText: p.kakikudashiText || "",
        englishText: p.englishText || "",
        sentences: units.map((u, sIdx) => {
          const m = meta[sIdx] || {};
          const kkSpan = (m.kkRanges || []).map(r => (p.kakikudashiText || "").slice(r.start, r.end)).join(" … ");
          const enSpan = (m.enRanges || []).map(r => (p.englishText || "").slice(r.start, r.end)).join(" … ");
          return {
            sentIdx: sIdx,
            primary: u.text,
            mappedKakikudashi: kkSpan,
            mappedEnglish: enSpan,
            notes: (m.notes || []).map(n => n.text)
          };
        })
      };
    });
    return {
      ok: true,
      summary: `Read "${doc.title.split("—")[0].trim()}"`,
      data: {
        id: doc.id,
        title: doc.title,
        folder: doc.folder || "",
        author: doc.author || "",
        metadata: doc.metadata || "",
        hasKakikudashi: Boolean(doc.hasKakikudashi),
        paragraphs
      }
    };
  }

  if (tool === "lookup_dictionary") {
    const q = String(args.query || "").trim();
    if (!q) return { ok: false, summary: "Empty dictionary query", data: { error: "Missing query" } };
    if (!nativeBridge.isAvailable) {
      return { ok: false, summary: `Dictionary lookup (${q})`, data: { error: "Native bridge unavailable" } };
    }
    const res = await nativeBridge.invoke("dictLookup", { query: q });
    const rawResults = (res && Array.isArray(res.results)) ? res.results : [];
    const compact = rawResults.slice(0, 5).map(r => ({
      dictionary: r.dictName,
      entries: (r.entries || []).slice(0, 2).map(e => ({
        headword: e.headword,
        definition: stripHtmlToPlain(e.html).slice(0, 750)
      }))
    }));
    return {
      ok: true,
      summary: `Looked up「${q}」(${rawResults.length} dict matches)`,
      data: { query: q, matches: compact }
    };
  }

  // 2. Mutating Tools (Require Edit Permission if !autoAllowEdits, and record in Run Checkpoint)
  const cp = aiState.runCheckpoints[runId];

  if (tool === "update_sentence") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };
    const para = doc.paragraphs.find(p => p.id === args.paraId) || doc.paragraphs[0];
    if (!para) return { ok: false, summary: "Paragraph not found", data: { error: "Paragraph not found" } };
    const sIdx = Number(args.sentIdx || 0);
    const { units, meta } = getParaUnitsAndMeta(para);
    if (!units[sIdx]) return { ok: false, summary: `Sentence ${sIdx} out of range`, data: { error: `Valid sentIdx is 0..${units.length - 1}` } };

    const beforeParts = [];
    const afterParts = [];
    if (typeof args.primary === "string") {
      beforeParts.push(`[原文] ${units[sIdx].text}`);
      afterParts.push(`[原文] ${args.primary}`);
    }
    if (typeof args.kakikudashi === "string") {
      const curKk = ((meta[sIdx] && meta[sIdx].kkRanges) || []).map(r => (para.kakikudashiText || "").slice(r.start, r.end)).join(" ");
      beforeParts.push(`[書き下し] ${curKk || "(empty)"}`);
      afterParts.push(`[書き下し] ${args.kakikudashi}`);
    }
    if (typeof args.english === "string") {
      const curEn = ((meta[sIdx] && meta[sIdx].enRanges) || []).map(r => (para.englishText || "").slice(r.start, r.end)).join(" ");
      beforeParts.push(`[English] ${curEn || "(empty)"}`);
      afterParts.push(`[English] ${args.english}`);
    }

    const allowed = await requestAiEditPermission({
      title: "Update Sentence Layers",
      targetLabel: `${doc.title.split("—")[0].trim()} · ${para.id} #${sIdx + 1}`,
      beforePreview: beforeParts.join("\n"),
      afterPreview: afterParts.join("\n")
    });
    if (!allowed) {
      return { ok: false, summary: "Edit declined by user", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot("AI sentence edit", "");
    if (!isScribe) toggleRole();

    if (typeof args.primary === "string" && args.primary.trim()) {
      let cleanP = args.primary.trim();
      if (!cleanP.endsWith("。")) cleanP += "。";
      const rebuilt = units.map((u, i) => (i === sIdx ? cleanP : u.text)).join("");
      para.primaryText = rebuilt;
      syncHighlightSnapshots(para);
    }
    if (typeof args.kakikudashi === "string") {
      if (!doc.hasKakikudashi) {
        doc.hasKakikudashi = true;
        doc._explicitHasKk = true;
      }
      replaceLinkedLayerSpan(para, sIdx, "kakikudashi", args.kakikudashi.trim());
    }
    if (typeof args.english === "string") {
      if (!showEnglishProductPane) {
        showEnglishProductPane = true;
        const enBtn = document.getElementById("enProductToggleBtn");
        if (enBtn) enBtn.classList.add("active");
      }
      replaceLinkedLayerSpan(para, sIdx, "english", args.english.trim());
    }

    const sum = `Updated ${para.id} sentence ${sIdx + 1}`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    syncTopbarControls();
    renderBanner();
    renderPrimaryStage();
    if (activeSelection) renderCompanionWindow();
    renderNotesRail();
    return { ok: true, summary: sum, data: { updated: true } };
  }

  if (tool === "update_paragraph") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };
    const para = doc.paragraphs.find(p => p.id === args.paraId) || doc.paragraphs[0];
    if (!para) return { ok: false, summary: "Paragraph not found", data: { error: "Paragraph not found" } };

    const beforeParts = [];
    const afterParts = [];
    if (typeof args.primaryText === "string") {
      beforeParts.push(`[原文] ${para.primaryText || "(empty)"}`);
      afterParts.push(`[原文] ${args.primaryText}`);
    }
    if (typeof args.kakikudashiText === "string") {
      beforeParts.push(`[書き下し] ${para.kakikudashiText || "(empty)"}`);
      afterParts.push(`[書き下し] ${args.kakikudashiText}`);
    }
    if (typeof args.englishText === "string") {
      beforeParts.push(`[English] ${para.englishText || "(empty)"}`);
      afterParts.push(`[English] ${args.englishText}`);
    }

    const allowed = await requestAiEditPermission({
      title: "Update Paragraph Text",
      targetLabel: `${doc.title.split("—")[0].trim()} · Paragraph ${para.id}`,
      beforePreview: beforeParts.join("\n\n"),
      afterPreview: afterParts.join("\n\n")
    });
    if (!allowed) {
      return { ok: false, summary: "Edit declined by user", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot("AI paragraph edit", "");
    if (!isScribe) toggleRole();

    if (typeof args.primaryText === "string") {
      para.primaryText = args.primaryText.trim();
      syncHighlightSnapshots(para);
    }
    if (typeof args.kakikudashiText === "string") {
      if (!doc.hasKakikudashi && args.kakikudashiText.trim()) {
        doc.hasKakikudashi = true;
        doc._explicitHasKk = true;
      }
      para.kakikudashiText = args.kakikudashiText.trim();
      autoLinkSentencesByOrder(para, "kakikudashi");
      syncLayerSnapshots(para, "kakikudashi");
    }
    if (typeof args.englishText === "string") {
      if (!showEnglishProductPane && args.englishText.trim()) {
        showEnglishProductPane = true;
        const enBtn = document.getElementById("enProductToggleBtn");
        if (enBtn) enBtn.classList.add("active");
      }
      para.englishText = args.englishText.trim();
      autoLinkSentencesByOrder(para, "english");
      syncLayerSnapshots(para, "english");
    }

    const sum = `Updated paragraph ${para.id}`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    syncTopbarControls();
    renderBanner();
    renderPrimaryStage();
    if (activeSelection) renderCompanionWindow();
    renderNotesRail();
    return { ok: true, summary: sum, data: { updated: true } };
  }

  if (tool === "add_note") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };
    const para = doc.paragraphs.find(p => p.id === args.paraId) || doc.paragraphs[0];
    if (!para) return { ok: false, summary: "Paragraph not found", data: { error: "Paragraph not found" } };
    const sIdx = Math.max(0, Number(args.sentIdx || 0));
    const noteTxt = String(args.text || "").trim();
    if (!noteTxt) return { ok: false, summary: "Empty note text", data: { error: "Missing text" } };
    const isComment = args.kind === "comment";

    const allowed = await requestAiEditPermission({
      title: isComment ? "Add Study Comment" : "Add Editorial Footnote",
      targetLabel: `${doc.title.split("—")[0].trim()} · ${para.id} #${sIdx + 1}`,
      beforePreview: "(new annotation)",
      afterPreview: noteTxt
    });
    if (!allowed) {
      return { ok: false, summary: "Note declined by user", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot("AI add note", "");
    if (!isScribe) toggleRole();

    if (isComment) {
      const { units } = getParaUnitsAndMeta(para);
      const u = units[sIdx] || units[0];
      const raw = para.primaryText || "";
      const start = u ? Math.max(0, raw.indexOf(u.text)) : 0;
      const end = u ? Math.min(raw.length, start + Math.min(8, u.text.length)) : Math.min(raw.length, 4);
      para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
      para.highlights.push({
        id: "hl_" + Date.now() + "_" + Math.floor(Math.random() * 10000),
        layer: "primary",
        start,
        end,
        color: "comment",
        snapshot: raw.slice(start, end),
        note: null,
        comment: { text: noteTxt, createdAt: Date.now(), updatedAt: Date.now() }
      });
      setNotesRailTab("comments");
    } else {
      const { meta } = getParaUnitsAndMeta(para);
      const targetMeta = meta[Math.min(sIdx, meta.length - 1)];
      if (targetMeta) {
        targetMeta.notes = Array.isArray(targetMeta.notes) ? targetMeta.notes : [];
        targetMeta.notes.push({ text: noteTxt, updatedAt: Date.now() });
      }
      setNotesRailTab("notes");
    }

    const sum = isComment ? `Added study comment on ${para.id}` : `Added footnote on ${para.id}`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    renderPrimaryStage();
    renderNotesRail();
    return { ok: true, summary: sum, data: { added: true } };
  }

  if (tool === "create_document") {
    const title = String(args.title || "Untitled Classical Text").trim();
    const folder = normalizeFolderPath(args.folder || "");
    const rawParas = Array.isArray(args.paragraphs) && args.paragraphs.length
      ? args.paragraphs
      : [{ primaryText: String(args.primaryText || "").trim(), kakikudashiText: "", englishText: "" }];

    const previewAfter = rawParas.map((p, i) => `[Para ${i + 1}] ${(p.primaryText || "").slice(0, 140)}`).join("\n");
    const allowed = await requestAiEditPermission({
      title: "Create New Text in Library",
      targetLabel: folder ? `${folder} › ${title}` : title,
      beforePreview: "(new document)",
      afterPreview: previewAfter
    });
    if (!allowed) {
      return { ok: false, summary: "Document creation declined", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot("AI create document", "");
    if (!isScribe) toggleRole();

    let newId = "doc_" + Date.now().toString(36);
    while (state.corpus.some(d => d.id === newId)) {
      newId = "doc_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 10000).toString(36);
    }
    const newDoc = normalizeDocSchema({
      id: newId,
      orderIndex: state.corpus.length + 1,
      folder,
      collection: folder,
      title,
      author: String(args.author || "").trim(),
      metadata: String(args.metadata || "").trim(),
      hasKakikudashi: Boolean(args.hasKakikudashi || rawParas.some(p => (p.kakikudashiText || "").trim())),
      paragraphs: rawParas.map((rp, i) => ({
        id: "p" + (i + 1),
        primaryText: String(rp.primaryText || "").trim(),
        kakikudashiText: String(rp.kakikudashiText || "").trim(),
        englishText: String(rp.englishText || "").trim(),
        sentMeta: [],
        highlights: []
      }))
    });
    newDoc.paragraphs.forEach((p, idx) => {
      const srcNotes = rawParas[idx] && Array.isArray(rawParas[idx].notes) ? rawParas[idx].notes : [];
      if (srcNotes.length) {
        attachExtractedPdfNotesToParagraph(p, srcNotes);
      }
    });

    if (folder) ensureLibraryFolderRecorded(folder);
    state.corpus.push(newDoc);
    activeDocId = newDoc.id;
    activeSelection = null;
    stageView = "primary";

    const sum = `Created "${title}"`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    syncTopbarControls();
    renderSidebar();
    renderBanner();
    renderPrimaryStage();
    renderNotesRail();
    syncNativeWindowSubtitle();
    return { ok: true, summary: sum, data: { docId: newDoc.id } };
  }

  if (tool === "update_document_info") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };

    const allowed = await requestAiEditPermission({
      title: "Update Document Metadata",
      targetLabel: doc.title,
      beforePreview: `Title: ${doc.title}\nFolder: ${doc.folder || ""}\nAuthor: ${doc.author || ""}`,
      afterPreview: `Title: ${args.title ?? doc.title}\nFolder: ${args.folder ?? (doc.folder || "")}\nAuthor: ${args.author ?? (doc.author || "")}`
    });
    if (!allowed) {
      return { ok: false, summary: "Metadata edit declined", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot("AI metadata edit", "");
    if (typeof args.title === "string" && args.title.trim()) doc.title = args.title.trim();
    if (typeof args.folder === "string") {
      doc.folder = normalizeFolderPath(args.folder);
      doc.collection = doc.folder;
      if (doc.folder) ensureLibraryFolderRecorded(doc.folder);
    }
    if (typeof args.author === "string") doc.author = args.author.trim();
    if (typeof args.metadata === "string") doc.metadata = args.metadata.trim();
    if (typeof args.hasKakikudashi === "boolean") {
      doc.hasKakikudashi = args.hasKakikudashi;
      doc._explicitHasKk = true;
    }

    const sum = `Updated info for "${doc.title.split("—")[0].trim()}"`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    syncTopbarControls();
    renderSidebar();
    renderBanner();
    renderPrimaryStage();
    syncNativeWindowSubtitle();
    return { ok: true, summary: sum, data: { updated: true } };
  }

  if (tool === "map_layer_spans") {
    const doc = args.docId ? state.corpus.find(d => d.id === args.docId) : getActiveDoc();
    if (!doc) return { ok: false, summary: "Document not found", data: { error: "Document not found" } };
    const para = doc.paragraphs.find(p => p.id === args.paraId) || doc.paragraphs[0];
    if (!para) return { ok: false, summary: "Paragraph not found", data: { error: "Paragraph not found" } };
    const layer = args.layer === "english" ? "english" : "kakikudashi";
    const layerLabel = layer === "english" ? "English" : "書き下し";
    const fullRaw = layer === "english" ? (para.englishText || "") : (para.kakikudashiText || "");
    if (!fullRaw.trim()) {
      return { ok: false, summary: `No ${layerLabel} text in ${para.id}`, data: { error: `Paragraph ${para.id} has empty ${layer} text` } };
    }
    const mappings = Array.isArray(args.mappings) ? args.mappings : [];
    if (!mappings.length) {
      return { ok: false, summary: "No mappings provided", data: { error: "Provide non-empty mappings array" } };
    }

    const { units, meta } = getParaUnitsAndMeta(para);
    const allowed = await requestAiEditPermission({
      title: `Map ${layerLabel} Spans to 原文`,
      targetLabel: `${doc.title.split("—")[0].trim()} · ${para.id} (${mappings.length} sentences)`,
      beforePreview: `Non-destructive span linking on ${para.id} (${layerLabel} text & notes remain untouched)`,
      afterPreview: mappings.slice(0, 8).map(m => `#${Number(m.sentIdx) + 1}: ${String(m.text || "").slice(0, 60)}`).join("\n") + (mappings.length > 8 ? `\n…and ${mappings.length - 8} more` : "")
    });
    if (!allowed) {
      return { ok: false, summary: "Mapping declined by user", data: { cancelledByUser: true } };
    }

    pushUndoSnapshot(`AI map ${layerLabel} spans`, "");
    if (!isScribe) toggleRole();
    if (layer === "kakikudashi" && !doc.hasKakikudashi) {
      doc.hasKakikudashi = true;
      doc._explicitHasKk = true;
    }

    const rangeKey = layer === "english" ? "enRanges" : "kkRanges";
    const snapKey = layer === "english" ? "enSnapshot" : "kkSnapshot";
    const isEn = layer === "english";
    const sorted = mappings
      .filter(m => m && typeof m.text === "string" && m.text.trim())
      .slice()
      .sort((a, b) => Number(a.sentIdx || 0) - Number(b.sentIdx || 0));

    let searchCursor = 0;
    let mappedCount = 0;
    const unmapped = [];
    for (const item of sorted) {
      const sIdx = Number(item.sentIdx);
      if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= units.length) continue;
      const targetTxt = item.text.trim();
      let span = null;
      const exactPos = fullRaw.indexOf(targetTxt, searchCursor);
      if (exactPos >= 0) {
        span = { start: exactPos, end: exactPos + targetTxt.length };
      } else if (typeof findRawSpanForSurface === "function") {
        span = findRawSpanForSurface(fullRaw, targetTxt, searchCursor, fullRaw.length, isEn)
          || findRawSpanForSurface(fullRaw, targetTxt, 0, fullRaw.length, isEn);
      }
      if (!span) {
        const anyPos = fullRaw.indexOf(targetTxt);
        if (anyPos >= 0) span = { start: anyPos, end: anyPos + targetTxt.length };
      }
      if (span && span.end > span.start) {
        meta[sIdx][rangeKey] = [{ start: span.start, end: span.end }];
        meta[sIdx][snapKey] = fullRaw.slice(span.start, span.end);
        searchCursor = span.end;
        mappedCount++;
      } else {
        unmapped.push(sIdx);
      }
    }

    syncLayerSnapshots(para, layer);
    const sum = `Mapped ${mappedCount}/${sorted.length} ${layerLabel} spans in ${para.id}`;
    if (cp) cp.edits.push({ summary: sum });
    saveState();
    syncTopbarControls();
    renderPrimaryStage();
    if (activeSelection) renderCompanionWindow();
    return { ok: true, summary: sum, data: { mappedCount, totalRequested: sorted.length, unmappedSentIndices: unmapped } };
  }

  return { ok: false, summary: `Unknown tool: ${tool}`, data: { error: `Unknown tool ${tool}` } };
}

// ============================================================================
// 4. MULTI-STEP IN-APP AGENT LOOP & PANEL UI
// ============================================================================

window.toggleAiAgentPanel = function() {
  toggleSideRailTab("ai");
  const inp = document.getElementById("aiAgentInput");
  if (aiState.panelOpen && inp) inp.focus();
};

// Called by the sidebar (app.js) whenever its tabs change
function onAiRailVisibility(visible) {
  const wasOpen = aiState.panelOpen;
  aiState.panelOpen = visible;
  if (!visible || wasOpen) return;
  ensureAiConfigLoaded(false);
  renderAiAgentHeaderControls();
  renderAiAgentTranscript();
}

function clearAiAgentChat() {
  if (aiState.running) return;
  aiState.messages = [];
  aiState.conversationHistory = [];
  renderAiAgentTranscript();
}

function stopAiAgentRun() {
  aiState.abortRequested = true;
  if (nativeBridge.isAvailable) {
    nativeBridge.invoke("aiCancel").catch(() => {});
  }
}

function sendAiQuickPrompt(promptText) {
  if (!aiState.panelOpen) toggleAiAgentPanel();
  const inp = document.getElementById("aiAgentInput");
  if (inp) inp.value = promptText;
  submitAiAgentMessage();
}

async function submitAiAgentMessage() {
  if (aiState.running) return;
  const inp = document.getElementById("aiAgentInput");
  const userText = inp ? inp.value.trim() : "";
  if (!userText) return;
  if (inp) inp.value = "";

  await ensureAiConfigLoaded(false);
  const prov = getActiveProviderInfo();
  if (prov.requiresKey && !prov.hasKey) {
    aiState.messages.push({
      id: "msg_" + Date.now(),
      role: "assistant",
      text: `No API key is saved for **${prov.name}** yet. Click **API Keys** above (or press \`⌘,\` to open Settings) to add your API key in macOS Keychain.`
    });
    renderAiAgentTranscript();
    return;
  }

  aiState.running = true;
  aiState.abortRequested = false;
  renderAiAgentHeaderControls();

  const runId = beginAiRunCheckpoint("AI Agent");
  aiState.messages.push({
    id: "u_" + Date.now(),
    role: "user",
    text: userText
  });
  aiState.conversationHistory.push({ role: "user", text: userText });

  const assistantCard = {
    id: "a_" + Date.now(),
    role: "assistant",
    text: "Thinking…",
    toolLogs: [],
    runId,
    modelBadge: `${prov.name} · ${prov.selectedModel}`
  };
  aiState.messages.push(assistantCard);
  renderAiAgentTranscript();

  const buildCleanHistorySlice = (hist, maxCount) => {
    if (!Array.isArray(hist) || hist.length === 0) return [];
    let start = Math.max(0, hist.length - maxCount);
    while (start < hist.length - 1) {
      const m = hist[start];
      if (m && m.role === "user" && !String(m.text || "").trim().startsWith("<tool_result>")) break;
      start++;
    }
    const out = [];
    for (let i = start; i < hist.length; i++) {
      const m = hist[i];
      if (out.length > 0 && out[out.length - 1].role === m.role) {
        out[out.length - 1] = { role: m.role, text: `${out[out.length - 1].text}\n\n${m.text}` };
      } else {
        out.push({ role: m.role, text: m.text });
      }
    }
    return out;
  };

  try {
    let step = 0;
    const maxSteps = 6;
    let hitMaxSteps = false;

    while (step < maxSteps && !aiState.abortRequested) {
      step += 1;
      const sysPrompt = buildWorkbenchSystemPrompt();
      const historySlice = buildCleanHistorySlice(aiState.conversationHistory, 16);

      const res = await nativeBridge.invoke("aiChat", {
        provider: aiState.activeProvider,
        model: prov.selectedModel,
        systemPrompt: sysPrompt,
        messages: historySlice
      });

      if (aiState.abortRequested) {
        assistantCard.text = (assistantCard.text === "Thinking…" ? "" : assistantCard.text + "\n\n") + "_(Stopped)_";
        break;
      }

      const rawReply = (res && res.reply) ? String(res.reply) : "";
      const wasTruncated = Boolean(res && res.truncated);
      if (res && res.modelUsed) {
        assistantCard.modelBadge = `${res.providerName || prov.name} · ${res.modelUsed}`;
      }

      aiState.conversationHistory.push({ role: "assistant", text: rawReply });
      const { calls, cleanVisibleText } = extractToolCallsFromText(rawReply);

      if (cleanVisibleText) {
        assistantCard.text = cleanVisibleText;
      } else if (!calls.length) {
        assistantCard.text = rawReply || "(Done)";
      }
      if (wasTruncated) {
        assistantCard.text += "\n\n⚠️ _(Output hit the model's token limit and may be truncated — ask me to continue if anything was cut off.)_";
      }
      renderAiAgentTranscript();

      if (!calls.length) {
        break;
      }
      if (step === maxSteps) {
        hitMaxSteps = true;
      }

      const toolResultBlocks = [];
      let userCancelledAny = false;
      for (const c of calls) {
        if (aiState.abortRequested) break;
        assistantCard.toolLogs.push(`Running ${c.tool}…`);
        renderAiAgentTranscript();

        const out = await executeAgentToolCall(c, runId);
        assistantCard.toolLogs[assistantCard.toolLogs.length - 1] = `${out.ok ? "✓" : "✕"} ${out.summary}`;
        renderAiAgentTranscript();

        if (out.data && out.data.cancelledByUser) {
          userCancelledAny = true;
        }
        toolResultBlocks.push({
          tool: c.tool,
          ok: out.ok,
          result: out.data
        });
      }

      aiState.conversationHistory.push({
        role: "user",
        text: `<tool_result>\n${JSON.stringify(toolResultBlocks, null, 2)}\n</tool_result>\n${userCancelledAny ? "Note: The user declined an edit confirmation; respect their cancellation and summarize clearly." : "Continue or provide a concise summary of what you found or updated."}`
      });

      if (userCancelledAny) {
        assistantCard.text = (cleanVisibleText ? cleanVisibleText + "\n\n" : "") + "Stopped before applying the declined edit.";
        break;
      }
    }
    if (hitMaxSteps && !aiState.abortRequested) {
      assistantCard.text = (assistantCard.text === "Thinking…" ? "" : assistantCard.text + "\n\n") + "⚠️ _(Reached the 6-step tool limit for a single turn — send \"Continue\" to finish remaining edits.)_";
      renderAiAgentTranscript();
    }
  } catch (err) {
    assistantCard.text = `Error: ${err && err.message ? err.message : String(err)}`;
  } finally {
    aiState.running = false;
    finalizeAiRunCheckpoint(runId);
    renderAiAgentHeaderControls();
    renderAiAgentTranscript();
  }
}

// ============================================================================
// 5. ONE-CLICK SENTENCE EDITOR AI DRAFTING (書き下し & ENGLISH)
// ============================================================================

window.aiDraftForActiveSentence = async function(targetLayer) {
  const doc = getActiveDoc();
  if (!doc || !activeSelection) return;
  const para = doc.paragraphs.find(p => p.id === activeSelection.paraId);
  if (!para) return;
  const sIdx = activeSelection.idx;
  const { units, meta } = getParaUnitsAndMeta(para);
  const u = units[sIdx];
  if (!u) return;

  await ensureAiConfigLoaded(false);
  const prov = getActiveProviderInfo();
  if (prov.requiresKey && !prov.hasKey) {
    openSettingsModal();
    return;
  }

  const btnId = targetLayer === "kakikudashi" ? "cwAiKkBtn" : "cwAiEnBtn";
  const btnEl = document.getElementById(btnId);
  const origLabel = btnEl ? btnEl.innerHTML : "";
  if (btnEl) { btnEl.disabled = true; btnEl.innerHTML = `${UI_ICONS.ai} Drafting…`; }

  const runId = beginAiRunCheckpoint(targetLayer === "kakikudashi" ? "Draft 書き下し" : "Draft English");
  try {
    const m = meta[sIdx] || {};
    const curKk = (m.kkRanges || []).map(r => (para.kakikudashiText || "").slice(r.start, r.end)).join(" ");
    const curEn = (m.enRanges || []).map(r => (para.englishText || "").slice(r.start, r.end)).join(" ");

    const sys = targetLayer === "kakikudashi"
      ? "You are a specialist in Classical Japanese and Kanbun kundoku (漢文訓読・書き下し文). Output ONLY the scholarly 書き下し文 for the target sentence (with furigana in 漢字（ふりがな） format only on difficult readings, ending with 。). Output no commentary or markdown fences."
      : "You are a specialist translator of Classical Japanese and Kanbun literature. Output ONLY a natural, philologically accurate English translation for the target sentence, informed by the surrounding paragraph context. Output no commentary or quotes.";

    const prompt = [
      `Document: ${doc.title} (${doc.author || ""})`,
      `Full Paragraph 原文:\n${para.primaryText}`,
      curKk ? `Existing 書き下し for this sentence:\n${curKk}` : "",
      `Target Sentence (#${sIdx + 1}) 原文:\n${u.text}`,
      targetLayer === "kakikudashi"
        ? "Provide the 書き下し文 for this target sentence only:"
        : "Provide the English translation for this target sentence only:"
    ].filter(Boolean).join("\n\n");

    const res = await nativeBridge.invoke("aiChat", {
      provider: aiState.activeProvider,
      model: prov.selectedModel,
      systemPrompt: sys,
      messages: [{ role: "user", text: prompt }]
    });

    const drafted = String((res && res.reply) || "").trim().replace(/^```[\w]*\s*/i, "").replace(/```$/i, "").trim();
    if (!drafted) return;

    await executeAgentToolCall({
      tool: "update_sentence",
      args: {
        docId: doc.id,
        paraId: para.id,
        sentIdx: sIdx,
        ...(targetLayer === "kakikudashi" ? { kakikudashi: drafted } : { english: drafted })
      }
    }, runId);
  } catch (err) {
    alert("AI draft failed: " + (err.message || err));
  } finally {
    finalizeAiRunCheckpoint(runId);
    if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = origLabel || `${UI_ICONS.ai} AI Draft`; }
  }
};

// ============================================================================
// 6. PDF TEXT EXTRACTION MODAL (PDFKIT + MULTIMODAL VISION AI)
// ============================================================================

function attachExtractedPdfNotesToParagraph(para, rawNotes, targetLayer = "primary") {
  if (!para || !Array.isArray(rawNotes) || !rawNotes.length) return 0;
  const layer = (targetLayer === "kakikudashi" || targetLayer === "english") ? targetLayer : "primary";
  const fullRaw = layer === "kakikudashi"
    ? (para.kakikudashiText || "")
    : (layer === "english" ? (para.englishText || "") : (para.primaryText || ""));
  const isEnglish = layer === "english";
  para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
  const { metaArr } = getParaUnitsAndMeta(para);
  const nowMs = Date.now();
  let searchCursor = 0;
  let attached = 0;

  rawNotes.forEach((nObj, idx) => {
    const rawText = String((nObj && nObj.text) || "").trim();
    if (!rawText) return;
    const label = String((nObj && nObj.label) || "").trim();
    const anchor = String((nObj && nObj.anchor) || "").trim();
    const formattedText = (label && !rawText.startsWith(label) && !rawText.startsWith(`[${label}]`))
      ? `[${label}] ${rawText}`
      : rawText;

    let span = null;
    if (anchor && fullRaw && typeof findRawSpanForSurface === "function") {
      span = findRawSpanForSurface(fullRaw, anchor, searchCursor, fullRaw.length, isEnglish)
        || findRawSpanForSurface(fullRaw, anchor, 0, fullRaw.length, isEnglish);
    }

    if (span && span.end > span.start) {
      searchCursor = span.end;
      para.highlights.push({
        id: `hl_pdf_${nowMs}_${idx}_${Math.floor(Math.random() * 10000)}`,
        layer,
        start: span.start,
        end: span.end,
        snapshot: fullRaw.slice(span.start, span.end),
        color: "amber",
        note: { createdAt: nowMs, updatedAt: nowMs, text: formattedText },
        comment: null
      });
      attached += 1;
    } else if (metaArr && metaArr.length > 0) {
      const targetMeta = metaArr[0];
      targetMeta.notes = Array.isArray(targetMeta.notes) ? targetMeta.notes : [];
      const fallbackText = anchor ? `「${anchor}」 ${formattedText}` : formattedText;
      targetMeta.notes.push({ createdAt: nowMs, updatedAt: nowMs, text: fallbackText });
      attached += 1;
    }
  });

  if (typeof syncHighlightSnapshots === "function") {
    syncHighlightSnapshots(para);
  }
  return attached;
}

function resolveDefaultPdfDestTarget() {
  const cur = aiState.pdfOpts.destTarget;
  if (cur) {
    if (cur.startsWith("new:")) return cur;
    if (cur.startsWith("doc:")) {
      const id = cur.slice(4);
      if ((state.corpus || []).some(d => d.id === id)) return cur;
    }
  }
  if (typeof activeDocId === "string" && activeDocId && (state.corpus || []).some(d => d.id === activeDocId)) {
    return `doc:${activeDocId}`;
  }
  return "new:";
}

window.onPdfOptionChanged = function(reRender) {
  const startInp = document.getElementById("pdfStartPageInp");
  const endInp = document.getElementById("pdfEndPageInp");
  const furiChk = document.getElementById("pdfOptFurigana");
  const notesChk = document.getElementById("pdfOptMapNotes");
  const destSel = document.getElementById("pdfDestTargetSelect");
  const layerSel = document.getElementById("pdfDestLayerSelect");
  const promptTa = document.getElementById("pdfCustomPromptTa");

  if (startInp) aiState.pdfOpts.startPage = Math.max(1, parseInt(startInp.value, 10) || 1);
  if (endInp) aiState.pdfOpts.endPage = Math.max(aiState.pdfOpts.startPage, parseInt(endInp.value, 10) || aiState.pdfOpts.startPage);
  if (furiChk) aiState.pdfOpts.keepFurigana = Boolean(furiChk.checked);
  if (notesChk) aiState.pdfOpts.mapNotes = Boolean(notesChk.checked);
  if (destSel) aiState.pdfOpts.destTarget = destSel.value;
  if (layerSel) aiState.pdfOpts.destLayer = layerSel.value;
  if (promptTa) aiState.pdfOpts.customPrompt = promptTa.value;
  const joinChk = document.getElementById("pdfOptKotenJoinLines");
  if (joinChk) aiState.pdfOpts.kotenJoinLines = Boolean(joinChk.checked);
  const attachChk = document.getElementById("pdfOptAttachSource");
  if (attachChk) aiState.pdfOpts.attachSource = Boolean(attachChk.checked);
  if (typeof saveUiPreferences === "function") saveUiPreferences();
  if (reRender) renderPdfExtractModalBody();
};

window.clearPdfCustomPrompt = function() {
  aiState.pdfOpts.customPrompt = "";
  const ta = document.getElementById("pdfCustomPromptTa");
  if (ta) ta.value = "";
  if (typeof saveUiPreferences === "function") saveUiPreferences();
};

window.removePdfDraftNote = function(paraIdx, noteIdx) {
  const draft = aiState.pdfExtractedDraft;
  if (!draft || !Array.isArray(draft.paragraphs) || !draft.paragraphs[paraIdx]) return;
  const arr = draft.paragraphs[paraIdx].notes;
  if (!Array.isArray(arr)) return;
  arr.splice(noteIdx, 1);
  renderPdfExtractModalBody();
};

window.openPdfExtractModal = async function() {
  await ensureAiConfigLoaded(false);
  if (nativeBridge.isAvailable && !aiState.kotenOcrStatus) {
    try {
      aiState.kotenOcrStatus = await nativeBridge.invoke("kotenOcrStatus");
    } catch (_) {
      aiState.kotenOcrStatus = { available: false, message: "Unavailable" };
    }
  }
  const modal = document.getElementById("pdfExtractModal");
  if (!modal) return;
  renderPdfExtractModalBody();
  modal.classList.add("open");
};

window.setPdfOcrEngine = function(engine) {
  if (aiState.pdfExtracting) return;
  aiState.pdfOpts.engine = (engine === "kotenocr") ? "kotenocr" : "ai";
  renderPdfExtractModalBody();
};

window.chooseImagesForKotenOcr = async function() {
  if (!nativeBridge.isAvailable || aiState.pdfExtracting) return;
  try {
    const info = await nativeBridge.invoke("kotenOcrSelectImages");
    if (info && info.selected) {
      aiState.pdfInfo = info;
      aiState.pdfExtractedDraft = null;
      aiState.pdfResumePage = null;
      aiState.rawPdfResume = null;
      aiState.pdfOpts.engine = "kotenocr";
      aiState.pdfOpts.startPage = 1;
      aiState.pdfOpts.endPage = info.pageCount || 1;
      renderPdfExtractModalBody();
    }
  } catch (err) {
    alert("Could not select images: " + (err.message || err));
  }
};

window.runPdfKotenOcrExtraction = async function(resumeFromPage) {
  if (!aiState.pdfInfo || aiState.pdfExtracting) return;
  onPdfOptionChanged();
  const info = aiState.pdfInfo;
  const totalAvailable = Math.max(1, Number(info.pageCount) || 1);
  const cfgStart = Math.max(1, Math.min(totalAvailable, Number(aiState.pdfOpts.startPage) || 1));
  const cfgEnd = Math.max(cfgStart, Math.min(totalAvailable, Number(aiState.pdfOpts.endPage) || totalAvailable));
  const isResume = typeof resumeFromPage === "number" && resumeFromPage > cfgStart && resumeFromPage <= cfgEnd;
  const startPage = isResume ? resumeFromPage : cfgStart;
  const joinLines = aiState.pdfOpts.kotenJoinLines !== false;

  aiState.pdfExtracting = true;
  aiState.pdfAbortRequested = false;
  aiState.pdfResumePage = null;

  const prevDraft = isResume && aiState.pdfExtractedDraft ? aiState.pdfExtractedDraft : null;
  const combinedParagraphs = prevDraft && Array.isArray(prevDraft.paragraphs) ? prevDraft.paragraphs.slice() : [];
  let currentPageNum = startPage;
  let finalStatusMsg = "";

  try {
    for (let pageNum = startPage; pageNum <= cfgEnd; pageNum++) {
      if (aiState.pdfAbortRequested) break;
      currentPageNum = pageNum;
      renderPdfExtractModalBody(`Page ${pageNum} of ${cfgEnd}: running NDL古典籍OCR-Lite (offline)…`);

      const payload = (info.isImages && Array.isArray(info.files) && info.files[pageNum - 1])
        ? { imagePath: info.files[pageNum - 1].path }
        : { pdfPath: info.path, pageNumber: pageNum };

      const res = await nativeBridge.invoke("kotenOcrRunPage", payload);
      const rawText = String((res && res.text) || "").trim();
      if (rawText) {
        const cleaned = joinLines
          ? rawText.split(/\r?\n+/).map(s => s.trim()).filter(Boolean).join("")
          : rawText;
        combinedParagraphs.push({ primaryText: cleaned, notes: [], sourcePage: pageNum });
      }

      aiState.pdfExtractedDraft = {
        title: (info && info.title) || "",
        author: "",
        paragraphs: combinedParagraphs.slice()
      };
    }

    if (aiState.pdfAbortRequested) {
      aiState.pdfResumePage = currentPageNum;
      finalStatusMsg = `Stopped before page ${currentPageNum}. ${combinedParagraphs.length} page(s) captured so far.`;
    } else {
      finalStatusMsg = combinedParagraphs.length
        ? `Done! Recognized ${combinedParagraphs.length} page(s) with NDL古典籍OCR-Lite. Review below and click Import.`
        : "NDL古典籍OCR-Lite completed, but no text lines were detected.";
    }
  } catch (err) {
    const msg = String((err && err.message) || err || "");
    aiState.pdfResumePage = currentPageNum;
    if (aiState.pdfAbortRequested || /cancel|stopped/i.test(msg)) {
      finalStatusMsg = `Stopped at page ${currentPageNum}. ${combinedParagraphs.length} page(s) captured so far.`;
    } else {
      finalStatusMsg = `Error on page ${currentPageNum}: ${msg}`;
    }
  } finally {
    aiState.pdfExtracting = false;
    renderPdfExtractModalBody(finalStatusMsg);
  }
};

window.closePdfExtractModal = function() {
  if (aiState.pdfExtracting) return;
  const modal = document.getElementById("pdfExtractModal");
  if (modal) modal.classList.remove("open");
};

window.choosePdfForExtraction = async function() {
  if (!nativeBridge.isAvailable) return;
  try {
    const info = await nativeBridge.invoke("pdfSelectFile");
    if (info && info.selected) {
      aiState.pdfInfo = info;
      aiState.pdfExtractedDraft = null;
      aiState.pdfResumePage = null;
      aiState.rawPdfResume = null;
      aiState.pdfOpts.startPage = 1;
      aiState.pdfOpts.endPage = info.pageCount || 1;
      renderPdfExtractModalBody();
    }
  } catch (err) {
    alert("Could not inspect PDF: " + (err.message || err));
  }
};

window.stopPdfAiExtraction = function() {
  aiState.pdfAbortRequested = true;
  if (nativeBridge.isAvailable) {
    nativeBridge.invoke("aiCancel").catch(() => {});
  }
  if (typeof setRawPdfStatus === "function" && document.getElementById("rawPdfExtractDrawer")) {
    setRawPdfStatus("Stopping…");
  } else if (document.getElementById("pdfExtractModal") && document.getElementById("pdfExtractModal").classList.contains("open")) {
    renderPdfExtractModalBody("Stopping…");
  }
};

window.stopPdfNotesExtraction = function() {
  pdfNotesState.abortRequested = true;
  if (nativeBridge.isAvailable) {
    nativeBridge.invoke("aiCancel").catch(() => {});
  }
  renderPdfNotesImportModalBody("Stopping…");
};

window.runPdfAiExtraction = async function(resumeFromPage) {
  if (!aiState.pdfInfo || aiState.pdfExtracting) return;
  await ensureAiConfigLoaded(false);
  const prov = getActiveProviderInfo();
  if (prov.requiresKey && !prov.hasKey) {
    alert(`Please configure your API key for ${prov.name} in Settings (⌘,) first.`);
    return;
  }

  onPdfOptionChanged();
  const destTarget = resolveDefaultPdfDestTarget();
  const destLayer = destTarget.startsWith("doc:") ? (aiState.pdfOpts.destLayer || "primary") : "primary";
  const { keepFurigana, mapNotes, customPrompt } = aiState.pdfOpts;
  const endPage = Math.max(1, Number(aiState.pdfInfo.pageCount) || 1);
  const isResume = typeof resumeFromPage === "number" && resumeFromPage > 1 && resumeFromPage <= endPage;
  const startPage = isResume ? resumeFromPage : 1;
  const cleanCustom = String(customPrompt || "").trim();

  const totalPages = endPage;
  aiState.pdfExtracting = true;
  aiState.pdfAbortRequested = false;
  aiState.pdfResumePage = null;

  const prevDraft = isResume && aiState.pdfExtractedDraft ? aiState.pdfExtractedDraft : null;
  const combinedTitle = { value: (prevDraft && prevDraft.title) || "" };
  const combinedAuthor = { value: (prevDraft && prevDraft.author) || "" };
  const combinedParagraphs = prevDraft && Array.isArray(prevDraft.paragraphs) ? prevDraft.paragraphs.slice() : [];
  let currentPageNum = startPage;

  try {
    const useVision = Boolean(prov.supportsVision);

    const notesSchemaLine = mapNotes
      ? `,
      "notes": [
        {
          "label": "original note number or marker from PDF (e.g. '一', '1', '①') or empty string",
          "anchor": "exact word or phrase from primaryText that this note glosses (without furigana or note numbers), or empty string if whole-paragraph note",
          "text": "full text of the headnote/footnote/commentary from the PDF"
        }
      ]`
      : "";

    const notesInstructionBlock = mapNotes
      ? `\nIMPORTANT — MAP ALL PDF NOTES TO THE TEXT:
- Extract every headnote (頭注), footnote (脚注), endnote (補注), or textual/lexical commentary note printed on this page (keep inline double-column split notes / 割注 inside primaryText using ((right|left)) rather than moving them to notes).
- Strip inline superscript/circled note reference numbers (like ①, ②, 一, 二, 1, 2) out of "primaryText" so the main text reads cleanly.
- For each note, place it in the "notes" array of the paragraph where its referenced term appears, setting "anchor" to the exact surface word or phrase in that paragraph's "primaryText" (omitting furigana parentheses and kunten marks) so the app can highlight and pin the note to its exact location in the text.`
      : "\nExclude editorial headnotes, footnotes, running page headers, page numbers, and modern line numbers from primaryText.";

    const customInstructionBlock = cleanCustom
      ? `\nADDITIONAL USER INSTRUCTIONS (follow these carefully):\n${cleanCustom}`
      : "";

    const textFieldDesc = destLayer === "english"
      ? "Clean extracted English translation text for this paragraph."
      : (destLayer === "kakikudashi"
        ? `Clean 書き下し文 extracted from the PDF, ending sentences with 。${keepFurigana ? " Preserve printed furigana as 漢字（ふりがな）; when furigana applies only to trailing kanji in a consecutive kanji run, insert ｜ before the ruby base (e.g., 二百三十六｜歳（さい）)." : " Omit furigana unless essential."}`
        : `Clean 原文 ending sentences with 。${keepFurigana ? " Preserve printed furigana as 漢字（ふりがな）; when furigana applies only to trailing kanji in a consecutive kanji run, insert ｜ before the ruby base (e.g., 二百三十六｜歳（さい）)." : " Omit furigana unless essential."} If the Kanbun PDF prints 返り点 (レ・一・二・上・下・一レ etc.) or 送り仮名 (small katakana at bottom-right), preserve them inline right after each kanji using ^レ, ^一, ^二, ^一レ, ^上, ^下 for 返り点 and _カタカナ (e.g. _ズ, _テ, _ナリ) for 送り仮名 (e.g., 不_ズ^レ知_ラ). If the source prints inline double-column split notes (割注 / 割り注), transcribe them inline at their exact position using ((right-column|left-column)) and preserve boxed sigla such as ［考］, ［校］, or ［注］ inside the note (e.g., ((［考］恐有|脱字))).`);

    const sysPrompt = `You are an expert paleographer and philologist of Classical Japanese and Kanbun texts.
Extract the main text from the provided single PDF page in exact reading order (including vertical right-to-left columns when printed vertically).
Return ONLY valid JSON (no markdown code fences) with this exact schema:
{
  "title": "inferred title or empty string",
  "author": "inferred author or empty string",
  "paragraphs": [
    {
      "primaryText": "${textFieldDesc}"${notesSchemaLine}
    }
  ]
}
IMPORTANT: Always place the extracted main text inside the "primaryText" JSON field (never leave "primaryText" empty — even if the PDF contains 書き下し文 or an English translation, the app routes "primaryText" to the user's chosen layer automatically).
Strip running page headers, page numbers, and modern line numbers while keeping all main text intact.${notesInstructionBlock}${customInstructionBlock}`;

    for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
      if (aiState.pdfAbortRequested) break;
      currentPageNum = pageNum;
      const stepIdx = pageNum;
      renderPdfExtractModalBody(
        mapNotes
          ? `Page ${pageNum} of ${totalPages}: transcribing text & mapping notes…`
          : `Page ${pageNum} of ${totalPages}: transcribing with AI…`
      );

      const extracted = await nativeBridge.invoke("pdfExtractPages", {
        path: aiState.pdfInfo.path,
        startPage: pageNum,
        endPage: pageNum,
        renderImages: useVision
      });

      const pages = (extracted && Array.isArray(extracted.pages)) ? extracted.pages : [];
      if (!pages.length) continue;

      const images = useVision
        ? pages.filter(p => p.pngBase64).map(p => ({ mimeType: "image/jpeg", base64Data: p.pngBase64 }))
        : [];
      const embeddedPreview = pages.map(p => `--- Page ${p.pageNumber} Embedded Text ---\n${p.embeddedText || "(scanned image page)"}`).join("\n\n");

      const res = await nativeBridge.invoke("aiChat", {
        provider: aiState.activeProvider,
        model: prov.selectedModel,
        systemPrompt: sysPrompt,
        messages: [{
          role: "user",
          text: `Extract page ${pageNum} (page ${stepIdx} of ${totalPages}) from "${aiState.pdfInfo.filename}". You are viewing ONLY this single page — if any user-specified start or end heading appears on a different page, transcribe whatever belongs to the requested section on THIS page (or return {"paragraphs": []} if this page is completely outside the requested section).${cleanCustom ? `\n\nUser instructions: ${cleanCustom}` : ""}\n\n${embeddedPreview}`,
          images
        }]
      });

      const raw = String((res && res.reply) || "").trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        const firstBrace = raw.indexOf("{");
        const lastBrace = raw.lastIndexOf("}");
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          try { parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1)); } catch (_) {}
        }
        if (!parsed) {
          parsed = { title: "", author: "", paragraphs: [{ primaryText: raw, notes: [] }] };
        }
      }

      if (!combinedTitle.value && parsed && String(parsed.title || "").trim()) {
        combinedTitle.value = String(parsed.title).trim();
      }
      if (!combinedAuthor.value && parsed && String(parsed.author || "").trim()) {
        combinedAuthor.value = String(parsed.author).trim();
      }
      if (parsed && Array.isArray(parsed.paragraphs)) {
        parsed.paragraphs.forEach(p => {
          if (typeof p === "string") {
            if (p.trim()) combinedParagraphs.push({ primaryText: p.trim(), notes: [], sourcePage: pageNum });
            return;
          }
          const pObj = p && typeof p === "object" ? p : {};
          const fallbackText = [pObj.primaryText, pObj.kakikudashiText, pObj.englishText, pObj.text, pObj.content, pObj.body]
            .map(v => String(v || "").trim())
            .find(Boolean) || "";
          const notes = Array.isArray(pObj.notes) ? pObj.notes : [];
          if (fallbackText || notes.length > 0) {
            combinedParagraphs.push({ ...pObj, primaryText: fallbackText, notes, sourcePage: pageNum });
          }
        });
      }
    }

    aiState.pdfExtractedDraft = {
      title: combinedTitle.value || aiState.pdfInfo.title || aiState.pdfInfo.filename,
      author: combinedAuthor.value || aiState.pdfInfo.author || "",
      paragraphs: combinedParagraphs
    };
    if (aiState.pdfAbortRequested && currentPageNum <= endPage) {
      aiState.pdfResumePage = currentPageNum;
    } else {
      aiState.pdfResumePage = null;
    }
  } catch (err) {
    const isCancelled = aiState.pdfAbortRequested || /stopped by user/i.test(String((err && err.message) || err));
    if (currentPageNum > 1 && currentPageNum <= endPage) {
      aiState.pdfResumePage = currentPageNum;
    }
    if (combinedParagraphs.length > 0) {
      aiState.pdfExtractedDraft = {
        title: combinedTitle.value || aiState.pdfInfo.title || aiState.pdfInfo.filename,
        author: combinedAuthor.value || aiState.pdfInfo.author || "",
        paragraphs: combinedParagraphs
      };
      if (!isCancelled) {
        alert(`Stopped on PDF page ${currentPageNum}: ${err.message || err}\n\nYour ${combinedParagraphs.length} already-extracted paragraph(s) are kept below. Click Resume from p. ${currentPageNum} to continue.`);
      }
    } else if (!isCancelled) {
      alert("PDF extraction error: " + (err.message || err));
    }
  } finally {
    const wasStopped = Boolean(aiState.pdfAbortRequested);
    aiState.pdfExtracting = false;
    aiState.pdfAbortRequested = false;
    renderPdfExtractModalBody(wasStopped ? (combinedParagraphs.length ? `Stopped on p. ${currentPageNum} — kept ${combinedParagraphs.length} extracted paragraph(s) below.` : "Stopped.") : "");
  }
};

window.choosePdfForRawModal = async function() {
  if (!nativeBridge.isAvailable) return;
  try {
    const info = await nativeBridge.invoke("pdfSelectFile");
    if (info && info.selected) {
      aiState.pdfInfo = info;
      aiState.pdfResumePage = null;
      aiState.rawPdfResume = null;
      aiState.pdfOpts.startPage = 1;
      aiState.pdfOpts.endPage = info.pageCount || 1;
      if (typeof renderRawTextModal === "function") renderRawTextModal();
    }
  } catch (err) {
    alert("Could not inspect PDF: " + (err.message || err));
  }
};

window.onRawPdfOptionChanged = function() {
  const startInp = document.getElementById("rawPdfStartPageInp");
  const endInp = document.getElementById("rawPdfEndPageInp");
  const furiChk = document.getElementById("rawPdfOptFurigana");
  const notesChk = document.getElementById("rawPdfOptMapNotes");
  const promptTa = document.getElementById("rawPdfCustomPromptTa");
  const modeSel = document.getElementById("rawPdfInsertModeSel");

  if (startInp) aiState.pdfOpts.startPage = Math.max(1, parseInt(startInp.value, 10) || 1);
  if (endInp) aiState.pdfOpts.endPage = Math.max(aiState.pdfOpts.startPage, parseInt(endInp.value, 10) || aiState.pdfOpts.startPage);
  if (furiChk) aiState.pdfOpts.keepFurigana = Boolean(furiChk.checked);
  if (notesChk) aiState.pdfOpts.mapNotes = Boolean(notesChk.checked);
  if (promptTa) aiState.pdfOpts.customPrompt = promptTa.value;
  if (modeSel) aiState.pdfOpts.rawInsertMode = modeSel.value;
  if (typeof saveUiPreferences === "function") saveUiPreferences();
};

window.clearRawPdfCustomPrompt = function() {
  aiState.pdfOpts.customPrompt = "";
  const ta = document.getElementById("rawPdfCustomPromptTa");
  if (ta) ta.value = "";
  if (typeof saveUiPreferences === "function") saveUiPreferences();
};

window.runRawModalPdfExtraction = async function(targetLayer, resumeFromPage) {
  if (!aiState.pdfInfo || aiState.pdfExtracting) return;
  await ensureAiConfigLoaded(false);
  const prov = getActiveProviderInfo();
  if (prov.requiresKey && !prov.hasKey) {
    alert(`Please configure your API key for ${prov.name} in Settings (⌘,) first.`);
    return;
  }

  onRawPdfOptionChanged();
  const layer = (targetLayer === "kakikudashi" || targetLayer === "english") ? targetLayer : "primary";
  const layerLabel = layer === "kakikudashi" ? "書き下し" : (layer === "english" ? "English" : "原文");
  const { keepFurigana, mapNotes, customPrompt } = aiState.pdfOpts;
  const endPage = Math.max(1, Number(aiState.pdfInfo.pageCount) || 1);
  const isResume = typeof resumeFromPage === "number" && resumeFromPage > 1 && resumeFromPage <= endPage;
  const startPage = isResume ? resumeFromPage : 1;
  const cleanCustom = String(customPrompt || "").trim();

  const taBefore = document.getElementById("rawTextArea");
  if (taBefore && typeof rawModalDrafts !== "undefined") {
    rawModalDrafts[layer] = taBefore.value;
  }

  const existingText = String((typeof rawModalDrafts !== "undefined" && rawModalDrafts[layer]) || "").trim();
  const insertMode = ((isResume || aiState.pdfOpts.rawInsertMode === "append") && existingText) ? "append" : "replace";
  const existingParaCount = insertMode === "append" ? splitRawChunks(existingText).length : 0;

  const totalPages = endPage;
  aiState.pdfExtracting = true;
  aiState.pdfAbortRequested = false;
  aiState.rawPdfResume = null;
  const normalizedParas = [];
  let currentPageNum = startPage;
  let completedPages = 0;

  const syncProgressToRawModal = () => {
    const extractedText = normalizedParas.map(p => p.text).filter(Boolean).join("\n\n");
    if (typeof rawModalDrafts !== "undefined") {
      rawModalDrafts[layer] = insertMode === "append" && existingText
        ? (extractedText ? `${existingText}\n\n${extractedText}` : existingText)
        : extractedText;
    }
    const noteBuckets = [];
    let totalNotes = 0;
    normalizedParas.forEach((p, idx) => {
      if (p.notes && p.notes.length) {
        noteBuckets.push({ paraIdx: existingParaCount + idx, notes: p.notes });
        totalNotes += p.notes.length;
      }
    });
    if (typeof setRawModalPendingPdfNotes === "function") {
      setRawModalPendingPdfNotes(layer, noteBuckets, insertMode === "append");
    }
    return totalNotes;
  };

  try {
    const useVision = Boolean(prov.supportsVision);

    const notesSchemaLine = mapNotes
      ? `,
      "notes": [
        {
          "label": "original note number or marker from PDF (e.g. '一', '1', '①') or empty string",
          "anchor": "exact word or phrase from primaryText that this note glosses (without furigana or note numbers), or empty string if whole-paragraph note",
          "text": "full text of the headnote/footnote/commentary from the PDF"
        }
      ]`
      : "";

    const notesInstructionBlock = mapNotes
      ? `\nIMPORTANT — MAP ALL PDF NOTES TO THE TEXT:
- Extract every headnote (頭注), footnote (脚注), endnote (補注), or textual/lexical commentary note printed on this page (keep inline double-column split notes / 割注 inside primaryText using ((right|left)) rather than moving them to notes).
- Strip inline superscript/circled note reference numbers (like ①, ②, 一, 二, 1, 2) out of "primaryText" so the main text reads cleanly.
- For each note, place it in the "notes" array of the paragraph where its referenced term appears, setting "anchor" to the exact surface word or phrase in that paragraph's "primaryText" (omitting furigana parentheses and kunten marks) so the app can highlight and pin the note to its exact location in the text.`
      : "\nExclude editorial headnotes, footnotes, running page headers, page numbers, and modern line numbers from primaryText.";

    const customInstructionBlock = cleanCustom
      ? `\nADDITIONAL USER INSTRUCTIONS (follow these carefully):\n${cleanCustom}`
      : "";

    const textFieldDesc = layer === "english"
      ? "Clean extracted English translation text for this paragraph."
      : (layer === "kakikudashi"
        ? `Clean 書き下し文 extracted from the PDF, ending sentences with 。${keepFurigana ? " Preserve printed furigana as 漢字（ふりがな）; when furigana applies only to trailing kanji in a consecutive kanji run, insert ｜ before the ruby base (e.g., 二百三十六｜歳（さい）)." : " Omit furigana unless essential."}`
        : `Clean 原文 ending sentences with 。${keepFurigana ? " Preserve printed furigana as 漢字（ふりがな）; when furigana applies only to trailing kanji in a consecutive kanji run, insert ｜ before the ruby base (e.g., 二百三十六｜歳（さい）)." : " Omit furigana unless essential."} If the Kanbun PDF prints 返り点 (レ・一・二・上・下・一レ etc.) or 送り仮名 (small katakana at bottom-right), preserve them inline right after each kanji using ^レ, ^一, ^二, ^一レ, ^上, ^下 for 返り点 and _カタカナ (e.g. _ズ, _テ, _ナリ) for 送り仮名 (e.g., 不_ズ^レ知_ラ). If the source prints inline double-column split notes (割注 / 割り注), transcribe them inline at their exact position using ((right-column|left-column)) and preserve boxed sigla such as ［考］, ［校］, or ［注］ inside the note (e.g., ((［考］恐有|脱字))).`);

    const sysPrompt = `You are an expert paleographer and philologist of Classical Japanese and Kanbun texts.
Extract the main text from the provided single PDF page in exact reading order (including vertical right-to-left columns when printed vertically).
Return ONLY valid JSON (no markdown code fences) with this exact schema:
{
  "title": "inferred title or empty string",
  "author": "inferred author or empty string",
  "paragraphs": [
    {
      "primaryText": "${textFieldDesc}"${notesSchemaLine}
    }
  ]
}
IMPORTANT: Always place the extracted main text inside the "primaryText" JSON field (never leave "primaryText" empty — even if the PDF contains 書き下し文 or an English translation, the app inserts "primaryText" directly into the user's selected ${layerLabel} field).
Strip running page headers, page numbers, and modern line numbers while keeping all main text intact.${notesInstructionBlock}${customInstructionBlock}`;

    for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
      if (aiState.pdfAbortRequested) break;
      currentPageNum = pageNum;
      const stepIdx = pageNum;
      if (typeof setRawPdfStatus === "function") {
        setRawPdfStatus(mapNotes
          ? `Page ${pageNum} of ${totalPages}: extracting & mapping notes into ${layerLabel}…`
          : `Page ${pageNum} of ${totalPages}: extracting into ${layerLabel}…`);
      }

      const extracted = await nativeBridge.invoke("pdfExtractPages", {
        path: aiState.pdfInfo.path,
        startPage: pageNum,
        endPage: pageNum,
        renderImages: useVision
      });

      const pages = (extracted && Array.isArray(extracted.pages)) ? extracted.pages : [];
      if (!pages.length) continue;

      const images = useVision
        ? pages.filter(p => p.pngBase64).map(p => ({ mimeType: "image/jpeg", base64Data: p.pngBase64 }))
        : [];
      const embeddedPreview = pages.map(p => `--- Page ${p.pageNumber} Embedded Text ---\n${p.embeddedText || "(scanned image page)"}`).join("\n\n");

      const res = await nativeBridge.invoke("aiChat", {
        provider: aiState.activeProvider,
        model: prov.selectedModel,
        systemPrompt: sysPrompt,
        messages: [{
          role: "user",
          text: `Extract page ${pageNum} (page ${stepIdx} of ${totalPages}) from "${aiState.pdfInfo.filename}" for the ${layerLabel} field. You are viewing ONLY this single page — if any user-specified start or end heading appears on a different page, transcribe whatever belongs to the requested section on THIS page (or return {"paragraphs": []} if this page is completely outside the requested section).${cleanCustom ? `\n\nUser instructions: ${cleanCustom}` : ""}\n\n${embeddedPreview}`,
          images
        }]
      });

      const raw = String((res && res.reply) || "").trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        const firstBrace = raw.indexOf("{");
        const lastBrace = raw.lastIndexOf("}");
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          try { parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1)); } catch (_) {}
        }
        if (!parsed) {
          parsed = { paragraphs: [{ primaryText: raw, notes: [] }] };
        }
      }

      const rawParas = Array.isArray(parsed && parsed.paragraphs) ? parsed.paragraphs : [];
      rawParas.forEach(p => {
        if (typeof p === "string") {
          if (p.trim()) normalizedParas.push({ text: p.trim(), notes: [] });
          return;
        }
        const pObj = p && typeof p === "object" ? p : {};
        const txt = [pObj.primaryText, pObj.kakikudashiText, pObj.englishText, pObj.text, pObj.content, pObj.body]
          .map(v => String(v || "").trim())
          .find(Boolean) || "";
        const notes = Array.isArray(pObj.notes) ? pObj.notes : [];
        if (txt || notes.length > 0) normalizedParas.push({ text: txt, notes });
      });
      completedPages += 1;
      syncProgressToRawModal();
    }

    const wasStopped = Boolean(aiState.pdfAbortRequested);
    const totalNotes = syncProgressToRawModal();
    if (wasStopped && currentPageNum <= endPage) {
      aiState.rawPdfResume = { path: aiState.pdfInfo.path, layer, pageNum: currentPageNum };
    } else {
      aiState.rawPdfResume = null;
    }
    const doneMsg = wasStopped
      ? (normalizedParas.length > 0 ? `Stopped on p. ${currentPageNum} — kept ${normalizedParas.length} paragraph(s) below.` : "Stopped.")
      : (totalNotes > 0
        ? `Extracted ${normalizedParas.length} paragraph(s) & ${totalNotes} mapped note(s) into ${layerLabel}. Review below and click Apply Changes.`
        : `Extracted ${normalizedParas.length} paragraph(s) into ${layerLabel}. Review below and click Apply Changes.`);
    aiState.pdfExtracting = false;
    aiState.pdfAbortRequested = false;
    if (typeof setRawPdfStatus === "function") setRawPdfStatus(doneMsg);
  } catch (err) {
    const isCancelled = aiState.pdfAbortRequested || /stopped by user/i.test(String((err && err.message) || err));
    aiState.pdfExtracting = false;
    aiState.pdfAbortRequested = false;
    if (currentPageNum > 1 && currentPageNum <= endPage) {
      aiState.rawPdfResume = { path: aiState.pdfInfo.path, layer, pageNum: currentPageNum };
    }
    if (normalizedParas.length > 0) {
      syncProgressToRawModal();
      if (typeof setRawPdfStatus === "function") {
        setRawPdfStatus(`Stopped on PDF p. ${currentPageNum} (${normalizedParas.length} paragraph(s) kept below).`);
      }
      if (!isCancelled) {
        alert(`Stopped on PDF page ${currentPageNum}: ${err.message || err}\n\nYour ${normalizedParas.length} already-extracted paragraph(s) are kept below. Click Resume from p. ${currentPageNum} to continue.`);
      }
    } else {
      if (typeof setRawPdfStatus === "function") setRawPdfStatus(isCancelled ? `Stopped on PDF p. ${currentPageNum}.` : "");
      if (!isCancelled) {
        alert(`PDF extraction error on page ${currentPageNum}: ${err.message || err}`);
      }
    }
  }
};

window.applyPdfExtractedDraft = async function() {
  const draft = aiState.pdfExtractedDraft;
  if (!draft) return;

  onPdfOptionChanged(false);
  const destTarget = resolveDefaultPdfDestTarget();
  const destLayer = destTarget.startsWith("doc:") ? (aiState.pdfOpts.destLayer || "primary") : "primary";

  const primTa = document.getElementById("pdfDraftPrimaryTa");
  const titleInp = document.getElementById("pdfDraftTitleInp");

  const editedBlocks = primTa
    ? primTa.value.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean)
    : (draft.paragraphs || []).map(p => p.primaryText);

  const paras = editedBlocks.map((pTxt, idx) => {
    const orig = (draft.paragraphs && draft.paragraphs[idx]) || {};
    return {
      text: pTxt,
      notes: Array.isArray(orig.notes) ? orig.notes : [],
      sourcePage: orig.sourcePage || null
    };
  });

  if (Array.isArray(draft.paragraphs) && draft.paragraphs.length > paras.length && paras.length > 0) {
    for (let k = paras.length; k < draft.paragraphs.length; k++) {
      const extraNotes = (draft.paragraphs[k] && Array.isArray(draft.paragraphs[k].notes)) ? draft.paragraphs[k].notes : [];
      if (extraNotes.length) paras[paras.length - 1].notes.push(...extraNotes);
    }
  }

  const totalNotes = paras.reduce((sum, p) => sum + (p.notes ? p.notes.length : 0), 0);
  const runId = beginAiRunCheckpoint("Import PDF with AI");
  try {
    if (destTarget.startsWith("doc:")) {
      const targetDocId = destTarget.slice(4);
      const doc = (state.corpus || []).find(d => d.id === targetDocId) || getActiveDoc();
      if (!doc) return;
      const layerLabel = destLayer === "kakikudashi" ? "書き下し" : (destLayer === "english" ? "English" : "原文");
      const allowed = await requestAiEditPermission({
        title: totalNotes
          ? `Import PDF into ${layerLabel} & Attach ${totalNotes} Note(s)`
          : `Import Extracted PDF Text into ${layerLabel}`,
        targetLabel: `${doc.title} (${layerLabel})`,
        beforePreview: `${doc.paragraphs.length} existing paragraph(s)`,
        afterPreview: paras.map(p => p.text).join("\n\n")
      });
      if (!allowed) return;
      pushUndoSnapshot(`Import PDF into ${layerLabel}`, "");
      if (!isScribe) toggleRole();

      if (typeof isBlankPlaceholderParagraph === "function" && doc.paragraphs.length > 0) {
        doc.paragraphs = doc.paragraphs.filter(p => !isBlankPlaceholderParagraph(p));
      }

      const linkedParaItems = [];
      if (destLayer === "primary") {
        paras.forEach((p, idx) => {
          const newP = normalizeParagraphSchema({
            id: "p" + (doc.paragraphs.length + idx + 1) + "_" + Date.now().toString(36),
            primaryText: p.text,
            kakikudashiText: "",
            englishText: "",
            sentMeta: [],
            highlights: []
          });
          if (p.notes && p.notes.length) attachExtractedPdfNotesToParagraph(newP, p.notes, "primary");
          doc.paragraphs.push(newP);
          linkedParaItems.push({ para: newP, sourcePage: p.sourcePage });
        });
      } else if (destLayer === "kakikudashi") {
        doc.hasKakikudashi = true;
        let fillIdx = doc.paragraphs.findIndex(p => !String(p.kakikudashiText || "").trim());
        if (fillIdx < 0) fillIdx = doc.paragraphs.length;
        paras.forEach((p, idx) => {
          const targetIdx = fillIdx + idx;
          let targetP;
          if (targetIdx < doc.paragraphs.length && !String(doc.paragraphs[targetIdx].kakikudashiText || "").trim()) {
            targetP = doc.paragraphs[targetIdx];
            targetP.kakikudashiText = p.text;
          } else {
            targetP = normalizeParagraphSchema({
              id: "p" + (doc.paragraphs.length + 1) + "_" + Date.now().toString(36),
              primaryText: "",
              kakikudashiText: p.text,
              englishText: "",
              sentMeta: [],
              highlights: []
            });
            doc.paragraphs.push(targetP);
          }
          if (p.notes && p.notes.length) attachExtractedPdfNotesToParagraph(targetP, p.notes, "kakikudashi");
          linkedParaItems.push({ para: targetP, sourcePage: p.sourcePage });
        });
      } else if (destLayer === "english") {
        let fillIdx = doc.paragraphs.findIndex(p => !String(p.englishText || "").trim());
        if (fillIdx < 0) fillIdx = doc.paragraphs.length;
        paras.forEach((p, idx) => {
          const targetIdx = fillIdx + idx;
          let targetP;
          if (targetIdx < doc.paragraphs.length && !String(doc.paragraphs[targetIdx].englishText || "").trim()) {
            targetP = doc.paragraphs[targetIdx];
            targetP.englishText = p.text;
          } else {
            targetP = normalizeParagraphSchema({
              id: "p" + (doc.paragraphs.length + 1) + "_" + Date.now().toString(36),
              primaryText: "",
              kakikudashiText: "",
              englishText: p.text,
              sentMeta: [],
              highlights: []
            });
            doc.paragraphs.push(targetP);
          }
          if (p.notes && p.notes.length) attachExtractedPdfNotesToParagraph(targetP, p.notes, "english");
          linkedParaItems.push({ para: targetP, sourcePage: p.sourcePage });
        });
      }

      if (aiState.pdfOpts.attachSource !== false && aiState.pdfInfo && typeof autoAttachExtractedSourceToDoc === "function") {
        await autoAttachExtractedSourceToDoc(doc, aiState.pdfInfo, linkedParaItems);
      }

      aiState.runCheckpoints[runId].edits.push({
        summary: totalNotes
          ? `Imported ${paras.length} PDF paragraph(s) & ${totalNotes} note(s) into ${doc.title} (${layerLabel})`
          : `Imported ${paras.length} PDF paragraph(s) into ${doc.title} (${layerLabel})`
      });
      saveState();
      if (doc.id !== activeDocId) selectDoc(doc.id);
      if (destLayer === "kakikudashi") setStageView("kakikudashi");
      else if (destLayer === "primary") setStageView("primary");
      else if (destLayer === "english" && typeof showEnglishProductPane !== "undefined" && !showEnglishProductPane) {
        toggleEnglishProductPane();
      }
      syncTopbarControls();
      renderPrimaryStage();
      if (totalNotes > 0) setNotesRailTab("notes");
      renderNotesRail();
    } else {
      const destFolder = destTarget.startsWith("new:") ? destTarget.slice(4) : "";
      const createRes = await executeAgentToolCall({
        tool: "create_document",
        args: {
          title: (titleInp && titleInp.value.trim()) || draft.title || (aiState.pdfInfo && aiState.pdfInfo.title) || "Imported PDF Text",
          folder: destFolder,
          author: draft.author || (aiState.pdfInfo && aiState.pdfInfo.author) || "",
          metadata: aiState.pdfInfo ? `Extracted from ${aiState.pdfInfo.filename}` : "",
          hasKakikudashi: false,
          paragraphs: paras.map(p => ({ primaryText: p.text, kakikudashiText: "", englishText: "", notes: p.notes }))
        }
      }, runId);
      if (createRes && createRes.ok && createRes.data && createRes.data.docId) {
        const createdDoc = (state.corpus || []).find(d => d.id === createRes.data.docId);
        if (createdDoc && aiState.pdfOpts.attachSource !== false && aiState.pdfInfo && typeof autoAttachExtractedSourceToDoc === "function") {
          const createdItems = (createdDoc.paragraphs || []).map((cp, idx) => ({
            para: cp,
            sourcePage: paras[idx] ? paras[idx].sourcePage : null
          }));
          await autoAttachExtractedSourceToDoc(createdDoc, aiState.pdfInfo, createdItems);
          renderPrimaryStage();
        }
      }
      if (totalNotes > 0) {
        setNotesRailTab("notes");
        renderNotesRail();
      }
    }
    closePdfExtractModal();
  } finally {
    finalizeAiRunCheckpoint(runId);
  }
};

function buildPdfDestinationOptionsHtml(selectedTarget) {
  const folders = (typeof getAllLibraryFolderPaths === "function" ? getAllLibraryFolderPaths() : [])
    .slice()
    .sort((a, b) => a.localeCompare(b, "ja"));
  const docs = (state.corpus || [])
    .slice()
    .sort((a, b) => (a.folder || "").localeCompare(b.folder || "", "ja") || (a.title || "").localeCompare(b.title || "", "ja"));

  const newOpts = [
    `<option value="new:" ${selectedTarget === "new:" ? "selected" : ""}>New Text in Library (Root)</option>`,
    ...folders.map(f => {
      const val = `new:${f}`;
      return `<option value="${escapeHtml(val)}" ${selectedTarget === val ? "selected" : ""}>New Text in ${escapeHtml(f.replace(/\//g, " › "))}</option>`;
    })
  ].join("");

  const docOpts = docs.map(d => {
    const val = `doc:${d.id}`;
    const shortTitle = (d.title || d.id).split("—")[0].trim();
    const label = d.folder ? `${d.folder.replace(/\//g, " › ")} › ${shortTitle}` : shortTitle;
    return `<option value="${escapeHtml(val)}" ${selectedTarget === val ? "selected" : ""}>${escapeHtml(label)}</option>`;
  }).join("");

  return `
    <optgroup label="Create New Text">${newOpts}</optgroup>
    ${docOpts ? `<optgroup label="Import into Existing Text">${docOpts}</optgroup>` : ""}
  `;
}

function renderPdfExtractModalBody(statusMsg) {
  const body = document.getElementById("pdfExtractModalBody");
  if (!body) return;
  const prov = getActiveProviderInfo();
  const info = aiState.pdfInfo;
  const draft = aiState.pdfExtractedDraft;
  const opts = aiState.pdfOpts;
  const destTarget = resolveDefaultPdfDestTarget();
  const isExistingDoc = destTarget.startsWith("doc:");
  const destLayer = isExistingDoc ? (opts.destLayer || "primary") : "primary";
  const targetDocObj = isExistingDoc
    ? (state.corpus || []).find(d => d.id === destTarget.slice(4))
    : null;
  const targetDocName = targetDocObj ? (targetDocObj.title || targetDocObj.id).split("—")[0].trim() : "Text";
  const layerLabel = destLayer === "kakikudashi" ? "書き下し" : (destLayer === "english" ? "English" : "原文");
  const newFolderLabel = (!isExistingDoc && destTarget.slice(4))
    ? destTarget.slice(4).replace(/\//g, " › ")
    : "Library";

  let draftNotesHtml = "";
  if (draft && Array.isArray(draft.paragraphs)) {
    const flatNotes = [];
    draft.paragraphs.forEach((p, pi) => {
      (Array.isArray(p.notes) ? p.notes : []).forEach((n, ni) => {
        if (n && String(n.text || "").trim()) {
          flatNotes.push({ pi, ni, label: n.label || "", anchor: n.anchor || "", text: n.text });
        }
      });
    });
    if (flatNotes.length > 0) {
      draftNotesHtml = `
        <div class="settings-section-title" style="margin-top:12px;">Mapped PDF Notes (${flatNotes.length}) — Will Attach as Editorial Footnotes</div>
        <div class="pdf-notes-preview-list">
          ${flatNotes.map(fn => `
            <div class="pdf-note-preview-row">
              <div class="pdf-note-preview-main">
                ${fn.label ? `<span class="pdf-note-label-pill">${escapeHtml(fn.label)}</span>` : ""}
                ${fn.anchor ? `<span class="pdf-note-anchor-pill">「${escapeHtml(fn.anchor)}」</span>` : `<span class="pdf-note-anchor-pill is-para">Para ${fn.pi + 1}</span>`}
                <span class="pdf-note-preview-text">${escapeHtml(fn.text)}</span>
              </div>
              <button type="button" class="fn-del-btn" onclick="removePdfDraftNote(${fn.pi}, ${fn.ni})" title="Remove this note before importing">${UI_ICONS.close}</button>
            </div>
          `).join("")}
        </div>
      `;
    }
  }

  const importBtnLabel = isExistingDoc
    ? `Import into ${escapeHtml(targetDocName)} (${layerLabel})`
    : `Create New Text in ${escapeHtml(newFolderLabel)}`;

  const draftHtml = draft ? `
    <div class="settings-section-title" style="margin-top:12px;">Extracted Preview (Editable Before Importing)</div>
    ${!isExistingDoc ? `
      <div style="margin-bottom:6px;">
        <input type="text" id="pdfDraftTitleInp" value="${escapeHtml(draft.title || (info && info.title) || "")}" placeholder="New Document Title" style="width:100%;padding:6px 8px;border:1px solid var(--border-strong);border-radius:6px;">
      </div>
    ` : ""}
    <textarea id="pdfDraftPrimaryTa" class="layer-textarea jp-input" style="min-height:170px;">${escapeHtml((draft.paragraphs || []).map(p => p.primaryText).join("\n\n"))}</textarea>
    ${draftNotesHtml}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button type="button" class="btn btn-primary" onclick="applyPdfExtractedDraft()">${importBtnLabel}</button>
    </div>
  ` : "";

  const isKoten = opts.engine === "kotenocr";
  const kotenReady = Boolean(aiState.kotenOcrStatus && aiState.kotenOcrStatus.available);

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
      <div style="display:inline-flex;gap:4px;background:var(--bg-subtle);padding:3px;border-radius:8px;border:1px solid var(--border);">
        <button type="button" class="btn btn-sm ${!isKoten ? "active" : ""}" onclick="setPdfOcrEngine('ai')" ${aiState.pdfExtracting ? "disabled" : ""}>${UI_ICONS.ai} AI Vision</button>
        <button type="button" class="btn btn-sm ${isKoten ? "active" : ""}" onclick="setPdfOcrEngine('kotenocr')" ${aiState.pdfExtracting ? "disabled" : ""}>${UI_ICONS.scan} NDL古典籍OCR-Lite (Offline)</button>
      </div>
      ${!isKoten && !aiState.pdfExtracting ? `<button type="button" class="btn btn-sm" onclick="openAiImportModal()" title="Let Claude, ChatGPT, Gemini or another AI extract the PDF, then paste its reply">No API key? Use an external AI…</button>` : ""}
      ${isKoten ? `<span class="ai-key-pill ${kotenReady ? "is-ok" : ""}" title="${escapeHtml((aiState.kotenOcrStatus && aiState.kotenOcrStatus.repoPath) || "")}">${kotenReady ? "Local CPU Ready" : "Not Found"}</span>` : ""}
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--bg-subtle);padding:9px 12px;border-radius:8px;border:1px solid var(--border);">
      <div style="min-width:0;">
        <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          ${info ? escapeHtml(info.filename) : (isKoten ? "No PDF or manuscript images selected" : "No PDF selected yet")}
        </div>
        <div style="font-size:11.5px;color:var(--ink-muted);">
          ${isKoten
            ? (info ? `${info.pageCount} ${info.isImages ? "image(s)" : "page(s)"} · Local NDL古典籍OCR-Lite (free, offline, kuzushiji & kanseki)` : "Select a scanned woodblock/manuscript PDF or PNG/JPG/TIFF images")
            : (info ? `${info.pageCount} pages · Using ${escapeHtml(prov.name)} (${escapeHtml(prov.selectedModel)})` : `Select a scanned or digital PDF edition (uses ${escapeHtml(prov.name)})`)
          }
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button type="button" class="btn" onclick="choosePdfForExtraction()" ${aiState.pdfExtracting ? "disabled" : ""}>Choose PDF…</button>
        ${isKoten ? `<button type="button" class="btn" onclick="chooseImagesForKotenOcr()" ${aiState.pdfExtracting ? "disabled" : ""}>Choose Images…</button>` : ""}
      </div>
    </div>

    ${info ? `
      ${isKoten ? `
        <div class="pdf-opts-row">
          <label style="font-size:11.5px;color:var(--ink-muted);display:inline-flex;align-items:center;gap:5px;">
            Pages:
            <input type="number" id="pdfStartPageInp" min="1" max="${info.pageCount}" value="${Math.min(info.pageCount, opts.startPage || 1)}" onchange="onPdfOptionChanged()" style="width:56px;padding:2px 5px;border:1px solid var(--border-strong);border-radius:5px;font-size:12px;" ${aiState.pdfExtracting ? "disabled" : ""}>
            –
            <input type="number" id="pdfEndPageInp" min="1" max="${info.pageCount}" value="${Math.min(info.pageCount, opts.endPage || info.pageCount)}" onchange="onPdfOptionChanged()" style="width:56px;padding:2px 5px;border:1px solid var(--border-strong);border-radius:5px;font-size:12px;" ${aiState.pdfExtracting ? "disabled" : ""}>
          </label>
          <label class="pdf-opt-chk" title="Join detected vertical lines on each page into one flowing paragraph">
            <input type="checkbox" id="pdfOptKotenJoinLines" ${opts.kotenJoinLines !== false ? "checked" : ""} onchange="onPdfOptionChanged()" ${aiState.pdfExtracting ? "disabled" : ""}>
            <span>Join columns into paragraph</span>
          </label>
        </div>
      ` : `
        <div class="pdf-opts-row">
          <span style="font-size:11.5px;color:var(--ink-muted);">All ${info.pageCount} page${info.pageCount === 1 ? "" : "s"} (1 page at a time)</span>
          <label class="pdf-opt-chk"><input type="checkbox" id="pdfOptFurigana" ${opts.keepFurigana ? "checked" : ""} onchange="onPdfOptionChanged()"> Keep Furigana</label>
          <label class="pdf-opt-chk is-highlight" title="Extract headnotes, footnotes, or commentary from the PDF and pin each note to its exact word/phrase in the text">
            <input type="checkbox" id="pdfOptMapNotes" ${opts.mapNotes ? "checked" : ""} onchange="onPdfOptionChanged()">
            <span>Map PDF Notes to Text</span>
          </label>
        </div>
      `}

      <div class="pdf-dest-row">
        <label class="pdf-dest-field" for="pdfDestTargetSelect">
          <span class="pdf-dest-label">Save to</span>
          <select id="pdfDestTargetSelect" class="pdf-dest-select" onchange="onPdfOptionChanged(true)" ${aiState.pdfExtracting ? "disabled" : ""}>
            ${buildPdfDestinationOptionsHtml(destTarget)}
          </select>
        </label>
        ${isExistingDoc ? `
          <label class="pdf-dest-field is-layer" for="pdfDestLayerSelect">
            <span class="pdf-dest-label">Layer</span>
            <select id="pdfDestLayerSelect" class="pdf-dest-select" onchange="onPdfOptionChanged(true)" ${aiState.pdfExtracting ? "disabled" : ""}>
              <option value="primary" ${destLayer === "primary" ? "selected" : ""}>原文 (Primary)</option>
              <option value="kakikudashi" ${destLayer === "kakikudashi" ? "selected" : ""}>書き下し</option>
              <option value="english" ${destLayer === "english" ? "selected" : ""}>English</option>
            </select>
          </label>
        ` : ""}
      </div>
      <div style="margin-top:6px;">
        <label class="pdf-opt-chk" title="Organizes a copy of this PDF or image set inside Library Sources in Finder and links each extracted paragraph to its source page">
          <input type="checkbox" id="pdfOptAttachSource" ${opts.attachSource !== false ? "checked" : ""} onchange="onPdfOptionChanged()" ${aiState.pdfExtracting ? "disabled" : ""}>
          <span>Save PDF / scans into <strong>Library Sources</strong> (Finder) &amp; link pages to paragraphs</span>
        </label>
      </div>

      ${!isKoten ? `
        <div class="pdf-custom-prompt-wrap">
          <div class="pdf-custom-prompt-head">
            <label for="pdfCustomPromptTa"><strong>Custom Prompt / Instructions</strong> <span style="font-weight:400;color:var(--ink-tertiary);">(optional)</span></label>
            ${opts.customPrompt ? `<button type="button" class="ai-link-btn" onclick="clearPdfCustomPrompt()">Clear</button>` : ""}
          </div>
          <textarea id="pdfCustomPromptTa" class="pdf-custom-prompt-ta" rows="2" placeholder="e.g. Skip the modern Japanese translation at the bottom of the page; preserve collation variants as {{base|variant}}; keep historical kana orthography…" oninput="onPdfOptionChanged()" ${aiState.pdfExtracting ? "disabled" : ""}>${escapeHtml(opts.customPrompt || "")}</textarea>
        </div>
      ` : ""}

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        ${aiState.pdfExtracting ? `<button type="button" class="btn btn-danger" onclick="stopPdfAiExtraction()">${UI_ICONS.stop} Stop</button>` : ""}
        ${(!aiState.pdfExtracting && aiState.pdfResumePage && aiState.pdfResumePage > 1 && aiState.pdfResumePage <= info.pageCount) ? `<button type="button" class="btn" onclick="${isKoten ? `runPdfKotenOcrExtraction(${aiState.pdfResumePage})` : `runPdfAiExtraction(${aiState.pdfResumePage})`}">${UI_ICONS.refresh} Resume from p. ${aiState.pdfResumePage}</button>` : ""}
        ${isKoten
          ? `<button type="button" class="btn ${draft ? "" : "btn-primary"}" onclick="runPdfKotenOcrExtraction()" ${aiState.pdfExtracting || !kotenReady ? "disabled" : ""}>${aiState.pdfExtracting ? "Running OCR…" : `${UI_ICONS.scan} Run NDL古典籍OCR-Lite`}</button>`
          : `<button type="button" class="btn ${draft ? "" : "btn-primary"}" onclick="runPdfAiExtraction()" ${aiState.pdfExtracting ? "disabled" : ""}>${aiState.pdfExtracting ? "Extracting…" : `${UI_ICONS.ai} Extract with AI`}</button>`
        }
      </div>
    ` : ""}

    ${statusMsg ? `<div style="padding:12px 4px;font-size:12.5px;color:var(--accent);font-weight:500;">${escapeHtml(statusMsg)}</div>` : ""}
    ${draftHtml}
  `;
}

// ============================================================================
// 6B. IMPORT EDITORIAL NOTES FROM PDF (MAP ONTO EXISTING TEXT)
// ============================================================================

const pdfNotesState = {
  pdfInfo: null,
  extracting: false,
  draftNotes: null, // [{ label, paraId, sentIdx, anchor, text }]
  startPage: 1,
  endPage: 3,
  targetLayer: "primary", // "primary" | "kakikudashi" | "english"
  pinMode: "word_or_sentence", // "word_or_sentence" | "sentence"
  customPrompt: ""
};

window.openPdfNotesImportModal = async function() {
  await ensureAiConfigLoaded(false);
  const doc = getActiveDoc();
  if (!doc) return;
  const modal = document.getElementById("pdfNotesImportModal");
  if (!modal) return;
  // Default target layer to whatever layer the user is currently reading
  if (typeof stageView === "string" && stageView === "kakikudashi" && doc.hasKakikudashi) {
    pdfNotesState.targetLayer = "kakikudashi";
  } else {
    pdfNotesState.targetLayer = "primary";
  }
  // Reuse already-chosen PDF if user hasn't picked one specifically here yet
  if (!pdfNotesState.pdfInfo && aiState.pdfInfo) {
    pdfNotesState.pdfInfo = aiState.pdfInfo;
    pdfNotesState.startPage = 1;
    pdfNotesState.endPage = Math.min(aiState.pdfInfo.pageCount || 1, 3);
  }
  const titleEl = document.getElementById("pdfNotesImportModalTitle");
  if (titleEl) {
    titleEl.innerHTML = `${UI_ICONS.ai} Import PDF Notes — ${escapeHtml((doc.title || "").split("—")[0].trim())}`;
  }
  renderPdfNotesImportModalBody();
  modal.classList.add("open");
};

window.closePdfNotesImportModal = function() {
  if (pdfNotesState.extracting) return;
  const modal = document.getElementById("pdfNotesImportModal");
  if (modal) modal.classList.remove("open");
};

window.choosePdfForNotesImport = async function() {
  if (!nativeBridge.isAvailable) return;
  try {
    const info = await nativeBridge.invoke("pdfSelectFile");
    if (info && info.selected) {
      pdfNotesState.pdfInfo = info;
      pdfNotesState.draftNotes = null;
      pdfNotesState.resumePage = null;
      pdfNotesState.startPage = 1;
      pdfNotesState.endPage = info.pageCount || 1;
      renderPdfNotesImportModalBody();
    }
  } catch (err) {
    alert("Could not inspect PDF: " + (err.message || err));
  }
};

window.onPdfNotesOptionChanged = function() {
  const startInp = document.getElementById("pdfNotesStartPageInp");
  const endInp = document.getElementById("pdfNotesEndPageInp");
  const layerSel = document.getElementById("pdfNotesLayerSelect");
  const pinSel = document.getElementById("pdfNotesPinModeSelect");
  const promptTa = document.getElementById("pdfNotesCustomPromptTa");

  if (startInp) pdfNotesState.startPage = Math.max(1, parseInt(startInp.value, 10) || 1);
  if (endInp) pdfNotesState.endPage = Math.max(pdfNotesState.startPage, parseInt(endInp.value, 10) || pdfNotesState.startPage);
  if (layerSel) pdfNotesState.targetLayer = layerSel.value;
  if (pinSel) pdfNotesState.pinMode = pinSel.value;
  if (promptTa) pdfNotesState.customPrompt = promptTa.value;
};

window.clearPdfNotesCustomPrompt = function() {
  pdfNotesState.customPrompt = "";
  const ta = document.getElementById("pdfNotesCustomPromptTa");
  if (ta) ta.value = "";
};

window.removePdfNotesImportDraftItem = function(idx) {
  if (!Array.isArray(pdfNotesState.draftNotes)) return;
  pdfNotesState.draftNotes.splice(idx, 1);
  renderPdfNotesImportModalBody();
};

window.runPdfNotesAiExtraction = async function(resumeFromPage) {
  const doc = getActiveDoc();
  if (!doc || !pdfNotesState.pdfInfo || pdfNotesState.extracting) return;
  await ensureAiConfigLoaded(false);
  const prov = getActiveProviderInfo();
  if (prov.requiresKey && !prov.hasKey) {
    alert(`Please configure your API key for ${prov.name} in Settings (⌘,) first.`);
    return;
  }

  onPdfNotesOptionChanged();
  const { targetLayer, pinMode, customPrompt } = pdfNotesState;
  const endPage = Math.max(1, Number(pdfNotesState.pdfInfo.pageCount) || 1);
  const isResume = typeof resumeFromPage === "number" && resumeFromPage > 1 && resumeFromPage <= endPage;
  const startPage = isResume ? resumeFromPage : 1;
  const cleanCustom = String(customPrompt || "").trim();
  const layerLabel = targetLayer === "kakikudashi" ? "書き下し" : (targetLayer === "english" ? "English" : "原文");

  const totalPages = endPage;
  pdfNotesState.extracting = true;
  pdfNotesState.abortRequested = false;
  pdfNotesState.resumePage = null;
  const accumulatedNotes = (isResume && Array.isArray(pdfNotesState.draftNotes)) ? pdfNotesState.draftNotes.slice() : [];
  let currentPageNum = startPage;

  try {
    const useVision = Boolean(prov.supportsVision);

    const docSnapshot = (doc.paragraphs || []).map(p => {
      const { units } = getParaUnitsAndMeta(p);
      const layerText = targetLayer === "kakikudashi"
        ? (p.kakikudashiText || "")
        : (targetLayer === "english" ? (p.englishText || "") : (p.primaryText || ""));
      return {
        paraId: p.id,
        primarySentences: units.map((u, idx) => ({ sentIdx: idx, text: u.text })),
        targetLayerText: layerText
      };
    });

    const customBlock = cleanCustom
      ? `\nADDITIONAL USER INSTRUCTIONS (follow these carefully):\n${cleanCustom}`
      : "";

    const sysPrompt = `You are an expert philologist of Classical Japanese and Kanbun texts.
The user ALREADY has the main text imported in their workspace (provided below as EXISTING DOCUMENT).
Your job is ONLY to extract the editorial notes (頭注 / 脚注 / 補注 / footnotes / endnotes / commentary) from the provided single PDF page and map each note to the exact location it points to in the EXISTING DOCUMENT.

Return ONLY valid JSON (no markdown code fences) with this exact schema:
{
  "notes": [
    {
      "label": "original note number or marker in the PDF (e.g. '一', '六', '一〇', '1', '①')",
      "paraId": "exact paraId from EXISTING DOCUMENT (e.g. 'p1')",
      "sentIdx": 0,
      "anchor": "exact surface word or short phrase from EXISTING DOCUMENT's targetLayerText (${layerLabel}) that this note glosses (omit furigana parentheses and note numbers), or empty string if the note applies to the whole sentence",
      "text": "full text of the editorial note from the PDF"
    }
  ]
}

CRITICAL RULES:
- Look closely at where each note marker (一, 二, 三, 四, …, 一〇, ①, 1, etc.) is placed in the PDF's main text, then find the matching sentence (paraId + 0-based sentIdx) in EXISTING DOCUMENT.
- EXISTING DOCUMENT may include Kanbun kunten markup: 返り点 (\`^レ\`, \`^一\`, \`^二\`, \`^上\`, \`^下\`, \`^一レ\`, or Unicode \`㆑\`–\`㆟\`) and 送り仮名 (\`_ズ\`, \`_テ\`, \`_ナリ\`), plus furigana \`漢字（ふりがな）\`. Treat those as reading/gloss marks on the underlying kanji—OMIT furigana, 返り点, and 送り仮名 from "anchor" so the app can pin the note cleanly onto the exact kanji word/phrase.
- Even if the PDF is a 書き下し edition and the user's targetLayer is 原文 (or vice versa), match by meaning/content to the exact corresponding sentence (paraId + sentIdx), and set "anchor" to the exact corresponding surface word/phrase inside EXISTING DOCUMENT's targetLayerText (without furigana or kunten marks).
- Only include notes whose referenced passage actually exists in EXISTING DOCUMENT; skip notes that belong to a different chapter/story printed on the same PDF page (e.g. skip notes for a following section not present in EXISTING DOCUMENT).
- Preserve the complete scholarly content of each editorial note accurately.${customBlock}`;

    const validParaIds = new Set((doc.paragraphs || []).map(p => p.id));
    const fallbackParaId = (doc.paragraphs && doc.paragraphs[0] && doc.paragraphs[0].id) || "p1";

    for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
      if (pdfNotesState.abortRequested) break;
      currentPageNum = pageNum;
      const stepIdx = pageNum;
      renderPdfNotesImportModalBody(
        `Page ${pageNum} of ${totalPages}: mapping editorial notes onto "${(doc.title || "").split("—")[0].trim()}" (${layerLabel})…`
      );

      const extracted = await nativeBridge.invoke("pdfExtractPages", {
        path: pdfNotesState.pdfInfo.path,
        startPage: pageNum,
        endPage: pageNum,
        renderImages: useVision
      });

      const pages = (extracted && Array.isArray(extracted.pages)) ? extracted.pages : [];
      if (!pages.length) continue;

      const images = useVision
        ? pages.filter(p => p.pngBase64).map(p => ({ mimeType: "image/jpeg", base64Data: p.pngBase64 }))
        : [];
      const embeddedPreview = pages.map(p => `--- Page ${p.pageNumber} Embedded Text ---\n${p.embeddedText || "(scanned image page)"}`).join("\n\n");

      const res = await nativeBridge.invoke("aiChat", {
        provider: aiState.activeProvider,
        model: prov.selectedModel,
        systemPrompt: sysPrompt,
        messages: [{
          role: "user",
          text: `Map editorial notes from page ${pageNum} (page ${stepIdx} of ${totalPages}) of "${pdfNotesState.pdfInfo.filename}" onto EXISTING DOCUMENT (targetLayer: ${targetLayer}, pinMode: ${pinMode}).\n\n=== EXISTING DOCUMENT ===\n${JSON.stringify(docSnapshot, null, 2)}\n\n=== PDF EMBEDDED TEXT ===\n${embeddedPreview}`,
          images
        }]
      });

      const raw = String((res && res.reply) || "").trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        const firstBrace = raw.indexOf("{");
        const lastBrace = raw.lastIndexOf("}");
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
        } else {
          throw new Error(`Page ${pageNum}: AI did not return valid JSON for the extracted notes.`);
        }
      }

      const rawList = Array.isArray(parsed && parsed.notes) ? parsed.notes : [];
      rawList
        .filter(n => n && String(n.text || "").trim())
        .forEach(n => {
          accumulatedNotes.push({
            label: String(n.label || "").trim(),
            paraId: validParaIds.has(n.paraId) ? n.paraId : fallbackParaId,
            sentIdx: Math.max(0, Number.isFinite(Number(n.sentIdx)) ? Math.floor(Number(n.sentIdx)) : 0),
            anchor: String(n.anchor || "").trim(),
            text: String(n.text || "").trim()
          });
        });
    }

    pdfNotesState.draftNotes = accumulatedNotes;
    if (pdfNotesState.abortRequested && currentPageNum <= endPage) {
      pdfNotesState.resumePage = currentPageNum;
    } else {
      pdfNotesState.resumePage = null;
    }
  } catch (err) {
    const isCancelled = pdfNotesState.abortRequested || /stopped by user/i.test(String((err && err.message) || err));
    if (currentPageNum > 1 && currentPageNum <= endPage) {
      pdfNotesState.resumePage = currentPageNum;
    }
    if (accumulatedNotes.length > 0) {
      pdfNotesState.draftNotes = accumulatedNotes;
      if (!isCancelled) {
        alert(`Stopped on PDF page ${currentPageNum}: ${err.message || err}\n\nYour ${accumulatedNotes.length} already-mapped note(s) are kept below. Click Resume from p. ${currentPageNum} to continue.`);
      }
    } else if (!isCancelled) {
      alert("PDF notes import error: " + (err.message || err));
    }
  } finally {
    const wasStopped = Boolean(pdfNotesState.abortRequested);
    pdfNotesState.extracting = false;
    pdfNotesState.abortRequested = false;
    renderPdfNotesImportModalBody(wasStopped ? (accumulatedNotes.length ? `Stopped on p. ${currentPageNum} — kept ${accumulatedNotes.length} mapped note(s) below.` : "Stopped.") : "");
  }
};

window.applyPdfNotesImportDraft = async function() {
  const doc = getActiveDoc();
  const notes = pdfNotesState.draftNotes;
  if (!doc || !Array.isArray(notes) || !notes.length) return;

  onPdfNotesOptionChanged();
  const layer = (pdfNotesState.targetLayer === "kakikudashi" || pdfNotesState.targetLayer === "english")
    ? pdfNotesState.targetLayer
    : "primary";
  const pinMode = pdfNotesState.pinMode === "sentence" ? "sentence" : "word_or_sentence";
  const layerLabel = layer === "kakikudashi" ? "書き下し" : (layer === "english" ? "English" : "原文");

  const allowed = await requestAiEditPermission({
    title: `Import ${notes.length} Editorial Note(s) from PDF`,
    targetLabel: `${(doc.title || "").split("—")[0].trim()} (${layerLabel})`,
    beforePreview: "Existing text layers will NOT be modified.",
    afterPreview: notes.slice(0, 8).map(n => `${n.label ? `[${n.label}] ` : ""}${n.anchor ? `「${n.anchor}」 ` : `(${n.paraId} #${n.sentIdx + 1}) `}${n.text.slice(0, 70)}`).join("\n") + (notes.length > 8 ? `\n…and ${notes.length - 8} more` : "")
  });
  if (!allowed) return;

  const runId = beginAiRunCheckpoint("Import PDF Editorial Notes");
  try {
    pushUndoSnapshot("Import PDF editorial notes", "");
    if (!isScribe) toggleRole();

    const nowMs = Date.now();
    const isEnglish = layer === "english";
    const searchCursors = new Map();
    let attachedWordCount = 0;
    let attachedSentCount = 0;

    notes.forEach((nObj, idx) => {
      const para = (doc.paragraphs || []).find(p => p.id === nObj.paraId) || doc.paragraphs[0];
      if (!para) return;
      const fullRaw = layer === "kakikudashi"
        ? (para.kakikudashiText || "")
        : (layer === "english" ? (para.englishText || "") : (para.primaryText || ""));
      const { units, metaArr } = getParaUnitsAndMeta(para);
      const safeSentIdx = Math.min(Math.max(0, nObj.sentIdx || 0), Math.max(0, metaArr.length - 1));

      const formattedText = (nObj.label && !nObj.text.startsWith(nObj.label) && !nObj.text.startsWith(`[${nObj.label}]`))
        ? `[${nObj.label}] ${nObj.text}`
        : nObj.text;

      let pinnedToWord = false;
      if (pinMode === "word_or_sentence" && nObj.anchor && fullRaw && typeof findRawSpanForSurface === "function") {
        // Prefer searching inside the matched sentence range when targeting primary layer
        let hintStart = searchCursors.get(para.id) || 0;
        let hintEnd = fullRaw.length;
        if (layer === "primary" && units[safeSentIdx]) {
          hintStart = units[safeSentIdx].start;
          hintEnd = units[safeSentIdx].end;
        }
        const span = findRawSpanForSurface(fullRaw, nObj.anchor, hintStart, hintEnd, isEnglish)
          || findRawSpanForSurface(fullRaw, nObj.anchor, searchCursors.get(para.id) || 0, fullRaw.length, isEnglish)
          || findRawSpanForSurface(fullRaw, nObj.anchor, 0, fullRaw.length, isEnglish);

        if (span && span.end > span.start) {
          searchCursors.set(para.id, span.end);
          para.highlights = Array.isArray(para.highlights) ? para.highlights : [];
          para.highlights.push({
            id: `hl_pdfnote_${nowMs}_${idx}_${Math.floor(Math.random() * 10000)}`,
            layer,
            start: span.start,
            end: span.end,
            snapshot: fullRaw.slice(span.start, span.end),
            color: "amber",
            note: { createdAt: nowMs, updatedAt: nowMs, text: formattedText },
            comment: null
          });
          pinnedToWord = true;
          attachedWordCount++;
        }
      }

      if (!pinnedToWord && metaArr[safeSentIdx]) {
        const targetMeta = metaArr[safeSentIdx];
        targetMeta.notes = Array.isArray(targetMeta.notes) ? targetMeta.notes : [];
        const sentNoteText = nObj.anchor ? `「${nObj.anchor}」 ${formattedText}` : formattedText;
        targetMeta.notes.push({ createdAt: nowMs, updatedAt: nowMs, text: sentNoteText });
        attachedSentCount++;
      }
    });

    (doc.paragraphs || []).forEach(p => {
      if (typeof syncHighlightSnapshots === "function") syncHighlightSnapshots(p);
    });

    const totalAdded = attachedWordCount + attachedSentCount;
    aiState.runCheckpoints[runId].edits.push({
      summary: `Imported ${totalAdded} PDF note(s) into ${(doc.title || "").split("—")[0].trim()} (${layerLabel})`
    });
    saveState();
    setNotesRailTab("notes");
    renderPrimaryStage();
    renderNotesRail();
    pdfNotesState.draftNotes = null;
    closePdfNotesImportModal();
  } finally {
    finalizeAiRunCheckpoint(runId);
  }
};

function renderPdfNotesImportModalBody(statusMsg) {
  const body = document.getElementById("pdfNotesImportModalBody");
  if (!body) return;
  const doc = getActiveDoc();
  const prov = getActiveProviderInfo();
  const info = pdfNotesState.pdfInfo;
  const notes = pdfNotesState.draftNotes;

  let previewHtml = "";
  if (Array.isArray(notes)) {
    if (notes.length === 0) {
      previewHtml = `<div style="padding:12px 4px;font-size:12.5px;color:var(--ink-muted);">No matching editorial notes were found on pages ${pdfNotesState.startPage}–${pdfNotesState.endPage}. Try adjusting the page range or adding instructions.</div>`;
    } else {
      previewHtml = `
        <div class="settings-section-title" style="margin-top:12px;">Extracted &amp; Mapped Notes (${notes.length}) — Review Before Importing</div>
        <div class="pdf-notes-preview-list">
          ${notes.map((fn, idx) => `
            <div class="pdf-note-preview-row">
              <div class="pdf-note-preview-main">
                ${fn.label ? `<span class="pdf-note-label-pill">${escapeHtml(fn.label)}</span>` : ""}
                <span class="pdf-note-anchor-pill is-para">${escapeHtml(fn.paraId)} · #${fn.sentIdx + 1}</span>
                ${fn.anchor ? `<span class="pdf-note-anchor-pill">「${escapeHtml(fn.anchor)}」</span>` : ""}
                <span class="pdf-note-preview-text">${escapeHtml(fn.text)}</span>
              </div>
              <button type="button" class="fn-del-btn" onclick="removePdfNotesImportDraftItem(${idx})" title="Remove this note before importing">${UI_ICONS.close}</button>
            </div>
          `).join("")}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
          <button type="button" class="btn btn-primary" onclick="applyPdfNotesImportDraft()">Import ${notes.length} Note${notes.length === 1 ? "" : "s"} into ${escapeHtml((doc && doc.title || "Text").split("—")[0].trim())}</button>
        </div>
      `;
    }
  }

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--bg-subtle);padding:9px 12px;border-radius:8px;border:1px solid var(--border);">
      <div style="min-width:0;">
        <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          ${info ? escapeHtml(info.filename) : "Choose a PDF containing editorial notes (頭注・脚注・補注)"}
        </div>
        <div style="font-size:11.5px;color:var(--ink-muted);">
          ${info ? `${info.pageCount} pages · Using ${escapeHtml(prov.name)} (${escapeHtml(prov.selectedModel)}) · Existing text will stay untouched` : `Extracts only the notes and maps them onto your existing text using ${escapeHtml(prov.name)}`}
        </div>
      </div>
      <button type="button" class="btn" onclick="choosePdfForNotesImport()" ${pdfNotesState.extracting ? "disabled" : ""}>${info ? "Change PDF…" : "Choose PDF…"}</button>
    </div>

    ${info ? `
      <div class="pdf-opts-row">
        <span style="font-size:11.5px;color:var(--ink-muted);">All ${info.pageCount} page${info.pageCount === 1 ? "" : "s"} (1 page at a time)</span>
      </div>

      <div class="pdf-dest-row">
        <label class="pdf-dest-field" for="pdfNotesLayerSelect">
          <span class="pdf-dest-label">Map onto</span>
          <select id="pdfNotesLayerSelect" class="pdf-dest-select" onchange="onPdfNotesOptionChanged()" ${pdfNotesState.extracting ? "disabled" : ""}>
            <option value="primary" ${pdfNotesState.targetLayer === "primary" ? "selected" : ""}>原文 (Primary)</option>
            <option value="kakikudashi" ${pdfNotesState.targetLayer === "kakikudashi" ? "selected" : ""}>書き下し</option>
            <option value="english" ${pdfNotesState.targetLayer === "english" ? "selected" : ""}>English</option>
          </select>
        </label>
        <label class="pdf-dest-field" for="pdfNotesPinModeSelect">
          <span class="pdf-dest-label">Attach to</span>
          <select id="pdfNotesPinModeSelect" class="pdf-dest-select" onchange="onPdfNotesOptionChanged()" ${pdfNotesState.extracting ? "disabled" : ""}>
            <option value="word_or_sentence" ${pdfNotesState.pinMode === "word_or_sentence" ? "selected" : ""}>Exact word/phrase (fallback to sentence)</option>
            <option value="sentence" ${pdfNotesState.pinMode === "sentence" ? "selected" : ""}>Sentence level</option>
          </select>
        </label>
      </div>

      <div class="pdf-custom-prompt-wrap">
        <div class="pdf-custom-prompt-head">
          <label for="pdfNotesCustomPromptTa"><strong>Custom Prompt / Instructions</strong> <span style="font-weight:400;color:var(--ink-tertiary);">(optional)</span></label>
          ${pdfNotesState.customPrompt ? `<button type="button" class="ai-link-btn" onclick="clearPdfNotesCustomPrompt()">Clear</button>` : ""}
        </div>
        <textarea id="pdfNotesCustomPromptTa" class="pdf-custom-prompt-ta" rows="2" placeholder="e.g. Only import notes for 下巻 序 (skip 第一縁 on page 3); include source citation SNKBT 30…" oninput="onPdfNotesOptionChanged()" ${pdfNotesState.extracting ? "disabled" : ""}>${escapeHtml(pdfNotesState.customPrompt || "")}</textarea>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        ${pdfNotesState.extracting ? `<button type="button" class="btn btn-danger" onclick="stopPdfNotesExtraction()">${UI_ICONS.stop} Stop</button>` : ""}
        ${(!pdfNotesState.extracting && pdfNotesState.resumePage && pdfNotesState.resumePage > 1 && pdfNotesState.resumePage <= info.pageCount) ? `<button type="button" class="btn" onclick="runPdfNotesAiExtraction(${pdfNotesState.resumePage})">${UI_ICONS.refresh} Resume from p. ${pdfNotesState.resumePage}</button>` : ""}
        <button type="button" class="btn ${notes && notes.length ? "" : "btn-primary"}" onclick="runPdfNotesAiExtraction()" ${pdfNotesState.extracting ? "disabled" : ""}>
          ${pdfNotesState.extracting ? "Extracting Notes…" : `${UI_ICONS.ai} Extract &amp; Map Notes`}
        </button>
      </div>
    ` : ""}

    ${statusMsg ? `<div style="padding:12px 4px;font-size:12.5px;color:var(--accent);font-weight:500;">${escapeHtml(statusMsg)}</div>` : ""}
    ${previewHtml}
  `;
}

// ============================================================================
// 7. RENDER AI AGENT PANEL & SETTINGS SECTION
// ============================================================================

function renderAiAgentHeaderControls() {
  const host = document.getElementById("aiAgentProviderBar");
  if (!host) return;
  const prov = getActiveProviderInfo();
  const provOpts = aiState.providers.map(p =>
    `<option value="${escapeHtml(p.id)}" ${p.id === aiState.activeProvider ? "selected" : ""}>${escapeHtml(p.name)}${p.hasKey || !p.requiresKey ? "" : " (No Key)"}</option>`
  ).join("");

  const safeProvId = escapeHtml(prov.id).replace(/'/g, "\\'");

  host.innerHTML = `
    <div class="ai-config-stack">
      <select class="ai-prov-select" onchange="onChangeAiProvider(this.value)" title="AI Provider">
        ${provOpts}
      </select>
      <div class="ai-model-combo" id="aiAgentModelCombo">
        <input type="text" id="aiAgentModelInput" class="ai-model-input" value="${escapeHtml(prov.selectedModel || "")}" placeholder="Model ID" onfocus="openAiModelPicker('agent', '${safeProvId}', event)" oninput="filterAiModelPicker('agent', '${safeProvId}', this.value)" onchange="onChangeAiModel('${safeProvId}', this.value)" title="Choose a model or type any model ID">
        <button type="button" class="ai-model-chevron" onclick="toggleAiModelPicker('agent', '${safeProvId}', event)" title="Show available models">${UI_ICONS.chevDown}</button>
      </div>
    </div>
    <div class="ai-prov-subrow">
      <button type="button" class="ai-action-pill" onclick="openPdfExtractModal()" title="Extract Classical Japanese text &amp; notes from a PDF">
        <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
        <span>Extract PDF</span>
      </button>
      <button type="button" class="ai-clear-btn" onclick="clearAiAgentChat()" ${aiState.running ? "disabled" : ""} title="Clear conversation">Clear</button>
    </div>
  `;

  const sendBtn = document.getElementById("aiAgentSendBtn");
  const stopBtn = document.getElementById("aiAgentStopBtn");
  if (sendBtn) sendBtn.style.display = aiState.running ? "none" : "inline-flex";
  if (stopBtn) stopBtn.style.display = aiState.running ? "inline-flex" : "none";
}

function formatSimpleMarkdown(text) {
  const esc = escapeHtml(String(text || ""));
  return esc
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code class=\"ai-inline-code\">$1</code>")
    .replace(/\n/g, "<br>");
}

function renderAiAgentTranscript() {
  const body = document.getElementById("aiAgentBody");
  if (!body) return;

  if (!aiState.messages.length) {
    body.innerHTML = `
      <div class="ai-empty-welcome">
        <div class="ai-welcome-title">${UI_ICONS.ai} Workbench AI Scholar</div>
        <div class="ai-welcome-sub">Aware of your texts, 書き下し &amp; English spans, philological markup, and local MDict dictionaries.</div>
        <div class="ai-starter-chips">
          <button type="button" class="ai-chip-btn" onclick="sendAiQuickPrompt('Read the active document and use map_layer_spans to map the existing 書き下し text in each paragraph to its corresponding 原文 sentences without modifying the text or notes.')">Map existing 書き下し to 原文</button>
          <button type="button" class="ai-chip-btn" onclick="sendAiQuickPrompt('Generate scholarly 書き下し for the active text and link it to each sentence.')">Generate 書き下し for this text</button>
          <button type="button" class="ai-chip-btn" onclick="sendAiQuickPrompt('Translate the active text into scholarly English aligned by paragraph.')">Translate this text to English</button>
          <button type="button" class="ai-chip-btn" onclick="sendAiQuickPrompt('Add furigana readings in 漢字（ふりがな） format to difficult kanji in the active sentence or paragraph.')">Add 振仮名 to 原文</button>
          <button type="button" class="ai-chip-btn" onclick="sendAiQuickPrompt('Analyze key classical vocabulary and grammar in the active passage using the built-in dictionaries, and add footnotes.')">Look up terms &amp; draft footnotes</button>
          <button type="button" class="ai-chip-btn" onclick="openPdfExtractModal()">Extract Classical Japanese from PDF…</button>
        </div>
      </div>
    `;
    return;
  }

  body.innerHTML = aiState.messages.map(m => {
    if (m.role === "user") {
      return `<div class="ai-msg is-user"><div class="ai-msg-bubble">${formatSimpleMarkdown(m.text)}</div></div>`;
    }
    const toolsHtml = (m.toolLogs && m.toolLogs.length)
      ? `<div class="ai-tool-logs">${m.toolLogs.map(l => `<div class="ai-tool-log-item">${escapeHtml(l)}</div>`).join("")}</div>`
      : "";

    let runCheckpointHtml = "";
    if (m.runId && aiState.runCheckpoints[m.runId]) {
      const cp = aiState.runCheckpoints[m.runId];
      if (cp.edits.length > 0) {
        runCheckpointHtml = cp.reverted
          ? `<div class="ai-msg-runbar is-reverted"><span>${UI_ICONS.undo} Reverted all ${cp.edits.length} change(s) from this run</span></div>`
          : `<div class="ai-msg-runbar">
               <span>${UI_ICONS.ai} ${cp.edits.length} ${cp.edits.length === 1 ? "edit" : "edits"} applied</span>
               <button type="button" class="ai-msg-revert-btn" onclick="undoAiRunChanges('${escapeHtml(cp.id)}')">${UI_ICONS.undo} Undo Run</button>
             </div>`;
      }
    }

    return `
      <div class="ai-msg is-assistant">
        ${m.modelBadge ? `<div class="ai-msg-badge">${escapeHtml(m.modelBadge)}</div>` : ""}
        ${toolsHtml}
        <div class="ai-msg-bubble">${formatSimpleMarkdown(m.text)}</div>
        ${runCheckpointHtml}
      </div>
    `;
  }).join("");

  body.scrollTop = body.scrollHeight;
}

function buildAiSettingsSectionHtml() {
  const provRows = aiState.providers.map(p => {
    const safeId = escapeHtml(p.id).replace(/'/g, "\\'");
    const isLocalCli = Boolean(p.isLocalCli) || p.id === "antigravity";
    const cliCmd = p.cliCommand || (p.id === "antigravity" ? "agy" : p.id);
    let badge;
    if (isLocalCli) {
      if (p.cliAvailable) {
        badge = `<span class="ai-key-pill is-ok" title="${escapeHtml(p.cliDetectedPath || "")}">${escapeHtml(cliCmd)} CLI Ready</span>`;
      } else if (p.cliBridgeConnected) {
        badge = `<span class="ai-key-pill">${escapeHtml(cliCmd)} CLI Not Found</span>`;
      } else {
        badge = `<span class="ai-key-pill">Bridge Offline</span>`;
      }
    } else if (!p.requiresKey) {
      badge = `<span class="ai-key-pill is-ok">Local / Optional Key</span>`;
    } else if (p.hasKey) {
      badge = `<span class="ai-key-pill is-ok">Key in Keychain (${escapeHtml(p.maskedKey)})</span>`;
    } else {
      badge = `<span class="ai-key-pill">No Key</span>`;
    }

    const leftInputHtml = isLocalCli
      ? `<input type="text" id="ai_cli_path_inp_${escapeHtml(p.id)}" value="${escapeHtml(p.cliCustomPath || "")}" placeholder="${p.cliDetectedPath ? "Auto: " + escapeHtml(p.cliDetectedPath) : "Optional path to " + escapeHtml(cliCmd) + " binary (auto-detected)…"}" style="padding:5px 8px;font-size:12px;border:1px solid var(--border-strong);border-radius:6px;">`
      : `<input type="password" id="ai_key_inp_${escapeHtml(p.id)}" placeholder="${p.hasKey ? "Enter new key to replace…" : (p.requiresKey ? "Paste API key (saved in Keychain)…" : "Optional Bearer key…")}" style="padding:5px 8px;font-size:12px;border:1px solid var(--border-strong);border-radius:6px;">`;

    return `
      <div class="settings-card-row" style="flex-direction:column;align-items:stretch;gap:7px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="radio" name="aiActiveProvRadio" ${p.id === aiState.activeProvider ? "checked" : ""} onchange="onChangeAiProvider('${safeId}')">
            <strong>${escapeHtml(p.name)}</strong>
          </label>
          ${badge}
        </div>
        ${isLocalCli ? `<div class="settings-card-sub" style="margin-top:-2px;">Uses your signed-in local <code>${escapeHtml(cliCmd)}</code> CLI session — no API key needed. Run <code>${escapeHtml(cliCmd)}</code> once in Terminal to sign in.${cliCmd === "claude" ? ` To install it: <code>curl -fsSL https://claude.ai/install.sh | bash</code> (the copy inside the Claude desktop app can't be used on its own).` : ""}</div>` : ""}
        ${p.id === "custom" ? `
          <input type="text" id="ai_custom_url_inp" value="${escapeHtml(aiState.customBaseURL)}" placeholder="Base URL (e.g. http://localhost:11434/v1)" style="padding:5px 8px;font-size:12px;border:1px solid var(--border-strong);border-radius:6px;">
        ` : ""}
        <div style="display:grid;grid-template-columns:1fr 190px auto;gap:6px;align-items:center;">
          ${leftInputHtml}
          <div class="ai-model-combo" id="ai_model_combo_${escapeHtml(p.id)}">
            <input type="text" id="ai_model_inp_${escapeHtml(p.id)}" class="ai-settings-model-inp" value="${escapeHtml(p.selectedModel || "")}" placeholder="Model ID" onfocus="openAiModelPicker('settings', '${safeId}', event)" oninput="filterAiModelPicker('settings', '${safeId}', this.value)">
            <button type="button" class="ai-model-chevron" onclick="toggleAiModelPicker('settings', '${safeId}', event)" title="Show available models">${UI_ICONS.chevDown}</button>
          </div>
          <div style="display:inline-flex;gap:4px;">
            <button type="button" class="btn btn-sm" onclick="saveAiProviderKeyFromSettings('${safeId}')">Save</button>
            <button type="button" class="btn btn-sm ai-fetch-models-btn" onclick="fetchLiveModelsForProvider('${safeId}', this)" title="Fetch available models">Models</button>
            ${(!isLocalCli && p.hasKey) ? `<button type="button" class="btn btn-sm" onclick="clearAiProviderKeyFromSettings('${safeId}')" title="Remove key from Keychain">${UI_ICONS.close}</button>` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="settings-section-title">AI Agent &amp; Multi-Provider API Keys (macOS Keychain)</div>
    <div class="settings-card-group">
      <div class="settings-card-row">
        <div>
          <strong>Automatically Allow AI Edits</strong>
          <div class="settings-card-sub">When off, a reminder pop-up shows a before/after preview whenever AI edits text</div>
        </div>
        <input type="checkbox" ${aiState.autoAllowEdits ? "checked" : ""} onchange="setAutoAllowAiEdits(this.checked)">
      </div>
      ${provRows || `<div class="settings-card-row"><span style="color:var(--ink-muted);">Loading AI providers…</span></div>`}
    </div>
  `;
}
