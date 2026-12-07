import AppKit
import WebKit

/// Detachable secondary macOS window for viewing PDFs and manuscript scans on an external monitor or side-by-side Space,
/// including built-in `SakanaAI/Metom` drag-box single-character Kuzushiji inspection.
final class SourcePopoutWindowController: NSWindowController, NSWindowDelegate, WKScriptMessageHandler {
    private var webView: WKWebView!
    private let sourceSchemeHandler = SourceSchemeHandler()
    private var isLoaded = false
    private var pendingSyncPayloadJSON: String?

    var onEventFromPopout: (([String: Any]) -> Void)?
    var onWindowClosed: (() -> Void)?

    init() {
        let screenRect = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width: CGFloat = min(920, screenRect.width * 0.54)
        let height: CGFloat = min(940, screenRect.height * 0.86)
        let frame = NSRect(
            x: screenRect.maxX - width - 36,
            y: screenRect.midY - height / 2,
            width: width,
            height: height
        )

        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let win = NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: false)
        win.title = "Attachments Viewer — Classical Japanese Workbench"
        win.appearance = NSAppearance(named: .aqua)
        win.minSize = NSSize(width: 500, height: 420)
        win.backgroundColor = NSColor(calibratedRed: 0.16, green: 0.155, blue: 0.145, alpha: 1.0)
        win.setFrameAutosaveName("ClassicalJapaneseWorkbenchSourcePopout")

        super.init(window: win)
        win.delegate = self

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.setURLSchemeHandler(sourceSchemeHandler, forURLScheme: "source")

        let uc = WKUserContentController()
        uc.add(self, name: "sourcePopout")
        config.userContentController = uc

        webView = WKWebView(frame: win.contentView?.bounds ?? .zero, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.underPageBackgroundColor = NSColor(calibratedRed: 0.16, green: 0.155, blue: 0.145, alpha: 1.0)
        win.contentView = webView

        loadPopoutHTML()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func syncState(payload: [String: Any]) {
        if let docTitle = payload["docTitle"] as? String, !docTitle.isEmpty {
            window?.title = "Attachments — \(docTitle)"
        }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: data, encoding: .utf8) else { return }
        if isLoaded {
            webView.evaluateJavaScript("window.__receiveSourceState(\(jsonStr));", completionHandler: nil)
        } else {
            pendingSyncPayloadJSON = jsonStr
        }
    }

