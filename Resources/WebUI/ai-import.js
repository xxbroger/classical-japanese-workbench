// ============================================================================
// EXTRACT AND IMPORT PRIMARY TEXTS (with any outside AI, no API key)
// The app writes instructions for any outside AI (Claude, ChatGPT, Gemini…), the user brings the
// reply back as Markdown, and the reply is tidied, checked and previewed before it is imported.
// ============================================================================

const aiImport = {
  opts: { primary: true, kakikudashi: false, english: false, furigana: true, kunten: true, warichu: true, notes: true, custom: "" },
  text: "",
  filename: "",
  result: null,
  dest: "new:"
};

// ---------------------------------------------------------------------------
// 1. The instructions
// ---------------------------------------------------------------------------

const AI_IMPORT_LAYERS = [
  { key: "primary", field: "primaryText", heading: "原文", label: "原文", aliases: /^(?:原文|漢文|本文|白文|訓点文|primary text|original text|original)$/i },
  { key: "kakikudashi", field: "kakikudashiText", heading: "書き下し", label: "書き下し", aliases: /^(?:書き下し文?|書下し?文?|読み下し文?|訓読文?|訓み下し文?|kakikudashi(?:bun)?)$/i },
  { key: "english", field: "englishText", heading: "English Translation", label: "English", aliases: /^(?:english translation|english|translation|英訳)$/i }
];
const AI_IMPORT_NOTES_HEADING = /^(?:(?:editorial |philological )?notes|footnotes|注|註|注釈|註釈|頭注|脚注|補注|校異|校注)$/i;

function buildAiImportPrompt(options) {
  const o = options || aiImport.opts;
  const jp = o.primary || o.kakikudashi;
  const custom = String(o.custom || "").trim();

  const exPrimary = (first) => {
    const r = (base, yomi) => o.furigana ? `${base}（${yomi}）` : base;
    const k = (marks) => o.kunten ? marks : "";
    return first
      ? `學${k("_ビテ")}而時${k("_ニ")}${r("習", "なら")}${k("_フ^レ")}之${k("_ヲ")}、不${k("^二")}亦${o.furigana ? "｜" : ""}${r("說", "よろこ")}${k("_バシカラ^一")}${o.warichu ? "((［考］一本|作悅))" : ""}${o.notes ? "[^1]" : ""}乎${k("_ヤ")}。`
      : `有${k("^下")}${r("朋", "とも")}自${k("^二")}遠方${k("^一")}來${k("_ル^上")}、不${k("^二")}亦樂${k("_シカラ^一")}${o.notes ? "[^2]" : ""}乎${k("_ヤ")}。`;
  };
  const kkR = (base, yomi) => o.furigana ? `${base}（${yomi}）` : base;
  const notesOnPrimary = o.primary;
  const exKk = [
    `學びて時に之を${kkR("習", "なら")}ふ、亦${o.furigana ? "｜" : ""}${kkR("說", "よろこ")}ばしからず${o.notes && !notesOnPrimary ? "[^1]" : ""}や。`,
    `${kkR("朋", "とも")}有り遠方より來る、亦樂しからず${o.notes && !notesOnPrimary ? "[^2]" : ""}や。`
  ];
  const onlyEnglish = o.english && !jp;
  const exEn = [
    `Is it not a pleasure${o.notes && onlyEnglish ? "[^1]" : ""} to study, and at due times to practise it?`,
    `Is it not a joy${o.notes && onlyEnglish ? "[^2]" : ""} to have friends come from afar?`
  ];

  const example = ["# 論語 學而第一", "孔子とその弟子", "> Source: 『論語』 (example edition), pp. 10–11", ""];
  const section = (heading, paras) => example.push(`## ${heading}`, "", ...paras.flatMap((p, i) => [`[P${i + 1}] ${p}`, ""]));
  if (o.primary) section("原文", ["論語卷第一", "學而第一", exPrimary(true), exPrimary(false)]);
  if (o.kakikudashi) section("書き下し", ["論語卷第一", "學而第一", ...exKk]);
  if (o.english) section("English Translation", ["The Analects, Book One", "Xue er, the First", ...exEn]);
  if (o.notes) {
    const lemma = onlyEnglish ? ["pleasure", "joy"] : (notesOnPrimary ? ["說", "樂"] : ["說ばしからず", "樂しからず"]);
    example.push("## Notes", "", `[^1]: 「${lemma[0]}」 「悅」に同じ。心からよろこぶこと。`, "", `[^2]: 「${lemma[1]}」 たのしむ。前文の「說」と対をなす。`, "");
  }
  example.push("== END ==");

  const wanted = [];
  if (o.primary) wanted.push("- `## 原文`: the original text as printed (kanbun or classical Japanese).");
  if (o.kakikudashi) wanted.push("- `## 書き下し`: the kakikudashi (yomikudashi) version, if the PDF prints one.");
  if (o.english) wanted.push("- `## English Translation`: the English translation, if the PDF prints one.");
  if (o.notes) wanted.push("- `## Notes`: every editorial note (頭注, 脚注, 補注, 校異, footnotes, endnotes) that belongs to the extracted passage.");

  const rules = [];
  rules.push(
    "**Paragraphs.** Start each paragraph with a tag: `[P1]`, `[P2]`, `[P3]`… and leave a blank line between paragraphs. Follow the paragraph breaks of the edition; often the only sign is that a line starts one character lower. Do not keep the line breaks of the printed page inside a paragraph."
      + ([o.primary, o.kakikudashi, o.english].filter(Boolean).length > 1 ? " The same passage must have the same number in every section, even if the PDF prints the versions on different pages." : "")
  );
  rules.push("**Titles and headings.** The title, subtitle, author line and section headings printed in the main text area are part of the text. Those printed in the notes area are not. Put each one where it is printed, as its own tagged paragraph (a title and subtitle printed on one line stay together), with any furigana, kunten and note markers it has. In the example, `論語卷第一` and `學而第一` are printed headings. Do this even though the title also appears in the `# ` line, which only names the file in my library.");
  if (jp) rules.push("**Sentences.** End Japanese and kanbun sentences with `。` where the edition ends a sentence. Keep the edition's other punctuation.");
  if (o.furigana && jp) rules.push("**Furigana.** Put the reading in full-width parentheses right after the kanji it belongs to: `霊異記（りょういき）`. If another kanji stands directly before that word, put `｜` where the reading starts: `二百三十六｜歳（さい）`, `亦｜說（よろこ）ぶ`. Copy only the furigana that is printed.");
  else if (jp) rules.push("**Furigana.** Leave furigana out.");
  if (o.kunten && o.primary) {
    rules.push("**Kaeriten (返り点).** Write `^` and the mark right after its kanji: `^レ` `^一` `^二` `^三` `^上` `^中` `^下` `^甲` `^乙`, and `^一レ` or `^上レ` for combined marks. In vertical text these are the small marks at the lower left of a kanji, and they belong to the kanji above them, even if that kanji ends the previous column."
      + (o.notes ? " Small numbers on the right side, such as 一 二 三, are note numbers, not kaeriten." : ""));
    rules.push("**Okurigana beside kanbun (送り仮名).** Write `_` and the kana, in katakana as printed, right after the kanji: `知_ラ`. A kanji can have both: `不_ズ^レ知_ラ`. If it also has furigana, the furigana comes first: `習（なら）_フ^レ`. This is only for the small kana beside kanbun, not for kana in the running text.");
  } else if (o.primary) {
    rules.push("**Kunten.** Leave out 返り点 and 送り仮名 printed beside kanbun.");
  }
  if (o.warichu && jp) rules.push("**Warichū (割注).** Keep small double-column notes inside the text, where they are printed, as `((right column|left column))`. Keep boxed labels: `((［考］恐有|脱字))`. Do not move them to the notes and do not use single parentheses.");
  if (o.notes) {
    rules.push("**Notes.** Replace each printed note number in the text with a marker right after the word the note explains: `[^1]`, `[^2]`, `[^3]`… Number the notes in one series through the whole extraction, even if the printed numbers start again on each page. Put each marker in the text once, after any furigana, kaeriten or okurigana of the word"
      + (o.primary && (o.kakikudashi || o.english) ? ", in the section where the edition prints the number" : "") + ".");
    rules.push("**Note entries.** Under `## Notes`, write each note as `[^1]: 「word」 text of the note`. The word in 「」 must be copied exactly from your extracted text, without furigana or other marks. Give the full text of the note. Every marker needs an entry, and every entry needs a marker. If a note has no number, such as a 頭注 printed above the line, place its marker after the word it is about. If a note does not name its word, use the word its number is printed beside.");
  } else {
    rules.push("**Notes.** Leave out editorial notes and the note numbers printed in the text.");
  }
  rules.push("**Uncertain characters.** Put `[?]` right after a character you are not sure about. Write `〓` for a character you cannot read. Never guess silently.");

  return `I am attaching a PDF of a printed edition of a classical Japanese or kanbun text. Extract it into Markdown that my reading app, Classical Japanese Workbench, can import. The app reads the format below exactly, so please follow it closely.

## What to extract
${wanted.join("\n")}
${custom ? `\nMy own instructions (they decide what to extract; the format below still applies):\n${custom}\n` : ""}
## The main rule: where something is printed decides where it goes
First work out which part of each page holds the main text and which part holds the editor's notes (above, below or beside the text, or at the end). **Anything printed in the notes area never goes into the main text**, whatever it is and however it looks: notes, headings, summaries, section titles, captions. ${o.notes ? "If it explains a word or passage, it is a note. If it does not, such as a heading the editor put among the notes, leave it out completely." : "Leave all of it out."} Only what is printed in the main text area goes into the text sections.

## How to read the PDF
- Transcribe from the page images. Do not rely on the PDF's hidden text layer, and do not fill in text from memory or from another edition.
- Read vertical text from right to left, in the order of the main text.
- Copy characters as printed. Keep old forms (舊字體), variant characters and historical kana. Do not modernize or correct them.
- Do not skip, shorten or summarize anything in the passage.
- Do not add furigana, kunten, kakikudashi, a translation or notes that are not printed${custom ? ", unless my own instructions ask for them" : ""}.
- Leave out running heads, page numbers and line numbers.

## Format
Use only the notation described here: no HTML tags, bold, italics or tables.

${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}

## Example of the format
Use this only as a model. Do not copy its content.

\`\`\`markdown
${example.join("\n")}
\`\`\`

## What to give me
**Give me the result as one Markdown file (.md) that I can download**, named after the text, with the whole extraction in it. The file must contain only the format above: no code fence, comments or explanations inside it.

The file starts with \`# \` and a title, then the author and a \`> Source:\` line if the PDF gives them, and finishes with the line \`== END ==\`.

Only if you cannot create files, reply with the same content in one \`markdown\` code block instead. If that is too long for one reply, stop after a complete paragraph, and continue from the next one in a new code block when I say "continue".

Before you finish, check your result against the pages once: nothing from the notes area in the main text, no line of the main text skipped, the printed title and headings in the text${o.notes ? ", every note present and numbered" : ""}${o.kunten && o.primary ? ", every ^二 with its ^一" : ""}.`;
}

