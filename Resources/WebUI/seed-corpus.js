// ============================================================================
// SENTENCE TOKENIZER ("。") & STARTER CLASSICAL JAPANESE CORPUS
// ============================================================================
const PRIMARY_STYLE_LABELS = {
  kanbun: { short: "漢文", full: "漢文 Kanbun", badgeCls: "kanbun" },
  wakan:  { short: "和漢混じり文", full: "和漢混じり文 Wakan-majiribun", badgeCls: "wakan" },
  wabun:  { short: "和文", full: "和文 Wabun", badgeCls: "wabun" }
};

function getPrimaryStyleInfo(style) {
  return PRIMARY_STYLE_LABELS[style] || PRIMARY_STYLE_LABELS.kanbun;
}

function splitByMaru(rawText) {
  const str = rawText || "";
  const units = [];
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let segStart = 0;

  while (segStart < str.length && /[\s　]/.test(str[segStart])) segStart++;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const next = str[i + 1] || "";

    if (ch === "{" && next === "{") { braceDepth++; i++; continue; }
    if (ch === "}" && next === "}") { braceDepth = Math.max(0, braceDepth - 1); i++; continue; }
    if (ch === "[" && next === "[") { bracketDepth++; i++; continue; }
    if (ch === "]" && next === "]") { bracketDepth = Math.max(0, bracketDepth - 1); i++; continue; }
    if (ch === "（" || ch === "(") { parenDepth++; continue; }
    if (ch === "）" || ch === ")") { parenDepth = Math.max(0, parenDepth - 1); continue; }

    if (ch === "。" && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
      let endIdx = i + 1;
      while (endIdx < str.length && (str[endIdx] === "」" || str[endIdx] === "』")) {
        endIdx++;
      }
      const slice = str.slice(segStart, endIdx);
      if (slice.trim().length > 0) {
        units.push({ text: slice, start: segStart, end: endIdx });
      }
      segStart = endIdx;
      while (segStart < str.length && /[\s　]/.test(str[segStart])) segStart++;
      i = endIdx - 1;
    }
  }

  if (segStart < str.length) {
    const tail = str.slice(segStart).trim();
    if (tail.length > 0) {
      units.push({ text: tail, start: segStart, end: str.length });
    }
  }
  return units;
}

function buildAutoKkRanges(primaryCount, kkText, legacyKbMeta) {
  const rangesPerSent = Array.from({ length: Math.max(1, primaryCount) }, () => []);
  const full = kkText || "";
  if (!full.trim()) return rangesPerSent;
  if (primaryCount <= 1) {
    rangesPerSent[0] = [{ start: 0, end: full.length, snapshot: full }];
    return rangesPerSent;
  }

  const kkUnits = splitByMaru(full);
  if (kkUnits.length === 0) {
    rangesPerSent[0] = [{ start: 0, end: full.length, snapshot: full }];
    return rangesPerSent;
  }

  if (kkUnits.length === primaryCount) {
    for (let i = 0; i < primaryCount; i++) {
      const u = kkUnits[i];
      rangesPerSent[i] = [{ start: u.start, end: u.end, snapshot: full.slice(u.start, u.end) }];
    }
    return rangesPerSent;
  }

  if (Array.isArray(legacyKbMeta) && legacyKbMeta.length > 0) {
    for (let i = 0; i < primaryCount; i++) {
      const m = legacyKbMeta[i] || {};
      const ps = Math.max(0, Math.min(kkUnits.length - 1, m.pairStart ?? Math.min(i, kkUnits.length - 1)));
      const pe = Math.max(ps, Math.min(kkUnits.length - 1, m.pairEnd ?? ps));
      const s = kkUnits[ps].start;
      const e = kkUnits[pe].end;
      rangesPerSent[i] = [{ start: s, end: e, snapshot: full.slice(s, e) }];
    }
    return rangesPerSent;
  }

  for (let i = 0; i < primaryCount; i++) {
    const a = Math.floor((i * kkUnits.length) / primaryCount);
    const b = Math.max(a + 1, Math.floor(((i + 1) * kkUnits.length) / primaryCount));
    if (a < kkUnits.length) {
      const s = kkUnits[a].start;
      const e = kkUnits[Math.min(kkUnits.length - 1, b - 1)].end;
      rangesPerSent[i] = [{ start: s, end: e, snapshot: full.slice(s, e) }];
    }
  }
  return rangesPerSent;
}

