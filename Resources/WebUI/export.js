// ============================================================================
// LOCAL FILE EXPORTS (.DOCX, .MD, .JSON) & NATIVE MAC SAVE/OPEN PANEL BRIDGE
// ============================================================================

function resolveJapaneseForExport(raw) {
  if (!raw) return "";
  let out = raw.replace(/\{\{([^|}]+)\|[^}]+\}\}/g, "$1");
  out = out.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
    const sigKey = "kun_" + inner;
    const defaultOpts = inner.split("|");
    const saved = state.kunSelections[sigKey];
    const allOpts = saved && Array.isArray(saved.opts) ? saved.opts : defaultOpts;
    const chosenIdx = saved && typeof saved.idx === "number" ? saved.idx : 0;
    return allOpts[chosenIdx] || allOpts[0] || "";
  });
  return out;
}

function xmlEscape(str) {
  return (str || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildZipUint8Array(files) {
  const enc = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (bytes) => {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  };

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  files.forEach(({ name, data }) => {
    const nameBytes = enc.encode(name);
    const dataBytes = typeof data === "string" ? enc.encode(data) : data;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true);
    lhv.setUint16(8, 0, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    centralParts.push(cd);

    offset += lh.length + dataBytes.length;
  });

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true);
  eocdv.setUint16(8, files.length, true);
  eocdv.setUint16(10, files.length, true);
  eocdv.setUint32(12, centralSize, true);
  eocdv.setUint32(16, offset, true);

  const totalLen = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) { result.set(part, pos); pos += part.length; }
  for (const part of centralParts) { result.set(part, pos); pos += part.length; }
  result.set(eocd, pos);
  return result;
}

function uint8ArrayToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

const EXPORT_FURIGANA_RE = /\^(?:[一二三四上中下甲乙丙丁天地人]レ?|レ)|(?:[｜|]([^｜|（）()<>《》\r\n]+)|([\u4e00-\u9faf\u3400-\u4dbf々ヶ]+))(?:（([ぁ-んァ-ヶー・]+)）|\(([ぁ-んァ-ヶー・]+)\))/g;
const EXPORT_KUNTEN_UNI_MAP = {
  "㆑": "レ", "㆒": "一", "㆓": "二", "㆔": "三", "㆕": "四",
  "㆖": "上", "㆗": "中", "㆘": "下", "㆙": "甲", "㆚": "乙",
  "㆛": "丙", "㆜": "丁", "㆝": "天", "㆞": "地", "㆟": "人"
};
const EXPORT_KUNTEN_MARKS_SRC = "(?:\\^(?:(?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)|[\\u3190-\\u319f]+|_[ァ-ヶーぁ-ん]+)+";
const EXPORT_JP_UNIT_RE = new RegExp(
  `(?:[｜|]([^｜|（）()<>《》\\r\\n]+)|([\\u4e00-\\u9faf\\u3400-\\u4dbf々ヶ]+))(?:（([ぁ-んァ-ヶー・]+)）|\\(([ぁ-んァ-ヶー・]+)\\))(${EXPORT_KUNTEN_MARKS_SRC})?|(${EXPORT_KUNTEN_MARKS_SRC})`,
  "g"
);

function normalizeExportKaeri(raw) {
  return String(raw || "").replace(/[\u3190-\u319f]/g, ch => EXPORT_KUNTEN_UNI_MAP[ch] || ch);
}

