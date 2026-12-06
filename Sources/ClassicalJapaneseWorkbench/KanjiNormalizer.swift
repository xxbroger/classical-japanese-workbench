import Foundation

/// Normalizes premodern / traditional Japanese orthography (旧字体, 異体字, CJK Compatibility
/// Ideographs, variation selectors, katakana, and historical kana) for dictionary lookup fallback
/// without ever mutating the user's original text.
enum KanjiNormalizer {

    /// Comprehensive 旧字体 / 異体字 → 新字体 mapping (Jōyō + Jinmeiyō + common Buddhist/kanbun variants).
    static let kyujitaiToShinjitai: [Character: Character] = [
        // ア行
        "亞": "亜", "惡": "悪", "壓": "圧", "圍": "囲", "爲": "為", "醫": "医",
        "壹": "壱", "稻": "稲", "飮": "飲", "隱": "隠", "營": "営", "榮": "栄",
        "衞": "衛", "驛": "駅", "悅": "悦", "閱": "閲", "圓": "円", "緣": "縁",
        "艷": "艶", "鹽": "塩", "奧": "奥", "應": "応", "橫": "横", "歐": "欧",
        "毆": "殴", "黃": "黄", "溫": "温", "穩": "穏", "焰": "炎", "燄": "炎",
        // カ行
        "假": "仮", "價": "価", "畫": "画", "會": "会", "壞": "壊", "懷": "懐",
        "繪": "絵", "擴": "拡", "殼": "殻", "覺": "覚", "學": "学", "嶽": "岳",
        "樂": "楽", "勸": "勧", "卷": "巻", "歡": "歓", "罐": "缶", "觀": "観",
        "關": "関", "陷": "陥", "顏": "顔", "歸": "帰", "氣": "気", "龜": "亀",
        "僞": "偽", "戲": "戯", "犧": "犠", "舊": "旧", "據": "拠", "擧": "挙",
        "虛": "虚", "峽": "峡", "挾": "挟", "狹": "狭", "鄕": "郷", "曉": "暁",
        "區": "区", "驅": "駆", "勳": "勲", "薰": "薫", "徑": "径", "惠": "恵",
        "溪": "渓", "經": "経", "繼": "継", "莖": "茎", "螢": "蛍", "輕": "軽",
        "鷄": "鶏", "雞": "鶏", "藝": "芸", "擊": "撃", "缺": "欠", "儉": "倹",
        "劍": "剣", "劔": "剣", "圈": "圏", "檢": "検", "權": "権", "獻": "献",
        "縣": "県", "險": "険", "顯": "顕", "驗": "験", "嚴": "厳", "效": "効",
        "廣": "広", "恆": "恒", "鑛": "鉱", "號": "号", "國": "国", "黑": "黒",
        "旣": "既", "敎": "教", "恠": "怪", "屆": "届",
        // サ行
        "碎": "砕", "濟": "済", "齋": "斎", "劑": "剤", "櫻": "桜", "雜": "雑",
        "參": "参", "慘": "惨", "棧": "桟", "蠶": "蚕", "贊": "賛", "讚": "賛",
        "殘": "残", "絲": "糸", "齒": "歯", "兒": "児", "辭": "辞", "濕": "湿",
        "實": "実", "寫": "写", "釋": "釈", "壽": "寿", "收": "収", "從": "従",
        "澁": "渋", "獸": "獣", "縱": "縦", "肅": "粛", "處": "処", "敍": "叙",
        "敘": "叙", "將": "将", "稱": "称", "燒": "焼", "證": "証", "乘": "乗",
        "剩": "剰", "壤": "壌", "孃": "嬢", "條": "条", "淨": "浄", "狀": "状",
        "疊": "畳", "讓": "譲", "釀": "醸", "囑": "嘱", "觸": "触", "寢": "寝",
        "愼": "慎", "晉": "晋", "眞": "真", "盡": "尽", "圖": "図", "粹": "粋",
        "醉": "酔", "穗": "穂", "隨": "随", "髓": "髄", "數": "数", "樞": "枢",
        "瀨": "瀬", "聲": "声", "靜": "静", "齊": "斉", "攝": "摂", "竊": "窃",
        "專": "専", "戰": "戦", "淺": "浅", "潛": "潜", "纖": "繊", "踐": "践",
        "錢": "銭", "禪": "禅", "雙": "双", "壯": "壮", "搜": "捜", "插": "挿",
        "巢": "巣", "爭": "争", "瘦": "痩", "總": "総", "莊": "荘", "裝": "装",
        "騷": "騒", "增": "増", "憎": "憎", "臟": "臓", "藏": "蔵", "屬": "属",
        "續": "続", "舍": "舎", "咒": "呪", "聰": "聡",
        // タ行
        "墮": "堕", "體": "体", "對": "対", "帶": "帯", "滯": "滞", "臺": "台",
        "瀧": "滝", "擇": "択", "澤": "沢", "單": "単", "擔": "担", "膽": "胆",
        "團": "団", "彈": "弾", "斷": "断", "癡": "痴", "遲": "遅", "晝": "昼",
        "蟲": "虫", "鑄": "鋳", "廳": "庁", "徵": "徴", "聽": "聴", "鎭": "鎮",
        "遞": "逓", "鐵": "鉄", "轉": "転", "點": "点", "傳": "伝", "黨": "党",
        "盜": "盗", "燈": "灯", "當": "当", "鬪": "闘", "獨": "独", "讀": "読",
        "德": "徳", "敕": "勅", "顚": "顛",
        // ナ・ハ行
        "繩": "縄", "貳": "弐", "惱": "悩", "腦": "脳", "霸": "覇", "廢": "廃",
        "拜": "拝", "賣": "売", "麥": "麦", "發": "発", "髮": "髪", "拔": "抜",
        "蠻": "蛮", "祕": "秘", "濱": "浜", "拂": "払", "佛": "仏", "變": "変",
        "邊": "辺", "辨": "弁", "瓣": "弁", "辯": "弁", "舖": "舗", "步": "歩",
        "寶": "宝", "豐": "豊", "沒": "没", "飜": "翻", "晚": "晩", "戶": "戸",
        "每": "毎", "戾": "戻", "竝": "並",
        // マ・ヤ・ラ・ワ行
        "萬": "万", "滿": "満", "默": "黙", "彌": "弥", "藥": "薬", "譯": "訳",
        "豫": "予", "餘": "余", "與": "与", "譽": "誉", "搖": "揺", "樣": "様",
        "謠": "謡", "來": "来", "賴": "頼", "亂": "乱", "覽": "覧", "畧": "略",
        "龍": "竜", "兩": "両", "獵": "猟", "綠": "緑", "淚": "涙", "壘": "塁",
        "勵": "励", "禮": "礼", "隸": "隷", "靈": "霊", "齡": "齢", "戀": "恋",
        "爐": "炉", "勞": "労", "樓": "楼", "祿": "禄", "錄": "録", "灣": "湾",
        "曆": "暦", "裡": "裏", "弌": "一", "弍": "二",
        // Common compatibility / variant glyphs not always caught by NFKC
        "﨑": "崎", "髙": "高", "邉": "辺", "濵": "浜"
    ]

