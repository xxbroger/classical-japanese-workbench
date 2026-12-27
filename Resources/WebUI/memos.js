// ============================================================================
// MEMO PAGES — free-form writing about a whole text (doc.memos)
// ============================================================================
// A memo is { id, title, html, createdAt, updatedAt }. `html` only ever holds the tags below:
// everything read from disk, imported or pasted goes through sanitizeMemoHtml first.
// Memos are private: exports leave them out unless the user ticks the box.

const MEMO_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "UL", "OL", "LI", "BLOCKQUOTE"]);
const MEMO_INLINE_TAGS = new Set(["STRONG", "EM", "U", "S", "A", "BR", "RUBY", "RT", "RP"]);
const MEMO_TAG_ALIASES = { B: "STRONG", I: "EM", STRIKE: "S", DEL: "S", INS: "U", DIV: "P", H4: "H3", H5: "H3", H6: "H3" };
const MEMO_DROPPED_TAGS = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "NOSCRIPT", "TITLE", "META", "LINK", "SVG", "MATH", "HEAD", "BUTTON", "SELECT", "TEXTAREA"]);
const EMPTY_MEMO_HTML = "<p><br></p>";

const memoView = {
  docId: "",
  memoId: "",        // "" = no memo open
  renderedHtml: "",  // stored html the editor on screen came from / was last saved to
  dirty: false,
  timer: null,
  full: false,        // true = covers the reading area, false = beside the text (remembered)
  dockSide: "right",  // side of the text it sits on (remembered)
  inUse: false        // the last click or focus was in the memo, so undo belongs to it
};

function memoCoversText() {
  return Boolean(memoView.memoId) && memoView.full;
}

function memoIsUndoTarget() {
  return Boolean(memoView.memoId) && (memoView.full || memoView.inUse);
}

// Something in the text is about to be shown: a full-page memo gets out of the way, one beside the text stays
function uncoverText() {
  if (memoCoversText()) closeMemo();
}

function setMemoInUse(inUse) {
  if (memoView.inUse === inUse) return;
  memoView.inUse = inUse;
  syncUndoRedoButtons();
}

// ---- Clean HTML ------------------------------------------------------------------

function safeMemoLink(raw) {
  const s = String(raw || "").trim();
  return /^(https?:\/\/|mailto:)[^\s]+$/i.test(s) ? s : "";
}

function sanitizeMemoHtml(rawHtml) {
  const raw = String(rawHtml || "");
  if (!raw.trim() || typeof DOMParser === "undefined") return "";
  const src = new DOMParser().parseFromString(raw, "text/html"); // inert: runs no scripts, loads nothing
  const out = document.implementation.createHTMLDocument("");

  const copyChildren = (from, to) => {
    Array.from(from.childNodes).forEach(node => {
      if (node.nodeType === 3) {
        to.appendChild(out.createTextNode(node.nodeValue.replace(/\u200b/g, "")));
        return;
      }
      if (node.nodeType !== 1) return;
      const rawTag = node.tagName.toUpperCase();
      if (MEMO_DROPPED_TAGS.has(rawTag)) return;
      const tag = MEMO_TAG_ALIASES[rawTag] || rawTag;
      if (!MEMO_BLOCK_TAGS.has(tag) && !MEMO_INLINE_TAGS.has(tag)) {
        copyChildren(node, to);
        return;
      }
      // Browsers put lists inside paragraphs while editing; a paragraph can't hold blocks when read back
      if (tag === "P" && node.querySelector("p,div,h1,h2,h3,h4,h5,h6,ul,ol,blockquote")) {
        copyChildren(node, to);
        return;
      }
      const el = out.createElement(tag);
      if (tag === "A") {
        const href = safeMemoLink(node.getAttribute("href"));
        if (!href) { copyChildren(node, to); return; }
        el.setAttribute("href", href);
      }
      copyChildren(node, el);
      to.appendChild(el);
    });
  };
  copyChildren(src.body, out.body);

  // Loose text between blocks becomes paragraphs
  let run = null;
  Array.from(out.body.childNodes).forEach(node => {
    const isBlock = node.nodeType === 1 && MEMO_BLOCK_TAGS.has(node.tagName) && node.tagName !== "LI";
    if (isBlock) { run = null; return; }
    if (!run) {
      if (node.nodeType === 3 && !node.nodeValue.trim()) { node.remove(); return; }
      run = out.createElement("p");
      out.body.insertBefore(run, node);
    }
    run.appendChild(node);
  });
  // Left over from splitting (a blank line the user typed holds a <br>, so it stays)
  out.body.querySelectorAll("p, h1, h2, h3, blockquote, li, strong, em, u, s, a").forEach(el => {
    if (!el.firstChild) el.remove();
  });
  return out.body.innerHTML;
}