    func windowWillClose(_ notification: Notification) {
        onWindowClosed?()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "sourcePopout",
              let body = message.body as? [String: Any] else { return }
        let ev = (body["event"] as? String) ?? ""
        if ev == "ready" {
            isLoaded = true
            if let pending = pendingSyncPayloadJSON {
                pendingSyncPayloadJSON = nil
                webView.evaluateJavaScript("window.__receiveSourceState(\(pending));", completionHandler: nil)
            }
            return
        }
        if ev == "metomInspect" {
            handlePopoutMetomInspect(body: body)
            return
        }
        if ev == "metomInstall" {
            MetomService.shared.installModel { [weak self] res, err in
                let resp: [String: Any] = err != nil
                    ? ["ok": false, "error": err!]
                    : ["ok": true, "status": res ?? [:]]
                self?.sendPopoutJSON(fn: "window.__onPopoutMetomInstallDone", payload: resp)
            }
            return
        }
        if ev == "parseqSaveCorrection" {
            let cropDataUrl = (body["cropDataUrl"] as? String) ?? ""
            let correctedText = (body["correctedText"] as? String) ?? ""
            let parseqPred = (body["parseqPred"] as? String) ?? ""
            let metomTop = (body["metomTop"] as? String) ?? ""
            let witnessTitle = (body["witnessTitle"] as? String) ?? ""
            let page = (body["page"] as? Int) ?? 1
            let orientation = (body["orientation"] as? String) ?? "vertical"
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                do {
                    let res = try ParseqCropService.shared.saveCorrection(
                        cropDataUrl: cropDataUrl,
                        correctedText: correctedText,
                        parseqPred: parseqPred,
                        metomTop: metomTop,
                        docTitle: self?.window?.title ?? "",
                        witnessTitle: witnessTitle,
                        page: page,
                        orientation: orientation
                    )
                    DispatchQueue.main.async {
                        self?.sendPopoutJSON(fn: "window.__onPopoutCorrectionSaved", payload: res)
                    }
                } catch {
                    DispatchQueue.main.async {
                        self?.sendPopoutJSON(fn: "window.__onPopoutCorrectionSaved", payload: ["ok": false, "error": error.localizedDescription])
                    }
                }
            }
            return
        }
        if ev == "parseqRevealCorrections" {
            ParseqCropService.shared.revealCorrectionsFolderInFinder()
            return
        }
        onEventFromPopout?(body)
    }

    private func handlePopoutMetomInspect(body: [String: Any]) {
        let relPath = (body["relPath"] as? String) ?? ""
        let kind = (body["kind"] as? String) ?? "pdf"
        let page = max(1, (body["page"] as? Int) ?? 1)
        let files = body["files"] as? [String]
        let rot = (body["rotation"] as? Int) ?? 0
        let defaultEngine = ParseqCropService.shared.isModelAvailable("v3") ? "v3" : "ndl_base"
        let engine = (body["engine"] as? String) ?? defaultEngine
        let cropDict = (body["crop"] as? [String: Any]) ?? [:]
        let nx = CGFloat((cropDict["x"] as? Double) ?? Double((cropDict["x"] as? NSNumber)?.doubleValue ?? 0))
        let ny = CGFloat((cropDict["y"] as? Double) ?? Double((cropDict["y"] as? NSNumber)?.doubleValue ?? 0))
        let nw = CGFloat((cropDict["w"] as? Double) ?? Double((cropDict["w"] as? NSNumber)?.doubleValue ?? 0))
        let nh = CGFloat((cropDict["h"] as? Double) ?? Double((cropDict["h"] as? NSNumber)?.doubleValue ?? 0))
        let norm = MetomService.NormalizedCrop(x: nx, y: ny, w: nw, h: nh)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                let res = try MetomService.shared.inspectCrop(
                    relPath: relPath,
                    kind: kind,
                    pageNumber: page,
                    files: files,
                    crop: norm,
                    rotationDegrees: rot,
                    topK: 8,
                    engine: engine
                )
                DispatchQueue.main.async {
                    self?.sendPopoutJSON(fn: "window.__onPopoutMetomResult", payload: res)
                }
            } catch {
                DispatchQueue.main.async {
                    self?.sendPopoutJSON(fn: "window.__onPopoutMetomResult", payload: [
                        "ok": false,
                        "error": error.localizedDescription
                    ])
                }
            }
        }
    }

    private func sendPopoutJSON(fn: String, payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("\(fn)(\(json));", completionHandler: nil)
    }

    private func loadPopoutHTML() {
        let html = """
        <!DOCTYPE html>
        <html lang="en">
        <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' source: data: blob:; img-src 'self' source: data: blob:; style-src 'self' 'unsafe-inline';">
        <style>
          * { box-sizing: border-box; }
          body {
            margin: 0;
            font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
            background: #252320;
            color: #f3efe6;
            display: flex;
            flex-direction: column;
            height: 100vh;
            overflow: hidden;
            user-select: none;
          }
          .bar {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 7px 10px;
            background: #1d1b18;
            border-bottom: 1px solid rgba(255,255,255,0.1);
            flex-wrap: wrap;
          }
          select, input, button {
            font: inherit;
            font-size: 12px;
            color: #f3efe6;
            background: #2f2c27;
            border: 1px solid rgba(255,255,255,0.16);
            border-radius: 5px;
            padding: 4px 8px;
          }
          button { cursor: pointer; }
          button:hover:not(:disabled) { background: #3d3933; }
          button.active { background: #a23a2a; border-color: #c75340; color: #fff; }
          button:disabled { opacity: 0.42; cursor: default; }
          .sep { width: 1px; height: 16px; background: rgba(255,255,255,0.12); margin: 0 2px; }
          .stage {
            position: relative;
            flex: 1;
            overflow: auto;
            display: flex;
            align-items: flex-start;
            justify-content: flex-start;
            padding: 16px;
            cursor: grab;
          }
          .stage.dragging { cursor: grabbing; }
          .stage.inspect-mode { cursor: crosshair; }
          .spread {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            margin: auto;
          }
          .img-slot { position: relative; display: inline-block; }
          .spread img {
            display: block;
            background: #fff;
            box-shadow: 0 8px 28px rgba(0,0,0,0.45);
            border-radius: 2px;
            max-width: none;
          }
          .marquee {
            position: fixed;
            border: 2px solid #e0523c;
            background: rgba(224, 82, 60, 0.16);
            pointer-events: none;
            display: none;
            z-index: 50;
          }
          .metom-pop {
            position: fixed;
            right: 16px;
            bottom: 16px;
            width: 300px;
            max-height: 76vh;
            overflow-y: auto;
            background: #1c1a17;
            border: 1px solid rgba(255,255,255,0.18);
            border-radius: 9px;
            box-shadow: 0 14px 36px rgba(0,0,0,0.55);
            padding: 10px 12px;
            display: none;
            z-index: 60;
          }
          .metom-pop.open { display: block; }
          .m-row {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 4px 0;
            border-bottom: 1px solid rgba(255,255,255,0.07);
          }
          .m-char {
            font-family: "Hiragino Mincho ProN", "YuMincho", serif;
            font-size: 21px;
            width: 30px;
            text-align: center;
          }
          .folio-pill { font-size: 11.5px; color: #d8d0c1; padding: 0 4px; min-width: 50px; text-align: center; }
          .empty { color: #a9a193; font-size: 13px; text-align: center; }
          .eng-seg { display: inline-flex; border: 1px solid rgba(255,255,255,0.16); border-radius: 5px; overflow: hidden; background: #26231f; }
          .eng-seg button { border: none; border-radius: 0; padding: 3px 7px; font-size: 11px; background: transparent; color: #cfc7b8; }
          .eng-seg button + button { border-left: 1px solid rgba(255,255,255,0.12); }
          .eng-seg button.active { background: #a23a2a; color: #fff; }
          .pop-eng-bar { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
          .pop-eng-bar .eng-seg { flex: 1; }
          .pop-eng-bar .eng-seg button { flex: 1; text-align: center; }
        </style>
        </head>
        <body>
          <div class="bar">
            <select id="witSel" onchange="onChangeWitness(this.value)"></select>
            <button onclick="stepVisual(-1)" title="Left page">◀</button>
            <span class="folio-pill" id="folioLabel">—</span>
            <input type="number" id="pageInp" min="1" value="1" style="width:52px;text-align:center;" onchange="jumpPage(this.value)">
            <span id="pageTotal" style="font-size:11.5px;color:#aba395;">/ 1</span>
            <button onclick="stepVisual(1)" title="Right page">▶</button>
            <span class="sep"></span>
            <button id="dirBtn" onclick="toggleDir()">右開き</button>
            <button id="spreadBtn" onclick="toggleSpread()">見開き</button>
            <span class="sep"></span>
            <button onclick="adjZoom(-0.2)">−</button>
            <button id="zoomLbl" onclick="fitPage()">Fit</button>
            <button onclick="adjZoom(0.2)">+</button>
            <button onclick="rotate90()" title="Rotate 90°">⟳</button>
            <button id="inspectBtn" onclick="toggleInspect()" title="Drag a box around 1 character or a short strip — offline crop recognition">🔍 Inspect</button>
            <span class="eng-seg" id="barEngSeg" title="Active crop recognition model">
              <button data-eng="v3" class="active" onclick="setEngine('v3', false)">Custom v3</button>
              <button data-eng="ndl_base" onclick="setEngine('ndl_base', false)">NDL Lite</button>
              <button data-eng="metom" onclick="setEngine('metom', false)">Metom</button>
            </span>
            <span style="margin-left:auto;display:inline-flex;gap:6px;">
              <button onclick="revealFinder()">Show in Finder</button>
              <button onclick="ocrCurrent()">📜 OCR Page</button>
              <button onclick="dockBack()">Dock</button>
            </span>
          </div>
          <div class="stage" id="stage"><div class="empty">No attachments yet.</div></div>
          <div class="marquee" id="marquee"></div>
          <div class="metom-pop" id="metomPop"></div>
          <script>
            let st = { witnesses: [], activeWitnessId: "", page: 1, zoom: 0, baseHeight: 820, spread: false, rot: 0, inspect: false, engine: "v3", lastReq: null, lastRes: null };
            let zoomUpgradeTimer = null;
            let gestureBaseZoom = 1.0;
            function post(event, extra) {
              if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.sourcePopout) {
                window.webkit.messageHandlers.sourcePopout.postMessage(Object.assign({ event }, extra || {}));
              }
            }
            function esc(s) { return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
            function curWit() { return (st.witnesses || []).find(w => w.id === st.activeWitnessId) || st.witnesses[0] || null; }
            function formatFolio(w, p) {
              if (!w) return "";
              if (w.folioMode === "recto_verso") {
                const start = Math.max(1, Number(w.folioStart) || 1);
                const zero = Math.max(0, p - 1);
                return (start + Math.floor(zero / 2)) + ((zero % 2 === 0) ? "オ" : "ウ");
              }
              return "p. " + (p + (Number(w.pageOffset) || 0));
            }
            function buildPageUrl(w, p) {
              const encPath = encodeURIComponent(w.relPath || "");
              const maxPx = st.zoom > 1.55 ? 3400 : 2400;
              if (w.kind === "images") {
                const f = (w.files && w.files[p - 1]) || "";
                return "source://image/" + p + "?path=" + encPath + "&file=" + encodeURIComponent(f);
              }
              return "source://pdf/" + p + "?path=" + encPath + "&maxPx=" + maxPx;
            }
            function engineLabel(eng) {
              if (eng === "v3") return "Fine-Tuned v3";
              if (eng === "ndl_base") return "NDL Lite (Original)";
              if (eng === "metom") return "SakanaAI/Metom";
              return eng || "Fine-Tuned v3";
            }
            function syncBarEngineUI() {
              const seg = document.getElementById("barEngSeg");
              if (!seg) return;
              seg.querySelectorAll("button[data-eng]").forEach(b => {
                b.classList.toggle("active", b.getAttribute("data-eng") === st.engine);
              });
            }
            function setEngine(eng, rerunPopover) {
              if (!eng) return;
              st.engine = eng;
              syncBarEngineUI();
              post("inspectEngineChanged", { engine: eng });
              if (rerunPopover && st.lastReq) {
                st.lastReq = Object.assign({}, st.lastReq, { engine: eng });
                const pop = document.getElementById("metomPop");
                pop.classList.add("open");
                pop.innerHTML = `<div style="font-size:12px;color:#ccc;">🔍 Analyzing crop with ${esc(engineLabel(eng))}…</div>`;
                post("metomInspect", st.lastReq);
              }
            }
            window.__receiveSourceState = function(payload) {
              st.witnesses = Array.isArray(payload.witnesses) ? payload.witnesses : [];
              st.activeWitnessId = payload.activeWitnessId || (st.witnesses[0] && st.witnesses[0].id) || "";
              st.page = Math.max(1, Number(payload.page) || 1);
              if (typeof payload.spread === "boolean") st.spread = payload.spread;
              if (payload.inspectEngine) { st.engine = payload.inspectEngine; syncBarEngineUI(); }
              render();
            };
            function toggleInspect() {
              st.inspect = !st.inspect;
              document.getElementById("inspectBtn").classList.toggle("active", st.inspect);
              document.getElementById("stage").classList.toggle("inspect-mode", st.inspect);
              if (!st.inspect) document.getElementById("metomPop").classList.remove("open");
            }
            function onChangeWitness(id) { st.activeWitnessId = id; st.page = 1; st.rot = 0; render(); post("pageChanged", { witnessId: id, page: 1 }); }
            function jumpPage(v) { const w = curWit(); if (!w) return; st.page = Math.max(1, Math.min(w.pageCount || 1, parseInt(v, 10) || 1)); render(); post("pageChanged", { witnessId: w.id, page: st.page }); }
            function stepLogical(d) { const w = curWit(); if (!w) return; st.page = Math.max(1, Math.min(w.pageCount || 1, st.page + (st.spread ? d * 2 : d))); render(); post("pageChanged", { witnessId: w.id, page: st.page }); }
            function stepVisual(vis) { const w = curWit(); if (!w) return; stepLogical((w.readingDirection || "rtl") === "rtl" ? -vis : vis); }
            function toggleDir() { const w = curWit(); if (!w) return; w.readingDirection = (w.readingDirection || "rtl") === "rtl" ? "ltr" : "rtl"; render(); post("updateWitness", { witnessId: w.id, readingDirection: w.readingDirection }); }
            function toggleSpread() { st.spread = !st.spread; render(); }
            function fitPage() { st.zoom = 0; render(); }
            function applyZoomLive(nextZoom, clientX, clientY) {
              const stage = document.getElementById("stage");
              const imgs = stage ? Array.from(stage.querySelectorAll("img[data-page]")) : [];
              const clamped = Math.max(0.25, Math.min(5.0, Math.round(nextZoom * 1000) / 1000));
              if (!imgs.length) {
                st.zoom = clamped;
                render();
                return;
              }
              if (st.zoom === 0) {
                const firstH = imgs[0].getBoundingClientRect().height;
                st.baseHeight = (firstH && firstH > 80) ? firstH : Math.max(480, stage.clientHeight - 32);
              }
              const rect = stage.getBoundingClientRect();
              const relX = (typeof clientX === "number" ? clientX : (rect.left + rect.width / 2)) - rect.left;
              const relY = (typeof clientY === "number" ? clientY : (rect.top + rect.height / 2)) - rect.top;
              const prevSW = Math.max(1, stage.scrollWidth);
              const prevSH = Math.max(1, stage.scrollHeight);
              const anchorX = stage.scrollLeft + relX;
              const anchorY = stage.scrollTop + relY;

              st.zoom = clamped;
              const pxH = Math.max(120, Math.round(st.baseHeight * st.zoom));
              imgs.forEach(img => {
                img.style.maxHeight = "none";
                img.style.maxWidth = "none";
                img.style.width = "auto";
                img.style.height = pxH + "px";
              });
              document.getElementById("zoomLbl").textContent = Math.round(st.zoom * 100) + "%";

              const nextSW = Math.max(1, stage.scrollWidth);
              const nextSH = Math.max(1, stage.scrollHeight);
              stage.scrollLeft = Math.max(0, anchorX * (nextSW / prevSW) - relX);
              stage.scrollTop = Math.max(0, anchorY * (nextSH / prevSH) - relY);

              const w = curWit();
              if (w && w.kind === "pdf") {
                clearTimeout(zoomUpgradeTimer);
                zoomUpgradeTimer = setTimeout(() => {
                  const wantMax = st.zoom > 1.55 ? "maxPx=3400" : "maxPx=2400";
                  imgs.forEach(img => {
                    if (img.src && !img.src.includes(wantMax)) {
                      const p = parseInt(img.getAttribute("data-page"), 10) || st.page;
                      img.src = buildPageUrl(w, p);
                    }
                  });
                }, 260);
              }
            }
            function adjZoom(d) {
              const b = st.zoom === 0 ? 1.0 : st.zoom;
              applyZoomLive(b + d);
            }
            function rotate90() { st.rot = (st.rot + 90) % 360; render(); }
            function revealFinder() { const w = curWit(); if (w) post("revealFinder", { witnessId: w.id, page: st.page }); }
            function ocrCurrent() { const w = curWit(); if (w) post("ocrPage", { witnessId: w.id, page: st.page }); }
            function dockBack() { post("dockBack", {}); }
            function render() {
              const w = curWit();
              document.getElementById("witSel").innerHTML = st.witnesses.map(x => `<option value="${esc(x.id)}" ${x.id === (w && w.id) ? "selected" : ""}>${esc(x.title)} (${x.pageCount})</option>`).join("");
              const stage = document.getElementById("stage");
              if (!w) { stage.innerHTML = '<div class="empty">No attachments yet.</div>'; return; }
              const total = Math.max(1, w.pageCount || 1);
              st.page = Math.max(1, Math.min(total, st.page));
              document.getElementById("pageInp").max = total;
              document.getElementById("pageInp").value = st.page;
              document.getElementById("pageTotal").textContent = "/ " + total;
              document.getElementById("folioLabel").textContent = formatFolio(w, st.page);
              const isRtl = (w.readingDirection || "rtl") === "rtl";
              document.getElementById("dirBtn").textContent = isRtl ? "右開き" : "左開き";
              document.getElementById("spreadBtn").classList.toggle("active", st.spread);
              document.getElementById("zoomLbl").textContent = st.zoom === 0 ? "Fit" : Math.round(st.zoom * 100) + "%";
              const hStyle = st.zoom === 0
                ? "max-height:calc(100vh - 78px);max-width:" + (st.spread ? "47vw" : "92vw") + ";width:auto;height:auto;"
                : "height:" + Math.round((st.baseHeight || 820) * st.zoom) + "px;width:auto;max-width:none;max-height:none;";
              let p1 = `<img data-page="${st.page}" src="${buildPageUrl(w, st.page)}" style="${hStyle}transform:rotate(${st.rot}deg);" draggable="false">`;
              let html = p1;
              if (st.spread && st.page + 1 <= total) {
                let p2 = `<img data-page="${st.page + 1}" src="${buildPageUrl(w, st.page + 1)}" style="${hStyle}transform:rotate(${st.rot}deg);" draggable="false">`;
                html = isRtl ? (p2 + p1) : (p1 + p2);
              }
              stage.innerHTML = `<div class="spread">${html}</div>`;
            }

            function popEngineBarHtml(activeEng) {
              return `<div class="pop-eng-bar"><span class="eng-seg">` +
                `<button class="${activeEng === 'v3' ? 'active' : ''}" onclick="setEngine('v3', true)">Custom v3</button>` +
                `<button class="${activeEng === 'ndl_base' ? 'active' : ''}" onclick="setEngine('ndl_base', true)">NDL Lite</button>` +
                `<button class="${activeEng === 'metom' ? 'active' : ''}" onclick="setEngine('metom', true)">Metom</button>` +
                `</span></div>`;
            }
            window.__onPopoutMetomResult = function(res) {
              st.lastRes = res;
              const pop = document.getElementById("metomPop");
              pop.classList.add("open");
              const activeEng = (res && res.engine) || st.engine || "v3";
              const engBar = popEngineBarHtml(activeEng);
              if (res && res.needsInstall) {
                pop.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><span style="font-weight:600;">🔍 SakanaAI/Metom Setup</span><button onclick="document.getElementById('metomPop').classList.remove('open')">✕</button></div>${engBar}<div style="font-size:12px;color:#c2b9aa;line-height:1.45;margin-bottom:10px;">Download SakanaAI/Metom (~23 MB) once to enable instant offline Kuzushiji character recognition.</div><button class="active" style="width:100%;" onclick="installMetomNow(this)">⬇ Download &amp; Set Up Metom</button>`;
                return;
              }
              if (!res || !res.ok) {
                pop.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><span style="font-weight:600;">Script Inspector</span><button onclick="document.getElementById('metomPop').classList.remove('open')">✕</button></div>${engBar}<div style="color:#f28b7b;font-size:12px;">${esc((res && res.error) || "Recognition failed")}</div>`;
                return;
              }
              const label = res.modelLabel || engineLabel(activeEng);
              const pq = res.parseq || {};
              const pqText = (pq.ok && pq.text) ? String(pq.text) : "";
              const pqJs = esc(pqText).replace(/'/g, "\\\\'");
              const pqConf = (pq.ok && typeof pq.confidence === "number") ? (Math.round(pq.confidence * 1000) / 10).toFixed(1) + "%" : "";
              let bodyHtml = "";
              if (activeEng === "metom") {
                const rows = (res.candidates || []).slice(0, 6).map(c => {
                  const pct = Math.round((c.prob || 0) * 1000) / 10;
                  const chJs = esc(c.char).replace(/'/g, "\\\\'");
                  return `<div class="m-row"><span class="m-char">${esc(c.char)}</span><div style="flex:1;font-size:11px;color:#bfb6a7;"><div>${pct}% <span style="opacity:0.65;">${esc(c.codepoint)}</span></div><div style="height:4px;background:#333;border-radius:2px;margin-top:2px;"><div style="height:100%;width:${Math.min(100, pct)}%;background:#d65a47;border-radius:2px;"></div></div></div><button onclick="post('metomDict',{char:'${chJs}'})">辞書</button><button onclick="post('metomInsert',{char:'${chJs}'})">Insert</button></div>`;
                }).join("");
                bodyHtml = `<div style="font-size:10.5px;color:#9e9587;margin-bottom:3px;">${esc(label)} · ${res.elapsedMs || 0}ms</div>${rows || '<div style="font-size:11.5px;color:#aaa;">No candidates.</div>'}`;
              } else {
                bodyHtml = `<div style="padding:8px;margin-bottom:8px;background:rgba(255,255,255,0.05);border-radius:6px;"><div style="font-size:10.5px;color:#b5ac9d;margin-bottom:4px;display:flex;justify-content:space-between;"><span>${esc(label)}</span><span>${pqConf}${pqConf ? ' · ' : ''}${pq.elapsedMs || res.elapsedMs || 0}ms</span></div><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span style="font-family:'Hiragino Mincho ProN',serif;font-size:21px;user-select:text;">${esc(pqText || (pq.error || "(empty)"))}</span>${pqText ? `<span style="display:inline-flex;gap:4px;"><button onclick="post('metomDict',{char:'${pqJs}'})">辞書</button><button class="active" onclick="post('metomInsert',{char:'${pqJs}'})">Insert</button></span>` : ""}</div></div>`;
              }
              const defVal = pqText || ((res.candidates && res.candidates[0] && res.candidates[0].char) || "");
              const savedCnt = res.savedCorrectionCount || 0;
              const trainHtml = `<div style="padding:7px;margin-top:8px;background:rgba(43,69,112,0.22);border-radius:6px;"><div style="display:flex;gap:5px;"><input id="popTrainInp" type="text" value="${esc(defVal)}" style="flex:1;min-width:0;user-select:text;" placeholder="True text for fine-tuning…"><button class="active" onclick="savePopoutCorrection()">Save Pair</button></div><div style="display:flex;justify-content:space-between;font-size:10.5px;color:#b5ac9d;margin-top:4px;"><span id="popTrainSt">${savedCnt} saved pair${savedCnt === 1 ? "" : "s"}</span><a href="#" onclick="event.preventDefault();post('parseqRevealCorrections',{});" style="color:#a6c4f0;text-decoration:none;">Folder ↗</a></div></div>`;
              pop.innerHTML = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">${res.cropDataUrl ? `<img src="${res.cropDataUrl}" style="width:42px;height:42px;object-fit:contain;background:#fff;border-radius:4px;">` : ""}<div style="flex:1;"><div style="font-size:12px;font-weight:600;">Script Inspector</div><div style="font-size:10.5px;color:#9e9587;">${esc(label)} · offline</div></div><button onclick="document.getElementById('metomPop').classList.remove('open')">✕</button></div>${engBar}${bodyHtml}${trainHtml}`;
            };
            window.savePopoutCorrection = function() {
              const inp = document.getElementById("popTrainInp");
              if (!inp || !st.lastRes) return;
              const txt = String(inp.value || "").trim();
              if (!txt) return;
              const w = curWit();
              post("parseqSaveCorrection", {
                cropDataUrl: st.lastRes.cropDataUrl || "",
                correctedText: txt,
                parseqPred: (st.lastRes.parseq && st.lastRes.parseq.text) || "",
                metomTop: (st.lastRes.candidates && st.lastRes.candidates[0] && st.lastRes.candidates[0].char) || "",
                witnessTitle: (w && w.title) || "",
                page: (st.lastReq && st.lastReq.page) || st.page || 1,
                orientation: (st.lastRes.parseq && st.lastRes.parseq.orientation) || "vertical"
              });
            };
            window.__onPopoutCorrectionSaved = function(resp) {
              const el = document.getElementById("popTrainSt");
              if (!el) return;
              if (resp && resp.ok) {
                el.innerHTML = `<span style="color:#9be0be;">Saved ✓ (${resp.savedCount || 1} pairs)</span>`;
              } else {
                el.innerHTML = `<span style="color:#f28b7b;">${esc((resp && resp.error) || "Save failed")}</span>`;
              }
            };

            window.installMetomNow = function(btn) {
              btn.disabled = true;
              btn.textContent = "Downloading & setting up (~30–60s)…";
              post("metomInstall", {});
            };
            window.__onPopoutMetomInstallDone = function(resp) {
              if (resp && resp.ok && st.lastReq) {
                post("metomInspect", st.lastReq);
              } else {
                const pop = document.getElementById("metomPop");
                pop.innerHTML = `<div style="color:#f28b7b;font-size:12px;">${esc((resp && resp.error) || "Setup did not complete")}</div>`;
              }
            };

            (function() {
              const stage = document.getElementById("stage");
              const mq = document.getElementById("marquee");
              let down = false, sx = 0, sy = 0, sl = 0, stp = 0, targetImg = null;
              stage.addEventListener("mousedown", e => {
                if (st.inspect) {
                  const img = e.target.closest("img[data-page]");
                  if (!img) return;
                  e.preventDefault();
                  down = true; targetImg = img; sx = e.clientX; sy = e.clientY;
                  mq.style.display = "block";
                  mq.style.left = sx + "px"; mq.style.top = sy + "px"; mq.style.width = "0px"; mq.style.height = "0px";
                  return;
                }
                down = true; stage.classList.add("dragging");
                sx = e.clientX; sy = e.clientY; sl = stage.scrollLeft; stp = stage.scrollTop;
              });
              window.addEventListener("mousemove", e => {
                if (!down) return;
                if (st.inspect && targetImg) {
                  const x1 = Math.min(sx, e.clientX), y1 = Math.min(sy, e.clientY);
                  const x2 = Math.max(sx, e.clientX), y2 = Math.max(sy, e.clientY);
                  mq.style.left = x1 + "px"; mq.style.top = y1 + "px";
                  mq.style.width = (x2 - x1) + "px"; mq.style.height = (y2 - y1) + "px";
                  return;
                }
                stage.scrollLeft = sl - (e.clientX - sx);
                stage.scrollTop = stp - (e.clientY - sy);
              });
              window.addEventListener("mouseup", e => {
                if (!down) return;
                down = false;
                stage.classList.remove("dragging");
                if (st.inspect && targetImg) {
                  mq.style.display = "none";
                  const rect = targetImg.getBoundingClientRect();
                  const x1 = Math.max(rect.left, Math.min(sx, e.clientX));
                  const y1 = Math.max(rect.top, Math.min(sy, e.clientY));
                  const x2 = Math.min(rect.right, Math.max(sx, e.clientX));
                  const y2 = Math.min(rect.bottom, Math.max(sy, e.clientY));
                  const w = x2 - x1, h = y2 - y1;
                  const wit = curWit();
                  const pNum = parseInt(targetImg.getAttribute("data-page"), 10) || st.page;
                  targetImg = null;
                  if (w < 8 || h < 8 || !wit || rect.width < 10 || rect.height < 10) return;
                  const req = {
                    relPath: wit.relPath,
                    kind: wit.kind,
                    page: pNum,
                    files: wit.files || [],
                    rotation: st.rot,
                    engine: st.engine || "v3",
                    crop: { x: (x1 - rect.left) / rect.width, y: (y1 - rect.top) / rect.height, w: w / rect.width, h: h / rect.height }
                  };
                  st.lastReq = req;
                  const pop = document.getElementById("metomPop");
                  pop.classList.add("open");
                  pop.innerHTML = `<div style="font-size:12px;color:#ccc;">🔍 Analyzing crop with ${esc(engineLabel(st.engine))}…</div>`;
                  post("metomInspect", req);
                }
              });
              stage.addEventListener("wheel", e => {
                if (!stage.querySelector("img[data-page]")) return;
                const isPinch = Boolean(e.ctrlKey || e.metaKey);
                const isVerticalScroll = !e.shiftKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX) && Math.abs(e.deltaY) > 0;
                if (isPinch || isVerticalScroll) {
                  e.preventDefault();
                  const cur = st.zoom === 0 ? 1.0 : st.zoom;
                  const factor = Math.exp(-e.deltaY * (isPinch ? 0.01 : 0.0022));
                  applyZoomLive(cur * factor, e.clientX, e.clientY);
                }
              }, { passive: false });
              stage.addEventListener("gesturestart", e => {
                if (!stage.querySelector("img[data-page]")) return;
                e.preventDefault();
                gestureBaseZoom = st.zoom === 0 ? 1.0 : st.zoom;
              }, { passive: false });
              stage.addEventListener("gesturechange", e => {
                if (!stage.querySelector("img[data-page]")) return;
                e.preventDefault();
                applyZoomLive(gestureBaseZoom * (e.scale || 1), e.clientX, e.clientY);
              }, { passive: false });
              stage.addEventListener("gestureend", e => { e.preventDefault(); }, { passive: false });
              window.addEventListener("keydown", e => {
                if (e.target && e.target.tagName === "INPUT") return;
                if (e.key === "ArrowLeft") { e.preventDefault(); stepVisual(-1); }
                else if (e.key === "ArrowRight") { e.preventDefault(); stepVisual(1); }
                else if (e.key === "Escape" && st.inspect) { toggleInspect(); }
              });
            })();
            post("ready", {});
          </script>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: URL(string: "source://popout.local/"))
    }
}