function createSeededParagraph(id, label, clauses) {
  const pParts = [];
  const kkParts = [];
  const enParts = [];
  let kkCursor = 0;
  let enCursor = 0;
  const sentMeta = [];

  clauses.forEach((c) => {
    const pStr = (c.primary !== undefined ? c.primary : (c.kanbun || c.kakikudashi || "")).trim();
    const kkStr = (c.primary !== undefined ? (c.kakikudashi || "") : (c.kanbun ? (c.kakikudashi || "") : "")).trim();
    const enStr = (c.english || "").trim();

    let krBase = null;
    if (kkStr) {
      const s = kkCursor;
      const e = kkCursor + kkStr.length;
      kkParts.push(kkStr);
      kkCursor = e;
      krBase = { start: s, end: e, text: kkStr };
    }

    let er = null;
    if (enStr) {
      if (enParts.length > 0) enCursor += 1;
      const s = enCursor;
      const e = enCursor + enStr.length;
      enParts.push(enStr);
      enCursor = e;
      er = { start: s, end: e, snapshot: enStr };
    }

    if (pStr) {
      pParts.push(pStr);
      const cUnits = splitByMaru(pStr);
      const subKkRanges = krBase ? buildAutoKkRanges(cUnits.length, krBase.text, null) : [];
      for (let i = 0; i < cUnits.length; i++) {
        const kkRanges = (subKkRanges[i] || []).map(r => ({
          start: krBase.start + r.start,
          end: krBase.start + r.end,
          snapshot: r.snapshot
        }));
        sentMeta.push({
          kkRanges,
          enRanges: er ? [{ ...er }] : [],
          notes: i === 0 && c.notes ? JSON.parse(JSON.stringify(c.notes)) : []
        });
      }
    }
  });

  return {
    id,
    label,
    primaryText: pParts.join(""),
    kakikudashiText: kkParts.join(""),
    englishText: enParts.join(" "),
    sentMeta
  };
}