// ---- Data ------------------------------------------------------------------------

function normalizeMemos(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  return rawList.map(m => {
    if (!m || typeof m !== "object") return null;
    let id = sanitizeSafeId(m.id, "memo");
    while (seen.has(id)) id = sanitizeSafeId("", "memo");
    seen.add(id);
    return {
      id,
      title: String(m.title || "").slice(0, 300),
      html: sanitizeMemoHtml(m.html),
      createdAt: Number(m.createdAt) || 0,
      updatedAt: Number(m.updatedAt) || 0
    };
  }).filter(Boolean);
}

function getDocMemos(doc) {
  return doc && Array.isArray(doc.memos) ? doc.memos : [];
}

// Texts without memos have no `memos` field at all, so their files stay as they were
function setDocMemos(doc, list) {
  if (list && list.length) doc.memos = list;
  else delete doc.memos;
}

function memoDisplayTitle(memo) {
  return (memo.title || "").trim() || "Untitled memo";
}

function findMemo(docId, memoId) {
  const doc = (state.corpus || []).find(d => d.id === docId);
  const memo = getDocMemos(doc).find(m => m.id === memoId);
  return memo ? { doc, memo } : null;
}

// `toDoc` replaces `fromDoc` (undo, AI revert, edit from the editor window): memos aren't part of
// those changes, so the current ones stay
function carryMemosOver(fromDoc, toDoc) {
  if (fromDoc && toDoc) setDocMemos(toDoc, getDocMemos(fromDoc));
}

// `incoming` replaces `existing` on import: shared files usually leave memos out, so keep the ones
// the incoming copy doesn't have
function keepLocalMemos(existing, incoming) {
  const list = getDocMemos(incoming);
  const ids = new Set(list.map(m => m.id));
  setDocMemos(incoming, list.concat(getDocMemos(existing).filter(m => !ids.has(m.id))));
}

// ---- Create, open, delete, move ---------------------------------------------------

function newMemoForDoc(docId) {
  if (!isScribe) return;
  const doc = (state.corpus || []).find(d => d.id === (docId || activeDocId));
  if (!doc) return;
  const now = Date.now();
  const memo = { id: sanitizeSafeId("", "memo"), title: "", html: "", createdAt: now, updatedAt: now };
  setDocMemos(doc, getDocMemos(doc).concat(memo));
  if (typeof sourceViewerState !== "undefined") sourceViewerState.expandedSidebarDocIds.add(doc.id);
  saveState();
  openMemo(doc.id, memo.id, true);
}

function openMemo(docId, memoId, focusTitle) {
  if (!findMemo(docId, memoId)) return;
  flushMemoEditor();
  if (docId !== activeDocId) selectDoc(docId);
  else if (memoView.full) closeCompanionWindow();
  memoView.inUse = true;
  memoView.docId = docId;
  memoView.memoId = memoId;
  renderMemoStage(true);
  renderSidebar();
  if (focusTitle) {
    const inp = document.getElementById("memoTitleInput");
    if (inp) { inp.focus(); inp.select(); }
  }
}

// Beside the text <-> over the whole reading area
function toggleMemoFull() {
  flushMemoEditor();
  memoView.full = !memoView.full;
  if (memoView.full) closeCompanionWindow();
  renderMemoStage(true);
  renderSidebar();
  saveUiPreferences();
}

function toggleMemoDockSide() {
  flushMemoEditor();
  memoView.dockSide = memoView.dockSide === "left" ? "right" : "left";
  renderMemoStage(true);
  saveUiPreferences();
}

// Runs `change`, which makes the text column wider or narrower, without losing the reading place.
// Vertical text is read from the right, so the distance from the right edge is what stays the same.
function keepReadingPlace(change) {
  const paper = document.getElementById("tategakiPaper");
  const maxLeft = () => paper.scrollWidth - paper.clientWidth;
  const fromRight = paper ? maxLeft() - paper.scrollLeft : 0;
  const maxTop = paper ? paper.scrollHeight - paper.clientHeight : 0;
  const topShare = maxTop > 0 ? paper.scrollTop / maxTop : 0;
  change();
  if (!paper) return;
  if (document.body.classList.contains("jp-horizontal")) paper.scrollTop = topShare * (paper.scrollHeight - paper.clientHeight);
  else paper.scrollLeft = Math.max(0, maxLeft() - fromRight);
  updateTategakiScrollCues();
}

