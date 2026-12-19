// 運用引き継ぎ文書(docs/handover.md)の4項目(監視項目・障害時の連絡先・復旧手順・出荷の後の脆弱性の確認)の未記入を検出する
// (標準 第4章 G-7 基準4 の記録 / IMPL-0043・出荷の証跡の集約)。
//
// 純関数である。fs も git も呼ばない(文書と様式の本文は呼び出し側が渡す)。
//
// 機械が確かめるのは、置き場があるか、置き場が空欄または様式(templates/05-handover.md)の初期の文のままでないか、までである。
// 記入が在ることは、完備を意味しない。閾値の妥当性、連絡先へ届くか、復旧手順を実行できるかは確かめない。
// 様式の文を書き換えただけの記載と「未定」「TBD」の類は、記入として通る。完備は出荷判定者が読んで判定する。
// 限界: 初期の文の集合は様式の全体のセルと行から作るため、様式の別の節に出る語（例: 節3 のセルの「起動」）だけを書いた行は、未記入に数える。
//   様式の白紙の写しの「エスカレーション順序: ...」の「...」は、記入に数える。
//   「エスカレーション」だけを含む見出しは、連絡先の置き場として読まない(別の目的の節の記入で、白紙の連絡先が記入ありになるため)。エスカレーション順序の行は、連絡先の節の中で読む。
//
// 置き場は見出しの語で引く(階層は問わない)。
//   監視項目       「監視」を含む見出しの節
//   障害時の連絡先 「障害時の連絡先」「障害時連絡先」「緊急連絡先」「障害発生時の連絡先」「障害時の連絡体制」のいずれかを含む見出しの節
//   復旧手順       「復旧手順」を含む見出しの節、または先頭のセルが「切り戻し」の表の行
//   出荷の後の脆弱性の確認 「出荷の後に公表された脆弱性」で始まる行(どの節でもよい。箇条書き・表の行も可)。値は、コロンの後と、
//                  より深く字下げした行、空行を挟まずに続く文から読む。これらの行は、監視項目などほかの項目の記入に数えない
//                  限界: 欄の後に空行を挟んで書いた文は、値に数えず、その節の記入に数える。空の欄のすぐ下に空行なしで書いた文は、値に数える
// 見出しを改めた文書(例: 「監視」を含まない見出し)は、置き場が無いものとして扱う。

export const HANDOVER_ITEMS = [
  { id: 'monitoring', label: '監視項目', heading: '「監視」を含む見出し', test: (h) => h.includes('監視') },
  { id: 'contacts', label: '障害時の連絡先', heading: '「障害時の連絡先」(「障害時連絡先」「緊急連絡先」「障害発生時の連絡先」「障害時の連絡体制」も読む)を含む見出し', test: (h) => /障害時の?連絡先|緊急連絡先|障害発生時の連絡先|障害時の連絡体制/.test(h) },
  { id: 'recovery', label: '復旧手順', heading: '「復旧手順」を含む見出し、または先頭のセルが「切り戻し」の表の行', test: (h) => h.includes('復旧手順') },
  { id: 'vulnerability', label: '出荷の後の脆弱性の確認', heading: '「- 出荷の後に公表された脆弱性」で始まる行', test: () => false },
];

const VULNERABILITY = /^出荷の?後に公表された脆弱性/;
/** 字下げの深さ(タブは 4) */
const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
/**
 * 出荷の後の脆弱性の確認の行なら、その値(欄名の後)を返す。行でなければ null。
 * 箇条書き・番号・チェック欄・引用・強調の記号の有無によらない。欄名の括弧の中のコロンは、値の始まりに数えない。
 */
