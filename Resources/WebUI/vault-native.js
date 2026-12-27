// ============================================================================
// CLASSICAL JAPANESE WORKBENCH — LIBRARY VAULT (OBSIDIAN-STYLE FOLDER) — MAC APP
// ----------------------------------------------------------------------------
// Optional mode: the whole library lives in a folder the user chooses. One file per
// text, attachments beside it. Same layout as the web edition (vault-browser.js), so a
// vault can be opened by either app:
//
//   <Vault>/
//     .workbench/vault.json            library ids / names / order, kun selections
//     .workbench/trash/<stamp>/...     texts deleted in the app (never hard-deleted)
//     <Library>/<Folder>/<Sub…>/<Text Title>/
//        text.md                       readable Markdown + embedded lossless JSON
//        Edition Scan.pdf              attachments (witness relPaths stored as "./…")
//        Folio Scans/001.jpg …
//
// Rules when reading a vault:
//   - top-level folders = Libraries; a folder containing `text.md` = a Text;
//     other folders inside a Library = (nested) Folders
//   - a loose `*.md` inside a Library/Folder becomes a new Text (moved into its own folder)
//   - a Text folder renamed in Finder renames the text; moving it moves the text
// File access goes through the native `vault…` bridge actions (VaultManager.swift).
// The app's own workbench_state.json stays as a cache + safety net; edits not yet
// written when the app quit are re-applied to the vault on the next launch.
// While a vault is open, the attachments root (Library Sources) is the vault folder.
// ============================================================================