// Puts the memo where the current layout wants it
function placeMemoStage(open) {
  const stage = document.getElementById("memoStage");
  const resizer = document.getElementById("memoResizer");
  const split = document.querySelector(".main-split");
  const stageBody = document.getElementById("stageBody");
  const primary = document.querySelector(".primary-stage");
  if (!stage || !resizer || !split || !stageBody || !primary) return;
  const beside = open && !memoView.full;
  stage.classList.toggle("is-full", memoView.full);
  split.classList.toggle("has-memo", beside);
  resizer.classList.toggle("hidden", !beside);
  if (!open) return;
  // Moving an element drops its focus, so only move it when it is in the wrong place
  if (memoView.full) {
    if (stage.parentNode !== primary) primary.appendChild(stage);
  } else if (memoView.dockSide === "left") {
    if (stageBody.previousElementSibling !== resizer || resizer.previousElementSibling !== stage) {
      split.insertBefore(stage, stageBody);
      split.insertBefore(resizer, stageBody);
    }
  } else if (stageBody.nextElementSibling !== resizer || resizer.nextElementSibling !== stage) {
    stageBody.after(resizer, stage);
  }
}

function closeMemo() {
  if (!memoView.memoId) return;
  flushMemoEditor();
  memoView.docId = "";
  memoView.memoId = "";
  renderMemoStage();
  renderSidebar();
}

function deleteMemo(docId, memoId) {
  const hit = findMemo(docId, memoId);
  if (!hit || !isScribe) return;
  if (!confirm(`Delete the memo “${memoDisplayTitle(hit.memo)}”? This can't be undone.`)) return;
  if (memoView.memoId === memoId) { memoView.dirty = false; closeMemo(); }
  setDocMemos(hit.doc, getDocMemos(hit.doc).filter(m => m.id !== memoId));
  saveState();
  renderSidebar();
}

// Drag and drop in the library: reorder, or move to another text
function moveMemo(fromDocId, memoId, toDocId, targetMemoId, placeAfter) {
  if (!isScribe || memoId === targetMemoId) return;
  flushMemoEditor();
  const hit = findMemo(fromDocId, memoId);
  const toDoc = (state.corpus || []).find(d => d.id === toDocId);
  if (!hit || !toDoc) return;
  setDocMemos(hit.doc, getDocMemos(hit.doc).filter(m => m.id !== memoId));
  const list = getDocMemos(toDoc).slice();
  const at = list.findIndex(m => m.id === targetMemoId);
  list.splice(at < 0 ? list.length : at + (placeAfter ? 1 : 0), 0, hit.memo);
  setDocMemos(toDoc, list);
  if (typeof sourceViewerState !== "undefined") sourceViewerState.expandedSidebarDocIds.add(toDoc.id);
  saveState();
  if (memoView.memoId === memoId && fromDocId !== toDocId) openMemo(toDocId, memoId);
  else renderSidebar();
}

// ---- Library rows -----------------------------------------------------------------

const MEMO_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.75H13V9.75L9.75 13.25H3V2.75Z"/><path d="M9.75 13.25V9.75H13"/><line x1="5.25" y1="5.5" x2="10.75" y2="5.5"/><line x1="5.25" y1="8" x2="8.5" y2="8"/></svg>`;

function buildSidebarMemoRowsHtml(doc, depth) {
  const jsDocId = ltJs(doc.id);
  return getDocMemos(doc).map(m => {
    const jsMemoId = ltJs(m.id);
    const active = memoView.memoId === m.id && memoView.docId === doc.id;
    return `
      <div class="lt-row lt-memo ${active ? "is-active" : ""}" style="--depth:${depth}" draggable="${isScribe ? "true" : "false"}"
           data-memo-doc-id="${escapeHtml(doc.id)}" data-memo-id="${escapeHtml(m.id)}"
           onclick="event.stopPropagation(); openMemo('${jsDocId}', '${jsMemoId}')"
           oncontextmenu="openLibraryTreeMenu(event, 'memo', '${jsDocId}', '${jsMemoId}')" title="${escapeHtml(memoDisplayTitle(m))}">
        <span class="lt-caret is-leaf" aria-hidden="true"></span>
        <span class="lt-icon">${MEMO_ICON}</span>
        <span class="lt-name">${escapeHtml(memoDisplayTitle(m))}</span>
        <span class="lt-actions">${ltMoreBtnHtml(`'memo', '${jsDocId}', '${jsMemoId}'`)}</span>
      </div>`;
  }).join("");
}