    /// Strip Unicode variation selectors (VS1..VS16, IVS) and normalize CJK Compatibility Ideographs.
    static func normalizeCompatibility(_ input: String) -> String {
        var out = ""
        out.reserveCapacity(input.count)
        for scalar in input.unicodeScalars {
            let v = scalar.value
            // Skip Variation Selectors & Ideographic Variation Selectors
            if (v >= 0xFE00 && v <= 0xFE0F) || (v >= 0xE0100 && v <= 0xE01EF) {
                continue
            }
            // Normalize CJK Compatibility Ideographs (e.g. 神->神, 福->福, 祖->祖)
            if (v >= 0xF900 && v <= 0xFAFF) || (v >= 0x2F800 && v <= 0x2FA1F) {
                let s = String(scalar).precomposedStringWithCompatibilityMapping
                out.append(s)
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    /// Convert 旧字体 / 異体字 / CJK Compatibility Ideographs to modern 新字体.
    static func toShinjitai(_ input: String) -> String {
        let compat = normalizeCompatibility(input)
        var out = ""
        out.reserveCapacity(compat.count)
        for ch in compat {
            if let mapped = kyujitaiToShinjitai[ch] {
                out.append(mapped)
            } else {
                out.append(ch)
            }
        }
        return out
    }

    /// Convert Katakana (ァ..ヶ) to Hiragana (ぁ..ゖ) for kana fallback lookups.
    static func katakanaToHiragana(_ input: String) -> String {
        var out = ""
        out.reserveCapacity(input.count)
        for scalar in input.unicodeScalars {
            let v = scalar.value
            if v >= 0x30A1 && v <= 0x30F6, let hira = UnicodeScalar(v - 0x60) {
                out.unicodeScalars.append(hira)
            } else if v == 0x30F0 { // ヰ -> い
                out.append("い")
            } else if v == 0x30F1 { // ヱ -> え
                out.append("え")
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    /// Convert common historical kana orthography (歴史的仮名遣い) to modern kana for fallback lookup.
    static func historicalToModernKana(_ input: String) -> String {
        var s = katakanaToHiragana(input)
        // Common historical kana substitutions
        let pairs: [(String, String)] = [
            ("ゐ", "い"), ("ゑ", "え"),
            ("くわ", "か"), ("ぐわ", "が"),
            ("あう", "おう"), ("かう", "こう"), ("がう", "ごう"),
            ("さう", "そう"), ("ざう", "ぞう"), ("たう", "とう"), ("だう", "どう"),
            ("なう", "のう"), ("はう", "ほう"), ("ばう", "ぼう"), ("ぱう", "ぽう"),
            ("まう", "もう"), ("やう", "よう"), ("らう", "ろう"), ("わう", "おう"),
            ("いう", "ゆう"), ("きう", "きゅう"), ("しう", "しゅう"), ("ちう", "ちゅう"),
            ("にう", "にゅう"), ("ひう", "ひゅう"), ("みう", "みゅう"), ("りう", "りゅう"),
            ("えう", "よう"), ("けう", "きょう"), ("せう", "しょう"), ("てう", "ちょう"),
            ("ねう", "にょう"), ("へう", "ひょう"), ("めう", "みょう"), ("れう", "りょう"),
            ("てふ", "ちょう"), ("けふ", "きょう"), ("せふ", "しょう"), ("ねふ", "にょう")
        ]
        for (old, modern) in pairs {
            if s.contains(old) {
                s = s.replacingOccurrences(of: old, with: modern)
            }
        }
        return s
    }

    /// Ordered, deduplicated lookup candidates:
    /// 1) Exact query
    /// 2) Compatibility-normalized query (if different)
    /// 3) Shinjitai-normalized query (if different)
    /// 4) Katakana→Hiragana (if different)
    /// 5) Historical→Modern kana (if different)
    static func lookupCandidates(for query: String) -> [String] {
        var list: [String] = []
        func appendUnique(_ s: String) {
            if !s.isEmpty && !list.contains(s) {
                list.append(s)
            }
        }
        appendUnique(query)
        let compat = normalizeCompatibility(query)
        appendUnique(compat)
        let shinjitai = toShinjitai(query)
        appendUnique(shinjitai)
        let hira = katakanaToHiragana(shinjitai)
        appendUnique(hira)
        let modernKana = historicalToModernKana(shinjitai)
        appendUnique(modernKana)
        return list
    }
}