// ---------------------------------------------------------------------------
// 2. Reading the reply
// ---------------------------------------------------------------------------

// While a text is being cleaned, note markers and [?] stand in it as single private-use characters,
// so that tidying the notation around them cannot lose their place.
const AI_IMPORT_MARK_BASE = 0xE100;
const AI_IMPORT_MARK_MAX = 0xF000;
const AI_IMPORT_DOUBT = "\uF001";
const AI_IMPORT_HEADING = "\uF002";
const AI_IMPORT_MARK_RE = /[\uE100-\uF001]/g;
const AI_IMPORT_KANJI = "\u4e00-\u9faf\u3400-\u4dbf々ヶ";

// True for a Markdown file written in the format above, as opposed to the app's own export or plain text
function looksLikeAiImportMarkdown(text) {
  const t = String(text || "");
  if (typeof CJW_MD_DATA_START === "string" && t.includes(CJW_MD_DATA_START)) return false;
  return /^\s*\[P\d+\]/m.test(t) || /^\s*\[\^[^\]\n]+\]:/m.test(t);
}

function unwrapAiReply(raw) {
  const text = String(raw || "").replace(/\r\n?/g, "\n").replace(/[\u200B\uFEFF]/g, "");
  const blocks = [];
  const re = /^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm;
  let m;
  while ((m = re.exec(text)) !== null) blocks.push(m[2]);
  const useful = blocks.filter(b => /^\s*#{1,3}\s|^\s*\[P\s*\d+\]|^\s*\[\^/m.test(b));
  // A reply cut off inside a code block, or a pasted continuation, leaves a fence without its partner
  return (useful.length ? useful.join("\n\n") : text).replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm, "");
}

function normalizeAiLayerText(input, isEnglish, fixes) {
  const fix = (label, before, after) => { if (before !== after) fixes.add(label); return after; };
  let s = input;

  s = fix("Ruby tags changed to 漢字（かな）", s, s.replace(/<ruby>([\s\S]*?)<\/ruby>/gi, (all, inner, offset, full) => {
    const body = inner.replace(/<rp>[\s\S]*?<\/rp>/gi, "").replace(/<\/?rb>/gi, "");
    let out = "";
    let last = 0;
    const seg = /([\s\S]*?)<rt>([\s\S]*?)<\/rt>/gi;
    let m;
    while ((m = seg.exec(body)) !== null) {
      const base = m[1].replace(/<[^>]+>/g, "").trim();
      const before = out ? out.slice(-1) : (offset > 0 ? full[offset - 1] : "");
      const needBar = new RegExp(`[${AI_IMPORT_KANJI}]`).test(before) || new RegExp(`[^${AI_IMPORT_KANJI}]`).test(base);
      out += base ? `${needBar ? "｜" : ""}${base}（${m[2].replace(/<[^>]+>/g, "").trim()}）` : "";
      last = seg.lastIndex;
    }
    return out + body.slice(last).replace(/<[^>]+>/g, "");
  }));
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<!--[\s\S]*?-->/g, "");
  if (!isEnglish) {
    s = fix("Kunten in sub/superscript tags changed to the app's marks", s, s
      .replace(/<su[pb]>\s*([一二三四上中下甲乙丙丁天地人]?レ|[一二三四上中下甲乙丙丁天地人])\s*<\/su[pb]>/gi, "^$1")
      .replace(/<su[pb]>\s*([ァ-ヶーぁ-ん]+)\s*<\/su[pb]>/gi, "_$1"));
  }
  s = fix("Leftover HTML tags removed", s, s.replace(/<\/?(?:p|div|span|b|i|em|strong|u|small|sup|sub|rt|rp|rb|ruby|font)(?:\s[^>]*)?>/gi, ""));
  s = fix("Bold and italics removed", s, s.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2"));
  if (isEnglish) return s;

  s = fix("Notation in the wrong width or brackets corrected", s, s
    .replace(/＾/g, "^").replace(/＿/g, "_")
    .replace(/\^[{(（]([一二三四上中下甲乙丙丁天地人レ]{1,2})[})）]/g, "^$1")
    .replace(/_[{(（]([ァ-ヶーぁ-んｦ-ﾟ]+)[})）]/g, "_$1")
    .replace(/\^ﾚ/g, "^レ").replace(/\^([一上甲天])ﾚ/g, "^$1レ")
    .replace(/_([ｦ-ﾟ]+)/g, (_, k) => "_" + k.normalize("NFKC"))
    .replace(/_ヿ/g, "_コト").replace(/_𪜈/g, "_トモ").replace(/_𬼀/g, "_シテ")
    .replace(/^[（(]{2}([^（）()]*)[）)]{2}/gm, "(($1))"));
  s = fix("《かな》 changed to （かな）", s, s.replace(/《([ぁ-んァ-ヶー・ゝゞヽヾ]+)》/g, "（$1）"));
  s = fix("Repeat marks in furigana written out", s, s.replace(/（([ぁ-んァ-ヶー・ゝゞヽヾ 　]+)）/g, (all, kana) => {
    const out = Array.from(kana.replace(/[ 　]/g, "")).reduce((acc, ch) => {
      if (!/[ゝゞヽヾ]/.test(ch)) return acc + ch;
      const prev = acc.slice(-1).normalize("NFD")[0] || "";
      return acc + (/[ゞヾ]/.test(ch) ? (prev + "\u3099").normalize("NFC") : prev);
    }, "");
    return `（${out}）`;
  }));
  // The app only finds the base of a reading by itself when it is made of common kanji
  s = s.replace(/((?:[\uD840-\uD88F][\uDC00-\uDFFF]|[\u4e00-\u9faf\u3400-\u4dbf々ヶ〆仝])+)(?=（[ぁ-んァ-ヶー・]+）)/g, (run, _r, offset, full) =>
    (/[\uD840-\uD88F〆]/.test(run) && full[offset - 1] !== "｜") ? "｜" + run : run);
  return s;
}