// ---- Memo page ----------------------------------------------------------------------

const MEMO_TOOLS = [
  { cmd: "h1", label: "H1", title: "Heading (⌥⌘1)" },
  { cmd: "h2", label: "H2", title: "Subheading (⌥⌘2)" },
  { cmd: "h3", label: "H3", title: "Small heading (⌥⌘3)" },
  { cmd: "p", label: "Text", title: "Normal text (⌥⌘0)" },
  null,
  { cmd: "bold", label: "<b>B</b>", title: "Bold (⌘B)" },
  { cmd: "italic", label: "<i>I</i>", title: "Italic (⌘I)" },
  { cmd: "underline", label: "<u>U</u>", title: "Underline (⌘U)" },
  { cmd: "strikeThrough", label: "<s>S</s>", title: "Strikethrough" },
  null,
  { cmd: "insertUnorderedList", label: '<svg class="ui-icon ui-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="4.25" r="1.05" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1.05" fill="currentColor" stroke="none"/><circle cx="3" cy="11.75" r="1.05" fill="currentColor" stroke="none"/><path d="M6.25 4.25H13.5M6.25 8H13.5M6.25 11.75H13.5"/></svg>', title: "Bulleted list" },
  { cmd: "insertOrderedList", label: '<svg class="ui-icon ui-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.25 4.25H13.5M6.25 8H13.5M6.25 11.75H13.5"/><path stroke-width="1.1" d="M2.4 3.4L3.3 2.9V5.6M2.2 7H3.2C3.9 7 3.9 7.8 3.4 8.2L2.2 9.3H3.9M2.2 10.6H3.7L2.9 11.6C3.6 11.6 3.9 12 3.9 12.4C3.9 13 3.2 13.3 2.2 13.1"/></svg>', title: "Numbered list" },
  { cmd: "blockquote", label: '<svg class="ui-icon ui-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.75 12V9.25C2.75 6.9 3.9 5.1 6.25 4.25M2.75 9.25H6.25V12H2.75Z"/><path d="M9.25 12V9.25C9.25 6.9 10.4 5.1 12.75 4.25M9.25 9.25H12.75V12H9.25Z"/></svg>', title: "Quotation" },
  { cmd: "link", label: '<svg class="ui-icon ui-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.9 9.1C7.8 10 9.2 10 10.1 9.1L12.6 6.6C13.5 5.7 13.5 4.3 12.6 3.4C11.7 2.5 10.3 2.5 9.4 3.4L8.6 4.2"/><path d="M9.1 6.9C8.2 6 6.8 6 5.9 6.9L3.4 9.4C2.5 10.3 2.5 11.7 3.4 12.6C4.3 13.5 5.7 13.5 6.6 12.6L7.4 11.8"/></svg>', title: "Add, change or remove a link (⌘K). ⌘-click opens a link." }
];

function memoHeadButton(js, title, paths) {
  return `<button type="button" class="tb-btn tb-icon-only" onclick="${js}" title="${title}" aria-label="${title}"><svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true">${paths}</svg></button>`;
}