function buildInitialCorpus() {
  return [
    {
      id: "01.01",
      orderIndex: 1,
      folder: "日本霊異記",
      collection: "日本霊異記",
      title: "上巻　序 — Nihon ryōiki, Vol. 1 Preface",
      author: "景戒 Kyōkai (early 9th c., Kōnin era)",
      primaryStyle: "kanbun",
      hasKakikudashi: true,
      bookmarkAfterPara: "p5",
      bookmarkLabel: "Bookmarked",
      metadata: "転記出典：久遠の絆電子本文／やたがらすナビ書き下し文（中川聡 CC BY-SA 4.0）。比較伝本：興福寺本（国宝・上巻のみ）、東海大学桃園文庫蔵本（高野山金剛三昧院本系）。",
      paragraphs: [
        createSeededParagraph("p1", "第1段", [
          {
            kanbun: "原夫內經、外書，諸傳於日本，而興始代，凡有二時，皆自百濟國浮來之。",
            kakikudashi: "原夫（たづねみ）れば、内経（ないきゃう）・外書（げしょ）の日本に伝はりて興り始めし代には、凡（おほよ）そ二つ時有りき。皆、百済（くだら）の国より[[浮べ|浮け]]来りき。",
            english: "When we inquire into the matter, there were, broadly speaking, two periods in which the Inner Scriptures and Outer Writings were transmitted to Japan and first began to flourish. Both came floating over from the kingdom of Paekche."
          },
          {
            kanbun: "輕嶋豐明宮御宇譽田天皇代，外書來之。",
            kakikudashi: "軽嶋（かるしま）の豊明（とよあきら）の宮に宇（あめのした）御（をさ）めたまひし誉田（ほむだ）の天皇（すめらみこと）のみ代に、外書[[来りき|来れり]]。",
            english: "In the reign of Emperor Homuda (Emperor Ōjin), who ruled the realm from the Palace of Toyoakira at Karushima, the Outer Writings arrived."
          },
          {
            kanbun: "磯城金刺宮御宇欽明天皇代，內典來也。",
            kakikudashi: "磯城嶋（しきしま）の金刺（かなざし）の宮に宇（あめのした）御（をさ）めたまひし欽明（きんめい）天皇のみ代に、内典[[来りき|来れり]]。",
            english: "In the reign of Emperor Kinmei, who ruled the realm from the Palace of Kanazashi at Shikishima, the Inner Scriptures arrived."
          },
          {
            kanbun: "然乃學外之者，誹於佛法。",
            kakikudashi: "然れども乃ち外を学ぶる者（ひと）は、仏法を誹（そし）れり。",
            english: "However, soon those who studied the Outer Writings slandered the Buddha Dharma,"
          },
          {
            kanbun: "讀內之者，輕於外典。",
            kakikudashi: "内を読む者は、外典（げてん）を軽（かろ）みせり。",
            english: "while those who read the Inner Scriptures regarded the Outer Writings lightly."
          },
          {
            kanbun: "愚癡之類，懷於迷執，匪信於罪福。",
            kakikudashi: "愚痴（ぐち）の類（ともがら）は、迷執（めいしふ）を懐（うだ）き（て）、罪福を信（まこと）なりとせず。",
            english: "The ignorant cling to deluded attachments and did not believe in karmic retributions and rewards.",
            notes: [
              { text: "Alternative English rendering: 'hold fast to deluded attachments'." }
            ]
          },
          {
            kanbun: "深智之儔，覯於內外，信恐因果。",
            kakikudashi: "深智（じんち）の儔（ともがら）は内外（ないげ）を覯（み）て、信（まこと）として因果を恐る。",
            english: "Those of profound wisdom examined both the inner and the outer, believed them to be true, and feared cause and effect."
          }
        ]),
        createSeededParagraph("p2", "第2段", [
          {
            kanbun: "唯代代天皇，或登高山，頂起悲心，住雨漏殿，撫于庶民。",
            kakikudashi: "唯し、代々の天皇、或いは高き山の頂（いただき）に登りて悲（あはれび）（の心）を起し、雨の漏れる殿（おほとの）に住みて、庶（の）民（おほみたから）を撫（な）でたまひき。",
            english: "As for the emperors of successive generations, some climbed to the summits of high mountains and aroused a heart of compassion, then dwelt in palaces where the rain leaked through and cared for the common people."
          },
          {
            kanbun: "或生而高辨，兼委未事，一聞十訴，一言不漏。",
            kakikudashi: "或いは生れながらにして高弁（かうべん）に、兼ねて未（ゆくさき）（の）事を委（し）り、一たびに十（とたり）の訴（うるたへ）を聞きて一言も漏（ら）したまはず。",
            english: "Some were born with keen discernment and knew beforehand what was yet to come, hearing the petitions of ten persons at once without letting a single word escape."
          },
          {
            kanbun: "生年廿五，受天皇請，說大乘經，所造經疏，長流末代。",
            kakikudashi: "生年二十五にして天皇の請（ねが）を受け（まつり）て、大乗経を[[説きたまひき|説きたまふ]]。造りたまへる経の疏（しょ）は長（とこしへ）に末の代に[[流（つた）はる|流（つた）はれり]]。",
            english: "At the age of twenty-five, he accepted the sovereign's request and expounded the Mahāyāna scriptures; the scriptural commentaries he composed have been transmitted perpetually to the latter age."
          },
          {
            kanbun: "或發弘誓，願敬造佛像，天隨所願，地敞寶藏。",
            kakikudashi: "或いは弘誓（ぐぜい）の願を発し、敬（つつし）みて仏像を造りたまふ。天は願ふ所に随ひ、地は宝蔵を[[敞（あら）はせり|敞（ひら）きたり]]。",
            english: "Some made a great vow and reverently fashioned Buddha images; heaven responded according to their wish, and the earth opened up its treasures."
          },
          {
            kanbun: "亦大僧等，德侔十地，道超二乘。",
            kakikudashi: "亦、大僧等（たち）、徳は十地に侔（ひと）しく、道は二乗よりも[[超ぎたり|超（こ）えたり]]。",
            english: "There were also great monks whose virtue equaled the Ten Stages and whose Path surpassed the Two Vehicles."
          },
          {
            kanbun: "秉智燭以照昏岐，運慈舟而濟溺類，難行苦行，名流遠國。",
            kakikudashi: "智の燭（ともしび）を秉（と）りて昏（くら）き岐（ちまた）を照らし、慈（うつく）しびの船を運びて溺（おぼほ）るる類を済（すく）ひ、[[難行苦行して|難行苦行の名]]、名は遠国（をんごく）にも流はれり。",
            english: "Holding the torch of wisdom, they illuminated the dark crossroads; steering the boat of compassion, they rescued those who were drowning, and through arduous ascetic practices their renown spread even to distant lands."
          },
          {
            kanbun: "今時深智人，神功亦罕測。",
            kakikudashi: "今時（いま）の深智の人、神功（じんこう）も亦測（たばか）り罕（がた）し。",
            english: "Even for people of profound wisdom in the present age, their miraculous deeds are difficult to fathom."
          }
        ]),
        createSeededParagraph("p3", "第3段", [
          {
            kanbun: "於是，諾樂藥師寺沙門景戒，熟瞰世人也。{{才|底本「才」、異文「方」}}好鄙行，翹利養貪財物，過磁石於舉鐵山以噓鐵，欲他分惜己物，甚流頭於粉粟粒以啖糠。",
            kakikudashi: "是（ここ）に諾楽の薬師寺の沙門景戒、熟（つらつら）世の人を瞰（み）る（とき）に、[[才好くして鄙（とひと）なる行（わざ）あり|方（まさ）に鄙なる行を好めり]]。利養を[[翹（のぞ）み|翹（くはた）て]]、財物を貪（むさぼ）ること、磁石（じしやく）の鉄（くろがね）の山を挙（こ）して、鉄を嘘（す）ふよりも[[過ぎたり|過ぐ]]。他（ひと）の分を欲（ねが）ひ、己（おの）が物を惜（おし）むこと、流頭（るず）の粟（あは）の粒（つび）を粉（くだ）きて、以て糠（ぬか）を啖（は）むよりも甚（はなは）だし。",
            english: "Hereupon I, Kyōkai, a śramaṇa of Yakushiji in Nara, carefully observed the people of the world and found that although they possess ability, they delight in base conduct. Their longing for profit and greed for wealth exceed even a lodestone raising an iron mountain and drawing iron to itself; their desire for others' portions and reluctance to part with their own are more extreme than grinding millet grains in a mill only to eat the bran."
          },
          {
            kanbun: "或貪寺物，生犢償債。或誹法僧，現身被災。或殉道積行，而現得驗。或深信修善，以生霑祜。",
            kakikudashi: "或いは寺の[[物|者]]を貪り、犢（うしのこ）に生れて債（もののかひ）を償（つくの）ふ。或いは法・僧を誹（そし）りて現身（げんしん）に災（わざわ）ひを被（かがふ）る。或いは道を殉（もと）め行を積（つ）みて、[[現（げん）|現（うつつ）]]に[[験（しるし）|験（げん）]]を得たり。或いは深く[[信じて|信け]]善を修（おさ）め、以て生きながら祜（さいはひ）に霑（うる）ふ。",
            english: "Some, having coveted temple property, are reborn as calves to repay their debts; some, having slandered the Dharma and the Saṃgha, suffer calamity in their present lives; some pursue the Way and obtain miraculous efficacy in reality; some believe deeply and cultivate goodness, receiving blessings while still alive."
          },
          {
            kanbun: "善惡之報，如影隨形。苦樂之響，如谷應音。見聞之者，甫驚怪，忘一卓之間。漸愧之者，倏悸惕，{{忩|諸本「忩」（いそぐ） vs 異読「怠」（おこたる）}}起避之頃。匪呈善惡之狀，何以直於曲執而定是非。叵示因果之報，何由改於惡心而修善道乎。",
            kakikudashi: "善悪の報（むくい）は、影の形に随（したが）ふが如し。苦楽（くらく）の響（ひびき）は、谷の音（こゑ）に応（こた）ふるが如し。見聞（みき）きする者は、[[甫（はじめて）|甫（すなはち）]]驚き怪（あや）しび、[[一卓（いったく）|一卓（たちまち）]]の内（うち）を忘（わす）る。慚愧（ざんき）する者は、倐（たちまち）に悸（こころつご）きし惕（いた）み、起（た）ち避（さ）る頃を[[忩（いそ）ぐ|怠（おこた）る]]。善悪の状（さま）を呈（あらは）すにあらずは、何を以てか、曲執（きょくしゅう）を直して是非を定めむ。因果の報を示すにあらずは、何に由りてか、悪心を改めて善道を修めむ。",
            english: "The recompense of good and evil is like a shadow following a form, and the resonance of suffering and happiness is like an echo answering a sound in a valley. Those who see or hear such things are astonished at first, yet forget them within a single meal; those who feel shame and remorse, though alarmed at heart, neglect it as soon as they rise and withdraw. Unless the circumstances of good and evil are presented, how can crooked attachments be straightened? Unless the recompense of cause and effect is demonstrated, how can an evil mind be corrected and the good path cultivated?"
          }
        ]),
        createSeededParagraph("p4", "第4段", [
          {
            kanbun: "昔漢地造『冥報記』，大唐國作『般若驗記』。何唯慎乎他國傳錄，弗信恐乎自土奇事。",
            kakikudashi: "昔、漢地にして冥報記（みょうほうき）を造り、大唐国（だいたうこく）にして般若験記を作りき。何ぞ、唯し他国の伝録をのみ慎（つつし）みて、自土の奇事（きじ）を[[信じ|信け]]恐りざらむや。",
            english: "Long ago, on the continent, the Mingbaoji was compiled, and in the Great Tang dynasty, the Bore yanji was composed. Why should we heed only the transmitted records of foreign lands and fail to believe and stand in awe of the extraordinary events of our own land?"
          },
          {
            kanbun: "粵起自矚之，不得忍寢。居心思之，不能默然。故聊注側聞，號曰『日本國現報善惡靈異記』。作上、中、下參卷，以流季葉。",
            kakikudashi: "粤（ここ）に起ちて自ら之を矚（み）るに、忍（しの）び寝むること得ず。[[居て心に思ふに|心に居（お）きて思ふに]]、黙然（もだ）ること能はず。故（かれ）、聊（いささ）かに側（ほのか）に聞けることを注し、号（なづ）けて日本国現報善悪霊異記と曰ふ。上・中・下の参巻と作（な）し、以て季（すゑ）の葉（よ）に流（つた）ふ。",
            english: "Thereupon, rising and beholding these events myself, I could not bear to let them sleep; pondering them in my heart, I could not remain silent. Therefore, I have recorded a few things heard incidentally and entitled the work Nihonkoku genpō zen'aku ryōiki, making it into three fascicles—upper, middle, and lower—so that it may flow down to latter generations."
          }
        ]),
        createSeededParagraph("p5", "第5段", [
          {
            kanbun: "然景戒稟性不儒，濁意難澄。",
            kakikudashi: "然れども景戒性を稟（う）くること儒（さか）しくあらず、濁（にご）れる意（こころ）澄（す）そ難し。",
            english: "Yet I, Kyōkai, was not endowed with an intelligent nature, and it is difficult to clarify my clouded mind."
          },
          {
            kanbun: "坎井之識，久迷太方。",
            kakikudashi: "坎井（かんせい）の識、久しき太方に迷ふ。",
            english: "With the understanding of one who looks up from the bottom of a well, I have long remained confused about the Great Principle.",
            notes: [
              { text: "Zhuangzi 莊子 (Qiushui 秋水): 坎井之蛙 ('frog in a caved-in well') vs. 大方之家." }
            ]
          },
          {
            kanbun: "能功所雕，淺工加{{刀|興福寺本・諸本：「刀」 vs 別案：「力」}}。",
            kakikudashi: "能功（のうこう）の雕（ゑ）れる所に、浅工（せんこう）にして[[刀（かたな）|力（ちから）]]を加ふ。",
            english: "Where a skilled craftsman has carved, I, an unskilled one, add my knife."
          },
          {
            kanbun: "恐{{寒|興福寺本：「寒」／草書「足」偏による「蹇」（蹇鈍）の誤読案／国書DB高野山金剛三昧院本翻刻：「塞」}}心{{貽|諸本：「貽」 vs 異読案：「胎」（木胎・瓷胎＝基礎骨格）}}患於傷手，此亦崐山之一礫。",
            kakikudashi: "恐り寒心（かんしん）すらくは、患（うれひ）を手を傷（そこな）ふに貽（いた）らむ。此れも亦昆山（こんざん）の一つの磔（たびいし）なり。",
            english: "Fearfully and with a trembling heart, I worry that I may bring upon myself the misfortune of injuring my hand—yet this too is a single pebble from Mount Kunlun.",
            notes: [
              { text: "《抱朴子·暢玄》：「舍繩墨而助傷手之工」(cf. Laozi 74 代大匠斲希有不傷其手矣). For 寒心: 《梁書·武帝紀下》：「聯寒心消志，爲日久矣」." },
              { text: "Hypotheses on 恐寒心貽患於傷手: (1) 恐寒心，貽患於傷手; (2) 心胎 ('core substrate'); (3) Paleographic 蹇 vs. Kongō Sanmai-in 塞." }
            ]
          },
          {
            kanbun: "但以口說不詳，忘遺多矣。不昇貪善之至，慓示濫竽之業。後生賢者，幸勿嗤嗤焉。祈覽奇記者，卻邪入正，諸惡莫作，諸善奉行。諾樂右京藥師寺沙門　景戒　錄。",
            kakikudashi: "但し、口説すること詳（あきら）かならぬを以て、忘れ遺（のこ）すこと多くあらむ。善を[[貪（ねが）ふ|貪（むさぼ）ふ]]ことの至りに昇へず、濫竽（らんう）の業（わざ）を示さむことを慄（おそ）る。後生の賢者、幸（むが）しくも塏（あざけ）り嗤（わら）ふことに勿れ。祈（ねが）はくは奇記を覧（み）む者、邪（じゃ）を却（しりぞ）けて正に入れ。[[諸悪莫作（しょあくまくさ）、諸善奉行（しょぜんぶぎょう）|諸（もろもろ）の悪をなすことなかれ、諸の善を奉行（おこな）へ]]。諾楽（なら）の右京（うきゃう）の薬師寺（やくしじ）の沙門（しゃもん）景戒（きゃうかい）録（しる）す。",
            english: "Still, because the oral accounts are not detailed, much has probably been forgotten and omitted. Unable to restrain my ardent desire for goodness, I fear that I may merely display the feat of an impostor among the reed-pipe players. May the wise of later generations refrain from mocking me, and may those who read this record step away from what is deviant and enter what is correct: Commit no evil; practice every good. Recorded by the śramaṇa Kyōkai of Yakushiji in the Right Capital of Nara."
          }
        ])
      ]
    },
    {
      id: "01.02",
      orderIndex: 2,
      folder: "日本霊異記",
      collection: "日本霊異記",
      title: "中巻　序 — Nihon ryōiki, Vol. 2 Preface",
      author: "景戒 Kyōkai (early 9th c.)",
      primaryStyle: "kanbun",
      hasKakikudashi: true,
      bookmarkAfterPara: "m2",
      bookmarkLabel: "Translated",
      metadata: "比較伝本：来迎院本（約38字の破損欠落あり）、真福寺本模本（不忍文庫本、「情惷憨心」より残存）、狩谷棭斎『考証日本霊異記』。",
      paragraphs: [
        createSeededParagraph("m1", "第1段", [
          {
            kanbun: "竊視歷代，自宣化天皇以往，隨外道憑卜者。自欽明天皇也後，敬三寶信正教。然或皇臣燒寺流佛像，或皇臣建寺弘佛法。",
            kakikudashi: "[[窃（ひそか）に歴（へ）たるみ代を視（み）るに|ひそかにおもひ見れば、二つの御代あり]]。宣化（せんくわ）天皇より以往（さき）は、外道（げだう）に随（したが）ひて、卜者（かみなぎ）にたのみたまへり。欽明（きんめい）天皇より後（のち）は、三宝を敬（ゐやま）ひて、正教を信じたまへり。然れども、或るは皇臣（わうしん）にして寺を焼き仏像を流しき。或るは皇臣にして寺を建て仏法を弘めき。",
            english: "On humbly looking over the successive reigns, before Emperor Senka the sovereigns followed non-Buddhist ways and relied upon diviners; from Emperor Kinmei onward, they revered the Three Treasures and believed in the True Teaching. Yet some imperial subjects burned temples and cast away Buddha images, while others built temples and propagated the Buddha Dharma."
          },
          {
            kanbun: "之中，勝寶應真聖武太上天皇，尤造大佛，長紹法種，剃頭髮，著袈裟，受戒修善，以正治民。慈及動植，德秀千古。得一撫運，居上三靈。由此福德，飛空之螯，咋芝草葺寺。走地之蟻，搆金沙建塔。法幢高豎而，蟠足遂八方。惠船輕汎，而帆影扇九天。瑞應之華競而開國邑，善惡之報現而示吉凶。故號稱勝寶應真聖武太上天皇焉。",
            kakikudashi: "これが中に、勝宝応真聖武大上（しようほうおうしんしやうむだいじやう）天皇は、尤（すぐ）れて大仏を造り、長（とこしへ）に法種（ほふしゆ）を紹（つ）ぎ、ひげ髪（かみ）を剃（そ）り、袈裟（けさ）を著（き）、戒を受け善を修し、正を[[以（も）て|もちて]]民を治めたまひき。慈（うつくし）びは動植にも及び、徳は千古にも秀（すぐ）れたまへり。一を得て運を撫（な）で、三霊に居上（のぼ）りたまへり。此（こ）の福徳に由（よ）りて、空を飛ぶむしも、芝草（しさう）を咋（く）ひて寺を葺（ふ）けり。地を走る蟻（あり）も、金沙（こんさ）をかまへて塔を建てたり。法幢（はふどう）は高く堅（た）ちて、蟠足（はんそく）は八方にひらめけり。恵船（ゑせん）は軽く汎（うか）びて、帆影は九天に扇（あふ）げり。瑞応（ずいおう）の華は競（きほ）ひて国邑（こくいふ）に開けり。善悪の報（むくい）は現にして吉凶を示せり。故（ゆゑ）に、み号（な）を勝宝応真聖武大上天皇と称（ほ）めたてまつる。",
            english: "Among them, Retired Emperor Shōhō Ōjin Shōmu made the Great Buddha, shaved his hair, donned the monastic robe, and governed the people by what is right. His compassion extended to creatures and plants, and by this merit flying insects thatched temples with fragrant grass while ants built stupas of golden sand. Banners of the Dharma stood high, boats of beneficence floated gently, flowers of auspicious response bloomed across the realm, and the recompense of good and evil showed good and ill fortune—therefore he was acclaimed as Retired Emperor Shōhō Ōjin Shōmu."
          }
        ]),
        createSeededParagraph("m2", "第2段", [
          {
            kanbun: "唯以是天皇代所錄善惡表多數者，由聖皇德顯世最多。漏事不顧，今隨所聞，且載且覆。搜惟於心，途易{{□□□□□□□□□□□□尤明□□□□□□□□□□□富□□|来迎院所蔵写本に破損があり、約三十八字欠落}}之者鐵杖加身。好善之者，金珠裝鉢。譬如擯之向依，遷之避斥，加也損減，除也滿益。流頭食糠米明捨寶，許由繞耳，巢父引牛，豈異此意歟。",
            kakikudashi: "唯（ひと）り以（おもひみれ）ば、是（こ）の天皇（すめらみこと）のみ代に録（しる）す所の善悪の表（しるし）は、多数（あまた）なりと者（い）へり。聖皇（ひじりのみかど）の[[徳顕（あきら）かなるに由りて、事は最も多し|徳によりて、顕（あらは）れし事最も多し]]。[[事を漏（もら）すを顧（かえり）みずして|漏らせる事多しといへども]]、今聞く所に随（したが）ひて、[[且（か）つは載せ、且つは覆（こぼ）す|且（しまら）く載すらくのみ]]。[[心に捜（あなぐ）り惟忖（おもひはか）るに|覆（かへ）し搜り心に惟忖るに]]、（来迎院本破損・約三十八字略）（悪を好む）人は、鉄（くろがね）の杖（つえ）身に加はる。善を好む者（ひと）には、[[金珠（こんしゆ）の装鉢あり|金珠もて鉢を装（かざ）る]]。譬如（たとへ）ば、[[之を擯（しりぞ）くれば向（むか）ひ依り、之をひけば避け斥（しりぞ）き|押せば向ひ依り、ひけばさり斥き]]、加ふれば[[損減し|損（うしな）ひ減じ]]、除（のぞ）けば満ち益（まさ）るがごとし。流頭の糠（ぬか）を食（くら）ひ、米明の宝を捨て、許由（きよいう）の耳を繞（かく）み、巣父（さうほ）の牛を引くこと、豈此（あにこれ）が意に異（ことな）らむや。",
            english: "So many good and bad signs were recorded in this reign because the sage emperor manifested abundant merits. Following what I have heard, I record some and omit others. Searching within my mind . . . [thirty-eight characters lost in manuscript] . . . those who delight in evil have iron staffs laid upon their bodies, while for those who delight in good, golden pearls adorn their bowls. Push it away and it draws near; pull it and it recedes; add to it and it diminishes; remove from it and it increases. While some eat bran from the mill, Zhu Ming gave away his treasure, Xu You washed his ears, and Chaofu led away his ox—how could these differ from this principle?"
          }
        ])
      ]
    },
    {
      id: "01.03",
      orderIndex: 3,
      folder: "日本霊異記",
      collection: "日本霊異記",
      title: "下巻　序 — Nihon ryōiki, Vol. 3 Preface",
      author: "景戒 Kyōkai (early 9th c.)",
      primaryStyle: "kanbun",
      hasKakikudashi: false,
      bookmarkAfterPara: null,
      bookmarkLabel: "",
      metadata: "Kanbun source: Izumoji Osamu, ed., Nihon ryōiki 日本霊異記, Shin Nihon koten bungaku taikei 新日本古典文学大系 30 (Tōkyō: Iwanami Shoten, 1996; ISBN 978-4-00-240030-3). 比較伝本：前田家本、真福寺本日本霊異記（不忍文庫本・鎌倉時代初期写の忠実な模本）。",
      paragraphs: [
        createSeededParagraph("l1", "第1段", [
          {
            primary: "諾楽右京薬師寺沙門景戒録。夫善悪因果者，著於内経。吉凶得失，載諸外典。今探是賢劫釈迦一代教文，有三時。一，正法五百年。二，像法千年。三，末法万年。自仏涅槃以来，迄于延暦六年歳次丁卯，而逕一千七百廿二年。過正像二，而入末法。然日本従仏法伝適以還，迄于延暦六年，而逕二百卅六歳也。",
            kakikudashi: "",
            english: ""
          }
        ]),
        createSeededParagraph("l2", "第2段", [
          {
            primary: "夫花咲無声，鶏鳴無涙。観代，修善之者，若石峯花。作悪之者，似土山毛。匪繕因果作罪，嗜名利殺生，疑善根悪種。以比無目之人履虎尾，叵失之兮。託鬼之人抱毒蛇，莫朽之兮。悪報遄来，如水鏡向之即現。幸力颮被，如谷響喚之必応。現報若之，烏人不慎乎。此生空過，後悔無益。暫爾身，詎眉存之。泛爾命，孰常恃之。既入末劫，何弗仂矣。噫矜言側，那免劫災。唯資施衆僧一搏食，於修善之福，而不逢当来飢饉之災苦。頼持一日不殺戒，於行道之力，而不値末劫刀兵之怨害。",
            kakikudashi: "",
            english: ""
          }
        ]),
        createSeededParagraph("l3", "第3段", [
          {
            primary: "昔有一比丘，住山坐禅。毎斎食時，折飯施烏。々常啄効，毎日来候。比丘斎食訖後，嚼楊枝，嗽口洒手，把礫而翫。烏居籬外。時彼比丘，不瞪居烏，投礫中烏。々頭破飛，即死生猪。々住其山。彼猪至於比丘室上，頽石求食，石径下中比丘而死。猪不思賊，石自来殺。無記作罪，無記報怨。何況乎，発悪心殺，無彼怨報歟。",
            kakikudashi: "",
            english: ""
          }
        ]),
        createSeededParagraph("l4", "第4段", [
          {
            primary: "殖悪之因，報怨之果，是吾迷心。作於福因，而鑑菩提，是我寤懐。羊僧景戒，所学者，未得天台智者之問術。所悟者，未得神人弁者之答術。是猶以螺酌海因管窺天者矣。匪伝燈之良匠，而強訂睠斯事。剋轍浄刹，奔心覚路。遠愧前非，長祈後善。注奇異事，爾言提流。授手欲勧，濡足欲導。庶掃地共生西方極楽。傾巣同住天上宝堂者矣。",
            kakikudashi: "",
            english: ""
          }
        ])
      ]
    },
    {
      id: "02.01",
      orderIndex: 4,
      folder: "三宝絵",
      collection: "三宝絵",
      title: "総序 (抜粋) — Sanbōe, General Preface",
      author: "源為憲 Minamoto no Tamenori (984)",
      primaryStyle: "wabun",
      hasKakikudashi: false,
      bookmarkAfterPara: null,
      bookmarkLabel: "",
      metadata: "底本：東寺観智院本（電子校訂：中川聡 CC BY-SA 4.0）。",
      paragraphs: [
        createSeededParagraph("sb1", "冒頭段", [
          {
            primary: "古（いにしへ）の人の云へることあり。「身を観ずれば岸の額に根を離れたる草。命を論ずれば江の辺（ほとり）に繋がざる船」と。また、「世の中を何に譬（たと）へむ朝まだき漕ぎ行く船の跡の白浪」と云へり。",
            english: "People of antiquity had a saying: 'When we contemplate the body, it is like grass uprooted upon the brow of a cliff; when we consider life, it is like an untethered boat beside an inlet.' And again: 'To what shall I liken this world? White waves in the wake of a boat rowing out at break of day.'"
          },
          {
            primary: "また物語と云ひて、女の御心をやる物なり。おほあらきのもりの草よりも繁く、{{荒磯海（ありそみ）|底本「アリソミ」に「有ソ海」と傍書}}の浜の真砂（まさご）よりも多かれど、木・草・山・川・鳥・獣・魚・虫など名付けたるは、もの言はぬ物にものを言はせ、情けなき物に情けを付けたるは、ただ海（あま）の浮木（うきぎ）の浮かべたることをのみいひながし、沢の{{真菰（まこも）|底本「末己毛」に「間薦」と傍書}}の誠（まこと）となる詞（ことば）をば結び置かず。",
            english: "Then too there are the so-called tales (monogatari), which divert women's hearts. Though thicker than the grasses of Ōaraki Forest and more numerous than grains of sand along a rocky shore, they assign speech to mute trees, plants, mountains, rivers, birds, beasts, fish, and insects, and endow insentient things with feeling—pouring forth floating words like driftwood on the sea without binding together phrases of genuine truth."
          }
        ])
      ]
    }
  ];
}