// Raw positions of `lemma` in `raw`, skipping furigana and kunten
function findAiImportSpans(raw, lemma, isEnglish) {
  const spans = [];
  let from = 0;
  while (from < raw.length) {
    const span = findRawSpanForSurface(raw, lemma, from, raw.length, isEnglish);
    if (!span || span.start < from || span.end <= span.start) break;
    spans.push(span);
    from = span.end;
  }
  // …and inside each 割注
  if (!isEnglish) findWarichuRanges(raw).forEach(w => {
    for (let at = w.s + 2; at < w.e - 2;) {
      const span = findRawSpanForSurface(raw, lemma, at, w.e - 2, false, true);
      if (!span) break;
      if (!spans.some(x => x.start === span.start)) spans.push(span);
      at = span.end;
    }
  });
  return spans.sort((a, b) => a.start - b.start);
}

function aiImportSpanForLemma(raw, lemma, pos, isEnglish) {
  const pick = (spans) => {
    if (!spans.length) return null;
    if (pos === null) return { span: spans[0], count: spans.length, dist: 0 };
    // Counted in printed characters, so a 割注 or a reading in between doesn't push them apart
    const gap = (a, b) => {
      const t = raw.slice(a, b);
      return (isEnglish ? t : stripParen(t)).length;
    };
    const dist = sp => (pos >= sp.start && pos <= sp.end) ? 0 : (sp.end < pos ? gap(sp.end, pos) : gap(pos, sp.start));
    const best = spans.reduce((a, b) => dist(b) < dist(a) ? b : a);
    return { span: best, count: spans.length, dist: dist(best) };
  };
  const whole = pick(findAiImportSpans(raw, lemma, isEnglish));
  if (whole) return whole;
  const ends = lemma.split(/\s*(?:…+|‥+|\.{3,}|〜|～)\s*/).filter(Boolean);
  if (ends.length < 2) return null;
  const tails = findAiImportSpans(raw, ends[ends.length - 1], isEnglish);
  const joined = findAiImportSpans(raw, ends[0], isEnglish)
    .map(h => ({ h, t: tails.find(t => t.start >= h.end) }))
    .filter(x => x.t).map(x => ({ start: x.h.start, end: x.t.end }));
  return pick(joined);
}