// Draws the memo, beside the text or over it. A covered text keeps its layout and place.
// Without `force` it leaves the editor alone unless the memo was changed from elsewhere.
function renderMemoStage(force) {
  const stage = document.getElementById("memoStage");
  if (!stage) return;
  let hit = memoView.memoId ? findMemo(memoView.docId, memoView.memoId) : null;
  if (hit && hit.doc.id !== activeDocId) hit = null; // another text was opened
  if (!hit) {
    memoView.docId = "";
    memoView.memoId = "";
    memoView.dirty = false;
  }
  const open = Boolean(hit);
  if (open || !stage.hidden) {
    keepReadingPlace(() => {
      stage.hidden = !open;
      placeMemoStage(open);
    });
  }
  ["paratextBanner", "primaryCanvasHost"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.inert = open && memoView.full;
  });
  syncUndoRedoButtons();
  if (!open) { stage.innerHTML = ""; return; }
  const onScreen = stage.dataset.memoId === hit.memo.id && stage.firstElementChild;
  if (!force && onScreen && (memoView.dirty || memoView.renderedHtml === hit.memo.html)) return;

  const { doc, memo } = hit;
  stage.dataset.memoId = memo.id;
  memoView.renderedHtml = memo.html;
  memoView.dirty = false;
  stage.innerHTML = `
    <div class="memo-head">
      ${memoView.full ? `<button type="button" class="tb-btn tb-ghost-action" onclick="closeMemo()" title="Back to the text">${UI_ICONS.arrowLeft} <span class="memo-back-title">${escapeHtml((doc.title || doc.id).split("—")[0].trim())}</span></button>` : ""}
      <span class="memo-status" id="memoStatus"></span>
      ${isScribe ? `<button type="button" class="tb-btn tb-ghost-action" onclick="deleteMemo('${ltJs(doc.id)}', '${ltJs(memo.id)}')">Delete</button>` : ""}
      ${memoView.full ? "" : memoHeadButton("toggleMemoDockSide()", `Move to the ${memoView.dockSide === "left" ? "right" : "left"} of the text`, memoView.dockSide === "left"
        ? '<rect x="1.75" y="2.5" width="12.5" height="11" rx="2"/><path d="M10 2.5V13.5M4.25 8H7.5M6.1 6.4L7.7 8L6.1 9.6"/>'
        : '<rect x="1.75" y="2.5" width="12.5" height="11" rx="2"/><path d="M6 2.5V13.5M11.75 8H8.5M9.9 6.4L8.3 8L9.9 9.6"/>')}
      ${memoView.full
        ? memoHeadButton("toggleMemoFull()", "Show beside the text", '<rect x="1.75" y="2.5" width="12.5" height="11" rx="2"/><line x1="8" y1="2.5" x2="8" y2="13.5"/>')
        : memoHeadButton("toggleMemoFull()", "Fill the reading area", '<path d="M9.5 2.5H13.5V6.5M13.25 2.75L9.5 6.5M6.5 13.5H2.5V9.5M2.75 13.25L6.5 9.5"/>')}
      ${memoHeadButton("closeMemo()", "Close memo", '<path d="M4 4L12 12M12 4L4 12"/>')}
    </div>
    ${isScribe ? `<div class="memo-toolbar" role="toolbar" aria-label="Formatting">${MEMO_TOOLS.map(t => t
      ? `<button type="button" class="memo-tool" data-memo-cmd="${t.cmd}" title="${t.title}" aria-label="${t.title}">${t.label}</button>`
      : `<span class="memo-tool-sep"></span>`).join("")}</div>` : ""}
    <div class="memo-scroll" id="memoScroll">
      <div class="memo-page">
        <input type="text" class="memo-title" id="memoTitleInput" placeholder="Untitled memo" aria-label="Memo title" maxlength="300" value="${escapeHtml(memo.title)}" ${isScribe ? "" : "readonly"}>
        <div class="memo-body" id="memoBody" ${isScribe ? `contenteditable="true"` : ""} role="textbox" aria-multiline="true" aria-label="Memo" spellcheck="false" data-placeholder="Write about the whole text…">${memo.html || EMPTY_MEMO_HTML}</div>
      </div>
    </div>`;
  bindMemoEditor(stage);
  updateMemoStatus();
  updateMemoEmptyState();
}

function updateMemoStatus() {
  const el = document.getElementById("memoStatus");
  const hit = findMemo(memoView.docId, memoView.memoId);
  if (el && hit) el.textContent = el.title = `Private · edited ${formatNoteTimestamp(hit.memo.updatedAt)}`;
}

function updateMemoEmptyState() {
  const body = document.getElementById("memoBody");
  if (body) body.classList.toggle("is-empty", !body.textContent.trim() && !body.querySelector("ul, ol, blockquote, h1, h2, h3"));
}

function markMemoDirty() {
  memoView.dirty = true;
  if (memoView.timer) clearTimeout(memoView.timer);
  memoView.timer = setTimeout(flushMemoEditor, 300);
}