function splitKuntenMarksBlock(marks) {
  let kaeri = "";
  let okuri = "";
  const partRe = /\^((?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)|([\u3190-\u319f]+)|_([ァ-ヶーぁ-ん]+)/g;
  let pm;
  while ((pm = partRe.exec(String(marks || ""))) !== null) {
    if (pm[1]) kaeri += pm[1];
    else if (pm[2]) kaeri += normalizeExportKaeri(pm[2]);
    else if (pm[3]) okuri += pm[3];
  }
  return { kaeri, okuri };
}

const WARICHU_EXPORT_RE = /\(\(([\s\S]+?)\)\)|（（([\s\S]+?)））/g;

function formatJapaneseRubyForMarkdown(raw) {
  const resolved = resolveJapaneseForExport(raw);
  if (!resolved) return "";
  const wSlots = [];
  const withSlots = resolved.replace(WARICHU_EXPORT_RE, (_, a, b) => {
    const body = String(a !== undefined ? a : b).trim().replace(/[|｜]/g, "｜");
    const idx = wSlots.length;
    wSlots.push(`<small>（${body}）</small>`);
    return `\uE000WMD_${idx}\uE001`;
  });
  return withSlots
    .replace(EXPORT_FURIGANA_RE, (all, markedBase, kanjiBase, r1, r2) => all[0] === "^" ? all : `<ruby>${markedBase || kanjiBase}<rt>${r1 || r2}</rt></ruby>`)
    .replace(/\^((?:[一二三四上中下甲乙丙丁天地人]レ?)|レ)/g, (_, k) => `<sub>${k}</sub>`)
    .replace(/([\u3190-\u319f]+)/g, (_, k) => `<sub>${normalizeExportKaeri(k)}</sub>`)
    .replace(/_([ァ-ヶーぁ-ん]+)/g, (_, o) => `<sup>${o}</sup>`)
    .replace(/\uE000WMD_(\d+)\uE001/g, (_, idx) => wSlots[Number(idx)] || "");
}

function wTextRun(text, opts) {
  const o = opts || {};
  let rPr = "";
  // Strict OOXML <w:rPr> child element order: rFonts -> b -> i -> strike -> color -> spacing -> position -> sz -> szCs -> u -> vertAlign
  if (o.font || o.eaFont) {
    const f = o.font || "Georgia";
    const ea = o.eaFont || o.font || "Hiragino Mincho ProN";
    rPr += `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${ea}"/>`;
  }
  if (o.bold) rPr += "<w:b/>";
  if (o.italic) rPr += "<w:i/>";
  if (o.strike) rPr += "<w:strike/>";
  if (o.color) rPr += `<w:color w:val="${o.color}"/>`;
  if (typeof o.spacing === "number" && o.spacing !== 0) rPr += `<w:spacing w:val="${Math.round(o.spacing)}"/>`;
  if (typeof o.position === "number" && o.position !== 0) rPr += `<w:position w:val="${Math.round(o.position)}"/>`;
  if (o.size) rPr += `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>`;
  if (o.underline) rPr += `<w:u w:val="single"/>`;
  if (o.subscript) rPr += `<w:vertAlign w:val="subscript"/>`;
  else if (o.superscript) rPr += `<w:vertAlign w:val="superscript"/>`;
  const rPrXml = rPr ? `<w:rPr>${rPr}</w:rPr>` : "";
  const lines = String(text || "").split("\n");
  const inner = lines.map((line, i) =>
    `${i > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`
  ).join("");
  return `<w:r>${rPrXml}${inner}</w:r>`;
}

function wRubyRun(baseText, rubyText, opts) {
  const o = opts || {};
  const baseSize = o.size || 22;
  const rubySize = Math.max(10, Math.round(baseSize * 0.5));
  const raiseHps = baseSize;
  const baseRun = wTextRun(baseText, { ...o, size: baseSize });
  const rtRun = wTextRun(rubyText, {
    size: rubySize,
    color: o.color,
    font: o.font,
    eaFont: o.eaFont || "Hiragino Mincho ProN"
  });
  return `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="distributeSpace"/><w:hps w:val="${rubySize}"/><w:hpsRaise w:val="${raiseHps}"/><w:hpsBaseText w:val="${baseSize}"/><w:lid w:val="ja-JP"/></w:rubyPr><w:rt>${rtRun}</w:rt><w:rubyBase>${baseRun}</w:rubyBase></w:ruby></w:r>`;
}

function wKuntenRuns(marksBlock, opts) {
  const { kaeri, okuri } = splitKuntenMarksBlock(marksBlock);
  if (!kaeri && !okuri) return "";
  const baseSize = (opts && opts.size) || 22;
  const isVert = Boolean(opts && opts.isVertical);
  // Use explicit half-point font size + w:position (no vertAlign double-shrinking).
  // In vertical Word (tbRl), positive w:position shifts right (送り仮名) and negative shifts left (返り点).
  const okuriSize = Math.max(11, Math.round(baseSize * 0.58)); // ~6.5pt for 11pt base
  const kaeriSize = Math.max(9, Math.round(baseSize * 0.44));  // ~5pt for 11pt base
  const okuriPos = isVert ? Math.max(6, Math.round(baseSize * 0.36)) : Math.max(4, Math.round(baseSize * 0.30));
  const kaeriPos = isVert ? -Math.max(9, Math.round(baseSize * 0.50)) : -Math.max(4, Math.round(baseSize * 0.27));
  const eaFont = (opts && opts.eaFont) || "Hiragino Mincho ProN";
  let out = "";

  if (okuri && kaeri) {
    // Stack 送り仮名 above 返り点 in one compact slot using negative spacing on the final okurigana char.
    const kernTwips = -Math.round((kaeriSize / 2) * 20);
    if (okuri.length > 1) {
      out += wTextRun(okuri.slice(0, -1), { ...opts, eaFont, size: okuriSize, position: okuriPos });
    }
    out += wTextRun(okuri.slice(-1), { ...opts, eaFont, size: okuriSize, position: okuriPos, spacing: kernTwips });
    out += wTextRun(kaeri, { ...opts, eaFont, size: kaeriSize, position: kaeriPos, spacing: kaeri.length > 1 ? -10 : 0 });
  } else if (okuri) {
    out += wTextRun(okuri, { ...opts, eaFont, size: okuriSize, position: okuriPos });
  } else if (kaeri) {
    out += wTextRun(kaeri, { ...opts, eaFont, size: kaeriSize, position: kaeriPos, spacing: kaeri.length > 1 ? -10 : 0 });
  }
  return out;
}

function wJapaneseRunsPlain(text, opts) {
  const str = String(text || "");
  if (!str) return "";
  EXPORT_JP_UNIT_RE.lastIndex = 0;
  let out = "";
  let lastIdx = 0;
  let m;
  while ((m = EXPORT_JP_UNIT_RE.exec(str)) !== null) {
    if (m.index > lastIdx) {
      out += wTextRun(str.slice(lastIdx, m.index), opts);
    }
    const rubyBase = m[1] || m[2];
    if (rubyBase) {
      out += wRubyRun(rubyBase, m[3] || m[4], opts);
      if (m[5]) out += wKuntenRuns(m[5], opts);
    } else if (m[6]) {
      out += wKuntenRuns(m[6], opts);
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    out += wTextRun(str.slice(lastIdx), opts);
  }
  return out;
}

function wJapaneseRuns(text, opts) {
  const str = String(text || "");
  if (!str) return "";
  if (!str.includes("((") && !str.includes("（（")) {
    return wJapaneseRunsPlain(str, opts);
  }
  const baseSize = (opts && opts.size) || 22;
  const warichuSize = Math.max(11, Math.round(baseSize * 0.55));
  const eaFont = (opts && opts.eaFont) || "Hiragino Mincho ProN";
  const f = (opts && opts.font) || "Georgia";
  WARICHU_EXPORT_RE.lastIndex = 0;
  let out = "";
  let lastIdx = 0;
  let m;
  while ((m = WARICHU_EXPORT_RE.exec(str)) !== null) {
    if (m.index > lastIdx) {
      out += wJapaneseRunsPlain(str.slice(lastIdx, m.index), opts);
    }
    const inner = String(m[1] !== undefined ? m[1] : m[2]).trim().replace(/[|｜]/g, "");
    const colorXml = (opts && opts.color) ? `<w:color w:val="${opts.color}"/>` : "";
    out += `<w:r><w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${eaFont}"/>${colorXml}<w:sz w:val="${warichuSize}"/><w:szCs w:val="${warichuSize}"/><w:eastAsianLayout w:combine="true" w:combineBrackets="none"/></w:rPr><w:t xml:space="preserve">${xmlEscape(inner)}</w:t></w:r>`;
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    out += wJapaneseRunsPlain(str.slice(lastIdx), opts);
  }
  return out;
}

function wFootnoteRefRun(fnId) {
  return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${fnId}"/></w:r>`;
}

function formatCleanNoteMeta(noteObj) {
  if (!noteObj) return "";
  const rawAuthor = (noteObj.author || "").trim();
  return (rawAuthor && rawAuthor !== "Member") ? rawAuthor : "";
}

function buildDocxUint8Array(doc, exportOpts) {
  if (!doc) return null;
  const footnotes = buildDocumentFootnotes(doc);
  const { sentMap: fnMap } = buildFootnoteLookupMaps(doc);
  const primaryDir = (exportOpts && exportOpts.primaryDir === "vertical") ? "vertical" : "horizontal";
  const kkDir = (exportOpts && exportOpts.kakikudashiDir === "vertical") ? "vertical" : "horizontal";

  const makeP = (runsXml, opts) => {
    const o = opts || {};
    let pPr = "";
    if (o.style) pPr += `<w:pStyle w:val="${o.style}"/>`;
    if (o.spaceBefore !== undefined || o.spaceAfter !== undefined || o.line !== undefined) {
      const attrs = [];
      if (o.spaceBefore !== undefined) attrs.push(`w:before="${o.spaceBefore}"`);
      if (o.spaceAfter !== undefined) attrs.push(`w:after="${o.spaceAfter}"`);
      if (o.line !== undefined) attrs.push(`w:line="${o.line}" w:lineRule="auto"`);
      pPr += `<w:spacing ${attrs.join(" ")}/>`;
    }
    if (o.indent) pPr += `<w:ind w:left="${o.indent}"/>`;
    const pPrXml = pPr ? `<w:pPr>${pPr}</w:pPr>` : "";
    return `<w:p>${pPrXml}${runsXml}</w:p>`;
  };

  // Sequential native Word footnote IDs (1, 2, 3...) in exact document emission order
  const wordFootnotes = [];
  const buildRunsWithFnInsertions = (rawText, isJapanese, insertions, isVertical) => {
    const text = rawText || "";
    // A footnote inside a 割注 goes right after it: Word can't put one in the middle
    const blocks = isJapanese ? findWarichuRanges(text) : [];
    const sorted = (insertions || []).map(ins => {
      const w = blocks.find(x => ins.pos > x.s && ins.pos < x.e);
      return w ? { ...ins, pos: w.e } : ins;
    }).sort((a, b) => (a.pos - b.pos) || (a.fn.num - b.fn.num));
    const jpRunOpts = { size: 22, isVertical: Boolean(isVertical) };
    let runs = "";
    let cursor = 0;
    sorted.forEach(ins => {
      const clamped = Math.max(cursor, Math.min(text.length, ins.pos));
      if (clamped > cursor) {
        const seg = text.slice(cursor, clamped);
        runs += isJapanese
          ? wJapaneseRuns(resolveJapaneseForExport(seg), jpRunOpts)
          : wTextRun(seg, { size: 22 });
        cursor = clamped;
      }
      const wordId = wordFootnotes.length + 1;
      wordFootnotes.push({ wordId, fn: ins.fn });
      runs += wFootnoteRefRun(wordId);
    });
    if (cursor < text.length) {
      const tail = text.slice(cursor);
      runs += isJapanese
        ? wJapaneseRuns(resolveJapaneseForExport(tail), jpRunOpts)
        : wTextRun(tail, { size: 22 });
    }
    return runs;
  };

  const headerParas = [];
  headerParas.push(makeP(wTextRun(doc.title, { bold: true, size: 32, color: "233B5D" }), { spaceAfter: 80 }));
  if ((doc.author || "").trim()) {
    headerParas.push(makeP(wTextRun(doc.author, { italic: true, size: 21, color: "635D53" }), { spaceAfter: 120 }));
  }
  if ((doc.metadata || "").trim()) {
    headerParas.push(makeP(wTextRun(doc.metadata, { size: 19, color: "635D53" }), { spaceAfter: 240, line: 280 }));
  }

  const paras = doc.paragraphs || [];
  const primInsertionsByPara = {};
  const kkInsertionsByPara = {};
  const enInsertionsByPara = {};
  const placedInEn = new Set();

  paras.forEach(p => {
    syncLayerSnapshots(p, "kakikudashi");
    syncLayerSnapshots(p, "english");
    syncHighlightSnapshots(p);
    primInsertionsByPara[p.id] = [];
    kkInsertionsByPara[p.id] = [];
    enInsertionsByPara[p.id] = [];
    const { units, metaArr } = getParaUnitsAndMeta(p);
    const enText = p.englishText || "";
    if (enText.trim()) {
      units.forEach((_, idx) => {
        const fns = fnMap[`${p.id}:${idx}`] || [];
        if (!fns.length) return;
        const enRanges = (metaArr[idx] && metaArr[idx].enRanges) || [];
        if (enRanges.length > 0) {
          const pos = Math.min(enText.length, enRanges[enRanges.length - 1].end);
          fns.forEach(fn => {
            enInsertionsByPara[p.id].push({ pos, fn });
            placedInEn.add(fn.num);
          });
        }
      });
    }
    units.forEach((u, idx) => {
      const fns = (fnMap[`${p.id}:${idx}`] || []).filter(fn => !placedInEn.has(fn.num));
      fns.forEach(fn => {
        primInsertionsByPara[p.id].push({ pos: u.end, fn });
      });
    });
  });

  footnotes.filter(fn => fn.kind === "highlight" && fn.highlight).forEach(fn => {
    const p = paras.find(x => x.id === fn.paraId);
    if (!p) return;
    const hl = fn.highlight;
    if (hl.layer === "primary" && (p.primaryText || "").trim()) {
      primInsertionsByPara[p.id].push({ pos: Math.min(p.primaryText.length, hl.end), fn });
    } else if (hl.layer === "kakikudashi" && doc.hasKakikudashi && (p.kakikudashiText || "").trim()) {
      kkInsertionsByPara[p.id].push({ pos: Math.min(p.kakikudashiText.length, hl.end), fn });
    } else if (hl.layer === "english" && (p.englishText || "").trim()) {
      enInsertionsByPara[p.id].push({ pos: Math.min(p.englishText.length, hl.end), fn });
    } else {
      const { units } = getParaUnitsAndMeta(p);
      const u = units[fn.sentIdx] || units[units.length - 1];
      primInsertionsByPara[p.id].push({ pos: u ? u.end : (p.primaryText || "").length, fn });
    }
  });

  const docBlocks = [];
  const primParas = paras.filter(p => (p.primaryText || "").trim());
  if (primParas.length) {
    const isPrimVert = primaryDir === "vertical";
    const pXml = [makeP(wTextRun("原文", { bold: true, size: 24, color: "233B5D" }), { spaceBefore: 200, spaceAfter: 80 })];
    primParas.forEach(p => {
      const primRuns = buildRunsWithFnInsertions(p.primaryText || "", true, primInsertionsByPara[p.id], isPrimVert);
      pXml.push(makeP(primRuns, { spaceAfter: 140, line: isPrimVert ? 460 : 380 }));
    });
    docBlocks.push({ dir: primaryDir, paras: pXml });
  }

  const kkParas = doc.hasKakikudashi ? paras.filter(p => (p.kakikudashiText || "").trim()) : [];
  if (kkParas.length) {
    const isKkVert = kkDir === "vertical";
    const pXml = [makeP(wTextRun("書き下し", { bold: true, size: 24, color: "233B5D" }), { spaceBefore: 220, spaceAfter: 80 })];
    kkParas.forEach(p => {
      const kkRuns = buildRunsWithFnInsertions(p.kakikudashiText || "", true, kkInsertionsByPara[p.id], isKkVert);
      pXml.push(makeP(kkRuns, { spaceAfter: 140, line: isKkVert ? 460 : 380 }));
    });
    docBlocks.push({ dir: kkDir, paras: pXml });
  }

  const enParas = paras.filter(p => (p.englishText || "").trim());
  if (enParas.length) {
    const pXml = [makeP(wTextRun("English Translation", { bold: true, size: 24, color: "233B5D" }), { spaceBefore: 220, spaceAfter: 80 })];
    enParas.forEach(p => {
      const enRuns = buildRunsWithFnInsertions(p.englishText || "", false, enInsertionsByPara[p.id]);
      pXml.push(makeP(enRuns, { spaceAfter: 160, line: 320 }));
    });
    docBlocks.push({ dir: "horizontal", paras: pXml });
  }

  if (exportOpts && exportOpts.includeMemos && getDocMemos(doc).length) {
    docBlocks.push({ dir: "horizontal", paras: buildMemosDocxParagraphs(doc, makeP) });
  }

  if (docBlocks.length > 0) {
    docBlocks[0].paras = [...headerParas, ...docBlocks[0].paras];
  } else {
    docBlocks.push({ dir: "horizontal", paras: headerParas });
  }

  // Group consecutive blocks with the same orientation into a single Word section.
  const sections = [];
  docBlocks.forEach(b => {
    const prev = sections[sections.length - 1];
    if (prev && prev.dir === b.dir) {
      prev.paras.push(...b.paras);
    } else {
      sections.push({ dir: b.dir, paras: b.paras.slice() });
    }
  });

  const buildSectPr = (dir) => {
    const textDirXml = dir === "vertical" ? '\n      <w:textDirection w:val="tbRl"/>' : "";
    return `<w:sectPr>\n      <w:pgSz w:w="12240" w:h="15840"/>\n      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>${textDirXml}\n    </w:sectPr>`;
  };

  const bodyChunks = [];
  sections.forEach((sec, idx) => {
    bodyChunks.push(...sec.paras);
    if (idx < sections.length - 1) {
      bodyChunks.push(`<w:p><w:pPr>${buildSectPr(sec.dir)}</w:pPr></w:p>`);
    }
  });
  const finalSectPrXml = buildSectPr(sections[sections.length - 1].dir);

  const footnotesEntriesXml = wordFootnotes.map(({ wordId, fn }) => {
    const n = fn.note || {};
    const meta = formatCleanNoteMeta(n);
    let loc = "";
    if (fn.kind === "highlight" && fn.highlight) {
      const layerLabel = fn.highlight.layer === "primary" ? "原文" : (fn.highlight.layer === "kakikudashi" ? "書き下し" : "English");
      const term = fn.highlight.layer === "english" ? `"${fn.snippet}"` : `「${fn.snippet}」`;
      loc = `[${layerLabel}] ${term} `;
    } else if (fn.snippet) {
      loc = `[Sentence] 「${fn.snippet}」 `;
    }
    return `
    <w:footnote w:id="${wordId}">
      <w:p>
        <w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>
        <w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>
        ${wTextRun(" " + loc, { bold: true, size: 19 })}
        ${wTextRun(n.text || "", { size: 19 })}
        ${meta ? wTextRun(` (${meta})`, { italic: true, size: 17, color: "635D53" }) : ""}
      </w:p>
    </w:footnote>`;
  }).join("");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Hiragino Mincho ProN" w:cs="Georgia"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="FootnoteText">
    <w:name w:val="footnote text"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:after="60" w:line="260" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="FootnoteReference">
    <w:name w:val="footnote reference"/>
    <w:rPr><w:vertAlign w:val="superscript"/></w:rPr>
  </w:style>
</w:styles>`;

  const footnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
  <w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${footnotesEntriesXml}
</w:footnotes>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyChunks.join("\n    ")}
    ${finalSectPrXml}
  </w:body>
</w:document>`;

  return buildZipUint8Array([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "word/_rels/document.xml.rels", data: docRelsXml },
    { name: "word/styles.xml", data: stylesXml },
    { name: "word/footnotes.xml", data: footnotesXml },
    { name: "word/document.xml", data: documentXml }
  ]);
}

const CJW_MD_DATA_START = "<!-- CJW-DOC-DATA-V1";
const CJW_MD_DATA_END = "CJW-DOC-DATA-V1 -->";

function collectRelevantKunSelections(doc) {
  const out = {};
  if (!doc || !state || !state.kunSelections) return out;
  const allText = (doc.paragraphs || [])
    .map(p => `${p.primaryText || ""}\n${p.kakikudashiText || ""}`)
    .join("\n");
  const re = /\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = re.exec(allText)) !== null) {
    const key = "kun_" + m[1];
    if (state.kunSelections[key]) out[key] = state.kunSelections[key];
  }
  return out;
}