const vulnerabilityValue = (l) => {
  const t = l.normalize('NFKC').trim().replace(/^(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/, '').replace(/[*_`]/g, '');
  if (!VULNERABILITY.test(t)) return null;
  const rest = t.replace(VULNERABILITY, '');
  const m = rest.match(/^(?:\([^()]*\)|[^:(])*:(.*)$/);
  if (m) return m[1].trim();
  // コロンの無い行は欄名とみなす。確かめる・確かめない・使われないを言い切る文だけを値に数える(例: 「…は、確かめない」)
  return /^[はを].*(?:確かめない|使われない|[がはで].*確かめる)。?$/.test(rest) ? rest.trim() : '';
};

const stripComments = (text) => String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');

/** 比べるための正規化。NFKC・強調と引用の記号・先頭の箇条書きの記号・空白を除く */
const norm = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, '');

/** 記入に数えない値: 空、ダッシュだけ、全体が <…> の形 */
const isBlank = (s) => {
  const n = norm(s);
  return n === '' || /^[-–—―ー]+$/.test(n) || /^<[^<>]*>$/.test(n);
};

const isTableLine = (l) => /^\s*\|/.test(l);
const isSeparator = (l) => /^[\s|:\-–—]+$/.test(l);
const cellsOf = (l) => {
  const t = l.trim().replace(/^\|/, '').replace(/\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim());
};
/** 「- 欄名:」だけで値が空の箇条書き */
const isLabelOnly = (l) => /^\s*(?:[-*+]|\d+[.)])\s+[^::]*[::]\s*$/.test(l.normalize('NFKC'));

/**
 * 本文を節と行へ分ける。戻りの sections は { heading, rows } の配列。rows は { cells, table } の配列。
 * 表の見出し行と区切り行は含めない。表でない行は cells に1要素(その行)を持つ。
 */
function parse(text) {
  const sections = [{ heading: '', rows: [] }];
  const lines = stripComments(text).replace(/\r\n/g, '\n').split('\n');
  let vulnerability = null; // 出荷の後の脆弱性の確認の欄の中にいる間、欄の字下げの深さを持つ
  let inTable = 0; // 0: 表の外、1: 見出し行の後、2: 本体
  for (const line of lines) {
    const h = line.match(/^#{1,6}[ \t]+(.*?)[ \t]*$/);
    const value = h || isTableLine(line) ? null : vulnerabilityValue(line);
    if (value !== null) vulnerability = { indent: indentOf(line), next: true };
    else if (vulnerability && line.trim()) {
      // 値の続き: 欄より深く字下げした行と、空行を挟まずに続く地の文。表・見出し・同じ深さの箇条書きで終わる
      const deeper = indentOf(line) > vulnerability.indent;
      const plain = vulnerability.next && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line);
      if (h || isTableLine(line) || !(deeper || plain)) vulnerability = null;
    } else if (vulnerability) vulnerability.next = false;
    if (vulnerability) {
      if (line.trim()) sections[sections.length - 1].rows.push({ cells: [value ?? line.trim()], table: false, vulnerability: true });
      inTable = 0;
      continue;
    }
    if (h) {
      sections.push({ heading: h[1].normalize('NFKC'), rows: [] });
      inTable = 0;
      continue;
    }
    const cur = sections[sections.length - 1];
    if (isTableLine(line)) {
      if (inTable === 0) {
        inTable = 1; // 見出し行
        continue;
      }
      if (inTable === 1) {
        inTable = 2;
        if (isSeparator(line)) continue;
      }
      const cells = cellsOf(line);
      if (vulnerabilityValue(cells[0]) !== null) cur.rows.push({ cells: cells.slice(1), table: true, vulnerability: true });
      else cur.rows.push({ cells, table: true });
      continue;
    }
    inTable = 0;
    if (!line.trim()) continue;
    cur.rows.push({ cells: [line.trim()], table: false });
  }
  return sections;
}

/** 様式の初期の文の集合(全セルと表の外の全行。正規化したもの) */
function initialSet(initialText) {
  const set = new Set();
  for (const s of parse(initialText)) {
    for (const r of s.rows) for (const c of r.cells) if (norm(c)) set.add(norm(c));
  }
  return set;
}

/**
 * 4項目ごとの結果を返す。result: 'filled'(様式の初期の文でない記入が1つ以上ある)/ 'unfilled'(置き場は在るが、空欄または初期の文のまま)/
 * 'missing'(置き場が無い)。initialText が null なら様式と比べず、空欄だけを見る(compared: false)
 */
export function handoverItems(text, initialText = null) {
  const compared = typeof initialText === 'string';
  const initial = compared ? initialSet(initialText) : new Set();
  const sections = parse(text);
  const items = HANDOVER_ITEMS.map((it) => {
    const places = []; // 行の集合
    for (const s of sections) if (s.heading && it.test(s.heading)) places.push(...s.rows.filter((r) => !r.vulnerability));
    if (it.id === 'vulnerability') for (const s of sections) places.push(...s.rows.filter((r) => r.vulnerability));
    if (it.id === 'recovery') {
      for (const s of sections) for (const r of s.rows) if (r.table && norm(r.cells[0]) === '切り戻し') places.push(r);
    }
    const found = places.length > 0 || sections.some((s) => s.heading && it.test(s.heading));
    const filled = places.some((r) =>
      r.cells.some((c) => {
        if (isBlank(c)) return false;
        if (!r.table && isLabelOnly(c)) return false;
        return !initial.has(norm(c));
      }),
    );
    return { id: it.id, label: it.label, heading: it.heading, result: !found ? 'missing' : filled ? 'filled' : 'unfilled' };
  });
  return { items, compared };
}

/** 未記入・置き場なしの項目の、記載の欠落の文。記入ありの項目には null。「完備」「合格」の語を出力に使わない */
export function handoverGapText(item) {
  if (item.result === 'unfilled') return `運用引き継ぎ文書(docs/handover.md)の${item.label}が未記入です(様式の初期のまま、または空欄)`;
  if (item.result === 'missing') return `運用引き継ぎ文書(docs/handover.md)の${item.label}の置き場がありません(見出し: ${item.heading})`;
  return null;
}

const RESULT_LABEL = { filled: '記入あり', unfilled: '未記入', missing: '置き場なし' };

/** 集約の基準4 の行の結果の文 */
export function handoverResultText(info) {
  const parts = info.items.map((i) => `${i.label}=${RESULT_LABEL[i.result]}`).join(' / ');
  return `docs/handover.md あり。4項目の記入の有無: ${parts}${info.compared ? '' : '(様式の初期の文と比べていない。空欄だけを見た)'}`;
}