// Writes what is on screen into the library (which then saves as usual)
function flushMemoEditor() {
  if (memoView.timer) { clearTimeout(memoView.timer); memoView.timer = null; }
  if (!memoView.dirty) return;
  memoView.dirty = false;
  const hit = findMemo(memoView.docId, memoView.memoId);
  const body = document.getElementById("memoBody");
  const titleInp = document.getElementById("memoTitleInput");
  if (!hit || !body || !titleInp) return;
  const clean = sanitizeMemoHtml(body.innerHTML);
  const html = clean === EMPTY_MEMO_HTML ? "" : clean;
  const title = titleInp.value;
  memoView.renderedHtml = html;
  if (html === hit.memo.html && title === hit.memo.title) return;
  const titleChanged = title !== hit.memo.title;
  hit.memo.html = html;
  hit.memo.title = title;
  hit.memo.updatedAt = Date.now();
  saveState();
  updateMemoStatus();
  if (titleChanged) renderSidebar();
}

function runMemoCommand(cmd) {
  const body = document.getElementById("memoBody");
  if (!body || !isScribe) return;
  if (!body.contains(document.activeElement) && document.activeElement !== body) body.focus();
  document.execCommand("styleWithCSS", false, false);
  if (cmd === "link") {
    editMemoLink(body);
  } else if (cmd === "blockquote") {
    if (memoSelectionInside(body, "BLOCKQUOTE")) document.execCommand("outdent");
    else document.execCommand("formatBlock", false, "BLOCKQUOTE");
  } else if (/^(h[1-3]|p)$/.test(cmd)) {
    const tag = cmd.toUpperCase();
    // The same heading button again goes back to normal text
    document.execCommand("formatBlock", false, tag !== "P" && memoSelectionInside(body, tag) ? "P" : tag);
  } else {
    document.execCommand(cmd, false, null);
  }
  markMemoDirty();
  updateMemoEmptyState();
  updateMemoToolbar();
}

function memoSelectionInside(body, tagName) {
  const sel = window.getSelection();
  let node = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
  while (node && node !== body) {
    if (node.nodeType === 1 && node.tagName === tagName) return node;
    node = node.parentNode;
  }
  return null;
}

function editMemoLink(body) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !body.contains(sel.anchorNode)) return;
  const link = memoSelectionInside(body, "A");
  const range = sel.getRangeAt(0).cloneRange();
  if (link) range.selectNodeContents(link);
  const answer = prompt(link ? "Link address (leave empty to remove the link):" : "Link address:", link ? link.getAttribute("href") : "https://");
  if (answer === null) return;
  let url = answer.trim();
  if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
  if (url === "https://") url = "";
  // The question took the selection away
  body.focus();
  sel.removeAllRanges();
  sel.addRange(range);
  if (!url) {
    if (link) document.execCommand("unlink");
    return;
  }
  if (!safeMemoLink(url)) {
    alert("Please enter a web address (https://…) or an email link (mailto:…).");
    return;
  }
  if (range.collapsed) document.execCommand("insertHTML", false, `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`);
  else document.execCommand("createLink", false, url);
}

function updateMemoToolbar() {
  const body = document.getElementById("memoBody");
  const bar = document.querySelector("#memoStage .memo-toolbar");
  const sel = window.getSelection();
  if (!body || !bar) return;
  const inside = Boolean(sel && sel.anchorNode && body.contains(sel.anchorNode));
  bar.querySelectorAll("[data-memo-cmd]").forEach(btn => {
    const cmd = btn.dataset.memoCmd;
    let on = false;
    if (inside) {
      if (/^h[1-3]$/.test(cmd) || cmd === "blockquote") on = Boolean(memoSelectionInside(body, cmd.toUpperCase()));
      else if (cmd === "link") on = Boolean(memoSelectionInside(body, "A"));
      else if (cmd !== "p") { try { on = document.queryCommandState(cmd); } catch (_) {} }
    }
    btn.classList.toggle("active", on);
  });
}