(function () {
  "use strict";

  if (!window.__IS_NATIVE_MAC_APP__ || window.CJWAttachmentsBridge) return;
  // The separate Sentence Editor window never touches the vault: the main window saves
  if (window.__CJW_EDITOR_POPOUT__) return;

  const META_DIR = ".workbench";
  const META_FILE = "vault.json";
  const TEXT_FILE = "text.md";
  const TRASH_DIR = "trash";

  const N = (action, params) => window.webkit.messageHandlers.workbench.postMessage(Object.assign({ action }, params || {}));
  const natCmp = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
  const isHidden = (n) => !n || n.startsWith(".") || n.startsWith("~$") || n === "Thumbs.db" || n === "desktop.ini";

  // Mirrors SourceLibraryManager.sanitizePathComponent (Swift), so attachment folders line up
  function sanitize(raw, fallback) {
    let cleaned = String(raw || "").trim();
    if (!cleaned) return fallback;
    cleaned = cleaned.replace(/\//g, "・").replace(/:/g, " - ").replace(/\\/g, "＼").replace(/\0/g, "");
    while (cleaned.startsWith(".")) cleaned = cleaned.slice(1);
    cleaned = cleaned.trim();
    const chars = Array.from(cleaned);
    if (chars.length > 120) cleaned = chars.slice(0, 120).join("").trim();
    return cleaned || fallback;
  }

  const V = {
    mode: "app",           // "app" | "vault"
    path: "",
    name: "",
    exists: true,
    docDir: new Map(),     // docId -> vault-relative dir of the text
    docJson: new Map(),    // docId -> JSON string last written/read (change detection)
    libDir: new Map(),     // libraryId -> top-level dir name
    metaJson: "",
    sig: null,             // { files: Map(path -> mtime), dirs: Set(path) }
    flushTimer: null,
    flushChain: Promise.resolve(),
    lastScanAt: 0,
    loaded: false,
    lastError: ""
  };

  // --------------------------------------------------------------------------
  // 1. FILE HELPERS (vault-relative paths)
  // --------------------------------------------------------------------------
  const segsOf = (p) => String(p || "").split("/").filter(Boolean);
  const parentOf = (p) => segsOf(p).slice(0, -1).join("/");
  const baseOf = (p) => { const s = segsOf(p); return s[s.length - 1] || ""; };
  const isHiddenPath = (p) => isHidden(segsOf(p)[0] || "");

  async function readText(path) {
    const r = await N("vaultReadText", { path });
    return r && typeof r.text === "string" ? r.text : null;
  }

  async function writeText(path, text) {
    const r = await N("vaultWriteText", { path, text });
    if (V.sig && !isHiddenPath(path) && r && typeof r.mtime === "number") {
      V.sig.files.set(path, r.mtime);
      addDirsToSig(parentOf(path));
    }
  }

  async function ensureDir(path) {
    await N("vaultMkdir", { path });
    addDirsToSig(path);
  }

  async function pathExists(path) {
    if (!segsOf(path).length) return true;
    const r = await N("vaultExists", { path });
    return Boolean(r && r.exists);
  }

  // Moves a file or folder (and everything in it) inside the vault
  async function moveEntry(fromPath, toPath) {
    if (fromPath === toPath) return null;
    const r = await N("vaultMove", { from: fromPath, to: toPath });
    if (V.sig) {
      if (isHiddenPath(toPath)) removeFromSig(fromPath);
      else renameInSig(fromPath, toPath);
    }
    return r && typeof r.mtime === "number" ? r.mtime : null;
  }

  async function uniqueDirPath(desired, allowExisting) {
    if (allowExisting && desired === allowExisting) return desired;
    if (!(await pathExists(desired))) return desired;
    for (let n = 2; n < 1000; n++) {
      const cand = `${desired} (${n})`;
      if (allowExisting && cand === allowExisting) return cand;
      if (!(await pathExists(cand))) return cand;
    }
    return `${desired} (${Date.now().toString(36)})`;
  }

  // "Scan.pdf" -> "Scan (2).pdf" when taken
  async function uniqueFilePath(desired) {
    if (!(await pathExists(desired))) return desired;
    const base = baseOf(desired);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    const dir = parentOf(desired);
    for (let n = 2; n < 1000; n++) {
      const cand = `${dir ? dir + "/" : ""}${stem} (${n})${ext}`;
      if (!(await pathExists(cand))) return cand;
    }
    return `${dir ? dir + "/" : ""}${stem} (${Date.now().toString(36)})${ext}`;
  }

  // --------------------------------------------------------------------------
  // 2. CHANGE SIGNATURE (detects edits made outside the app)
  // --------------------------------------------------------------------------
  function addDirsToSig(path) {
    if (!V.sig || isHiddenPath(path)) return;
    const segs = segsOf(path);
    for (let i = 1; i <= segs.length; i++) V.sig.dirs.add(segs.slice(0, i).join("/"));
  }
  function renameInSig(from, to) {
    const re = (p) => (p === from ? to : (p.startsWith(from + "/") ? to + p.slice(from.length) : p));
    V.sig.files = new Map(Array.from(V.sig.files.entries()).map(([k, v]) => [re(k), v]));
    V.sig.dirs = new Set(Array.from(V.sig.dirs).map(re));
    addDirsToSig(parentOf(to));
    if (!/\.md$/i.test(to)) addDirsToSig(to);
  }
  function removeFromSig(path) {
    for (const k of Array.from(V.sig.files.keys())) if (k === path || k.startsWith(path + "/")) V.sig.files.delete(k);
    for (const d of Array.from(V.sig.dirs)) if (d === path || d.startsWith(path + "/")) V.sig.dirs.delete(d);
  }

  function sigFromEntries(entries) {
    const sig = { files: new Map(), dirs: new Set() };
    entries.forEach(e => {
      if (e.k === "d") sig.dirs.add(e.p);
      else sig.files.set(e.p, e.m);
    });
    return sig;
  }

  async function computeSignature() {
    const r = await N("vaultWalk", { withText: false });
    return sigFromEntries((r && r.entries) || []);
  }

  function sigEqual(a, b) {
    if (!a || !b) return false;
    if (a.files.size !== b.files.size || a.dirs.size !== b.dirs.size) return false;
    for (const [k, v] of a.files) if (b.files.get(k) !== v) return false;
    for (const d of a.dirs) if (!b.dirs.has(d)) return false;
    return true;
  }

  // --------------------------------------------------------------------------
  // 3. TEXT FILE FORMAT (text.md = readable Markdown + embedded lossless JSON)
  // --------------------------------------------------------------------------
  const DATA_START = "<!-- CJW-DOC-DATA-V1";
  const DATA_END = "CJW-DOC-DATA-V1 -->";

  function toTextRelative(doc, textDir) {
    const clone = JSON.parse(JSON.stringify(doc));
    (clone.witnesses || []).forEach(w => {
      if (!w) return;
      delete w.existsOnDisk;
      delete w.finderPath;
      if (typeof w.relPath === "string" && (w.relPath === textDir || w.relPath.startsWith(textDir + "/"))) {
        w.relPath = "./" + w.relPath.slice(textDir.length + 1);
      }
    });
    return clone;
  }

  function buildTextMd(doc, textDir) {
    const clone = toTextRelative(doc, textDir);
    let md = typeof buildMarkdownExportString === "function" ? buildMarkdownExportString(clone, { includeMemos: true }) : ""; // eslint-disable-line no-undef
    // Pretty-print the embedded JSON (friendlier diffs for git / sync tools); drop the volatile timestamp
    const s = md.indexOf(DATA_START);
    const e = s >= 0 ? md.indexOf(DATA_END, s) : -1;
    if (s >= 0 && e > s) {
      try {
        const payload = JSON.parse(md.slice(s + DATA_START.length, e).trim());
        delete payload.exportedAt;
        payload.vault = true;
        const pretty = JSON.stringify(payload, null, 1).replace(/-->/g, "--\\u003e");
        md = md.slice(0, s) + `${DATA_START}\n${pretty}\n${DATA_END}\n`;
      } catch (_) {}
    } else if (!md || s < 0) {
      md = `${md || `# ${doc.title || "Untitled"}\n`}\n${DATA_START}\n${JSON.stringify({ schemaVersion: 1, app: "ClassicalJapaneseWorkbench", doc: clone, vault: true }, null, 1).replace(/-->/g, "--\\u003e")}\n${DATA_END}\n`;
    }
    return md;
  }

  function parseTextMd(text, fallbackName) {
    const s = text.indexOf(DATA_START);
    const e = s >= 0 ? text.indexOf(DATA_END, s + DATA_START.length) : -1;
    if (s >= 0 && e > s) {
      try {
        const payload = JSON.parse(text.slice(s + DATA_START.length, e).trim());
        if (payload && payload.doc && typeof payload.doc === "object") {
          return { doc: payload.doc, kun: payload.kunSelections || null, lossless: true };
        }
      } catch (err) {
        console.warn("Vault: could not parse embedded data in", fallbackName, err);
      }
    }
    if (typeof parsePlainMarkdownToDoc === "function") { // eslint-disable-line no-undef
      return { doc: parsePlainMarkdownToDoc(text, fallbackName), kun: null, lossless: false }; // eslint-disable-line no-undef
    }
    return null;
  }

  // --------------------------------------------------------------------------
  // 4. LOAD: folder tree -> workbench state
  // --------------------------------------------------------------------------
  function normalizeDoc(raw) {
    try { return typeof normalizeDocSchema === "function" ? normalizeDocSchema(raw) : raw; } catch (_) { return raw; } // eslint-disable-line no-undef
  }

  function pathId(path) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (const ch of String(path)) {
      const c = ch.codePointAt(0);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
    return `doc_md_${h1.toString(36)}${h2.toString(36)}`;
  }

  function newId(prefix) {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }

  async function readMeta() {
    try {
      const txt = await readText(`${META_DIR}/${META_FILE}`);
      if (txt) {
        const m = JSON.parse(txt);
        if (m && typeof m === "object") return m;
      }
    } catch (_) {}
    return null;
  }

  async function loadVaultState() {
    const meta = (await readMeta()) || { libraries: [] };
    const metaLibs = Array.isArray(meta.libraries) ? meta.libraries : [];
    const walked = await N("vaultWalk", { withText: true });
    const entries = (walked && walked.entries) || [];
    const corpus = [];
    const kunSelections = Object.assign({}, meta.kunSelections || {});
    const libraries = [];
    const seenDocIds = new Set();
    V.docDir = new Map();
    V.docJson = new Map();
    V.libDir = new Map();
    V.sig = sigFromEntries(entries);

    const children = new Map();
    entries.forEach(e => {
      const par = parentOf(e.p);
      if (!children.has(par)) children.set(par, []);
      children.get(par).push(e);
    });
    const kidsOf = (p) => children.get(p) || [];

    const topDirs = kidsOf("").filter(e => e.k === "d").map(e => e.p);
    const metaOrder = (dirName) => {
      const i = metaLibs.findIndex(l => l && l.dir === dirName);
      return i < 0 ? 1e6 : i;
    };
    topDirs.sort((a, b) => (metaOrder(a) - metaOrder(b)) || natCmp(a, b));

    const usedLibIds = new Set();
    for (const dirName of topDirs) {
      const entry = metaLibs.find(l => l && l.dir === dirName);
      let id = entry && entry.id ? String(entry.id) : newId("lib");
      while (usedLibIds.has(id)) id = newId("lib");
      usedLibIds.add(id);
      const name = entry && entry.name && sanitize(entry.name, "Library") === dirName ? entry.name : dirName;
      const lib = { id, name, folders: [] };
      libraries.push(lib);
      V.libDir.set(id, dirName);

      const loadTextDir = (textEntry, textDir, relSegs) => {
        V.sig.files.set(`${textDir}/${TEXT_FILE}`, textEntry.m);
        const parsed = parseTextMd(String(textEntry.t || ""), baseOf(textDir));
        if (!parsed || !parsed.doc) return;
        const raw = parsed.doc;
        // Plain Markdown has no id of its own yet: derive one from its place, so it is the same text on every load
        if (!parsed.lossless) raw.id = pathId(textDir);
        if (!raw.id || seenDocIds.has(raw.id)) raw.id = newId("doc");
        seenDocIds.add(raw.id);
        raw.libraryId = lib.id;
        raw.folder = relSegs.slice(0, -1).join("/");
        raw.collection = raw.folder;
        // Renamed in Finder? The folder name becomes the title
        const base = baseOf(textDir).replace(/ \(\d+\)$/, "");
        if (!raw.title || sanitize(raw.title, "Untitled Text") !== base) raw.title = base;
        (raw.witnesses || []).forEach(w => {
          if (w && typeof w.relPath === "string" && w.relPath.startsWith("./")) w.relPath = `${textDir}/${w.relPath.slice(2)}`;
        });
        if (parsed.kun) Object.assign(kunSelections, parsed.kun);
        const doc = normalizeDoc(raw);
        doc.libraryId = lib.id;
        corpus.push(doc);
        V.docDir.set(doc.id, textDir);
        // Plain Markdown (no embedded data yet): leave unrecorded so the next save embeds it (stable id)
        if (parsed.lossless) V.docJson.set(doc.id, JSON.stringify(doc));
      };

      const walk = async (relSegs) => {
        const vaultPath = [dirName, ...relSegs].join("/");
        const kids = kidsOf(vaultPath);
        const textEntry = kids.find(e => e.k === "f" && baseOf(e.p) === TEXT_FILE);
        if (textEntry && relSegs.length) {
          loadTextDir(textEntry, vaultPath, relSegs);
          return;
        }
        if (relSegs.length) lib.folders.push(relSegs.join("/"));
        // Loose Markdown files become new texts (moved into their own folder)
        for (const e of kids) {
          const n = baseOf(e.p);
          if (e.k !== "f" || isHidden(n) || !/\.md$/i.test(n) || n === TEXT_FILE) continue;
          try {
            const stem = n.replace(/\.md$/i, "");
            const newDir = await uniqueDirPath(`${vaultPath}/${sanitize(stem, "Untitled")}`);
            V.sig.files.delete(e.p);
            const mtime = await N("vaultMove", { from: e.p, to: `${newDir}/${TEXT_FILE}` }).then(r => r && r.mtime);
            addDirsToSig(newDir);
            loadTextDir({ p: `${newDir}/${TEXT_FILE}`, m: mtime || 0, t: e.t }, newDir, segsOf(newDir).slice(1));
          } catch (err) {
            console.warn("Vault: could not import loose Markdown file", n, err);
          }
        }
        const subDirs = kids.filter(e => e.k === "d").map(e => baseOf(e.p)).filter(n => !isHidden(n)).sort(natCmp);
        for (const n of subDirs) await walk([...relSegs, n]);
      };

      await walk([]);
    }

    const folders = [];
    libraries.forEach(l => l.folders.forEach(f => { if (!folders.includes(f)) folders.push(f); }));
    const st = { corpus, kunSelections, folders, libraries };
    V.metaJson = JSON.stringify(buildMetaObject(st));
    V.loaded = true;
    V.lastScanAt = Date.now();
    return st;
  }

  function buildMetaObject(st) {
    return {
      format: "classical-japanese-workbench-vault",
      version: 1,
      libraries: (st.libraries || []).map(l => ({ id: l.id, name: l.name, dir: V.libDir.get(l.id) || sanitize(l.name, "Library") })),
      kunSelections: st.kunSelections || {}
    };
  }

  // --------------------------------------------------------------------------
  // 5. SAVE: workbench state -> folder tree (only what changed)
  // --------------------------------------------------------------------------
  function liveState() {
    return (typeof state !== "undefined" && state) ? state : null; // eslint-disable-line no-undef
  }

  function docLibId(doc, st) {
    const libs = st.libraries || [];
    if (libs.some(l => l.id === doc.libraryId)) return doc.libraryId;
    return libs[0] ? libs[0].id : "";
  }

  function folderSegs(folder) {
    return segsOf(folder).map(s => sanitize(s, "Folder"));
  }

  function desiredDocDir(doc, st) {
    const libDirName = V.libDir.get(docLibId(doc, st)) || sanitize("My Library", "Library");
    return [libDirName, ...folderSegs(doc.folder || ""), sanitize(doc.title, "Untitled Text")].join("/");
  }

  function needsMove(cur, desired) {
    if (parentOf(cur) !== parentOf(desired)) return true;
    const b = baseOf(cur), d = baseOf(desired);
    if (b === d) return false;
    return !(b.startsWith(d + " (") && /\(\d+\)$/.test(b));
  }

  function shiftWitnessPrefix(doc, from, to) {
    (doc.witnesses || []).forEach(w => {
      if (w && typeof w.relPath === "string" && (w.relPath === from || w.relPath.startsWith(from + "/"))) {
        w.relPath = to + w.relPath.slice(from.length);
      }
    });
  }

  // Reserve (and create) the folder of a text so attachments can be written into it
  async function textDirForDoc(docId) {
    const st = liveState();
    const doc = st && (st.corpus || []).find(d => d.id === docId);
    if (!doc) throw new Error("Text not found in the vault.");
    if (V.docDir.has(docId)) {
      const cur = V.docDir.get(docId);
      if (!needsMove(cur, desiredDocDir(doc, st))) {
        await ensureDir(cur);
        return cur;
      }
      await flushNow();
      return V.docDir.get(docId);
    }
    await ensureLibraryDirs(st);
    const dir = await uniqueDirPath(desiredDocDir(doc, st));
    await ensureDir(dir);
    V.docDir.set(docId, dir);
    return dir;
  }

  async function ensureLibraryDirs(st) {
    const libs = st.libraries || [];
    const used = new Set();
    let moved = false;
    for (const lib of libs) {
      const desired = sanitize(lib.name, "Library");
      const cur = V.libDir.get(lib.id);
      const isVariant = (d) => d === desired || (d.startsWith(desired + " (") && /\(\d+\)$/.test(d));
      if (cur && !used.has(cur) && isVariant(cur)) {
        await ensureDir(cur);
        used.add(cur);
        continue;
      }
      const otherDirs = new Set(Array.from(V.libDir.entries()).filter(([id]) => id !== lib.id).map(([, d]) => d));
      let target = desired;
      for (let n = 2; used.has(target) || otherDirs.has(target); n++) target = `${desired} (${n})`;
      if (cur && cur !== target && (await pathExists(cur))) {
        if (await pathExists(target)) target = await uniqueDirPath(desired);
        await moveEntry(cur, target);
        moved = true;
        for (const [id, dir] of Array.from(V.docDir.entries())) {
          if (dir === cur || dir.startsWith(cur + "/")) {
            V.docDir.set(id, target + dir.slice(cur.length));
            const d = (st.corpus || []).find(x => x.id === id);
            if (d) shiftWitnessPrefix(d, cur, target);
          }
        }
      } else {
        await ensureDir(target);
      }
      V.libDir.set(lib.id, target);
      used.add(target);
    }
    return moved;
  }

  async function pruneEmptyFolders(st) {
    // Remove folder directories that are empty and no longer part of any library
    const keep = new Set();
    (st.libraries || []).forEach(lib => {
      const ld = V.libDir.get(lib.id);
      if (!ld) return;
      keep.add(ld);
      (lib.folders || []).forEach(f => {
        const segs = folderSegs(f);
        for (let i = 1; i <= segs.length; i++) keep.add([ld, ...segs.slice(0, i)].join("/"));
      });
    });
    for (const dir of V.docDir.values()) {
      const segs = segsOf(dir);
      for (let i = 1; i <= segs.length; i++) keep.add(segs.slice(0, i).join("/"));
    }
    const textDirs = Array.from(V.docDir.values());
    const candidates = Array.from(V.sig ? V.sig.dirs : []).filter(d => !keep.has(d)).sort((a, b) => segsOf(b).length - segsOf(a).length);
    for (const d of candidates) {
      // never touch folders inside a text (e.g. image sets)
      if (textDirs.some(td => d.startsWith(td + "/"))) continue;
      const r = await N("vaultRemoveIfEmpty", { path: d }).catch(() => null);
      if (r && r.removed && V.sig) removeFromSig(d);
      else if (!(await pathExists(d)) && V.sig) removeFromSig(d);
    }
  }

  async function trashDocDir(dir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = await uniqueDirPath(`${META_DIR}/${TRASH_DIR}/${stamp}/${baseOf(dir)}`);
    await moveEntry(dir, dest);
  }

  async function doFlush(stArg) {
    if (V.mode !== "vault" || !V.loaded) return false;
    const st = stArg || liveState();
    if (!st || !Array.isArray(st.corpus)) return false;
    let moved = await ensureLibraryDirs(st);
    for (const lib of st.libraries || []) {
      const ld = V.libDir.get(lib.id);
      for (const f of lib.folders || []) await ensureDir([ld, ...folderSegs(f)].join("/"));
    }
    const liveIds = new Set();
    for (const doc of st.corpus) {
      liveIds.add(doc.id);
      const desired = desiredDocDir(doc, st);
      let dir = V.docDir.get(doc.id);
      if (!dir) {
        dir = await uniqueDirPath(desired);
        await ensureDir(dir);
        V.docDir.set(doc.id, dir);
      } else if (needsMove(dir, desired)) {
        const target = await uniqueDirPath(desired);
        if (await pathExists(dir)) await moveEntry(dir, target);
        else await ensureDir(target);
        shiftWitnessPrefix(doc, dir, target);
        V.docDir.set(doc.id, target);
        V.docJson.delete(doc.id);
        dir = target;
        moved = true;
      }
      const json = JSON.stringify(doc);
      if (json !== V.docJson.get(doc.id)) {
        await writeText(`${dir}/${TEXT_FILE}`, buildTextMd(doc, dir));
        V.docJson.set(doc.id, json);
      }
    }
    for (const [id, dir] of Array.from(V.docDir.entries())) {
      if (liveIds.has(id)) continue;
      try { if (await pathExists(dir)) await trashDocDir(dir); } catch (err) { console.warn("Vault: could not move deleted text to trash", dir, err); }
      V.docDir.delete(id);
      V.docJson.delete(id);
    }
    await pruneEmptyFolders(st);
    const metaJson = JSON.stringify(buildMetaObject(st));
    if (metaJson !== V.metaJson) {
      await writeText(`${META_DIR}/${META_FILE}`, JSON.stringify(JSON.parse(metaJson), null, 1));
      V.metaJson = metaJson;
    }
    return moved;
  }

  // After texts moved on disk, attachment paths changed: save them and refresh the viewer
  function afterMoves() {
    try { if (typeof persistStateNow === "function") persistStateNow(); } catch (_) {} // eslint-disable-line no-undef
    try {
      if (typeof sourceViewerState !== "undefined" && sourceViewerState.open && typeof renderSourceViewerPane === "function") renderSourceViewerPane(); // eslint-disable-line no-undef
      if (typeof syncPopoutWindowIfOpen === "function") syncPopoutWindowIfOpen(false); // eslint-disable-line no-undef
    } catch (_) {}
  }

  function flushNow(stArg) {
    if (V.flushTimer) { clearTimeout(V.flushTimer); V.flushTimer = null; }
    V.flushChain = V.flushChain.then(async () => {
      try {
        const moved = await doFlush(stArg);
        await N("vaultSetPending", { json: "" });
        if (V.lastError) { V.lastError = ""; toast(""); }
        if (moved && !stArg) afterMoves();
      } catch (err) {
        console.error("Vault: save failed", err);
        V.lastError = String((err && err.message) || err);
        toast(`Couldn't save to the vault: ${V.lastError}`, 6000);
      }
    });
    return V.flushChain;
  }

  function dirtyDocIds(st) {
    const ids = [];
    (st.corpus || []).forEach(d => { if (JSON.stringify(d) !== V.docJson.get(d.id)) ids.push(d.id); });
    const deleted = Array.from(V.docDir.keys()).filter(id => !(st.corpus || []).some(d => d.id === id));
    return { ids, deleted };
  }

  // Called after every workspace save (nativeBridge.saveState)
  function onStateSaved() {
    if (V.mode !== "vault" || !V.loaded) return;
    const st = liveState();
    if (st) {
      const dirty = dirtyDocIds(st);
      if (dirty.ids.length || dirty.deleted.length) {
        N("vaultSetPending", { json: JSON.stringify(Object.assign({ at: Date.now() }, dirty)) }).catch(() => {});
      }
    }
    if (V.flushTimer) clearTimeout(V.flushTimer);
    V.flushTimer = setTimeout(() => { V.flushTimer = null; flushNow(); }, 450);
  }

  // --------------------------------------------------------------------------
  // 6. BOOT, OPEN / CREATE, LEAVE
  // --------------------------------------------------------------------------
  // Re-applies texts edited but not yet written when the app last quit
  function applyPendingFromCache(st, pendingJson, cachedStateJson) {
    let pending = null;
    try { pending = pendingJson ? JSON.parse(pendingJson) : null; } catch (_) {}
    if (!pending || (!pending.ids && !pending.deleted)) return false;
    let cached = null;
    try { cached = JSON.parse(cachedStateJson || "null"); } catch (_) {}
    if (!cached || !Array.isArray(cached.corpus)) return false;
    let changed = false;
    (pending.ids || []).forEach(id => {
      const doc = cached.corpus.find(d => d.id === id);
      if (!doc) return;
      const i = st.corpus.findIndex(d => d.id === id);
      if (i >= 0) st.corpus[i] = doc; else st.corpus.push(doc);
      changed = true;
    });
    (pending.deleted || []).forEach(id => {
      const i = st.corpus.findIndex(d => d.id === id);
      if (i >= 0) { st.corpus.splice(i, 1); changed = true; }
    });
    if (Array.isArray(cached.libraries)) {
      // keep libraries created/renamed in the app
      cached.libraries.forEach(l => {
        const ex = st.libraries.find(x => x.id === l.id);
        if (!ex) st.libraries.push(l);
        else if (ex.name !== l.name) ex.name = l.name;
      });
    }
    return changed;
  }

  function showOverlay(html) {
    let el = document.getElementById("cjwVaultOverlay");
    if (!el) {
      el = document.createElement("div");
      el.id = "cjwVaultOverlay";
      el.className = "vault-overlay";
      document.body.appendChild(el);
    }
    el.innerHTML = `<div class="vault-card">${html}</div>`;
    return el;
  }

  function hideOverlay() {
    const el = document.getElementById("cjwVaultOverlay");
    if (el) el.remove();
  }

  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  const VAULT_ICON = `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5C3 6.4 3.9 5.5 5 5.5H9.2L11.2 7.6H19C20.1 7.6 21 8.5 21 9.6V17.5C21 18.6 20.1 19.5 19 19.5H5C3.9 19.5 3 18.6 3 17.5V7.5Z"/><path d="M8.5 13.2H15.5M12 10.2V16.2"/></svg>`;

  // The vault folder is gone (renamed, moved, on an unplugged drive): locate it or use the app's copy
  function askToLocateVault(info) {
    return new Promise((resolve) => {
      const el = showOverlay(`
        <div class="vault-icon">${VAULT_ICON}</div>
        <div class="vault-title">Can't find your library vault</div>
        <div class="vault-name"><svg class="ui-icon ui-glyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.2C2 3.54 2.54 3 3.2 3H6.1L7.5 4.6H12.8C13.46 4.6 14 5.14 14 5.8V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z"/></svg> ${escHtml(info.name)}</div>
        <div class="vault-sub">It was at <code>${escHtml(info.path)}</code>. If you moved or renamed the folder, locate it. If it's on an external drive or in a cloud folder that isn't available yet, connect it and click Try Again.</div>
        <button type="button" class="vault-btn vault-btn-primary" data-act="retry">Try Again</button>
        <div class="vault-alt">
          <button type="button" class="vault-link" data-act="choose">Locate Vault…</button>
          <span>·</span>
          <button type="button" class="vault-link" data-act="app">Use the library saved in the app</button>
        </div>
        <div class="vault-err" id="vaultOverlayErr"></div>`);
      el.addEventListener("click", async (ev) => {
        const btn = ev.target.closest("[data-act]");
        if (!btn) return;
        const act = btn.getAttribute("data-act");
        const errEl = document.getElementById("vaultOverlayErr");
        if (act === "retry") {
          const fresh = await N("vaultGetInfo");
          if (fresh && fresh.exists) resolve({ act: "open" });
          else errEl.textContent = "Still not found.";
        } else if (act === "choose") {
          const r = await N("vaultChooseFolder");
          if (!r || r.cancelled) return;
          if (r.kind !== "vault") { errEl.textContent = `“${r.name}” isn't a Workbench vault.`; return; }
          try {
            await N("vaultActivate", { path: r.path, adoptSourceRoot: true });
            resolve({ act: "open" });
          } catch (err) {
            errEl.textContent = String((err && err.message) || err);
          }
        } else if (act === "app") {
          resolve({ act: "app" });
        }
      });
    });
  }

  // Called from nativeBridge.loadBootData. Returns { stateJson } in vault mode, or null.
  async function bootLoad(cachedStateJson) {
    let info = null;
    try { info = await N("vaultGetInfo"); } catch (_) {}
    if (!info || !info.active || !info.path) return null;
    V.mode = "vault";
    V.path = info.path;
    V.name = info.name || "Vault";
    if (!info.exists) {
      const choice = await askToLocateVault(info);
      if (choice.act === "app") {
        await N("vaultDeactivate");
        V.mode = "app";
        hideOverlay();
        return null;
      }
      info = await N("vaultGetInfo");
      V.path = info.path;
      V.name = info.name || "Vault";
    }
    V.exists = true;
    showOverlay(`<div class="vault-icon">${VAULT_ICON}</div><div class="vault-title">Opening “${escHtml(V.name)}”…</div>`);
    try {
      // Attachments live in the vault (also repairs a root changed elsewhere)
      await N("vaultAdoptSourceRoot");
      const st = await loadVaultState();
      applyPendingFromCache(st, info.pending, cachedStateJson);
      hideOverlay();
      // Write back recovered edits / newly imported Markdown once the app has booted
      setTimeout(() => { flushNow(); }, 2500);
      if (!st.corpus.length) return { stateJson: null, vault: true };
      return { stateJson: JSON.stringify(st), vault: true };
    } catch (err) {
      hideOverlay();
      alert("Could not read the vault “" + V.name + "”: " + ((err && err.message) || err) + "\n\nShowing the library saved in the app instead.");
      V.loaded = false;
      return null;
    }
  }

  // Copies the current library's attachments into each text's vault folder and repoints witnesses
  async function copyAttachmentsIntoVault(st) {
    let copied = 0, missing = 0, n = 0;
    const total = st.corpus.reduce((a, d) => a + (d.witnesses || []).length, 0);
    for (const doc of st.corpus) {
      const textDir = V.docDir.get(doc.id);
      for (const w of doc.witnesses || []) {
        n++;
        toast(`Copying attachments into the vault… ${n} / ${total}`);
        if (!w || !w.relPath) continue;
        const isImages = w.kind === "images";
        const name = sanitize(baseOf(w.relPath), isImages ? "Scans" : "Edition.pdf");
        const dest = isImages ? await uniqueDirPath(`${textDir}/${name}`) : await uniqueFilePath(`${textDir}/${name}`);
        let ok = false;
        try {
          const r = await N("vaultCopyFromSources", { from: w.relPath, to: dest });
          ok = Boolean(r && r.ok);
        } catch (err) {
          console.warn("Vault: could not copy attachment", w.relPath, err);
        }
        if (ok) copied++; else missing++;
        w.relPath = dest;
        delete w.finderPath;
        delete w.existsOnDisk;
      }
    }
    toast("");
    return { copied, missing };
  }

  function toast(text, hideAfterMs) {
    let el = document.getElementById("cjwVaultToast");
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "cjwVaultToast";
      el.className = "vault-toast";
      document.body.appendChild(el);
    }
    el.textContent = text;
    if (hideAfterMs) setTimeout(() => { if (el.textContent === text) el.remove(); }, hideAfterMs);
  }

  function applyStateToApp(st) {
    if (typeof window.applyVaultStateToApp === "function") window.applyVaultStateToApp(st);
  }

  // Settings → "Open or Create Vault…"
  async function openOrCreateVault() {
    const pick = await N("vaultChooseFolder");
    if (!pick || pick.cancelled) return { changed: false };
    let kind = pick.kind;
    let createSubfolder = false;
    if (kind === "other") {
      if (!confirm(`“${pick.name}” already contains other files.\n\nCreate a new vault folder named “Classical Japanese Workbench Vault” inside it?`)) return { changed: false };
      createSubfolder = true;
      kind = "empty";
    }
    const st = liveState();
    if (kind === "vault") {
      if (!confirm(`Open the vault “${pick.name}”?\n\nThe sidebar will show the texts stored in that folder. The library currently in the app stays saved, and you can return to it any time (Settings → Library Vault → Stop Using Vault).`)) return { changed: false };
      await flushNow();
      const info = await N("vaultActivate", { path: pick.path, adoptSourceRoot: true });
      V.mode = "vault"; V.path = info.path; V.name = info.name; V.exists = true;
      const loaded = await loadVaultState();
      applyStateToApp(loaded);
      return { changed: true, created: false, texts: loaded.corpus.length };
    }
    // Empty folder: create a vault from the current library
    const nTexts = st ? st.corpus.length : 0;
    const nAtt = st ? st.corpus.reduce((a, d) => a + (d.witnesses || []).length, 0) : 0;
    const where = createSubfolder ? `a new folder inside “${pick.name}”` : `“${pick.name}”`;
    if (!confirm(`Create a new vault in ${where}?\n\nYour current library (${nTexts} text(s)${nAtt ? `, ${nAtt} attachment(s)` : ""}) will be copied into it — one folder per text, with attachments beside it. The originals stay where they are as a backup.`)) return { changed: false };
    await flushNow();
    const info = await N("vaultActivate", { path: pick.path, createSubfolder, adoptSourceRoot: false });
    V.mode = "vault"; V.path = info.path; V.name = info.name; V.exists = true;
    V.docDir = new Map();
    V.docJson = new Map();
    V.libDir = new Map();
    V.metaJson = "";
    V.sig = { files: new Map(), dirs: new Set() };
    V.loaded = true;
    let rep = { copied: 0, missing: 0 };
    if (st) {
      await ensureLibraryDirs(st);
      for (const doc of st.corpus) {
        const dir = await uniqueDirPath(desiredDocDir(doc, st));
        await ensureDir(dir);
        V.docDir.set(doc.id, dir);
      }
      // Copy from the old attachments folder, then make the vault the attachments folder
      rep = await copyAttachmentsIntoVault(st);
    }
    await N("vaultAdoptSourceRoot");
    if (st) {
      await flushNow(st);
      applyStateToApp(st);
    }
    return { changed: true, created: true, texts: nTexts, attachmentsCopied: rep.copied, attachmentsMissing: rep.missing };
  }

  // Settings → "Stop Using Vault": keep everything in the app; attachments stay readable from the vault folder
  async function leaveVault() {
    if (V.mode !== "vault") return { changed: false };
    await flushNow();
    await N("vaultDeactivate");
    V.mode = "app";
    V.loaded = false;
    return { changed: true };
  }

  // Re-reads the vault when files were changed outside the app (Finder, sync, another computer)
  async function rescan(force) {
    if (V.mode !== "vault" || !V.loaded) return { changed: false };
    await flushNow();
    let changed = true;
    if (!force) {
      try {
        const fresh = await computeSignature();
        changed = !sigEqual(fresh, V.sig);
      } catch (err) {
        console.warn("Vault: rescan failed", err);
        return { changed: false };
      }
    }
    V.lastScanAt = Date.now();
    if (!changed) return { changed: false };
    const loaded = await loadVaultState();
    applyStateToApp(loaded);
    return { changed: true, texts: loaded.corpus.length };
  }

  let focusTimer = null;
  function onAppFocus() {
    if (V.mode !== "vault" || !V.loaded) return;
    if (Date.now() - V.lastScanAt < 2500) return;
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => { focusTimer = null; rescan(false).catch(() => {}); }, 250);
  }
  window.addEventListener("focus", onAppFocus);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") onAppFocus(); });

  window.CJWVault = {
    bootLoad,
    onStateSaved,
    flushNow,
    rescan,
    reconnect: async () => V.mode === "vault",
    openOrCreateVault,
    leaveVault,
    textDirForDoc,
    revealVault: () => N("vaultReveal", { path: "" }),
    isActive: () => V.mode === "vault",
    isReady: () => V.mode === "vault" && V.loaded,
    peekDocDir: (docId) => V.docDir.get(docId) || "",
    status: () => ({ mode: V.mode, name: V.name, path: V.path, granted: true, loaded: V.loaded, supported: true, native: true })
  };
})();