// Memos are private: they are left out, of the readable part and the embedded data alike, unless
// `includeMemos` is set (the user ticked the box, or this is the user's own vault file)
function buildMarkdownExportString(sourceDoc, opts) {
  if (!sourceDoc) return "";
  const includeMemos = Boolean(opts && opts.includeMemos);
  const doc = { ...sourceDoc };
  if (!includeMemos) delete doc.memos;
  let md = `# ${doc.title}\n`;
  if ((doc.author || "").trim()) md += `${doc.author}\n`;
  md += `\n`;
  if ((doc.metadata || "").trim()) md += `> ${doc.metadata}\n\n`;

  const paras = doc.paragraphs || [];
  const primBlocks = paras.map(p => formatJapaneseRubyForMarkdown(p.primaryText || "").trim()).filter(Boolean);
  if (primBlocks.length) md += `## 原文\n\n${primBlocks.join("\n\n")}\n\n`;

  if (doc.hasKakikudashi) {
    const kkBlocks = paras.map(p => formatJapaneseRubyForMarkdown(p.kakikudashiText || "").trim()).filter(Boolean);
    if (kkBlocks.length) md += `## 書き下し\n\n${kkBlocks.join("\n\n")}\n\n`;
  }

  const enBlocks = paras.map(p => (p.englishText || "").trim()).filter(Boolean);
  if (enBlocks.length) md += `## English Translation\n\n${enBlocks.join("\n\n")}\n\n`;

  const fns = buildDocumentFootnotes(doc);
  if (fns.length) {
    md += `## Editorial Notes\n\n` + fns.map(fn => {
      const n = fn.note || {};
      const meta = formatCleanNoteMeta(n);
      let loc = fn.snippet ? `「${fn.snippet}」` : "";
      if (fn.kind === "highlight" && fn.highlight) {
        const layerLabel = fn.highlight.layer === "primary" ? "原文" : (fn.highlight.layer === "kakikudashi" ? "書き下し" : "English");
        loc = fn.highlight.layer === "english" ? `[${layerLabel}] "${fn.snippet}"` : `[${layerLabel}] 「${fn.snippet}」`;
      }
      return `- **[${fn.num}]${loc ? " " + loc : ""}**${meta ? ` (${meta})` : ""}: ${n.text || ""}`;
    }).join("\n") + `\n\n`;
  }

  md += buildMemosMarkdown(doc);

  // Embed lossless single-document state inside an HTML comment (hidden in Markdown viewers)
  // so another Classical Japanese Workbench user can import this .md with 100% fidelity.
  const payload = {
    schemaVersion: 1,
    app: "ClassicalJapaneseWorkbench",
    exportedAt: new Date().toISOString(),
    doc: JSON.parse(JSON.stringify(doc)),
    kunSelections: collectRelevantKunSelections(doc)
  };
  const safeJson = JSON.stringify(payload).replace(/-->/g, "--\\u003e");
  md += `${CJW_MD_DATA_START}\n${safeJson}\n${CJW_MD_DATA_END}\n`;
  return md;
}