function bindMemoEditor(stage) {
  const body = stage.querySelector("#memoBody");
  const title = stage.querySelector("#memoTitleInput");
  const bar = stage.querySelector(".memo-toolbar");

  body.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest("a[href]");
    if (!a) return;
    ev.preventDefault();
    if (isScribe && !ev.metaKey && !ev.ctrlKey) return;
    const url = safeMemoLink(a.getAttribute("href"));
    if (!url) return;
    if (nativeBridge.isAvailable) nativeBridge.invoke("openExternalLink", { url }).catch(() => {});
    else window.open(url, "_blank", "noopener");
  });
  if (!isScribe) return;

  try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (_) {}

  // mousedown, so the selection in the memo isn't lost
  bar.addEventListener("mousedown", (ev) => { if (ev.target.closest("[data-memo-cmd]")) ev.preventDefault(); });
  bar.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-memo-cmd]");
    if (btn) runMemoCommand(btn.dataset.memoCmd);
  });

  title.addEventListener("input", markMemoDirty);
  title.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.isComposing) return;
    ev.preventDefault();
    body.focus();
  });
  title.addEventListener("blur", flushMemoEditor);

  body.addEventListener("input", () => { markMemoDirty(); updateMemoEmptyState(); });
  body.addEventListener("blur", flushMemoEditor);
  body.addEventListener("keydown", (ev) => {
    if (ev.isComposing || !(ev.metaKey || ev.ctrlKey)) return;
    const key = ev.key.toLowerCase();
    const cmd = ev.altKey
      ? { Digit1: "h1", Digit2: "h2", Digit3: "h3", Digit0: "p" }[ev.code]
      : (ev.shiftKey ? "" : { b: "bold", i: "italic", u: "underline", k: "link" }[key]);
    if (!cmd) return;
    ev.preventDefault();
    ev.stopPropagation();
    runMemoCommand(cmd);
  });
  body.addEventListener("paste", (ev) => {
    const html = ev.clipboardData && ev.clipboardData.getData("text/html");
    if (!html) return; // plain text: the browser's own paste is fine
    ev.preventDefault();
    const clean = sanitizeMemoHtml(html);
    // One pasted paragraph goes into the line being written instead of starting a new one
    const single = clean.match(/^<p>((?:(?!<p>)[\s\S])*)<\/p>$/);
    document.execCommand("insertHTML", false, single ? single[1] : clean);
  });
}

// Menu shortcuts that mean something else in the rest of the app (⌘I, ⌘Z): true = handled here
function memoHandlesCommand(cmd) {
  const body = document.getElementById("memoBody");
  if (!memoView.memoId || !body || !isScribe) return false;
  if (cmd === "undo" || cmd === "redo") {
    if (!memoIsUndoTarget()) return false;
    if (document.activeElement !== document.getElementById("memoTitleInput")) body.focus();
    document.execCommand(cmd);
    markMemoDirty();
    updateMemoEmptyState();
    return true;
  }
  if (document.activeElement !== body) return false;
  runMemoCommand(cmd);
  return true;
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("selectionchange", () => { if (memoView.memoId) updateMemoToolbar(); });
  // The top bar's own Undo and Redo buttons don't change whose undo it is
  ["pointerdown", "focusin"].forEach(type => document.addEventListener(type, (ev) => {
    const t = ev.target;
    if (!memoView.memoId || !t || !t.closest || t.closest(".topbar")) return;
    setMemoInUse(Boolean(t.closest("#memoStage")));
  }, true));
}

// ---- Export ----------------------------------------------------------------------------

// Flat list of lines: { type: "p"|"h1"|"h2"|"h3"|"quote"|"li", depth, marker, runs: [{ text, bold, italic, underline, strike, href }] }
function memoToLines(html) {
  const lines = [];
  if (!html || typeof DOMParser === "undefined") return lines;
  const root = new DOMParser().parseFromString(sanitizeMemoHtml(html), "text/html").body;

  const collectRuns = (node, fmt, runs) => {
    node.childNodes.forEach(ch => {
      if (ch.nodeType === 3) {
        if (ch.nodeValue) runs.push({ ...fmt, text: ch.nodeValue });
        return;
      }
      if (ch.nodeType !== 1) return;
      const tag = ch.tagName;
      if (tag === "UL" || tag === "OL") return; // handled as its own lines
      if (tag === "BR") { if (ch.nextSibling) runs.push({ ...fmt, text: "\n" }); return; }
      if (tag === "RP") return;
      if (tag === "RT") { runs.push({ ...fmt, text: `（${ch.textContent}）` }); return; }
      const next = { ...fmt };
      if (tag === "STRONG") next.bold = true;
      if (tag === "EM") next.italic = true;
      if (tag === "U") next.underline = true;
      if (tag === "S") next.strike = true;
      if (tag === "A") next.href = ch.getAttribute("href");
      collectRuns(ch, next, runs);
    });
  };
  const addLine = (node, type, extra) => {
    const runs = [];
    collectRuns(node, {}, runs);
    if (runs.some(r => r.text.trim())) lines.push({ type, depth: 0, marker: "", runs, ...(extra || {}) });
  };
  const walk = (parent, inQuote, depth) => {
    Array.from(parent.children).forEach(el => {
      const tag = el.tagName;
      if (tag === "UL" || tag === "OL") {
        let n = 0;
        Array.from(el.children).forEach(li => {
          if (li.tagName !== "LI") { walk({ children: [li] }, inQuote, depth + 1); return; }
          n += 1;
          addLine(li, "li", { depth, marker: tag === "OL" ? `${n}.` : "•" });
          walk({ children: Array.from(li.children).filter(c => c.tagName === "UL" || c.tagName === "OL") }, inQuote, depth + 1);
        });
      } else if (tag === "BLOCKQUOTE") {
        if (Array.from(el.children).some(c => MEMO_BLOCK_TAGS.has(c.tagName))) walk(el, true, depth);
        else addLine(el, "quote");
      } else if (MEMO_BLOCK_TAGS.has(tag)) {
        addLine(el, /^H/.test(tag) ? tag.toLowerCase() : (inQuote ? "quote" : "p"));
      }
    });
  };
  walk(root, false, 0);
  return lines;
}