// The word that ends where a marker stands: used when a note names no word, or one that isn't there
function aiImportWordBefore(raw, pos, isEnglish) {
  if (isEnglish) {
    const m = raw.slice(0, pos).match(/[\p{L}\p{N}'’-]+[^\p{L}\p{N}]*$/u);
    return m ? { start: m.index, end: pos } : null;
  }
  const marks = "(?:（[ぁ-んァ-ヶー・]+）|\\^(?:[一二三四上中下甲乙丙丁天地人]レ?|レ)|[\\u3190-\\u319f]|_[ァ-ヶーぁ-ん]+)*";
  const before = raw.slice(0, pos).replace(/(?:\(\([\s\S]*?\)\)\s*)+$/, "");
  pos = before.length;
  const m = before.match(new RegExp(`｜?[${AI_IMPORT_KANJI}]{1,4}${marks}$`)) || before.match(/[^\s、。「」『』（）()]{1,4}[、。「」『』（）()]*$/);
  if (!m) return null;
  // The 一 of a 返り点 (^一者) is not part of the word
  const mark = before[m.index - 1] === "^" ? 1 : 0;
  return m.index + mark < pos ? { start: m.index + mark, end: pos } : null;
}

function aiImportSnippet(text, at, len) {
  const t = String(text || "").replace(AI_IMPORT_MARK_RE, "");
  const start = Math.max(0, (at || 0) - 6);
  return `${start ? "…" : ""}${t.slice(start, start + (len || 16)).replace(/\n/g, " ")}${start + (len || 16) < t.length ? "…" : ""}`;
}

function checkAiImportNotation(text, where, add) {
  const pairs = [["((", "))"], ["{{", "}}"], ["[[", "]]"], ["（", "）"]];
  pairs.forEach(([open, close]) => {
    const opens = text.split(open).length - 1;
    const closes = text.split(close).length - 1;
    if (opens !== closes) add("fix", `${where}: ${open} and ${close} don't match (${opens} opening, ${closes} closing).`);
  });

  const outside = text.replace(/\(\([\s\S]*?\)\)/g, "");
  const rest = stripKuntenMarks(outside);
  const stray = rest.search(/[\^_]/);
  if (stray >= 0) add("fix", `${where}: a ^ or _ mark the app can't read, near 「${aiImportSnippet(rest, stray)}」.`);

  splitByMaru(outside).forEach(unit => {
    const marks = (unit.text.match(/\^(?:[一二三四上中下甲乙丙丁天地人]レ?|レ)|[\u3190-\u319f]/g) || [])
      .map(x => x[0] === "^" ? x[1] : KUNTEN_UNI_TO_LABEL[x]);
    if (!marks.length) return;
    const has = k => marks.includes(k);
    const missing = [];
    if (has("二") && !has("一")) missing.push("二 without 一");
    if (has("一") && !has("二")) missing.push("一 without 二");
    if (has("三") && !has("二")) missing.push("三 without 二");
    if (has("四") && !has("三")) missing.push("四 without 三");
    if (has("下") && !has("上")) missing.push("下 without 上");
    if (has("上") && !has("下")) missing.push("上 without 下");
    if (has("中") && !has("上")) missing.push("中 without 上");
    if (has("乙") && !has("甲")) missing.push("乙 without 甲");
    if (has("甲") && !has("乙")) missing.push("甲 without 乙");
    if (missing.length) add("check", `${where}: 返り点 ${missing.join(", ")} in 「${getSentenceSnippet(unit.text, 14)}」.`);
  });
}

function parseAiImportMarkdown(rawText, filename) {
  const problems = [];
  const fixes = new Set();
  const add = (level, text) => problems.push({ level, text });

  let text = unwrapAiReply(rawText);
  const foreign = (text.match(/[\uE000-\uF8FF]/g) || []).length;
  if (foreign) {
    text = text.replace(/[\uE000-\uF8FF]/g, "〓");
    add("check", `${foreign} character(s) from a special font can't be shown and were replaced with 〓.`);
  }
  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!|^~<>=])/g, (all, ch) => { fixes.add("Backslashes before marks removed"); return ch; });

  const endRe = /^[ \t*]*={2,}\s*END\s*={2,}[ \t*]*$/gim;
  const hasEnd = endRe.test(text);
  if (hasEnd) {
    // Chatter after the last END line is not part of the text
    endRe.lastIndex = 0;
    let lastEnd = 0;
    let m;
    while ((m = endRe.exec(text)) !== null) lastEnd = m.index;
    const tail = text.slice(lastEnd).replace(endRe, "");
    text = (/^\s*(?:##\s|\[P\s*\d+\]|\[\^)/m.test(tail) ? text : text.slice(0, lastEnd)).replace(endRe, "");
  }

  // Note markers and [?] → single placeholder characters
  const markKeys = [];
  const keyOf = raw => String(raw).normalize("NFKC").trim();
  const markFor = key => {
    let idx = markKeys.indexOf(key);
    if (idx < 0) { idx = markKeys.length; markKeys.push(key); }
    return String.fromCharCode(Math.min(AI_IMPORT_MARK_BASE + idx, AI_IMPORT_MARK_MAX));
  };
  const defs = new Map();
  const defOrder = [];
  const addDef = (key, body) => {
    if (defs.has(key)) {
      if (defs.get(key) !== body) add("fix", `Note ${key} is defined twice under ## Notes. Only the first was kept; number the notes in one series.`);
      return null;
    }
    defs.set(key, body);
    defOrder.push(key);
    return key;
  };

  // Split into title block, text layers and notes
  const lines = text.split("\n");
  let title = "";
  let author = "";
  const meta = [];
  const sections = { primary: [], kakikudashi: [], english: [] };
  const loose = [];
  let where = "before";
  let openNote = null;
  const defRe = /^\s*(?:[-*]\s+)?(?:\*\*)?[\[［][\^＾]([^\]］\n]+)[\]］](?:\*\*)?\s*[:：]\s*(.*)$/;
  const unknownHeadings = [];
  const usesFootnoteStyle = lines.some(l => defRe.test(l));

  lines.forEach(line => {
    const h1 = line.match(/^#\s+(.+)$/);
    const h = line.match(/^#{2,4}\s+(.+?)\s*#*\s*$/);
    if (h1 && !title && where === "before") { title = h1[1].replace(/\*\*/g, "").trim(); where = "head"; return; }
    if (h1 || h) {
      const name = (h ? h[1] : h1[1]).replace(/\*\*/g, "").replace(/[（(].*?[)）]\s*$/, "").replace(/[:：]\s*$/, "").trim();
      openNote = null;
      const layer = AI_IMPORT_LAYERS.find(l => l.aliases.test(name));
      if (layer) where = layer.key;
      else if (AI_IMPORT_NOTES_HEADING.test(name)) where = "notes";
      else if (h1 && name === title) { /* a continued reply that repeats the title */ }
      else if (sections[where]) {
        // A heading printed inside the text belongs to the text
        sections[where].push("", AI_IMPORT_HEADING + (h ? h[1] : h1[1]), "");
        if (/^#{1,2}\s/.test(line)) unknownHeadings.push(name);
      }
      return;
    }
    const def = line.match(defRe);
    if (def) { openNote = addDef(keyOf(def[1]), def[2].trim()); return; }
    if (where === "notes") {
      const plain = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?[\[［(（]?(\d{1,4}|[①-⑳㉑-㉟])[\]］)）.．、:：]?(?:\*\*)?[\s　]*(?=[「『“"\S])(.*)$/);
      if (plain && plain[2].trim() && !usesFootnoteStyle) {
        const key = keyOf(plain[1]);
        if (!openNote || Number(key) === Number(openNote) + 1) {
          fixes.add("Plain numbered notes read as note entries");
          openNote = addDef(key, plain[2].trim());
          return;
        }
      }
      if (line.trim()) {
        if (openNote) defs.set(openNote, `${defs.get(openNote)}\n${line.trim()}`.trim());
        else loose.push(line.trim());
      }
      return;
    }
    if (openNote) {
      if (/^(?: {2,}|\t)\S/.test(line)) { defs.set(openNote, `${defs.get(openNote)}\n${line.trim()}`); return; }
      if (line.trim()) openNote = null;
    }
    if (where === "head") {
      const t = line.trim();
      if (/^\s*[\[［]\s*P\s*\d+/i.test(t)) { where = "primary"; sections.primary.push(line); }
      else if (t.startsWith(">")) { const v = t.replace(/^>+\s*/, ""); if (v) meta.push(v); }
      else if (t && !/^[-=_*]{3,}$/.test(t) && !author) author = t.replace(/\*\*/g, "").replace(/^(?:author|著者|作者)\s*[:：]\s*/i, "");
      return;
    }
    if (where === "before") {
      if (/^\s*[\[［]\s*P\s*\d+/i.test(line)) { where = "primary"; sections.primary.push(line); }
      return;
    }
    sections[where].push(line);
  });

  // Nothing recognizable: treat everything under the title as 原文, the way plain Markdown is imported
  if (!AI_IMPORT_LAYERS.some(l => sections[l.key].some(x => x.trim()))) {
    const body = text.split("\n").filter(l => !/^#\s|^>|^#{2,4}\s/.test(l) && !defRe.test(l));
    if (/[\u3040-\u30ff\u3400-\u9fff]/.test(body.join(""))) {
      sections.primary = body;
      author = "";
      add("fix", "No ## 原文, ## 書き下し or ## English Translation heading was found, so everything was read as 原文.");
    }
  }
  if (unknownHeadings.length) add("check", `Heading(s) the app doesn't use as section names were kept as lines of the text: ${unknownHeadings.slice(0, 4).join(" / ")}.`);
  if (loose.length) add("fix", `Text under ## Notes that belongs to no numbered note was left out: 「${aiImportSnippet(loose.join(" "), 0, 30)}」.`);

  // Paragraphs, matched across layers by their [P] number
  const paraMap = new Map();
  let taggedAnywhere = false;
  AI_IMPORT_LAYERS.forEach(layer => {
    let src = sections[layer.key].join("\n");
    if (!src.trim()) return;
    const isEnglish = layer.key === "english";
    src = src.replace(/[\[［][\^＾]([^\]］\n]{1,12})[\]］]/g, (_, k) => markFor(keyOf(k)));
    if (!/[\uE100-\uF000]/.test(src)) {
      src = src.replace(/<sup>\s*[\[(（]?(\d{1,4})[\])）]?\s*<\/sup>|([①-⑳㉑-㉟])/gi, (all, a, b) => {
        const key = keyOf(a || b);
        if (!defs.has(key)) return all;
        fixes.add("Printed note numbers read as note markers");
        return markFor(key);
      });
    }
    src = src.replace(/[\[［(（][?？][\]］)）]/g, AI_IMPORT_DOUBT);
    src = normalizeAiLayerText(src, isEnglish, fixes);
    if (!isEnglish) {
      // A marker typed between a kanji and its reading or kunten moves to the end of them
      src = src.replace(/([\uE100-\uF001]+)((?:（[ぁ-んァ-ヶー・]+）|\^(?:[一二三四上中下甲乙丙丁天地人]レ?|レ)|[\u3190-\u319f]|_[ァ-ヶーぁ-ん]+)+)/g, "$2$1");
    }

    const tagged = /^\s*[\[［【]\s*[PpＰ]\s*[\d０-９]+\s*[\]］】]/m.test(src);
    let current = null;
    let auto = 0;
    let headings = 0;
    src.split(/\n[ \t　]*\n+/).forEach(block => {
      // Several tags can follow each other without a blank line
      block.split(/\n(?=[ \t　]*[\[［【]\s*[PpＰ]\s*[\d０-９]+\s*[\]］】])/).forEach(piece => {
        const tag = piece.match(/^\s*[\[［【]\s*[PpＰ]\s*([\d０-９]+)\s*[\]］】][ \t　]*/);
        let body = (tag ? piece.slice(tag[0].length) : piece).replace(/^[ \t　]*[-=_*]{3,}[ \t　]*$/gm, "").trim();
        let num;
        if (body.startsWith(AI_IMPORT_HEADING) && tagged) {
          // An untagged heading gets a place of its own after the paragraph before it
          num = Math.floor(current || 0) + (++headings) / 1000;
          paraMap.set(num, { ...(paraMap.get(num) || {}), [layer.key]: body.slice(1).trim() });
          return;
        }
        if (tag) { num = Number(tag[1].normalize("NFKC")); taggedAnywhere = true; }
        else if (current !== null && auto === 0) num = current;
        else num = ++auto;
        body = body.replace(new RegExp(AI_IMPORT_HEADING, "g"), "").trim();
        if (!body) { if (tag) current = num; return; }
        if (!paraMap.has(num)) paraMap.set(num, {});
        const slot = paraMap.get(num);
        if (slot[layer.key] && tag) add("fix", `[P${num}] appears twice under ## ${layer.heading}. The two parts were joined; check that no paragraph was repeated.`);
        slot[layer.key] = slot[layer.key] ? `${slot[layer.key]}\n${body}` : body;
        current = num;
      });
    });
  });

  const nums = [...paraMap.keys()].sort((a, b) => a - b);
  const usedLayers = AI_IMPORT_LAYERS.filter(l => nums.some(n => paraMap.get(n)[l.key]));
  if (taggedAnywhere) {
    const gaps = [];
    for (let n = Math.max(1, Math.floor(nums[0])); n < nums[nums.length - 1] && gaps.length < 20; n++) if (!paraMap.has(n)) gaps.push(`[P${n}]`);
    if (gaps.length) add("fix", `Missing paragraph(s): ${gaps.join(", ")}.`);
  } else if (usedLayers.length > 1) {
    add("check", "The paragraphs have no [P1], [P2]… tags, so the layers were matched by order.");
  }
  const isHeading = t => Boolean(t) && !/。/.test(t) && stripParen(t).length <= 40;
  if (usedLayers.length > 1) {
    usedLayers.forEach(l => {
      const missing = nums.filter(n => !paraMap.get(n)[l.key] && !isHeading(paraMap.get(n).primary));
      if (missing.length) add("check", `${l.label} is missing for ${missing.slice(0, 8).map(n => `[P${n}]`).join(", ")}${missing.length > 8 ? "…" : ""}.`);
    });
  }

  // Build the paragraphs and remember where each marker stood
  const stamp = Date.now();
  let hlCount = 0;
  let doubts = 0;
  const markers = new Map();
  const paragraphs = nums.map((num, i) => {
    const slot = paraMap.get(num);
    const clean = {};
    const doubtSpans = [];
    AI_IMPORT_LAYERS.forEach(layer => {
      const src = slot[layer.key] || "";
      const isEnglish = layer.key === "english";
      let out = "";
      for (const ch of src) {
        const code = ch.charCodeAt(0);
        if (ch === AI_IMPORT_DOUBT) doubtSpans.push({ layer: layer.key, pos: out.length });
        else if (code >= AI_IMPORT_MARK_BASE && code <= AI_IMPORT_MARK_MAX) {
          const key = markKeys[code - AI_IMPORT_MARK_BASE];
          if (!markers.has(key)) markers.set(key, []);
          markers.get(key).push({ para: i, layer: layer.key, pos: out.length });
        } else out += ch;
      }
      clean[layer.key] = out;
      if (out && !isEnglish) checkAiImportNotation(out, taggedAnywhere && Number.isInteger(num) ? `[P${num}] ${layer.label}` : `Paragraph ${i + 1}, ${layer.label}`, add);
      if (out && layer.key === "primary" && !/。/.test(out) && !isHeading(out)) add("check", `${taggedAnywhere ? `[P${num}]` : `Paragraph ${i + 1}`} has no 。, so the app will treat it as one sentence.`);
    });
    const para = {
      id: `p${i + 1}_${stamp.toString(36)}`,
      label: `第${i + 1}段`,
      primaryText: clean.primary,
      kakikudashiText: clean.kakikudashi,
      englishText: clean.english,
      sentMeta: buildImportedSentMeta(clean.primary, clean.kakikudashi, clean.english),
      highlights: []
    };
    doubtSpans.forEach(d => {
      const field = AI_IMPORT_LAYERS.find(l => l.key === d.layer).field;
      const raw = para[field];
      const split = raw.slice(0, d.pos).match(/\(\((?:(?!\)\))[\s\S])*\)\)$/);
      const word = split ? { start: split.index, end: d.pos } : aiImportWordBefore(raw, d.pos, d.layer === "english");
      if (!word) return;
      let start = word.start;
      d.pos = word.end;
      if (!split && d.layer !== "english" && !raw.slice(start, d.pos).startsWith("｜")) {
        // Only the last character is in doubt, not the whole run of kanji
        const run = raw.slice(start, d.pos).match(new RegExp(`^[${AI_IMPORT_KANJI}]+`));
        if (run && run[0].length > 1) start += run[0].length - 1;
      }
      doubts += 1;
      para.highlights.push({
        id: `hl_ai_${stamp}_${hlCount++}`, layer: d.layer, start, end: d.pos, snapshot: raw.slice(start, d.pos), color: "rose", note: null,
        comment: { createdAt: stamp, updatedAt: stamp, text: "The AI wasn't sure of this reading. Check it against the PDF." }
      });
    });
    return para;
  });

  // Place the notes
  const notes = [];
  const unplaced = [];
  let orderCursor = { para: 0, pos: 0 };
  defOrder.forEach(key => {
    let body = defs.get(key).replace(/\*\*/g, "").trim();
    let lemma = "";
    const lm = body.match(/^「((?:[^「」]|「[^「」]*」)+)」[\s　]*[:：—–-]?[\s　]*/) || body.match(/^(?:“([^”]+)”|"([^"]+)")[\s　]*[:：—–-]?[\s　]*/);
    if (lm) {
      lemma = (lm[1] || lm[2] || lm[3] || "").replace(/[\[［][?？^＾][^\]］]*[\]］]/g, "").trim();
      const remainder = body.slice(lm[0].length).trim();
      if (remainder) body = remainder; else { body = lm[0].trim(); }
    }
    body = body.replace(/[\[［][?？][\]］]/g, "（？）");
    if (!body) { add("fix", `Note ${key} is empty.`); return; }

    const places = markers.get(key) || [];
    const note = { key, lemma, text: body, para: null, layer: null, start: null, end: null };
    const pin = (paraIdx, layer, span) => {
      const para = paragraphs[paraIdx];
      const raw = para[AI_IMPORT_LAYERS.find(l => l.key === layer).field];
      Object.assign(note, { para: paraIdx, layer, start: span.start, end: span.end });
      orderCursor = { para: paraIdx, pos: span.end };
      para.highlights.push({
        id: `hl_ai_${stamp}_${hlCount++}`, layer, start: span.start, end: span.end, snapshot: raw.slice(span.start, span.end),
        color: "amber", note: { createdAt: stamp, updatedAt: stamp, text: body }, comment: null
      });
    };
    const rawOf = (p, layer) => paragraphs[p][AI_IMPORT_LAYERS.find(l => l.key === layer).field];

    if (places.length) {
      const at = places[0];
      const raw = rawOf(at.para, at.layer);
      const isEnglish = at.layer === "english";
      const hit = lemma ? aiImportSpanForLemma(raw, lemma, at.pos, isEnglish) : null;
      if (hit && hit.dist <= (isEnglish ? 12 : 4)) pin(at.para, at.layer, hit.span);
      else {
        const word = aiImportWordBefore(raw, at.pos, isEnglish) || aiImportWordBefore(raw, raw.length, isEnglish);
        if (lemma) {
          add("fix", hit
            ? `Note ${key}: its marker [^${key}] isn't next to 「${lemma}」. It was placed at the marker.`
            : `Note ${key}: 「${lemma}」 isn't in the text near its marker [^${key}]. It was placed at the marker.`);
          body = `「${lemma}」 ${body}`;
        }
        if (word) pin(at.para, at.layer, word); else unplaced.push(note);
      }
    } else {
      // No marker: look for the quoted word, preferring the first place after the previous note
      const found = [];
      if (lemma) {
        AI_IMPORT_LAYERS.forEach(layer => paragraphs.forEach((p, pi) => {
          findAiImportSpans(p[layer.field] || "", lemma, layer.key === "english").forEach(span => found.push({ pi, layer: layer.key, span }));
        }));
      }
      if (found.length) {
        const layer = found[0].layer;
        const same = found.filter(f => f.layer === layer);
        const next = same.find(f => f.pi > orderCursor.para || (f.pi === orderCursor.para && f.span.start >= orderCursor.pos)) || same[0];
        pin(next.pi, next.layer, next.span);
        add(same.length > 1 ? "fix" : "check", same.length > 1
          ? `Note ${key} has no marker [^${key}] in the text, and 「${lemma}」 appears ${same.length} times. Check that it is at the right one.`
          : `Note ${key} has no marker [^${key}] in the text. It was placed at 「${lemma}」.`);
      } else {
        unplaced.push(note);
        add("fix", `Note ${key} has no place in the text: there is no marker [^${key}]${lemma ? ` and 「${lemma}」 wasn't found` : ""}.`);
      }
    }
    notes.push(note);
  });
  if (paragraphs.length) {
    unplaced.forEach(note => {
      paragraphs[0].sentMeta[0].notes.push({ createdAt: stamp, updatedAt: stamp, text: `[Place not found] ${note.lemma ? `「${note.lemma}」 ` : ""}${note.text}` });
    });
  }
  const orphan = [...markers.keys()].filter(k => !defs.has(k));
  if (orphan.length) add("fix", `Marker(s) in the text with no entry under ## Notes: ${orphan.slice(0, 12).map(k => `[^${k}]`).join(", ")}${orphan.length > 12 ? "…" : ""}. The markers were removed.`);
  const noteNums = defOrder.map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (noteNums.length === defOrder.length && noteNums.length > 1) {
    const lo = Math.min(...noteNums);
    const hi = Math.max(...noteNums);
    const set = new Set([...noteNums, ...orphan.map(Number)]);
    const gaps = [];
    for (let n = lo; n < hi && gaps.length < 20; n++) if (!set.has(n)) gaps.push(n);
    if (gaps.length) add("fix", `Note number(s) skipped: ${gaps.join(", ")}.`);
  }

  if (title && usedLayers.some(l => l.key !== "english")) {
    const flat = t => stripParen(String(t || "")).replace(/[\s　・、。「」『』]/g, "");
    const opening = paragraphs.slice(0, 4).map(p => flat(p.primaryText || p.kakikudashiText));
    const words = title.split(/[\s　]+/).map(flat).filter(w => w.length > 1);
    const startsWithHeading = isHeading(paragraphs[0].primaryText || paragraphs[0].kakikudashiText);
    if (words.length && !startsWithHeading && !words.some(w => opening.some(t => t.includes(w))) && !opening.some(t => t && t.length <= 40 && flat(title).includes(t))) {
      add("check", `The title 「${title}」 is only the name of the text and isn't in the text itself. If the edition prints a title or subtitle above the text, it should be there as its own paragraph.`);
    }
  }
  if (paragraphs.length && !hasEnd) add("fix", "The last line == END == is missing, so the reply may have been cut off.");
  const unreadable = paragraphs.reduce((n, p) => n + AI_IMPORT_LAYERS.reduce((k, l) => k + (p[l.field].split("〓").length - 1), 0), 0);

  paragraphs.forEach(p => p.highlights.sort((a, b) => a.start - b.start));
  return {
    title: title || String(filename || "").replace(/\.(md|markdown|txt)$/i, ""),
    author,
    metadata: meta.join(" ").replace(/^source\s*[:：]\s*/i, ""),
    paragraphs,
    layers: usedLayers.map(l => l.key),
    notes,
    placed: notes.length - unplaced.length,
    unplaced: unplaced.length,
    doubts,
    unreadable,
    problems,
    fixes: [...fixes]
  };
}

function buildAiImportFixRequest(result) {
  const list = (result ? result.problems : []).map((p, i) => `${i + 1}. ${p.text}`).join("\n");
  return `I checked your Markdown in Classical Japanese Workbench and it found these points:

${list}

Please look at the PDF pages again and correct them. If a point is already right as printed, leave it as it is. Keep the format I gave you, and do not change anything else. Give me the complete corrected text, not only the changed parts, as a new .md file that ends with the line \`== END ==\`. If you cannot create files, use one \`markdown\` code block.`;
}

// ---------------------------------------------------------------------------
// 3. Putting it in the library
// ---------------------------------------------------------------------------

// The Japanese layer of a reply that has only one of them; the user can send it to the other instead
function aiImportSingleJpLayer(result) {
  const jp = result.layers.filter(k => k !== "english");
  return jp.length === 1 ? jp[0] : "";
}

function setAiImportLayer(result, to) {
  const from = aiImportSingleJpLayer(result);
  if (!from || from === to) return;
  const fieldOf = key => AI_IMPORT_LAYERS.find(l => l.key === key).field;
  result.paragraphs.forEach(p => {
    const notes = p.sentMeta.flatMap(m => m.notes);
    p[fieldOf(to)] = p[fieldOf(from)];
    p[fieldOf(from)] = "";
    p.sentMeta = buildImportedSentMeta(p.primaryText, p.kakikudashiText, p.englishText);
    p.sentMeta[0].notes = notes;
    p.highlights.forEach(h => { if (h.layer === from) h.layer = to; });
  });
  result.notes.forEach(n => { if (n.layer === from) n.layer = to; });
  result.layers = AI_IMPORT_LAYERS.map(l => l.key).filter(k => k === to || (k !== from && result.layers.includes(k)));
}

// A reply with a single layer can fill that layer of a text that has another one but lacks it
function aiImportFillStart(doc, result) {
  if (!doc || !result || result.layers.length !== 1) return -1;
  const field = AI_IMPORT_LAYERS.find(l => l.key === result.layers[0]).field;
  return doc.paragraphs.findIndex(p => !(p[field] || "").trim() && AI_IMPORT_LAYERS.some(l => (p[l.field] || "").trim()));
}

function applyAiImport() {
  const result = aiImport.result;
  if (!result || !result.paragraphs.length) return;
  const titleInp = document.getElementById("aiImportTitleInp");
  if (!isScribe) toggleRole();

  if (aiImport.dest.startsWith("doc:")) {
    const doc = (state.corpus || []).find(d => d.id === aiImport.dest.slice(4));
    if (!doc) return;
    if (doc.id !== activeDocId) selectDoc(doc.id);
    else uncoverText();
    pushUndoSnapshot("Import primary texts", "");
    let incoming = JSON.parse(JSON.stringify(result.paragraphs));
    const fillFrom = aiImportFillStart(doc, result);
    if (fillFrom >= 0) {
      const layer = AI_IMPORT_LAYERS.find(l => l.key === result.layers[0]);
      let at = fillFrom;
      while (incoming.length && at < doc.paragraphs.length && !(doc.paragraphs[at][layer.field] || "").trim()) {
        const src = incoming.shift();
        const target = doc.paragraphs[at++];
        target[layer.field] = src[layer.field];
        const { metaArr } = getParaUnitsAndMeta(target);
        // New 原文 changes the sentences, so the other layers are linked to them again
        const relink = layer.key === "primary" ? ["kkRanges", "enRanges"] : [layer.key === "english" ? "enRanges" : "kkRanges"];
        const aligned = buildImportedSentMeta(target.primaryText, target.kakikudashiText, target.englishText);
        metaArr.forEach((m, i) => relink.forEach(f => { m[f] = aligned[i] ? aligned[i][f] : []; }));
        target.highlights = (target.highlights || []).concat(src.highlights);
        const extra = src.sentMeta.flatMap(m => m.notes);
        if (extra.length && metaArr[0]) metaArr[0].notes = (metaArr[0].notes || []).concat(extra);
      }
    }
    if (incoming.length) {
      doc.paragraphs = doc.paragraphs.filter(p => !isBlankPlaceholderParagraph(p));
      incoming.forEach(p => {
        const n = doc.paragraphs.length + 1;
        doc.paragraphs.push(normalizeParagraphSchema({ ...p, label: `第${n}段` }, doc.primaryStyle));
      });
    }
    doc.paraOrder = doc.paragraphs.map(p => p.id);
    if (result.layers.includes("kakikudashi")) doc.hasKakikudashi = true;
  } else {
    const folder = normalizeFolderPath(aiImport.dest.slice(4));
    const libraryId = getContextLibraryId();
    const doc = normalizeDocSchema({
      id: "doc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
      title: (titleInp && titleInp.value.trim()) || result.title || "Imported Text",
      author: result.author,
      metadata: result.metadata,
      folder,
      libraryId,
      hasKakikudashi: result.layers.includes("kakikudashi"),
      paragraphs: JSON.parse(JSON.stringify(result.paragraphs))
    });
    state.corpus.push(doc);
    if (folder) ensureLibraryFolderRecorded(folder, libraryId);
    selectDoc(doc.id);
  }

  saveState();
  if (result.layers.includes("primary")) setStageView("primary");
  else if (result.layers.includes("kakikudashi")) setStageView("kakikudashi");
  if (result.layers.includes("english") && !showEnglishProductPane) toggleEnglishProductPane();
  syncTopbarControls();
  renderSidebar();
  renderPrimaryStage();
  if (result.notes.length) setNotesRailTab("notes");
  renderNotesRail();
  aiImport.text = "";
  aiImport.filename = "";
  aiImport.result = null;
  closeAiImportModal();
}

// ---------------------------------------------------------------------------
// 4. The window
// ---------------------------------------------------------------------------

function openAiImportModal(prefillFolder) {
  closePdfExtractModal();
  aiImport.dest = typeof prefillFolder === "string" && prefillFolder ? `new:${prefillFolder}` : "new:";
  renderAiImportModal();
  document.getElementById("aiImportModal").classList.add("open");
}

function closeAiImportModal() {
  readAiImportForm();
  document.getElementById("aiImportModal").classList.remove("open");
}

function readAiImportForm() {
  document.querySelectorAll("#aiImportModalBody [data-ai-opt]").forEach(el => {
    aiImport.opts[el.dataset.aiOpt] = el.type === "checkbox" ? el.checked : el.value;
  });
  const ta = document.getElementById("aiImportTa");
  if (ta) aiImport.text = ta.value;
}

function onAiImportOptChanged() {
  readAiImportForm();
  saveUiPreferences();
  syncAiImportForm();
}

function syncAiImportForm() {
  const o = aiImport.opts;
  const set = (key, on) => {
    const el = document.querySelector(`#aiImportModalBody [data-ai-opt="${key}"]`);
    if (el) { el.disabled = !on; el.closest("label").classList.toggle("is-off", !on); }
  };
  set("furigana", o.primary || o.kakikudashi);
  set("warichu", o.primary || o.kakikudashi);
  set("kunten", o.primary);
  const any = o.primary || o.kakikudashi || o.english;
  const copy = document.getElementById("aiImportCopyBtn");
  if (copy) copy.disabled = !any;
  const preview = document.getElementById("aiImportPromptPreview");
  if (preview) preview.textContent = any ? buildAiImportPrompt(o) : "Choose at least one text layer.";
  const ta = document.getElementById("aiImportTa");
  const check = document.getElementById("aiImportCheckBtn");
  if (check && ta) check.disabled = !ta.value.trim();
}

function copyAiImportText(text, btn) {
  const done = () => {
    if (!btn) return;
    const orig = btn.dataset.label || btn.textContent;
    btn.dataset.label = orig;
    btn.textContent = "Copied ✓";
    setTimeout(() => { if (btn.isConnected) btn.textContent = orig; }, 1400);
  };
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;top:0;left:-9999px;";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) {}
  ta.remove();
  if (ok) { done(); return; }
  const failed = () => alert("Couldn't copy. Open “Show instructions”, select the text and press ⌘C.");
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, failed);
  else failed();
}

function copyAiImportPrompt(btn) {
  readAiImportForm();
  saveUiPreferences();
  copyAiImportText(buildAiImportPrompt(aiImport.opts), btn);
}

async function chooseAiImportFile() {
  readAiImportForm();
  try {
    const res = await nativeBridge.importMarkdownFile();
    if (!res || !res.loaded || typeof res.content !== "string") return;
    openAiImportWithText(res.content, res.filename || "");
  } catch (err) {
    alert("Could not open the file: " + err.message);
  }
}

function openAiImportWithText(text, filename, folder) {
  const modal = document.getElementById("aiImportModal");
  if (!modal.classList.contains("open")) openAiImportModal(folder);
  aiImport.text = text;
  aiImport.filename = filename || "";
  renderAiImportModal();
  checkAiImport();
}

function checkAiImport() {
  readAiImportForm();
  if (!aiImport.text.trim()) return;
  // A file exported by the app carries the whole text inside it: import that as it is
  if (aiImport.text.includes(CJW_MD_DATA_START)) {
    const { text, filename, dest } = aiImport;
    aiImport.text = "";
    closeAiImportModal();
    window.applyImportedMarkdownString(text, filename, dest.startsWith("new:") ? dest.slice(4) : "");
    return;
  }
  aiImport.result = parseAiImportMarkdown(aiImport.text, aiImport.filename);
  renderAiImportModal();
}

function backToAiImportText() {
  aiImport.result = null;
  renderAiImportModal();
}

function onAiImportDestChanged(value) {
  aiImport.dest = value;
  const titleInp = document.getElementById("aiImportTitleInp");
  if (titleInp && aiImport.result) aiImport.result.title = titleInp.value;
  renderAiImportModal();
}

function onAiImportLayerChanged(value) {
  const titleInp = document.getElementById("aiImportTitleInp");
  if (titleInp) aiImport.result.title = titleInp.value;
  setAiImportLayer(aiImport.result, value);
  const top = document.getElementById("aiImportModalBody").scrollTop;
  renderAiImportModal();
  document.getElementById("aiImportModalBody").scrollTop = top;
}

function renderAiImportParagraph(para, idx, result) {
  const parts = AI_IMPORT_LAYERS.filter(l => (para[l.field] || "").trim()).map(l => {
    // Note numbers go in as placeholder characters so the app's own renderer can draw the rest
    let raw = para[l.field];
    const here = result.notes.map((n, i) => ({ n, i })).filter(x => x.n.para === idx && x.n.layer === l.key).sort((a, b) => b.n.end - a.n.end || b.i - a.i);
    here.forEach(x => { raw = raw.slice(0, x.n.end) + String.fromCharCode(AI_IMPORT_MARK_BASE + x.i) + raw.slice(x.n.end); });
    const html = (l.key === "english" ? escapeHtml(raw) : renderJapaneseRich(raw, `aiimp_${idx}_${l.key}`))
      .replace(/\n/g, "<br>")
      .replace(/[\uE100-\uF000]/g, ch => `<sup class="ai-imp-num">${escapeHtml(result.notes[ch.charCodeAt(0) - AI_IMPORT_MARK_BASE].key)}</sup>`);
    return `<div class="ai-imp-layer is-${l.key}"><span class="ai-imp-layer-name">${l.label}</span><div class="ai-imp-text">${html}</div></div>`;
  }).join("");
  const notes = result.notes.filter(n => n.para === idx).map(n => `
    <div class="ai-imp-note"><span class="ai-imp-num">${escapeHtml(n.key)}</span>${n.lemma ? `<span class="pdf-note-anchor-pill">${escapeHtml(n.lemma)}</span>` : ""}<span>${escapeHtml(n.text)}</span></div>`).join("");
  return `<div class="ai-imp-para"><div class="ai-imp-para-name">${idx + 1}</div><div class="ai-imp-para-body">${parts}${notes}</div></div>`;
}

function renderAiImportModal() {
  const body = document.getElementById("aiImportModalBody");
  const r = aiImport.result;
  const o = aiImport.opts;

  if (!r) {
    const chk = (key, label, title) => `<label class="pdf-opt-chk" title="${title}"><input type="checkbox" data-ai-opt="${key}" ${o[key] ? "checked" : ""} onchange="onAiImportOptChanged()"><span>${label}</span></label>`;
    body.innerHTML = `
      <div class="ai-imp-intro">Use Claude, ChatGPT, Gemini or any other AI that can read PDFs. No API key is needed.</div>
      <section class="ai-imp-step">
        <h3><span class="ai-imp-step-no">1</span>Give your AI the PDF and these instructions</h3>
        <div class="ai-imp-opts"><span class="ai-imp-opts-name">Text</span>
          ${chk("primary", "原文", "The original text")}
          ${chk("kakikudashi", "書き下し", "The kakikudashi version printed in the PDF")}
          ${chk("english", "English translation", "The translation printed in the PDF")}
        </div>
        <div class="ai-imp-opts"><span class="ai-imp-opts-name">Keep</span>
          ${chk("furigana", "Furigana", "Readings printed beside the kanji")}
          ${chk("kunten", "返り点・送り仮名", "Kunten printed beside kanbun")}
          ${chk("warichu", "割注", "Small double-column notes inside the text")}
          ${chk("notes", "Editorial notes", "頭注, 脚注, 補注, 校異, footnotes and endnotes")}
        </div>
        <textarea class="pdf-custom-prompt-ta" data-ai-opt="custom" rows="2" oninput="onAiImportOptChanged()" placeholder="Your own instructions (optional), e.g. Extract only the preface to the first volume, 上巻序, from this book.">${escapeHtml(o.custom || "")}</textarea>
        <div class="ai-imp-actions">
          <button type="button" class="btn active" id="aiImportCopyBtn" onclick="copyAiImportPrompt(this)">Copy Instructions</button>
          <span class="ai-imp-hint">Paste them into your AI together with the PDF. It will make a .md file for you.</span>
        </div>
        <details class="ai-imp-details"><summary>Show instructions</summary><pre id="aiImportPromptPreview"></pre></details>
      </section>
      <section class="ai-imp-step">
        <h3><span class="ai-imp-step-no">2</span>Import the .md file it gives you</h3>
        <div class="ai-imp-actions">
          <button type="button" class="btn active" onclick="chooseAiImportFile()">Choose .md File…</button>
          <span class="ai-imp-hint">Download the file your AI made, then choose it here. You can check everything before it is imported.</span>
        </div>
        <details class="ai-imp-details" ${aiImport.text ? "open" : ""}><summary>${aiImport.filename && aiImport.text ? `Edit the text of ${escapeHtml(aiImport.filename)}` : "No file? Paste the AI's reply instead"}</summary>
          <textarea id="aiImportTa" class="ai-imp-ta" oninput="syncAiImportForm()" spellcheck="false" placeholder="Paste the AI's reply here. If it came in several parts, paste them one after another.">${escapeHtml(aiImport.text)}</textarea>
          <div class="ai-imp-actions is-end">
            <button type="button" class="btn" id="aiImportCheckBtn" onclick="checkAiImport()">Check &amp; Preview</button>
          </div>
        </details>
      </section>`;
    syncAiImportForm();
    return;
  }

  const destDoc = aiImport.dest.startsWith("doc:") ? (state.corpus || []).find(d => d.id === aiImport.dest.slice(4)) : null;
  const toFix = r.problems.filter(p => p.level === "fix");
  const toCheck = r.problems.filter(p => p.level === "check");
  const count = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  const facts = [
    count(r.paragraphs.length, "paragraph"),
    r.layers.map(k => AI_IMPORT_LAYERS.find(l => l.key === k).label).join(" + "),
    r.notes.length ? `${count(r.placed, "note")} placed` : "no notes",
    r.unplaced ? `${count(r.unplaced, "note")} without a place` : "",
    r.doubts ? count(r.doubts, "doubtful reading") : "",
    r.unreadable ? `${r.unreadable} unreadable (〓)` : ""
  ].filter(Boolean);
  const fillFrom = destDoc ? aiImportFillStart(destDoc, r) : -1;
  const jpLayer = aiImportSingleJpLayer(r);
  const otherLayers = destDoc && fillFrom >= 0 ? AI_IMPORT_LAYERS.filter(l => (destDoc.paragraphs[fillFrom][l.field] || "").trim()).map(l => l.label).join(" and ") : "";
  const layerName = r.layers.length === 1 ? AI_IMPORT_LAYERS.find(l => l.key === r.layers[0]).label : "";
  const problemList = (title, cls, list) => list.length ? `
    <div class="ai-imp-problems ${cls}"><strong>${title}</strong><ul>${list.map(p => `<li>${escapeHtml(p.text)}</li>`).join("")}</ul></div>` : "";

  if (!r.paragraphs.length) {
    body.innerHTML = `
      <div class="ai-imp-problems is-fix"><strong>No text was found</strong><ul><li>Choose the .md file your AI made, or paste its whole reply, including the ## 原文 heading.</li></ul></div>
      <div class="ai-imp-actions is-end"><button type="button" class="btn active" onclick="backToAiImportText()">Back</button></div>`;
    return;
  }

  body.innerHTML = `
    <div class="ai-imp-facts">${facts.map(f => `<span>${escapeHtml(f)}</span>`).join("")}</div>
    ${problemList("Needs fixing", "is-fix", toFix)}
    ${problemList("Worth checking", "is-check", toCheck)}
    ${r.problems.length ? `<div class="ai-imp-actions">
      <button type="button" class="btn" onclick="copyAiImportText(buildAiImportFixRequest(aiImport.result), this)">Copy Fix Request</button>
      <span class="ai-imp-hint">Send it to your AI, or go back and correct the text yourself. You can also import it as it is.</span>
    </div>` : ""}
    ${r.fixes.length ? `<details class="ai-imp-details"><summary>Tidied automatically (${r.fixes.length})</summary><ul>${r.fixes.map(f => `<li>${escapeHtml(f)}</li>`).join("")}</ul></details>` : ""}
    <div class="ai-imp-preview">${r.paragraphs.map((p, i) => renderAiImportParagraph(p, i, r)).join("")}</div>
    <div class="ai-imp-hint">The app checks the format, not the reading. Proofread the text against the PDF${r.doubts ? "; doubtful readings will be highlighted in rose" : ""}.</div>
    <div class="pdf-dest-row">
      <label class="pdf-dest-field"><span class="pdf-dest-label">Import into</span>
        <select class="pdf-dest-select" onchange="onAiImportDestChanged(this.value)">${buildPdfDestinationOptionsHtml(aiImport.dest)}</select></label>
      ${jpLayer ? `<label class="pdf-dest-field is-layer"><span class="pdf-dest-label">Layer</span>
        <select class="pdf-dest-select" id="aiImportLayerSel" onchange="onAiImportLayerChanged(this.value)">${AI_IMPORT_LAYERS.filter(l => l.key !== "english").map(l => `<option value="${l.key}" ${l.key === jpLayer ? "selected" : ""}>${l.label}</option>`).join("")}</select></label>` : ""}
      ${destDoc ? "" : `<label class="pdf-dest-field"><span class="pdf-dest-label">Title</span><input type="text" id="aiImportTitleInp" class="pdf-dest-select" value="${escapeHtml(r.title)}" placeholder="Imported Text"></label>`}
    </div>
    ${destDoc ? `<div class="ai-imp-hint">${fillFrom >= 0
      ? `The ${layerName} will be added beside the existing ${otherLayers}, starting at paragraph ${fillFrom + 1}.`
      : `The new paragraphs will be added after the ${count(destDoc.paragraphs.filter(p => !isBlankPlaceholderParagraph(p)).length, "paragraph")} already there.`}</div>` : ""}
    <div class="ai-imp-actions is-end">
      <button type="button" class="btn" onclick="backToAiImportText()">Back</button>
      <button type="button" class="btn active" onclick="applyAiImport()">${destDoc ? "Add to This Text" : "Import as New Text"}</button>
    </div>`;
  body.scrollTop = 0;
}