// Off again each time the export window opens
let exportIncludeMemos = false;

function exportMemosRowHtml(doc) {
  const n = getDocMemos(doc).length;
  if (!n) return "";
  return `
        <label class="settings-card-row" style="cursor:pointer;">
          <div>
            <strong>Include memos (${n})</strong>
            <div class="settings-card-sub">Memos are private and left out unless you tick this</div>
          </div>
          <input type="checkbox" ${exportIncludeMemos ? "checked" : ""} onchange="exportIncludeMemos = this.checked">
        </label>`;
}

const docxExportPrefs = {
  primaryDir: "vertical",
  kakikudashiDir: "vertical"
};

function setDocxExportDir(layer, dir) {
  const val = dir === "horizontal" ? "horizontal" : "vertical";
  if (layer === "kakikudashi") docxExportPrefs.kakikudashiDir = val;
  else docxExportPrefs.primaryDir = val;
  renderDocxExportModalBody();
}

function closeDocxExportModal() {
  const modal = document.getElementById("docxExportModal");
  if (modal) modal.classList.remove("open");
}

function renderDocxExportModalBody() {
  const body = document.getElementById("docxExportModalBody");
  const doc = getActiveDoc();
  if (!body || !doc) return;
  const paras = doc.paragraphs || [];
  const hasPrim = paras.some(p => (p.primaryText || "").trim());
  const hasKk = Boolean(doc.hasKakikudashi) && paras.some(p => (p.kakikudashiText || "").trim());
  const hasEn = paras.some(p => (p.englishText || "").trim());

  body.innerHTML = `
    <div style="font-size:12.5px;color:var(--ink-muted);line-height:1.5;">
      Choose the page writing direction for each Japanese layer in Word. Vertical (縦書き) is recommended for texts with 返り点 and 送り仮名.
    </div>
    <div class="settings-card-group" style="margin-bottom:0;">
      ${hasPrim ? `
        <div class="settings-card-row">
          <div>
            <strong>原文 (Primary Text)</strong>
            <div class="settings-card-sub">Vertical right-to-left or horizontal left-to-right</div>
          </div>
          <div class="seg-control">
            <button type="button" class="${docxExportPrefs.primaryDir === "vertical" ? "active" : ""}" onclick="setDocxExportDir('primary', 'vertical')">Vertical</button>
            <button type="button" class="${docxExportPrefs.primaryDir === "horizontal" ? "active" : ""}" onclick="setDocxExportDir('primary', 'horizontal')">Horizontal</button>
          </div>
        </div>
      ` : ""}
      ${hasKk ? `
        <div class="settings-card-row">
          <div>
            <strong>書き下し (Kakikudashi)</strong>
            <div class="settings-card-sub">Vertical right-to-left or horizontal left-to-right</div>
          </div>
          <div class="seg-control">
            <button type="button" class="${docxExportPrefs.kakikudashiDir === "vertical" ? "active" : ""}" onclick="setDocxExportDir('kakikudashi', 'vertical')">Vertical</button>
            <button type="button" class="${docxExportPrefs.kakikudashiDir === "horizontal" ? "active" : ""}" onclick="setDocxExportDir('kakikudashi', 'horizontal')">Horizontal</button>
          </div>
        </div>
      ` : ""}
      ${hasEn ? `
        <div class="settings-card-row">
          <div>
            <strong>English Translation</strong>
            <div class="settings-card-sub">Always exported horizontally (starts in its own section if Japanese is vertical)</div>
          </div>
          <span style="font-size:12px;color:var(--ink-muted);font-weight:500;">Horizontal</span>
        </div>
      ` : ""}
      ${exportMemosRowHtml(doc)}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
      <button type="button" class="btn" onclick="closeDocxExportModal()">Cancel</button>
      <button type="button" class="btn active" onclick="confirmDocxExport()">Export .docx…</button>
    </div>
  `;
}