function buildMemosMarkdown(doc) {
  const memos = getDocMemos(doc);
  if (!memos.length) return "";
  const runMd = (r) => {
    const m = r.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
    let t = m[2];
    if (!t) return r.text;
    if (r.strike) t = `~~${t}~~`;
    if (r.italic) t = `*${t}*`;
    if (r.bold) t = `**${t}**`;
    if (r.href) t = `[${t}](${r.href})`;
    return m[1] + t + m[3];
  };
  const parts = memos.map(memo => {
    let md = `### ${memoDisplayTitle(memo)}\n\n`;
    let prev = "";
    memoToLines(memo.html).forEach(line => {
      const text = line.runs.map(runMd).join("").trim();
      if (prev && !(prev === "li" && line.type === "li")) md += "\n";
      if (line.type === "li") md += `${"   ".repeat(line.depth)}${line.marker === "•" ? "-" : line.marker} ${text.replace(/\n/g, " ")}\n`;
      else if (line.type === "quote") md += text.split("\n").map(l => `> ${l}`).join("\n") + "\n";
      else if (/^h/.test(line.type)) md += `${"#".repeat(Number(line.type[1]) + 3)} ${text}\n`;
      else md += text.replace(/\n/g, "  \n") + "\n";
      prev = line.type;
    });
    return md;
  });
  return `## Memos\n\n${parts.join("\n")}\n`;
}

// Word paragraphs for the memos; `makeP` / `wTextRun` come from export.js
function buildMemosDocxParagraphs(doc, makeP) {
  const out = [makeP(wTextRun("Memos", { bold: true, size: 24, color: "233B5D" }), { spaceBefore: 320, spaceAfter: 80 })];
  const HEAD_SIZE = { h1: 26, h2: 24, h3: 22 };
  getDocMemos(doc).forEach(memo => {
    out.push(makeP(wTextRun(memoDisplayTitle(memo), { bold: true, size: 28 }), { spaceBefore: 200, spaceAfter: 100 }));
    memoToLines(memo.html).forEach(line => {
      const size = HEAD_SIZE[line.type] || 22;
      let runs = line.marker ? wTextRun(line.marker + "  ", { size }) : "";
      line.runs.forEach((r, i) => {
        runs += wTextRun(r.text, { size, bold: r.bold || Boolean(HEAD_SIZE[line.type]), italic: r.italic, underline: r.underline || Boolean(r.href), strike: r.strike });
        const linkEnds = r.href && (!line.runs[i + 1] || line.runs[i + 1].href !== r.href);
        if (linkEnds && !r.href.includes(r.text.trim())) runs += wTextRun(` (${r.href})`, { size: 19, color: "635D53" });
      });
      const indent = line.type === "li" ? 360 * (line.depth + 1) : (line.type === "quote" ? 480 : 0);
      out.push(makeP(runs, { spaceBefore: HEAD_SIZE[line.type] ? 160 : 0, spaceAfter: line.type === "li" ? 60 : 120, line: 320, indent }));
    });
  });
  return out;
}