async function confirmDocxExport() {
  const doc = getActiveDoc();
  if (!doc) return;
  closeDocxExportModal();
  const bytes = buildDocxUint8Array(doc, {
    primaryDir: docxExportPrefs.primaryDir,
    kakikudashiDir: docxExportPrefs.kakikudashiDir,
    includeMemos: exportIncludeMemos
  });
  if (!bytes) return;
  const safeId = (doc.id || "text").replace(/[^a-zA-Z0-9._-]+/g, "_");
  const filename = `${safeId}_export.docx`;

  if (nativeBridge.isAvailable) {
    try {
      await nativeBridge.exportFile({
        suggestedName: filename,
        fileType: "docx",
        encoding: "base64",
        data: uint8ArrayToBase64(bytes)
      });
    } catch (err) {
      alert("Could not export Word document: " + err.message);
    }
  } else {
    const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}

async function exportWordDocx() {
  flushMemoEditor();
  exportIncludeMemos = false;
  const doc = getActiveDoc();
  if (!doc) return;
  const modal = document.getElementById("docxExportModal");
  if (!modal) {
    await confirmDocxExport();
    return;
  }
  document.getElementById("docxExportModalTitle").textContent = "Export Word Document (.docx)";
  renderDocxExportModalBody();
  modal.classList.add("open");
}

// Texts with memos ask first whether to include them; others go straight to the save window
async function exportMarkdown() {
  flushMemoEditor();
  exportIncludeMemos = false;
  const doc = getActiveDoc();
  if (!doc) return;
  if (!getDocMemos(doc).length) { await confirmMarkdownExport(); return; }
  document.getElementById("docxExportModalTitle").textContent = "Export Markdown (.md)";
  document.getElementById("docxExportModalBody").innerHTML = `
    <div class="settings-card-group" style="margin-bottom:0;">${exportMemosRowHtml(doc)}</div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
      <button type="button" class="btn" onclick="closeDocxExportModal()">Cancel</button>
      <button type="button" class="btn active" onclick="confirmMarkdownExport()">Export .md…</button>
    </div>`;
  document.getElementById("docxExportModal").classList.add("open");
}

async function confirmMarkdownExport() {
  const doc = getActiveDoc();
  if (!doc) return;
  closeDocxExportModal();
  const md = buildMarkdownExportString(doc, { includeMemos: exportIncludeMemos });
  const cleanTitle = String(doc.title || doc.id || "text")
    .split("—")[0]
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 60) || "text";
  const filename = `${cleanTitle}.md`;

  if (nativeBridge.isAvailable) {
    try {
      await nativeBridge.exportFile({
        suggestedName: filename,
        fileType: "md",
        encoding: "utf8",
        data: md
      });
    } catch (err) {
      alert("Could not export Markdown: " + err.message);
    }
  } else {
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}

async function exportJsonBackup() {
  flushLocalStateSaveNow();
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `cj_workbench_backup_${stamp}.json`;
  const jsonStr = JSON.stringify(state, null, 2);

  if (nativeBridge.isAvailable) {
    try {
      await nativeBridge.exportFile({
        suggestedName: filename,
        fileType: "json",
        encoding: "utf8",
        data: jsonStr
      });
    } catch (err) {
      alert("Could not save JSON backup: " + err.message);
    }
  } else {
    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}

function parseMarkdownRubyToParens(str) {
  return String(str || "")
    .replace(/<small>（([\s\S]*?)）<\/small>/gi, "(($1))")
    .replace(/<ruby>([^<]+)<rt>([^<]+)<\/rt><\/ruby>/gi, (_, base, rt, offset, full) => {
      const needMarker = (offset > 0 && /[\u4e00-\u9faf\u3400-\u4dbf々ヶ]/.test(full[offset - 1])) ||
        /[^\u4e00-\u9faf\u3400-\u4dbf々ヶ]/.test(base);
      return needMarker ? `｜${base}（${rt}）` : `${base}（${rt}）`;
    });
}

// Links 書き下し and English to the sentences of 原文 when the counts agree
function buildImportedSentMeta(pText, kkText, enText) {
  const splitEnSentences = (txt) => {
    const s = String(txt || "").trim();
    if (!s) return [];
    const spans = [];
    const re = /[^.!?]+(?:[.!?]+["'”’\])]*)?/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const seg = m[0].trim();
      if (!seg) continue;
      const start = s.indexOf(seg, m.index);
      spans.push({ start, end: start + seg.length, snapshot: seg });
    }
    return spans;
  };

  const pUnits = (typeof splitByMaru === "function") ? splitByMaru(pText) : (pText ? [{ text: pText }] : []);
  const slotCount = Math.max(1, pUnits.length);
  const kkUnits = (typeof splitByMaru === "function" && kkText) ? splitByMaru(kkText) : [];
  const enUnits = enText ? splitEnSentences(enText) : [];

  const sentMeta = [];
  for (let s = 0; s < slotCount; s++) {
    let kkRanges = [];
    let enRanges = [];
    if (kkText) {
      if (kkUnits.length === slotCount && kkUnits[s]) {
        kkRanges = [{ start: kkUnits[s].start, end: kkUnits[s].end, snapshot: kkUnits[s].text }];
      } else if (slotCount === 1) {
        kkRanges = [{ start: 0, end: kkText.length, snapshot: kkText }];
      }
    }
    if (enText) {
      if (enUnits.length === slotCount && enUnits[s]) {
        enRanges = [enUnits[s]];
      } else if (slotCount === 1) {
        enRanges = [{ start: 0, end: enText.length, snapshot: enText }];
      }
    }
    sentMeta.push({ kkRanges, enRanges, notes: [] });
  }
  return sentMeta;
}

function parsePlainMarkdownToDoc(mdStr, filename) {
  const raw = String(mdStr || "").replace(/\r\n/g, "\n");
  const titleMatch = raw.match(/^#\s+(.+)$/m);
  const fallbackTitle = String(filename || "Imported Markdown").replace(/\.(md|markdown|txt)$/i, "");
  const title = (titleMatch && titleMatch[1].trim()) || fallbackTitle;

  // Extract optional Author and > Metadata from header block before first ## heading
  let author = "";
  let metadata = filename ? `Imported from ${filename}` : "";
  const firstH2Idx = raw.search(/^##\s+/m);
  const headerChunk = (firstH2Idx >= 0 ? raw.slice(0, firstH2Idx) : raw).replace(/^#\s+.+$/m, "").trim();
  if (headerChunk) {
    const headerLines = headerChunk.split("\n").map(l => l.trim()).filter(Boolean);
    const metaLines = [];
    headerLines.forEach(line => {
      if (line.startsWith(">")) {
        const cleaned = line.replace(/^>+\s*/, "").trim();
        if (cleaned) metaLines.push(cleaned);
      } else if (!author && !line.startsWith("#") && !line.startsWith("- ")) {
        author = line;
      }
    });
    if (metaLines.length) metadata = metaLines.join(" ");
  }

  const getSection = (aliases) => {
    for (const heading of aliases) {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`^##\\s+${escaped}\\s*$\\n([\\s\\S]*?)(?=^##\\s+|$(?!\\n))`, "im");
      const m = raw.match(re);
      if (m && m[1] && m[1].trim()) return m[1].trim();
    }
    return "";
  };

  const primSec = getSection(["原文", "漢文", "Primary Text", "Original Text"]);
  const kkSec = getSection(["書き下し", "書き下し文", "訓読", "Kakikudashi"]);
  const enSec = getSection(["English Translation", "English", "Translation"]);
  const notesSec = getSection(["Editorial Notes", "Philological Notes", "Notes", "Footnotes"]);

  const splitBlocks = (s) => s ? s.split(/\n\s*\n+/).map(x => parseMarkdownRubyToParens(x).trim()).filter(Boolean) : [];
  let primBlocks = splitBlocks(primSec);
  const kkBlocks = splitBlocks(kkSec);
  const enBlocks = enSec ? enSec.split(/\n\s*\n+/).map(x => x.trim()).filter(Boolean) : [];

  if (!primBlocks.length && !kkBlocks.length && !enBlocks.length) {
    const bodyOnly = raw.replace(/^#\s+.+$/m, "").trim();
    primBlocks = splitBlocks(bodyOnly);
  }

  const maxLen = Math.max(1, primBlocks.length, kkBlocks.length, enBlocks.length);
  const paragraphs = [];
  for (let i = 0; i < maxLen; i++) {
    const pText = primBlocks[i] || "";
    const kkText = kkBlocks[i] || "";
    const enText = enBlocks[i] || "";
    const sentMeta = buildImportedSentMeta(pText, kkText, enText);

    paragraphs.push({
      id: `p${i + 1}`,
      label: `第${i + 1}段`,
      primaryText: pText,
      kakikudashiText: kkText,
      englishText: enText,
      sentMeta,
      highlights: []
    });
  }

  // Parse ## Editorial Notes bullets from Firebase / Workbench Markdown exports
  let importedNotesCount = 0;
  if (notesSec) {
    const noteItems = [];
    notesSec.split("\n").forEach(line => {
      if (/^\s*-\s+/.test(line)) {
        noteItems.push(line.replace(/^\s*-\s+/, "").trim());
      } else if (noteItems.length > 0 && line.trim()) {
        noteItems[noteItems.length - 1] += "\n" + line.trim();
      }
    });

    const findSnippetInLayer = (layerKey, snippet) => {
      const clean = String(snippet || "").replace(/[…]+$/g, "").replace(/\.{3}$/g, "").trim();
      if (!clean) return null;
      const field = layerKey === "kakikudashi" ? "kakikudashiText" : (layerKey === "english" ? "englishText" : "primaryText");
      for (const p of paragraphs) {
        const hay = p[field] || "";
        if (!hay) continue;
        let idx = hay.indexOf(clean);
        if (idx >= 0) return { para: p, start: idx, end: idx + clean.length, snapshot: hay.slice(idx, idx + clean.length) };
        if (layerKey === "english") {
          idx = hay.toLowerCase().indexOf(clean.toLowerCase());
          if (idx >= 0) return { para: p, start: idx, end: idx + clean.length, snapshot: hay.slice(idx, idx + clean.length) };
        }
      }
      return null;
    };

    const findSentenceForSnippet = (snippet) => {
      const clean = String(snippet || "").replace(/[…]+$/g, "").replace(/\.{3}$/g, "").trim();
      if (!clean) return null;
      for (const p of paragraphs) {
        const units = (typeof splitByMaru === "function") ? splitByMaru(p.primaryText || "") : [];
        for (let si = 0; si < units.length; si++) {
          if ((units[si].text || "").includes(clean)) {
            return { para: p, sentIdx: si };
          }
        }
      }
      return null;
    };

    const nowIso = new Date().toISOString();
    noteItems.forEach((item, idx) => {
      // Format: **[1] [原文] 「snippet」** (Author · timestamp): note text
      //     or: **[1] 「snippet」** (Author · timestamp): note text
      //     or: **[1]** (Author): note text
      let layerKey = "";
      let snippet = "";
      let noteAuthor = "Imported";
      let noteText = item;

      const m = item.match(/^\*\*\[\d+\]\s*(?:\[(原文|書き下し|English|EN|漢文)\]\s*)?(?:「([^」]*)」|"([^"]*)")?\*\*\s*(?:\(([^)]*)\))?\s*[:：]\s*([\s\S]*)$/i);
      if (m) {
        const rawLayer = (m[1] || "").trim().toLowerCase();
        if (rawLayer === "原文" || rawLayer === "漢文") layerKey = "primary";
        else if (rawLayer === "書き下し") layerKey = "kakikudashi";
        else if (rawLayer === "english" || rawLayer === "en") layerKey = "english";
        snippet = (m[2] || m[3] || "").trim();
        if (m[4]) {
          noteAuthor = m[4].split("·")[0].trim() || "Imported";
        }
        noteText = (m[5] || "").trim();
      }

      if (!noteText) return;
      const noteObj = { author: noteAuthor, text: noteText, createdAt: nowIso, updatedAt: nowIso };
      importedNotesCount++;

      if (layerKey && snippet) {
        const match = findSnippetInLayer(layerKey, snippet);
        if (match) {
          match.para.highlights.push({
            id: `hl_imp_${Date.now().toString(36)}_${idx}`,
            layer: layerKey,
            start: match.start,
            end: match.end,
            color: "amber",
            snapshot: match.snapshot,
            note: noteObj,
            comments: []
          });
          return;
        }
      }

      const sentMatch = snippet ? findSentenceForSnippet(snippet) : null;
      if (sentMatch) {
        if (!sentMatch.para.sentMeta[sentMatch.sentIdx]) {
          sentMatch.para.sentMeta[sentMatch.sentIdx] = { kkRanges: [], enRanges: [], notes: [] };
        }
        sentMatch.para.sentMeta[sentMatch.sentIdx].notes.push(noteObj);
      } else {
        const fallbackPrefix = snippet ? `[${snippet}] ` : "";
        paragraphs[0].sentMeta[0].notes.push({
          ...noteObj,
          text: fallbackPrefix + noteObj.text
        });
      }
    });
  }

  return {
    id: "doc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
    title,
    author,
    folder: "",
    metadata,
    hasKakikudashi: kkBlocks.length > 0,
    _importedNotesCount: importedNotesCount,
    paragraphs
  };
}

window.applyImportedMarkdownString = function(mdStr, filename, targetFolder) {
  const text = String(mdStr || "");
  if (!text.trim()) return;

  let importedDoc = null;
  let importedKun = null;
  let isLossless = false;

  const startIdx = text.indexOf(CJW_MD_DATA_START);
  const endIdx = startIdx >= 0 ? text.indexOf(CJW_MD_DATA_END, startIdx + CJW_MD_DATA_START.length) : -1;
  if (startIdx >= 0 && endIdx > startIdx) {
    const jsonBody = text.slice(startIdx + CJW_MD_DATA_START.length, endIdx).trim();
    try {
      const parsed = JSON.parse(jsonBody);
      if (parsed && parsed.doc && typeof parsed.doc === "object") {
        importedDoc = parsed.doc;
        importedKun = (parsed.kunSelections && typeof parsed.kunSelections === "object") ? parsed.kunSelections : null;
        isLossless = true;
      }
    } catch (err) {
      console.warn("Could not parse embedded CJW-DOC-DATA-V1 block:", err);
    }
  }

  if (!importedDoc && looksLikeAiImportMarkdown(text)) {
    openAiImportWithText(text, filename, typeof targetFolder === "string" ? targetFolder : "");
    return;
  }
  if (!importedDoc) {
    importedDoc = parsePlainMarkdownToDoc(text, filename);
  }

  const normalized = normalizeDocSchema(importedDoc);
  const cleanTargetFolder = typeof targetFolder === "string" && typeof normalizeFolderPath === "function"
    ? normalizeFolderPath(targetFolder)
    : String(targetFolder || "").trim();
  if (cleanTargetFolder && !normalized.folder) {
    normalized.folder = cleanTargetFolder;
  }
  // A shared .md lands in the library you are currently working in
  if (typeof getContextLibraryId === "function") normalized.libraryId = getContextLibraryId();
  if (!normalized.id) {
    normalized.id = "doc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
  }

  const existingIdx = (state.corpus || []).findIndex(d => d.id === normalized.id);
  pushUndoSnapshot("Import shared Markdown document", "");

  if (existingIdx >= 0) {
    const replaceExisting = confirm(
      `"${normalized.title}" already exists in your library.\n\nClick OK to replace your existing copy, or Cancel to import it as a separate new copy.`
    );
    if (replaceExisting) {
      keepLocalMemos(state.corpus[existingIdx], normalized);
      state.corpus[existingIdx] = normalized;
    } else {
      normalized.id = "doc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
      state.corpus.push(normalized);
    }
  } else {
    state.corpus.push(normalized);
  }

  if (normalized.folder && typeof ensureLibraryFolderRecorded === "function") {
    ensureLibraryFolderRecorded(normalized.folder, normalized.libraryId);
  } else if (normalized.folder && Array.isArray(state.folders) && !state.folders.includes(normalized.folder)) {
    state.folders.push(normalized.folder);
  }
  if (importedKun) {
    state.kunSelections = { ...(state.kunSelections || {}), ...importedKun };
  }

  activeDocId = normalized.id;
  activeSelection = null;
  stageView = "primary";
  saveState();
  closeCompanionWindow();
  syncTopbarControls();
  renderSidebar();
  renderBanner();
  renderPrimaryStage();
  renderNotesRail();
  syncNativeWindowSubtitle();

  if (!isLossless) {
    const parts = [`${(normalized.paragraphs || []).length} paragraph(s)`];
    if (normalized.hasKakikudashi) parts.push("書き下し");
    if ((normalized.paragraphs || []).some(p => (p.englishText || "").trim())) parts.push("English");
    if (importedDoc && importedDoc._importedNotesCount > 0) parts.push(`${importedDoc._importedNotesCount} editorial note(s)`);
    alert(`Imported "${normalized.title}" (${parts.join(", ")}).`);
  }
};

let pendingMdImportFolder = "";

async function triggerImportMarkdown(targetFolder) {
  const folderHint = typeof targetFolder === "string" ? targetFolder : "";
  if (nativeBridge.isAvailable) {
    try {
      const res = await nativeBridge.importMarkdownFile();
      if (res && res.loaded && typeof res.content === "string") {
        window.applyImportedMarkdownString(res.content, res.filename || "", folderHint);
      }
    } catch (err) {
      alert("Could not open Markdown file: " + err.message);
    }
  } else {
    pendingMdImportFolder = folderHint;
    const input = document.getElementById("mdImportFallbackInput");
    if (input) input.click();
  }
}

function handleFallbackMarkdownImport(ev) {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const folderHint = pendingMdImportFolder;
  pendingMdImportFolder = "";
  const reader = new FileReader();
  reader.onload = () => {
    window.applyImportedMarkdownString(String(reader.result || ""), file.name, folderHint);
    ev.target.value = "";
  };
  reader.readAsText(file);
}

async function triggerImportJson() {
  if (nativeBridge.isAvailable) {
    try {
      const res = await nativeBridge.importJsonFile();
      if (res && res.loaded && typeof res.content === "string") {
        if (/\.(md|markdown)$/i.test(res.filename || "") || res.content.includes(CJW_MD_DATA_START)) {
          window.applyImportedMarkdownString(res.content, res.filename || "");
        } else {
          window.applyImportedJsonString(res.content);
        }
      }
    } catch (err) {
      alert("Could not open file: " + err.message);
    }
  } else {
    const input = document.getElementById("jsonImportFallbackInput");
    if (input) input.click();
  }
}

function handleFallbackFileImport(ev) {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const txt = String(reader.result || "");
    if (/\.(md|markdown)$/i.test(file.name) || txt.includes(CJW_MD_DATA_START)) {
      window.applyImportedMarkdownString(txt, file.name);
    } else {
      window.applyImportedJsonString(txt);
    }
    ev.target.value = "";
  };
  reader.readAsText(file);
}

window.applyImportedJsonString = async function(rawJsonStr) {
  try {
    const parsed = JSON.parse(rawJsonStr);
    if (parsed && parsed.mode === "merge" && Array.isArray(parsed.docs)) {
      const normalizedList = parsed.docs.map(normalizeDocSchema);
      const overwriteCount = normalizedList.filter(nd => state.corpus.some(d => d.id === nd.id)).length;
      const ok = confirm(
        `Merge ${normalizedList.length} text(s) from this JSON file?`
        + (overwriteCount > 0 ? `\n\n${overwriteCount} existing text(s) with matching IDs will be replaced. A safety snapshot will be saved in Backups/ first.` : "")
      );
      if (!ok) return;
      if (nativeBridge.isAvailable) {
        try { await nativeBridge.invoke("createPreImportBackup"); } catch (_) {}
      }
      pushUndoSnapshot("Merge JSON texts", "");
      normalizedList.forEach(newDoc => {
        const i = state.corpus.findIndex(d => d.id === newDoc.id);
        if (i >= 0) {
          keepLocalMemos(state.corpus[i], newDoc);
          state.corpus[i] = newDoc;
        }
        else state.corpus.push(newDoc);
        if (newDoc.folder) ensureLibraryFolderRecorded(newDoc.folder, newDoc.libraryId);
      });
      state.corpus.sort((a, b) => (a.orderIndex || 99) - (b.orderIndex || 99));
      activeDocId = normalizedList[0] ? normalizedList[0].id : activeDocId;
      activeSelection = null;
      stageView = "primary";
      flushLocalStateSaveNow();
    } else if (parsed && Array.isArray(parsed.corpus) && parsed.corpus.length > 0) {
      const incomingDocs = parsed.corpus.map(normalizeDocSchema).filter(Boolean);
      const currentCount = (state.corpus || []).length;
      const existingIds = new Set((state.corpus || []).map(d => d.id));
      const overlapCount = incomingDocs.filter(d => existingIds.has(d.id)).length;
      const newCount = incomingDocs.length - overlapCount;

      const choice = await promptFullBackupImportMode({
        currentCount,
        incomingCount: incomingDocs.length,
        newCount,
        overlapCount
      });
      if (!choice || choice.mode === "cancel") return;

      if (nativeBridge.isAvailable) {
        try { await nativeBridge.invoke("createPreImportBackup"); } catch (_) {}
      }

      if (choice.mode === "merge") {
        pushUndoSnapshot("Merge JSON backup", "");
        // Bring in the backup's Libraries (same id = same library; folders are unioned)
        if (typeof ensureLibrariesSchema === "function") ensureLibrariesSchema();
        if (Array.isArray(parsed.libraries) && Array.isArray(state.libraries)) {
          parsed.libraries.forEach(inLib => {
            if (!inLib || !inLib.id) return;
            const inFolders = (Array.isArray(inLib.folders) ? inLib.folders : []).map(normalizeFolderPath).filter(Boolean);
            const existing = state.libraries.find(l => l.id === inLib.id);
            if (existing) {
              inFolders.forEach(f => { if (!existing.folders.includes(f)) existing.folders.push(f); });
            } else {
              state.libraries.push({ id: String(inLib.id), name: String(inLib.name || "Imported Library"), folders: inFolders });
            }
          });
        }
        let added = 0;
        let replaced = 0;
        let duplicated = 0;
        let firstImportedId = null;

        incomingDocs.forEach(docCopy => {
          const idx = state.corpus.findIndex(d => d.id === docCopy.id);
          if (idx >= 0) {
            if (choice.replaceMatching) {
              keepLocalMemos(state.corpus[idx], docCopy);
              state.corpus[idx] = docCopy;
              replaced++;
            } else {
              let uniqueId = docCopy.id + "_imp_" + Math.random().toString(36).slice(2, 6);
              while (state.corpus.some(d => d.id === uniqueId)) {
                uniqueId = docCopy.id + "_imp_" + Math.random().toString(36).slice(2, 6);
              }
              docCopy.id = uniqueId;
              state.corpus.push(docCopy);
              duplicated++;
            }
          } else {
            state.corpus.push(docCopy);
            added++;
          }
          if (!firstImportedId) firstImportedId = docCopy.id;
          if (docCopy.folder && typeof ensureLibraryFolderRecorded === "function") {
            ensureLibraryFolderRecorded(docCopy.folder, docCopy.libraryId);
          }
        });

        if (Array.isArray(parsed.folders)) {
          parsed.folders.forEach(f => {
            const clean = typeof normalizeFolderPath === "function" ? normalizeFolderPath(f) : String(f || "").trim();
            if (clean && typeof ensureLibraryFolderRecorded === "function") ensureLibraryFolderRecorded(clean);
          });
        }
        if (parsed.kunSelections && typeof parsed.kunSelections === "object") {
          state.kunSelections = choice.replaceMatching
            ? { ...(state.kunSelections || {}), ...parsed.kunSelections }
            : { ...parsed.kunSelections, ...(state.kunSelections || {}) };
        }

        if (firstImportedId) activeDocId = firstImportedId;
        activeSelection = null;
        stageView = "primary";
        flushLocalStateSaveNow();

        const summaryParts = [];
        if (added > 0) summaryParts.push(`${added} added`);
        if (replaced > 0) summaryParts.push(`${replaced} updated`);
        if (duplicated > 0) summaryParts.push(`${duplicated} imported as separate copies`);
        alert(`Merged backup into your library (${summaryParts.join(", ") || "no changes"}). Your existing texts were kept.`);
      } else {
        pushUndoSnapshot("Restore JSON backup", "");
        state = {
          corpus: incomingDocs,
          kunSelections: parsed.kunSelections || {},
          folders: Array.isArray(parsed.folders) ? parsed.folders.map(normalizeFolderPath).filter(Boolean) : [],
          ...(Array.isArray(parsed.libraries) ? { libraries: parsed.libraries } : {})
        };
        if (typeof ensureLibrariesSchema === "function") ensureLibrariesSchema();
        activeDocId = state.corpus[0].id;
        activeSelection = null;
        stageView = "primary";
        flushLocalStateSaveNow();
      }
    } else {
      alert("Invalid JSON file: expected a full workbench backup or a merge update file.");
      return;
    }
    closeCompanionWindow();
    syncTopbarControls();
    renderSidebar();
    renderBanner();
    renderPrimaryStage();
    saveUiPreferences();
  } catch (err) {
    alert("Could not parse JSON file: " + err.message);
  }
};

function revealDataFolder() {
  if (nativeBridge.isAvailable) {
    nativeBridge.revealDataFolder();
  } else {
    alert("Local folder reveal is available when running inside the macOS app.");
  }
}

function promptFullBackupImportMode({ currentCount, incomingCount, newCount, overlapCount }) {
  return new Promise((resolve) => {
    if (typeof document === "undefined" || !document.body) {
      resolve({ mode: "merge", replaceMatching: false });
      return;
    }
    let backdrop = document.getElementById("jsonBackupImportModal");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop";
      backdrop.id = "jsonBackupImportModal";
      backdrop.style.zIndex = "560";
      document.body.appendChild(backdrop);
    }

    const done = (result) => {
      backdrop.classList.remove("open");
      backdrop.innerHTML = "";
      resolve(result);
    };

    backdrop.onclick = (ev) => {
      if (ev.target === backdrop) done({ mode: "cancel" });
    };

    backdrop.innerHTML = `
      <div class="modal-card" style="width:min(480px,94vw);">
        <div class="modal-head">
          <span>Import Library Backup (.json)</span>
          <button type="button" class="cw-btn" id="jbImpCloseBtn">${UI_ICONS.close}</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.55;">
          <div>
            This backup contains <strong>${incomingCount} text(s)</strong> (<strong>${newCount}</strong> new${overlapCount > 0 ? `, <strong>${overlapCount}</strong> with IDs already in your library` : ""}).
            Your current library has <strong>${currentCount} text(s)</strong>.
          </div>
          <div style="padding:10px 12px;border-radius:8px;background:var(--paper-soft, rgba(0,0,0,0.03));border:1px solid var(--border-strong);font-size:12.5px;">
            <div><strong>Merge (Recommended)</strong> keeps all texts currently in this web app and adds texts from the backup alongside them.</div>
            ${overlapCount > 0 ? `
              <label style="display:flex;align-items:flex-start;gap:8px;margin-top:8px;cursor:pointer;">
                <input type="checkbox" id="jbImpReplaceMatching" style="margin-top:3px;">
                <span>Replace the ${overlapCount} matching text(s) with the backup version (leave unchecked to keep both copies)</span>
              </label>
            ` : ""}
          </div>
          <div style="font-size:12px;color:var(--ink-muted);">
            A safety snapshot of your current library will be saved automatically before importing.
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">
            <button type="button" class="btn" id="jbImpReplaceAllBtn" style="color:#b42318;border-color:rgba(180,35,24,0.35);">Replace Entire Library</button>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn" id="jbImpCancelBtn">Cancel</button>
              <button type="button" class="btn active" id="jbImpMergeBtn">Merge &amp; Keep Existing</button>
            </div>
          </div>
        </div>
      </div>
    `;

    backdrop.querySelector("#jbImpCloseBtn").onclick = () => done({ mode: "cancel" });
    backdrop.querySelector("#jbImpCancelBtn").onclick = () => done({ mode: "cancel" });
    backdrop.querySelector("#jbImpMergeBtn").onclick = () => {
      const cb = backdrop.querySelector("#jbImpReplaceMatching");
      done({ mode: "merge", replaceMatching: Boolean(cb && cb.checked) });
    };
    backdrop.querySelector("#jbImpReplaceAllBtn").onclick = () => {
      done({ mode: "replace" });
    };

    backdrop.classList.add("open");
  });
}
