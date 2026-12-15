// 組織として品質を保証する主張と、組織継続の側の状態の材料を、記録から読む(process-compass #288)。
//
// 出荷判定の証跡の集約(aggregate-evidence.mjs)と、G-5 の PR 単位の検査(check-pr.mjs)が使う。
// 読むものは既存の記録だけであり、人に新しい台帳を書かせない(標準 附属書H H.6、第3章 3.12.11)。
//
//   層1   docs/quality-assurance-policy.md(テンプレ11。品質保証の方針と受容の基準)
//   層2   docs/project-brief.md の「品質の約束と保証範囲」(テンプレ6)
//   継続  docs/D-0-governance.md の節9(代理者の確認の状態)・節12(縮退の3列)・節7(有事の決定者)・節15(受容)、
//         docs/handover.md の節2(コア機能の理解保持者)、docs/exit-rehearsal.json(退出の予行の記録)、
//         process.config.json の seats[](担い手・AI が使えないときの扱い・責任者)
//
// 第2巡: 層1 の冒頭欄(適用範囲の組織単位・保証の相手・記名者の3つの権限・連署・全社の品質方針との関係・委譲の根拠)と
// 項目4 の必須行の空欄で層1 を無効にする。「確認の周期と後継」の間隔・頻度・周期を過ぎた記録(退出の予行・縮退の実測・
// 後継候補と理解の保持者の確認)を失効させ、組織継続の側の状態を不利な側へ倒す。
//
// 機械が判定するのは記載の有無・日付・記名の名義と席の一致・語の一致までである。記述の妥当性、受容の水準が
// 層1 の段階に収まるか、記載が事実と合うかは判定しない(出荷判定者と内部監査が確かめる)。

//
// 単体の実行(#288 第5巡): 層1 の有効性・必須行の空欄・成立条件のうち構成と記録だけから出せるもの・組織継続の状態を出す。
// 出荷の集約と同じ読み取り(readPolicy・continuityState)を使う。変更ごとの条件(3〜6)は出荷の集約(aggregate-evidence)が出す。
//
//   node scripts/gate/org-assurance.mjs [--json]      層1 が無効、または D-0 表4 の有事の決定者に空欄があれば exit 1

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, parseLedger, isFilledValue, isRealDay, nameProblems, resolveSigner, aiNameBlocked, signerKey, loadConfig, localDay, aiNameReason, personKey, personName, approvalRoleOf } from './config.mjs';

export const POLICY_FILE = 'docs/quality-assurance-policy.md';
export const BRIEF_FILE = 'docs/project-brief.md';
export const D0_FILE = 'docs/D-0-governance.md';
export const HANDOVER_FILE = 'docs/handover.md';
export const EXIT_REHEARSAL_FILE = 'docs/exit-rehearsal.json';
import { modelAdoptionState, MODEL_ADOPTION_FILE } from './model-adoption.mjs';
import { usageGuard } from './usage.mjs';
usageGuard(import.meta.url);

const readText = (rel, root = ROOT) => {
  const p = path.join(root, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : null;
};
const clean = (v) => String(v ?? '').replace(/\*\*/g, '').replace(/`/g, '').trim();
const nfkc = (v) => clean(v).normalize('NFKC');

/** 見出し(## の行)が re に当たる節の行。次の ## の見出しまで */
function sectionLines(text, re) {
  if (!text) return [];
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^##\s/.test(l) && re.test(l));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^##\s/.test(l)) break;
    out.push(l);
  }
  return out;
}

/** 表の行(見出しの行と区切りの行を除く)。連続した表を1つとして読む。first: 最初の表だけ */
function tableRows(lines, { after = null } = {}) {
  let i = 0;
  if (after) {
    i = lines.findIndex((l) => after.test(l));
    if (i < 0) return [];
  }
  while (i < lines.length && !lines[i].trimStart().startsWith('|')) i++;
  const rows = [];
  let header = true;
  for (; i < lines.length && lines[i].trimStart().startsWith('|'); i++) {
    const l = lines[i].trim();
    if (/^\|[\s|:-]+\|$/.test(l)) continue;
    const cells = l.slice(1, l.endsWith('|') ? -1 : undefined).split('|').map((c) => clean(c));
    if (header) {
      header = false;
      continue;
    }
    rows.push(cells);
  }
  return rows;
}

/** 2列の表(| 項目 | 値 |)から、項目が key で始まる行の値 */
function rowValue(text, key) {
  if (!text) return null;
  for (const l of text.split('\n')) {
    const m = l.match(/^\|\s*\**([^|]*?)\**\s*\|\s*(.*?)\s*\|\s*$/);
    if (m && clean(m[1]).startsWith(key)) return clean(m[2]);
  }
  return null;
}

/** 2列の表から、項目が re に当たる最初の行の値。行が無ければ null */
function rowValueRe(text, re) {
  if (!text) return null;
  for (const l of text.split('\n')) {
    const m = l.match(/^\|\s*\**([^|]*?)\**\s*\|\s*(.*?)\s*\|\s*$/);
    if (m && re.test(nfkc(m[1]))) return clean(m[2]);
  }
  return null;
}

/** 表の見出しの行と本体の行。after で始点を指定する。見出しの列名から列の位置を引くために使う */
function tableWithHeader(lines, { after = null } = {}) {
  let i = 0;
  if (after) {
    i = lines.findIndex((l) => after.test(l));
    if (i < 0) return { header: [], rows: [] };
  }
  while (i < lines.length && !lines[i].trimStart().startsWith('|')) i++;
  const split = (l) => {
    const t = l.trim();
    return t.slice(1, t.endsWith('|') ? -1 : undefined).split('|').map((c) => clean(c));
  };
  let header = null;
  const rows = [];
  for (; i < lines.length && lines[i].trimStart().startsWith('|'); i++) {
    const l = lines[i].trim();
    if (/^\|[\s|:-]+\|$/.test(l)) continue;
    if (!header) header = split(l).map((c) => nfkc(c));
    else rows.push(split(l));
  }
  return { header: header ?? [], rows };
}
const colOf = (header, re) => header.findIndex((h) => re.test(h));

/**
 * 層1 の「確認の周期と後継」の間隔・頻度・周期を読む(例: 12か月、半年に1回、90日、四半期、毎年)。
 * 読めない値と空欄は null(空欄の扱いになる)
 */
export function parseInterval(raw) {
  const s = nfkc(raw);
  if (!isFilledValue(s)) return null;
  if (/半年/.test(s)) return { raw: s, n: 6, unit: 'month' };
  if (/四半期/.test(s)) return { raw: s, n: 3, unit: 'month' };
  const m = s.match(/(\d+)\s*(日|週|か月|ヶ月|カ月|ケ月|箇月|月|年)/);
  if (m) {
    const n = Number(m[1]);
    if (m[2] === '日') return { raw: s, n, unit: 'day' };
    if (m[2] === '週') return { raw: s, n: n * 7, unit: 'day' };
    if (m[2] === '年') return { raw: s, n: n * 12, unit: 'month' };
    return { raw: s, n, unit: 'month' };
  }
  if (/毎年|年に?\s*1\s*回/.test(s)) return { raw: s, n: 12, unit: 'month' };
  if (/毎月|月に?\s*1\s*回/.test(s)) return { raw: s, n: 1, unit: 'month' };
  return null;
}

/** 記録の日(YYYY-MM-DD)から間隔を足した失効の日。間隔が無ければ null */
export function intervalEnd(since, interval) {
  if (!interval || !isRealDay(since)) return null;
  const [y, mo, d] = since.split('-').map(Number);
  const t = interval.unit === 'day' ? new Date(Date.UTC(y, mo - 1, d + interval.n)) : new Date(Date.UTC(y, mo - 1 + interval.n, d));
  return t.toISOString().slice(0, 10);
}

/**
 * 層1 の「AI を用いずに実装または調査する機会の頻度」(5.4.7。IMPL-1021)を読む。1回あたりの期間として読める値だけを返す。
 * parseInterval をそのまま使わない(回数を捨て、文字列のどこかに語があれば読めてしまう)。白名簿の全体一致に限り、
 * それ以外(1期間に2回以上、幅、自由文、0 以下、空欄)は null(読めない値。不利な側 = 表示を出す側)
 *   数字 + 日・週・か月・年(「ごと」「に1回」を付けてよい) / 半年・四半期・毎月・毎年(同)。表記の揺れ(ヶ月・月だけ・毎の接尾)は読まない
 */
const PRACTICE_NUMERIC = /^(\d+)\s*(?:日|週|か月|年)(?:ごと|に\s*1\s*回)?$/;
const PRACTICE_WORD = /^(?:半年|四半期|毎月|毎年)(?:ごと|に\s*1\s*回)?$/;
export function parsePracticeInterval(raw) {
  const s = nfkc(raw).replace(/\s+/g, ' ').trim();
  if (!isFilledValue(s)) return null;
  const num = s.match(PRACTICE_NUMERIC);
  if (num) {
    if (Number(num[1]) <= 0) return null;
  } else if (!PRACTICE_WORD.test(s)) {
    return null;
  }
  const v = parseInterval(s);
  return v && v.n > 0 ? v : null;
}

/** 5.4.7 の頻度を過ぎる日。月の加算で日が無いときはその月の末日にする(intervalEnd と違い繰り越さない。IMPL-1022) */
export function practiceDue(since, interval) {
  if (!interval || !isRealDay(since)) return null;
  const [y, mo, d] = since.split('-').map(Number);
  if (interval.unit === 'day') return new Date(Date.UTC(y, mo - 1, d + interval.n)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, mo - 1 + interval.n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, mo - 1 + interval.n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** 記録の日が、判定の日に間隔の内か。日付でない記録、間隔の無い場合は false */
export function withinInterval(since, interval, day) {
  const end = intervalEnd(since, interval);
  if (!end) return false;
  return !day || day <= end;
}

/** 役割名から席の ID。席に当たらない役割(事業部長など)は null */
const ROLE_SEATS = [
  [/事業決裁者/, 'biz-approver'],
  [/出荷判定者/, 'qa-gatekeeper'],
  [/価値責任者/, 'value-owner'],
  [/技術判断者/, 'tech-lead'],
  [/独立レビュア/, 'independent-reviewer'],
  [/開発者/, 'dev-verifier'],
  [/AI\s*運用担当者|AIOps/i, 'ai-ops'],
  [/AI\s*維持管理者|AI Maintainer/i, 'ai-maintainer'],
  [/コンテキストオーナー|文脈オーナー/, 'context-owner'],
];
export function seatOfRole(role) {
  const s = nfkc(role);
  if (!s || /品質保証部門/.test(s)) return null;
  return ROLE_SEATS.find(([re]) => re.test(s))?.[1] ?? null;
}

/** 同じ人の記名か。名簿へ対応づけば id で、対応づかなければ記名の照合キーで比べる */
export function samePerson(config, a, b) {
  if (!isFilledValue(a) || !isFilledValue(b)) return false;
  const pa = resolveSigner(config, a);
  const pb = resolveSigner(config, b);
  if (pa && pb) return pa.id === pb.id;
  return signerKey(a) === signerKey(b);
}

// ---------------------------------------------------------------- 層1(テンプレ11)

/** 機械で照合できる「受容しない条件」の印(テンプレ11 の項目2) */
export const CONDITION_TAGS = ['R1未確認', '未達ゲート', '逸脱', '列挙に無い離脱', '未回収の例外', '未測定'];

/**
 * 印 [逸脱] と [列挙に無い離脱] を、構成の逸脱と列挙に無い離脱へ当てる(process-compass #316 / ADR-0086。突合 X-1・X-2)。
 * 旧版の [逸脱] は列挙に無い離脱を含んでいた。記名済みの層1 を記名者の決定なしに緩めないため、層1 に印 [列挙に無い離脱] が
 * 1つも無いときは、[逸脱] を旧版の意味(逸脱と列挙に無い離脱の両方)で読み、その旨を注記に出す(出荷は止めない)。
 * 印 [列挙に無い離脱] を足して記名し直した層1 だけを、新しい意味([逸脱] は閉じた列挙の逸脱だけ)で読む。
 * deviations: [{ label, category: 'listed' | 'unlisted' }]。返り値: { hits: [{ condition, fact, source }], notes: [文] }
 */
export function deviationTagHits(conditions, deviations) {
  const conds = conditions ?? [];
  const devs = deviations ?? [];
  const hasUnlistedTag = conds.some((c) => c.kind === '列挙に無い離脱');
  const listed = devs.filter((d) => d.category === 'listed');
  const unlisted = devs.filter((d) => d.category !== 'listed');
  const labels = (xs) => xs.map((d) => d.label).join(' / ');
  const hits = [];
  const notes = [];
  for (const c of conds) {
    if (c.kind === '逸脱') {
      if (hasUnlistedTag) {
        if (listed.length) hits.push({ condition: c.text, fact: `逸脱 ${labels(listed)}`, source: '保証の開示 項目5' });
      } else {
        const facts = [listed.length ? `逸脱 ${labels(listed)}` : null, unlisted.length ? `列挙に無い離脱 ${labels(unlisted)}` : null].filter(Boolean);
        if (facts.length) hits.push({ condition: c.text, fact: facts.join(' / '), source: '保証の開示 項目1・5' });
        notes.push(`層1 に印 [列挙に無い離脱] が無いため、印 [逸脱] の条件「${c.text}」を旧版の意味(逸脱と列挙に無い離脱の両方)で読んだ。印 [列挙に無い離脱] を足して層1 を記名し直すと、[逸脱] は閉じた列挙の逸脱だけに当たる(標準 第1章 1.10.2。記名者が決める。出荷は止めない)`);
      }
    } else if (c.kind === '列挙に無い離脱') {
      if (unlisted.length) hits.push({ condition: c.text, fact: `列挙に無い離脱 ${labels(unlisted)}`, source: '保証の開示 項目1・5' });
    }
  }
  return { hits, notes };
}

/**
 * [未測定] の条件の文に、量を伴う期間の表現(「出荷 2 回」「90 日」「3 か月を超えて」)があれば返す。印は層1 項目1 の
 * 許容期間を読まず、未測定の最初の出荷から当たる(#288 第7巡 S)。文が機械と同じこと(期間に依らない・即時・猶予を与えない)
 * を述べていれば、期間の語があっても食い違いではないので null(#288 第8巡 W7・Z8)。語「期間」「超えて」だけでは判定しない
 */
export function periodExpression(text) {
  const s = nfkc(text ?? '');
  if (/依らず|よらず|関わらず|かかわらず|即時|猶予(?:は|を)?(?:与えない|なし|無し)|適用しない|問わず/.test(s)) return null;
  return s.match(/(?:出荷\s*)?\d+\s*(?:回|日|週|か月|ヶ月|カ月|ケ月|箇月|月)(?:\s*を?超えて)?/)?.[0] ?? null;
}

/** 層1 項目4 の必須行「AI の利用の拡大」の受容できる水準の欄に書く、機械が読む印。委任の登録を構成で拒否する(#288 第8巡 Y7) */
export const DELEGATION_LOCK_WORD = '認めない';
export function delegationLockOf(authority) {
  const row = (authority ?? []).find((r) => /AI\s*の利用の拡大/.test(nfkc(r.target ?? '')));
  if (!row) return { locked: false, unclear: false, level: null };
  const level = nfkc(row.level ?? '').trim();
  const locked = /^(?:委任(?:の登録|の範囲の登録)?(?:を|は)?)?認めない/.test(level);
  // 語「認めない」を含むが機械が読む形(欄の先頭)でない。錠は掛けず、人が確かめる注記にとどめる
  const unclear = !locked && level.includes(DELEGATION_LOCK_WORD);
  return { locked, unclear, level: level || null, role: row.role ?? null };
}

/**
 * 検出能力の未測定を許容する期間を読む。日数(か月は30日に換算)か、出荷の回数。読めない値と未記入は
 * 「許容しない」として扱う(成立条件5 を満たすのは測定済みの場合だけになる)
 */
export function parseTolerance(raw) {
  const s = nfkc(raw);
  if (!isFilledValue(s) || /許容しない/.test(s)) return { raw: s || null, days: null, releases: 0, note: isFilledValue(s) ? null : '未記入(許容しないとして扱う)' };
  let m = s.match(/(\d+)\s*(日|週|か月|ヶ月|カ月|ケ月|箇月|月)/);
  if (m) {
    const n = Number(m[1]);
    const days = m[2] === '日' ? n : m[2] === '週' ? n * 7 : n * 30;
    return { raw: s, days, releases: null, note: m[2].includes('月') ? '月は30日として数えた' : null };
  }
  m = s.match(/(\d+)\s*(回|出荷)/) ?? s.match(/出荷\s*(\d+)/);
  if (m) return { raw: s, days: null, releases: Number(m[1]), note: null };
  return { raw: s, days: null, releases: 0, note: '期間として読めない(許容しないとして扱う)' };
}

/** 未測定の継続(起点の日付と回数)が、許容する期間に収まるか。測定済み(回数 0)は収まる */
export function withinTolerance(tol, streak, releaseDay) {
  if (!streak || !streak.releases) return true;
  if (tol.releases !== null && tol.releases !== undefined) return streak.releases <= tol.releases;
  if (tol.days !== null && tol.days !== undefined && streak.since && releaseDay) {
    const d = (Date.parse(releaseDay) - Date.parse(streak.since)) / 86400000;
    return Number.isFinite(d) && d <= tol.days;
  }
  return false;
}

/**
 * 層1 の項目4 の必須行(標準 第6章 テンプレ11 の要求事項6)。受容者が1つでも空欄の層1 は有効にしない。
 * 行の受容の対象に当たる語で探す(行頭の「(必須)」の印の有無は問わない)
 */
export const REQUIRED_AUTHORITY_ROWS = [
  ['組織継続の状態: 代替の無い依存先', /代替の無い依存先/],
  ['組織継続の状態: 退出を試していない依存先', /退出を試していない/],
  ['組織継続の状態: 縮退の能力を確かめていない業務', /縮退/],
  ['組織継続の状態: 後継のいない判断の席、理解の保持者が1名以下のコア機能', /後継のいない|理解の保持者/],
  ['停止の申し立ての解除', /停止の申し立ての解除/],
  ['AI の利用の拡大', /AI\s*の利用の拡大/],
  ['AI の利用の縮小・停止(組織全体)', /AI\s*の利用の縮小/],
  ['有事の決定: 重大事故', /有事の決定\s*[::]\s*重大事故/],
  ['有事の決定: 情報漏えい', /有事の決定\s*[::]\s*情報漏えい/],
  ['有事の決定: 契約変更', /有事の決定\s*[::]\s*契約変更/],
  ['有事の決定: 規制変更', /有事の決定\s*[::]\s*規制変更/],
];

/** 記名者の3つの権限(テンプレ11 の要求事項3)。値は「有」「連署(連署者の役職)」「上申先とする」のいずれか */
const AUTHORITY_POWERS = [
  ['ア', '単位の予算と要員の配置', /記名者の権限\s*[((]ア[))]/],
  ['イ', '単位の構成員の評価の方針', /記名者の権限\s*[((]イ[))]/],
  ['ウ', '保証の相手への出荷を止める権限', /記名者の権限\s*[((]ウ[))]/],
];

/** 判断の席の名前(層1 の「判断の席ごとの後継候補の最低数」の書き方。QA は出荷判定者) */
const SUCCESSOR_SEAT_WORDS = [
  ['価値責任者', /価値責任者/],
  ['技術判断者', /技術判断者/],
  ['独立レビュア', /独立レビュア/],
  ['出荷判定者', /出荷判定者|QA/i],
];

/** 「判断の席ごとの後継候補の最低数」を読む。席ごとの数か、全席に共通の1つの数。読めなければ null */
export function parseSuccessorMin(raw) {
  const s = nfkc(raw);
  if (!isFilledValue(s)) return null;
  const out = {};
  for (const [label, re] of SUCCESSOR_SEAT_WORDS) {
    const m = s.match(new RegExp(`(?:${re.source})\\s*[::]?\\s*(\\d+)`, 'i'));
    if (m) out[label] = Number(m[1]);
  }
  if (Object.keys(out).length) return out;
  const one = s.match(/^(\d+)\s*(名|人)?$/);
  if (one) return Object.fromEntries(SUCCESSOR_SEAT_WORDS.map(([label]) => [label, Number(one[1])]));
  return null;
}

/** 層1 の「確認の周期と後継」の表(テンプレ11 の要求事項7)。空欄は null */
function readCycle(text) {
  const rows = tableRows(sectionLines(text, /4\.\s*受容の権限の段階/), { after: /^###\s*確認の周期と後継/ });
  const find = (re) => rows.find((r) => re.test(nfkc(r[0])))?.[1] ?? null;
  const drillRaw = find(/演習/);
  const exitRaw = find(/退出の予行/);
  const degRaw = find(/縮退の実測/);
  const compRaw = find(/力量の確認/);
  const minRaw = find(/後継候補の最低数/);
  const trainerRaw = find(/育成の担当/);
  const remeasureRaw = find(/人の層の再測定の契機/);
  const aiFreeRaw = find(/AI を用いずに実装または調査/);
  return {
    present: rows.length > 0,
    drill: parseInterval(drillRaw),
    drillRaw: isFilledValue(drillRaw) ? clean(drillRaw) : null,
    exit: parseInterval(exitRaw),
    degradation: parseInterval(degRaw),
    // 5.4.7 の AI を用いない実施の頻度(IMPL-1020・1021)。白名簿の全体一致だけを読み、それ以外は null(読めない値)
    aiFree: parsePracticeInterval(aiFreeRaw),
    aiFreeRaw: isFilledValue(aiFreeRaw) ? clean(aiFreeRaw) : null,
    competence: parseInterval(compRaw),
    successorMin: parseSuccessorMin(minRaw),
    trainer: isFilledValue(trainerRaw) ? clean(trainerRaw) : null,
    // 人の層の検出率の再測定の契機(#288 第6巡 O)。組織が定める。空欄は「全員が離れたときだけ失効」
    humanRemeasure: parseHumanRemeasure(remeasureRaw),
  };
}
const NO_CYCLE = { present: false, drill: null, drillRaw: null, exit: null, degradation: null, aiFree: null, aiFreeRaw: null, competence: null, successorMin: null, trainer: null, humanRemeasure: parseHumanRemeasure(null) };

/**
 * 層1 の「人の層の再測定の契機」を読む(#288 第6巡 O)。本標準は値を定めない。
 *   accountable  独立レビュアの席の責任者の交代で、測定値を失効させる
 *   departure    測定した見つける者の1人でも名簿(体制の内)から離れたら、測定値を失効させる
 * 両方を書いてよい。空欄・読めない値は「全員が離れたときだけ失効(それ以外は注記)」として扱う
 */
export function parseHumanRemeasure(raw) {
  const s = nfkc(raw);
  if (!isFilledValue(s)) return { raw: null, accountable: false, departure: false, blank: true };
  return {
    raw: clean(raw),
    accountable: /責任者の交代|席の交代/.test(s),
    departure: /離脱|見つける者の交代|見つける者が.*離れ/.test(s),
    blank: false,
  };
}

/** 記名者を体制の登録から確かめたかの表示の文。確かめたとき(signerVerified)だけ「確かめた」と出し、登録が無い・受け付けられないときは、確かめていないと出す */
export function signerDisclosure(policy) {
  return policy.signerVerified === true
    ? '記名者は、承認する役割の人を体制の登録から確かめた。記名の記録の所在は記入の有無だけを読み、実際にその人が記名したかは読んでいない(出荷判定者が確かめる)'
    : '記名者は、体制の登録から確かめていない(登録が無い、または登録された人を受け付けられない。理由は問題の行)';
}

/** 層1 を読み、記名で有効かを確かめる(成立条件1) */
export function readPolicy(config, { root = ROOT, today = null, text: given } = {}) {
  // text を渡すと、ファイルの代わりにその本文を読む(G-5 が基底ブランチの層1 を読む場合)。null は「層1 なし」
  const text = given === undefined ? readText(POLICY_FILE, root) : given === null ? null : String(given).replace(/\r\n/g, '\n');
  if (!text) {
    return { present: false, valid: false, problems: [`${POLICY_FILE} が無い(層1 なし)`], version: null, signer: null, signedAt: null, label: '層1 なし', format: null, notices: [], cosignUnchecked: false, conditions: [], authority: [], escalation: [], tolerance: parseTolerance(null), cycle: NO_CYCLE, requiredBlank: [], signerIsBizApprover: false, delegationLock: { locked: false, unclear: false, level: null } };
  }
  const version = rowValueRe(text, /^版$/);
  // 記名者は構成の governance.qaPolicySigner(体制の登録)から読む。文書は氏名も日付も持たず、記名の記録の所在だけを書く。
  // 様式は行で見分ける: 「記名の記録の所在」があれば新しい様式。「記名(記名者)」「記名日」があれば旧い様式(登録が無い間は旧い欄を従来どおり読む)
  const locationRow = rowValueRe(text, /^記名の記録の所在$/);
  const oldSignerRow = rowValueRe(text, /^記名(\s*[((][^))]*[))])?$/);
  const oldSignedAtRow = rowValueRe(text, /^記名日$/);
  const format = locationRow !== null ? 'new' : oldSignerRow !== null || oldSignedAtRow !== null ? 'old' : 'new';
  const role = approvalRoleOf(config, 'qaPolicySigner');
  // 登録から確かめる形: 新しい様式、または登録がある旧い様式(旧い欄は読まない)。旧い様式 × 登録なしだけ、旧い欄を今の検査で読む
  const byRegistry = format === 'new' || role.registered;
  const signer = byRegistry ? (role.registered ? role.who : null) : oldSignerRow;
  const signedAt = byRegistry ? null : oldSignedAtRow;
  const notices = [];
  const item1 = Object.fromEntries(tableRows(sectionLines(text, /1\.\s*保証の相手と範囲の方針/)).map((r) => [r[0], r[1] ?? '']));
  // 冒頭の欄(テンプレ11 の要求事項1〜4)。保証の相手は、旧い様式の項目1 の行も読む
  const orgUnit = rowValueRe(text, /^適用範囲の組織単位/);
  const assuredParty = rowValueRe(text, /^保証の相手$/) ?? item1['保証の相手'] ?? null;
  const powers = AUTHORITY_POWERS.map(([id, label, re]) => ({ id, label, value: rowValueRe(text, re) }));
  const cosign = rowValueRe(text, /^連署$/);
  const qmsRelation = rowValueRe(text, /^全社の品質方針との関係/);
  const delegationBasis = rowValueRe(text, /^権限の委譲の根拠/);
  const conditions = sectionLines(text, /2\.\s*受容しない条件/)
    .filter((l) => /^\s*[-*]\s+/.test(l))
    .map((l) => clean(l.replace(/^\s*[-*]\s+/, '')))
    .filter((t) => isFilledValue(t))
    .map((t) => {
      const m = nfkc(t).match(/^\[([^\]]+)\]\s*(.*)$/);
      if (!m) return { text: t, tag: null, kind: 'unchecked', word: null };
      const tag = m[1].trim();
      // [未測定] は層を指定できる(#288 第8巡 X7): [未測定:人] は人の層だけ、[未測定:AI] は AI の層だけ、無印の [未測定] は両層
      const um = tag.match(/^未測定(?:\s*[:：]\s*(人|人の層|AI|ai|AI の層|AIの層))?$/);
      if (um) {
        const layer = !um[1] ? null : /^人/.test(um[1]) ? 'human' : 'ai';
        return { text: m[2] || t, tag, kind: '未測定', layer, word: null, periodWords: periodExpression(m[2] ?? '') };
      }
      if (CONDITION_TAGS.includes(tag)) return { text: m[2] || t, tag, kind: tag, word: null, periodWords: null };
      const ledger = tag.match(/^台帳\s*[:：]\s*(.+)$/);
      if (ledger) return { text: m[2] || t, tag, kind: 'ledger', word: ledger[1].trim() };
      return { text: t, tag, kind: 'unknown', word: null };
    });
  const frame = tableRows(sectionLines(text, /3\.\s*外枠/)).filter((r) => isFilledValue(r[1]));
  const authority = tableRows(sectionLines(text, /4\.\s*受容の権限の段階/)).map((r) => ({ target: r[0] ?? '', level: r[1] ?? '', role: r[2] ?? '', deadline: r[3] ?? '' }));
  const escalation = tableRows(sectionLines(text, /5\.\s*上申先/)).map((r) => ({ kind: r[0] ?? '', to: r[1] ?? '' }));

  const problems = [];
  if (!isFilledValue(version)) problems.push('版が未記入');
  if (!isFilledValue(orgUnit)) problems.push('冒頭の「適用範囲の組織単位」が未記入(テンプレ11 の要求事項1)');
  if (!isFilledValue(assuredParty)) problems.push('冒頭の「保証の相手」が未記入(テンプレ11 の要求事項1)');
  // 記名者を体制の登録から確かめられたか(登録があり、名簿の人で AI の名義でないとき)だけ true。表示の「確かめた」の条件に使う
  let signerVerified = false;
  if (byRegistry) {
    if (!role.registered) {
      const why = role.problems.length ? role.problems.join('。') : role.via === 'seat' ? `記名者として登録した席(${role.seatName})の責任者が未記入です` : '記名する人が体制に登録されていません';
      problems.push(
        `記名者(適用範囲の組織単位を最高位で指揮し管理する者)を、体制から読めません(${why})。この方針は有効になりません(出荷は止まりません)。/process-change(種別 accountable)の governance で、記名する人を 1 度だけ決めます(例: { "qaPolicySigner": "p1" }。既にある席の人が記名するなら、その席のロール ID を指すだけで足ります)。体制の外のトップマネジメントは、先に人の名簿へ組織上の任命権者として置きます`
      );
    } else {
      const sp = nameProblems(config, role.who, { requireRoster: true });
      problems.push(...sp.map((p) => `記名者(体制の登録): ${p}`));
      signerVerified = sp.length === 0;
    }
    // 登録があるとき、記名の記録の所在の記入を要する。旧い様式には所在の行が無いので、未記入と同じ扱いにする(旧い行は読まない)
    if (!isFilledValue(locationRow)) {
      problems.push(
        format === 'old'
          ? '記名の記録の所在の行がありません(旧い様式です)。記名者は体制の登録から確かめるので、記名・記名日の行は読んでいません。2 行を、記名の記録の所在の行(組織の決裁の仕組みの記録、または PR の承認への参照)へ書き換えてください(templates/11-quality-assurance-policy.md)'
          : '記名の記録の所在が未記入(組織の決裁の仕組みの記録、または PR の承認への参照を書く)'
      );
    }
    if (format === 'new' && (oldSignerRow !== null || oldSignedAtRow !== null)) notices.push('層1 に旧い行(記名・記名日)が残っています。記名者は体制の登録から確かめ、この行は読んでいません。消してください(templates/11-quality-assurance-policy.md)');
  } else {
    if (!isFilledValue(signer)) problems.push('記名者(適用範囲の組織単位を最高位で指揮し管理する者)の記名が無い');
    else problems.push(...nameProblems(config, signer, { checkRoster: false }).map((p) => `記名: ${p}`));
    if (!isRealDay(signedAt)) problems.push('記名日が日付(YYYY-MM-DD)でない');
    else if (today && signedAt > today) problems.push(`記名日 ${signedAt} が、判定の日(${today})より後`);
    notices.push('層1 は旧い様式(記名・記名日の行)です。今は旧い行を読んで確かめています。/process-change(種別 accountable)で記名する人を体制に登録し、層1 を templates/11-quality-assurance-policy.md の形(記名の記録の所在の行)へ改めてください');
  }
  // 記名者の3つの権限(要求事項3)。持たない権限は、連署か上申先の指定に結びつける。どれでもない権限は約束できない
  const cosignFilled = isFilledValue(cosign);
  const cosignNone = /^なし$/.test(nfkc(cosign));
  for (const p of powers) {
    const v = nfkc(p.value);
    if (/^有/.test(v)) continue;
    if (/^連署/.test(v)) {
      if (!cosignFilled) problems.push(`記名者の権限(${p.id})${p.label}を連署で補うが、「連署」の欄に${byRegistry ? '連署の記録の所在' : '連署者の氏名と連署日'}が無い`);
      continue;
    }
    if (/上申先/.test(v)) continue;
    problems.push(`記名者の権限(${p.id})${p.label}が「有」「連署(連署者の役職)」「上申先とする」のいずれでもない(${p.value === null ? '欄が無い' : clean(p.value) || '空欄'})。連署も上申先の指定も無い権限は、この方針で約束できない(要求事項3)`);
  }
  if (cosign === null) problems.push('冒頭の「連署」の欄が無い(連署が無ければ「なし」と書く)');
  else if (!cosignFilled && !cosignNone) problems.push('冒頭の「連署」が未記入(連署が無ければ「なし」と書く)');
  else if (cosignFilled && !byRegistry) {
    if (!/\d{4}-\d{2}-\d{2}/.test(nfkc(cosign))) problems.push('「連署」に連署日(YYYY-MM-DD)が無い');
    problems.push(...nameProblems(config, nfkc(cosign).replace(/\d{4}-\d{2}-\d{2}.*$/, '').replace(/[、,]\s*$/, ''), { checkRoster: false }).filter((x) => /AI/.test(x)).map((x) => `連署: ${x}`));
  }
  if (!isFilledValue(qmsRelation)) problems.push('冒頭の「全社の品質方針との関係」が未記入(全社の品質マネジメントシステムが無ければ「全社の品質マネジメントシステムなし」と書く。要求事項4)');
  else if (/下位文書/.test(nfkc(qmsRelation))) {
    if (!byRegistry) {
      if (!/\d{4}-\d{2}-\d{2}/.test(nfkc(qmsRelation))) problems.push('「全社の品質方針との関係」が下位文書だが、整合を確認した全社の品質保証部門の者と確認日が無い(要求事項4)');
    } else {
      // 所在は、「下位文書(所在)」の括弧の中、または「下位文書 所在」のように語の後ろに書いた文字列
      const nq = nfkc(qmsRelation);
      const inner = clean(nq.match(/下位文書\s*[((]([^))]*)[))]/)?.[1] ?? nq.replace(/^[\s\S]*?下位文書\s*[::、,]?\s*/, ''));
      if (!isFilledValue(inner) || inner === '整合を確認した記録の所在') problems.push('「全社の品質方針との関係」が下位文書だが、整合を確認した記録の所在が無い(要求事項4)');
    }
  }
  if (delegationBasis === null || (!isFilledValue(delegationBasis) && !/^なし$/.test(nfkc(delegationBasis)))) problems.push('冒頭の「権限の委譲の根拠」が未記入(委譲を受けていなければ「なし」と書く。要求事項4)');
  if (!isFilledValue(item1['組織として品質を保証する対象'])) problems.push('項目1 の保証する対象が未記入');
  if (!conditions.length) problems.push('項目2 の受容しない条件が1件も無い(<例: …> の行は記入に数えない)');
  if (!frame.length) problems.push('項目3 の外枠が未記入');
  // 必須行(要求事項6)。行が無い、または受容者が空欄の行が1つでもあれば、層1 を有効にしない
  const requiredBlank = REQUIRED_AUTHORITY_ROWS.filter(([, re]) => !authority.some((r) => re.test(nfkc(r.target)) && isFilledValue(r.role))).map(([label]) => label);
  if (requiredBlank.length) problems.push(`項目4 の必須行の受容者が空欄(${requiredBlank.join(' / ')})。必須行が1つでも空欄の層1 は有効にならない(要求事項6)`);
  if (!escalation.some((r) => isFilledValue(r.to))) problems.push('項目5 の上申先が未記入');
  // 記名者が事業決裁者の席の責任者と同一(要求事項5)。無効にはしない。保証の開示の項目1 に出す
  const biz = (config.seats ?? []).find((s) => s.role === 'biz-approver')?.accountable ?? null;
  const signerIsBizApprover = isFilledValue(signer) && Boolean(biz) && samePerson(config, signer, biz);
  return {
    present: true,
    valid: problems.length === 0,
    problems,
    version: isFilledValue(version) ? version : null,
    signer: isFilledValue(signer) ? signer : null,
    signedAt: isRealDay(signedAt) ? signedAt : null,
    label: byRegistry ? (isFilledValue(version) ? version : '版の記載なし') : `${isFilledValue(version) ? version : '版の記載なし'}(記名日 ${isRealDay(signedAt) ? signedAt : '記載なし'})`,
    format,
    signerFrom: byRegistry ? 'registry' : 'document',
    signerVerified,
    signerId: byRegistry && role.person ? role.person.id : null,
    notices,
    // 連署で権限を補う層1 は、連署者の名義(AI の名義でないか)を機械が確かめられない。集約の「機械では確かめていない記録」へ出す
    cosignUnchecked: byRegistry && cosignFilled && powers.some((p) => /^連署/.test(nfkc(p.value))),
    orgUnit: isFilledValue(orgUnit) ? orgUnit : null,
    assuredParty: isFilledValue(assuredParty) ? assuredParty : null,
    powers: powers.map((p) => ({ id: p.id, label: p.label, value: p.value })),
    cosign: cosignFilled ? cosign : null,
    signerIsBizApprover,
    guaranteed: item1['組織として品質を保証する対象'] ?? null,
    notGuaranteed: item1['組織として品質を保証しない対象'] ?? null,
    tolerance: parseTolerance(item1['検出能力の未測定を許容する期間']),
    conditions,
    authority,
    // 項目4「AI の利用の拡大」の受容できる水準が「認めない」で始まる層1 は、委任の登録を構成で拒否する(#288 第8巡 Y7)
    delegationLock: delegationLockOf(authority),
    requiredBlank,
    escalation,
    cycle: readCycle(text),
  };
}

/**
 * 記名した者が、層1 の項目4 の行(受容の対象が re に当たる行)の受容者かを確かめる。
 * 受容者が席の名前なら、その席の責任者と照合する。席に当たらない役割なら、自然人の記名であることだけを確かめる。
 * 層1 が無い、または行の受容者が空欄なら、fallbackSeat の席の責任者と照合し、その旨を note に出す
 */
export function checkAuthority(config, policy, re, signer, { fallbackSeat = null, requireRoster = false } = {}) {
  const problems = [];
  const notes = [];
  if (!isFilledValue(signer)) return { ok: false, problems: ['記名が無い'], notes, role: null };
  problems.push(...nameProblems(config, signer, { requireRoster, checkRoster: requireRoster }));
  // 帰属を確かめられない層1(policy.attribution.backed が偽。material-attribution.mjs の policyAttribution。#428 / IMPL-0415)は、
  // 項目4 を権限者の照合に使わず、層1 が無い場合と同じく fallbackSeat の席の責任者と照合する。fallbackSeat の無い照合(D-0 節15 の
  // 受容)では、事業決裁者の席の責任者と照合する(層1 が無い場合の「照合しない」へ倒すと、帰属を確かめられない層1 を置くだけで
  // 照合が外れ、層1 が有効なまま受容の記名を誰でも書ける)
  const unattributed = Boolean(policy?.present && policy.attribution && policy.attribution.backed === false);
  const row = unattributed ? null : (policy?.authority ?? []).find((r) => re.test(nfkc(r.target)));
  const role = row && isFilledValue(row.role) ? row.role : null;
  let seatId = role ? seatOfRole(role) : null;
  if (!role) {
    seatId = unattributed ? (fallbackSeat ?? 'biz-approver') : fallbackSeat;
    if (unattributed) notes.push(`帰属を確かめられない層1 のため、項目4 を使わず、${SEAT_LABEL[seatId] ?? seatId}の席の責任者を権限者とみなした(層1 が無い場合と同じ扱い)`);
    else if (fallbackSeat) notes.push(`層1 の項目4 に受容者の記載が無い${policy?.present ? '' : '(層1 なし)'}ため、${SEAT_LABEL[fallbackSeat] ?? fallbackSeat}の席の責任者を権限者とみなした`);
  }
  if (seatId) {
    const acc = (config.seats ?? []).find((s) => s.role === seatId)?.accountable;
    if (!acc) problems.push(`権限者の席(${SEAT_LABEL[seatId] ?? seatId})の責任者が未記入`);
    else if (!samePerson(config, signer, acc)) problems.push(`記名した "${clean(signer)}" は、権限者(${role ?? SEAT_LABEL[seatId] ?? seatId}の席の責任者 ${acc})でない`);
  } else if (role) {
    notes.push(`受容者の役割「${role}」は席に当たらないため、記名した者が権限者かは確かめていない`);
  }
  return { ok: problems.length === 0, problems, notes, role: role ?? (seatId ? SEAT_LABEL[seatId] : null) };
}
const SEAT_LABEL = {
  'biz-approver': '事業決裁者',
  'qa-gatekeeper': '出荷判定者',
  'value-owner': '価値責任者',
  'tech-lead': '技術判断者',
  'independent-reviewer': '独立レビュア',
  'dev-verifier': '開発者',
  'ai-ops': 'AI運用担当者',
  'ai-maintainer': 'AI維持管理者',
  'context-owner': 'コンテキストオーナー',
};

// ---------------------------------------------------------------- 層2(テンプレ6)

const SCOPE_KEYS = ['想定する利用者・目的・利用状況・制約', '壊してはならない品質条件', '保証範囲と範囲外', 'この案件に掛かる外枠'];

/** 企画書の「品質の約束と保証範囲」の4欄。保証範囲を宣言しているか(成立条件2 の企画書の側) */
export function readBriefScope({ root = ROOT } = {}) {
  const text = readText(BRIEF_FILE, root);
  if (!text) return { present: false, declared: false, reason: `企画書(${BRIEF_FILE})が無い` };
  const values = Object.fromEntries(SCOPE_KEYS.map((k) => [k, rowValue(text, k)]));
  const blank = SCOPE_KEYS.filter((k) => !isFilledValue(values[k]));
  const scope = nfkc(values['保証範囲と範囲外']);
  if (blank.length) return { present: true, declared: false, reason: `企画書の「品質の約束と保証範囲」の欄が未記入(${blank.join(' / ')})`, values };
  if (/組織として保証しない/.test(scope)) return { present: true, declared: false, reason: '企画書の保証範囲の欄に「組織として保証しない」と書かれている', values };
  if (/層1\s*なし/.test(scope)) return { present: true, declared: false, reason: '企画書の保証範囲の欄に「層1 なし」と書かれている', values };
  return { present: true, declared: true, reason: null, values };
}

// ---------------------------------------------------------------- 組織継続の側の状態

const JUDGE_SEATS = [
  ['価値責任者', 'value-owner'],
  ['技術判断者', 'tech-lead'],
  ['独立レビュア', 'independent-reviewer'],
  ['出荷判定者', 'qa-gatekeeper'],
];
export const CONTINUITY_STATES = ['代替の無い依存先', '退出を試していない依存先', '縮退を確かめていない業務', '止める席', '後継不在の席', 'コア理解の保持者が1名以下', '自組織に無い資産', '通知の期間またはデータが空欄の依存先'];
const AUTHORITY_OF_STATE = {
  代替の無い依存先: /代替の無い依存先/,
  通知の期間またはデータが空欄の依存先: /代替の無い依存先/,
  退出を試していない依存先: /退出を試していない/,
  縮退を確かめていない業務: /縮退/,
  止める席: /縮退/,
  後継不在の席: /後継のいない|理解の保持者/,
  コア理解の保持者が1名以下: /後継のいない|理解の保持者/,
  自組織に無い資産: /自組織に無い資産/,
};
const normKey = (s) => nfkc(s).toLowerCase().replace(/[\s()]/g, '');

/** 退出の予行の記録(docs/exit-rehearsal.json)。読めない記録は problems に出す */
export function readExitRehearsals({ root = ROOT } = {}) {
  const p = path.join(root, EXIT_REHEARSAL_FILE);
  if (!fs.existsSync(p)) return { present: false, records: [], problems: [] };
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list = Array.isArray(j) ? j : Array.isArray(j?.rehearsals) ? j.rehearsals : null;
    if (!list) return { present: true, records: [], problems: [`${EXIT_REHEARSAL_FILE} に rehearsals[] が無い`] };
    return { present: true, records: list, problems: [] };
  } catch (e) {
    return { present: true, records: [], problems: [`${EXIT_REHEARSAL_FILE} を JSON として読めない(${e.message})`] };
  }
}

/**
 * 依存先の一覧と単一障害点の一覧を、構成と記録から生成する(標準 第3章 3.12.11)。受容の記録(D-0 節15)と
 * 照合し、期限を過ぎた受容(状態が解消していないもの)を expired に出す。day は判定の日(出荷の終点の日付)
 */
/**
 * 非推奨の兼務(標準 第3章 3.5。#312 / ADR-0082)。拒否せず、D-0 節2「非推奨の兼務の記録」への記録を求める組。
 *   価値責任者 × 技術判断者: 3〜9名で非推奨(10名以上は禁止。規模の規則の mustSplitFrom が兼務禁止の組を足す)
 *   事業決裁者 × 価値責任者: 3名以上で非推奨(どの規模でも禁止しない)
 * 1〜2名は許容。回答の無い構成は対象にしない。返すのは席の責任者が同じ人である組
 */
export const DISCOURAGED_PAIRS = [
  { id: 'value-tech', roles: ['value-owner', 'tech-lead'], sizes: ['size-3-9'] },
  { id: 'biz-value', roles: ['biz-approver', 'value-owner'], sizes: ['size-3-9', 'size-10plus'] },
];
export function discouragedPairings(config) {
  const size = config?.answers?.['q-team-size'];
  const seats = config?.seats ?? [];
  const seatOf = (id) => seats.find((s) => s.role === id);
  const out = [];
  for (const p of DISCOURAGED_PAIRS) {
    if (!p.sizes.includes(size)) continue;
    const [a, b] = p.roles.map(seatOf);
    if (!a?.accountable || !b?.accountable) continue;
    if (personKey(config, a.accountable) !== personKey(config, b.accountable)) continue;
    out.push({ id: p.id, roles: p.roles, names: [a.name ?? p.roles[0], b.name ?? p.roles[1]], person: personName(config, a.accountable) });
  }
  return out;
}

/** 席の名から、表の「兼務する組」の欄と照らすための語(括弧書きを落とし、空白をそろえる) */
const pairWord = (name) => nfkc(String(name ?? '').split(/[((]/)[0]).replace(/\s+/g, '');
const PAIR_WORDS = { 'value-owner': ['価値責任者'], 'tech-lead': ['技術判断者'], 'biz-approver': ['事業決裁者'] };

/**
 * D-0 節2「非推奨の兼務の記録」の表に、兼務している組の行(責任者と理由が記入された行)が無い組を返す。
 * 記録の無い非推奨の兼務は記載の欠落(第6章 テンプレ0 表5)。理由の中身の妥当性は確かめない(内部監査で確かめる)
 */
// 理由の欄が節13(表8)の特定の日付の行を指す字面(IMPL-0298 / #351 H-4)。字面は1つに絞る
const CHANGELOG_REF = /(?:表\s*8|節\s*13)(?:\s*の\s*改訂履歴)?\s*の\s*(\d{4}-\d{2}-\d{2})\s*の\s*行/;
/** 指した日付の変化点の記録のうち、決定した者と理由がともに埋まったもの(節13 に理由が出る形)が1件以上あるか */
function changeLogRowHasReason(config, day) {
  if (!isRealDay(day)) return false;
  return (config?.changeLog ?? []).some((e) => String(e?.date ?? '').slice(0, 10) === day && isFilledValue(e?.decidedBy) && isFilledValue(e?.reason));
}
export function discouragedUnrecorded(config, d0) {
  const pairs = discouragedPairings(config);
  if (!pairs.length || !d0) return [];
  const t = tableWithHeader(sectionLines(d0, /2\.\s*兼務の可否/), { after: /^###\s*非推奨の兼務の記録/ });
  const iPair = colOf(t.header, /兼務する組/);
  const iWho = colOf(t.header, /責任者/);
  const iWhy = colOf(t.header, /理由/);
  return pairs.filter((p) => {
    const words = p.roles.map((r) => [...(PAIR_WORDS[r] ?? []), pairWord(p.names[p.roles.indexOf(r)])]);
    return !t.rows.some((r) => {
      const cell = pairWord(r[iPair >= 0 ? iPair : 0]);
      if (!words.every((ws) => ws.some((w) => w && cell.includes(w)))) return false;
      if (!(isFilledValue(r[iWho >= 0 ? iWho : 1]) && isFilledValue(r[iWhy >= 0 ? iWhy : 2]))) return false;
      // 理由の欄が節13 の特定の日付の行を指すときは、その行が在り理由を持つことも確かめる。
      // 指した行が当該の兼務の決定かどうかは自由な文の意味で、機械では確かめない(内部監査)
      const ref = nfkc(r[iWhy >= 0 ? iWhy : 2]).match(CHANGELOG_REF);
      if (ref && !changeLogRowHasReason(config, ref[1])) {
        p.refMissing = ref[1];
        return false;
      }
      return true;
    });
  });
}

/**
 * 保持者が1名以下のコア機能ごとに、技術負債台帳に是正の行があるかを確かめる(標準 3.4.3 要求事項6。process-compass #348・#441・#450、ADR-0200)。
 * ファイルを読まない純粋な関数。`core` は continuityState(...).core、`ledgerText` は技術負債台帳の本文(無ければ null)。
 * 是正の行は、次をすべて満たす行: 区分が「負債」/ 対象が NFKC で `コア理解:` から始まり、コロンの後の名前が運用引き継ぎ文書の節2 の名前と一致 /
 * 状態が「未返却」/ 返却の目安が、空・「—」・「未定」などの未記入でない(isFilledValue の判定。§1.3 の4の範囲内)。日付の形は求めない(区分「負債」の返却の目安は時期またはステージ)。
 * 責任者の記載と期限の中身は機械で閉じない。印(対象の先頭 `コア理解:`)の無い行は是正の行として見分けない。
 * 結果は表示だけにする。continuityState の problems・記載の欠落・G-7 の判定には入れない(要求事項7)
 */
export function coreRemediationState({ core, ledgerText }) {
  const norm = (v) => String(v ?? '').normalize('NFKC').replace(/\*/g, '').trim();
  const out = { ledger: ledgerText === null || ledgerText === undefined ? 'absent' : 'present', missing: [], checked: [] };
  const low = (Array.isArray(core) ? core : []).filter((c) => (c?.holders?.length ?? 0) <= 1);
  const rows = out.ledger === 'present' ? parseLedger(ledgerText) : [];
  const remediates = (row, name) => {
    if (norm(row.kind) !== '負債') return false;
    const m = /^コア理解:(.*)$/s.exec(norm(row.target));
    if (!m || m[1].trim() !== norm(name)) return false;
    if (norm(row.state) !== '未返却') return false;
    return isFilledValue(row.due);
  };
  for (const c of low) {
    out.checked.push(c.name);
    if (out.ledger === 'present' && !rows.some((r) => remediates(r, c.name))) out.missing.push(c.name);
  }
  return out;
}

/**
 * coreRemediationState の結果を、表示の文にする(次の一手と保証の開示の項目7 が同じ文を使う。IMPL-0645)。
 * 台帳が無ければ「確かめられない」を1つ、行が無ければ機能ごとに1つ。保持者が1名以下のコア機能が無ければ空。表示だけで、止める条件にも記載の欠落にも数えない
 */
export function coreRemediationLines(st) {
  if (!st?.checked?.length) return [];
  const mark = '印(対象の先頭 `コア理解:`)の無い行は是正の行として見分けない';
  if (st.ledger === 'absent') return [`技術負債台帳(docs/debt-ledger.md)が無く、コア機能 ${st.checked.map((n) => `「${n}」`).join('・')} の是正の行の登録を確かめられない(標準 3.4.3 要求事項6)。${mark}`];
  return st.missing.map((n) => `技術負債台帳に、コア機能「${n}」の是正の行(区分「負債」、対象 \`コア理解: ${n}\`、返却の目安に期限と責任者)が無い(標準 3.4.3 要求事項6)。${mark}。表示だけで、止める条件にも記載の欠落にも数えない`);
}

/** 非推奨の兼務の注記の文(/pit・構成の生成の出力・証跡の集約で同じ文を使う) */
export function discouragedText(p, { recorded = null } = {}) {
  return (
    `${p.names.join('と')}の責任者が同じ人(${p.person})。非推奨の兼務です(標準 第3章 3.5。拒否しません)。` +
    'D-0 節2「非推奨の兼務の記録」に、兼務する組・責任者・兼務を選んだ理由を書きます。記録が無いと、出荷判定の証跡の集約が記載の欠落として扱います。' +
    '既存の D-0 に「### 非推奨の兼務の記録」の表が無ければ、templates/00-d0-governance.md の節2 から見出しと表を写します' +
    (recorded === true ? '(記録あり)' : recorded === false ? '(**記録なし**)' : '') +
    (p.refMissing ? `。理由の欄が指す節13 の ${p.refMissing} の行が無い(または決定した者か理由が無い)` : '') +
    '。標準は代替の統制を課しません'
  );
}

// 日付らしい語: 数字の年・月・日の並び(区切りは / . 年 月 -)。YYYY-MM-DD の実在の日に解けないものを「書式」とみなす線
const DATE_LIKE = /\d{4}\s*[/.年-]\s*\d{1,2}\s*[/.月-]\s*\d{1,2}/;
export function continuityState(config, policy, { root = ROOT, day = null, acceptanceBacking = null } = {}) {
  const d0 = readText(D0_FILE, root);
  const seats = config.seats ?? [];
  const aiSeats = seats.filter((s) => s.performer);
  const problems = [];

  // 層1 の版(D-0 冒頭の行)
  const d0Policy = d0?.match(/品質保証の方針と受容の基準\(テンプレ11\)の版[::]\s*(.*)$/m)?.[1]?.trim() ?? null;

  const cycle = policy?.cycle ?? NO_CYCLE;

  // 後継(節9 の代理者=後継候補。席ごとに複数の行を書いてよい。第3章 3.4.3)。確認済みで、確認日が層1 の
  // 力量の確認の周期の内の候補を数え、層1 の「判断の席ごとの後継候補の最低数」と比べる。周期・最低数が空欄なら、
  // 候補を数えず全席を後継不在とする(テンプレ11「確認の周期と後継」の空欄の扱い)
  const dep = tableWithHeader(sectionLines(d0, /9\.\s*代行者/));
  const iStatus = colOf(dep.header, /確認の状態/);
  const iDay = colOf(dep.header, /確認日/);
  const successors = JUDGE_SEATS.map(([label, id]) => {
    const rows = dep.rows.filter((r) => nfkc(r[0]).includes(label));
    const candidates = rows
      .filter((r) => isFilledValue(r[1]) || isFilledValue(r[iStatus >= 0 ? iStatus : 3]))
      .map((r) => {
        const status = nfkc(r[iStatus >= 0 ? iStatus : 3]);
        const at = iDay >= 0 ? clean(r[iDay]) : '';
        const state = status === '確認済み' ? 'confirmed' : status === '暫定任命' ? 'provisional' : status === 'なし' ? 'none' : 'unrecorded';
        let why = null;
        // 候補に数えるのは、人の名簿(people[])の人へ対応づく氏名だけ。役割名(「品質保証部 課長」)や名簿に無い名義は数えない(#288 第3巡)
        const np = state === 'none' || !isFilledValue(r[1]) ? [] : nameProblems(config, r[1]);
        if (state !== 'confirmed') why = { provisional: '暫定任命(確認を経ていない)', none: '代理者なし', unrecorded: '確認の状態の記載が無い' }[state];
        else if (np.length) why = `${np[0]}。役割名や名簿に無い名義は候補に数えない(候補は名簿の人の氏名で書く)`;
        else if (!isRealDay(at)) why = '確認日(YYYY-MM-DD)が無い';
        else if (!cycle.competence) why = '層1 の AI を使わない力量の確認の周期が空欄のため、確認の有効性を判定できない';
        else if (!withinInterval(at, cycle.competence, day)) why = `確認日 ${at} が力量の確認の周期(${cycle.competence.raw})を過ぎている`;
        return { name: isFilledValue(r[1]) ? r[1] : null, state, at: isRealDay(at) ? at : null, counted: !why, why };
      });
    const counted = candidates.filter((c) => c.counted).length;
    const min = cycle.successorMin ? (cycle.successorMin[label] ?? null) : null;
    const state = candidates.some((c) => c.state === 'confirmed') ? 'confirmed' : candidates.some((c) => c.state === 'provisional') ? 'provisional' : candidates.some((c) => c.state === 'none') ? 'none' : 'unrecorded';
    const vacant = min === null ? true : counted < min;
    const reason = !vacant
      ? null
      : min === null
        ? `層1 の判断の席ごとの後継候補の最低数が${cycle.successorMin ? `この席について` : ''}空欄(確認済みの候補 ${counted} 名)`
        : `確認済みで周期内の候補 ${counted} 名 < 最低数 ${min} 名${candidates.filter((c) => !c.counted).length ? `(数えなかった候補: ${candidates.filter((c) => !c.counted).map((c) => `${c.name ?? '氏名なし'}: ${c.why}`).join(' / ')})` : ''}`;
    return { seat: label, role: id, deputy: candidates.find((c) => c.name)?.name ?? null, state, candidates, counted, min, vacant, reason };
  });

  // 縮退の3列(節12 の手で書く表)。実測の日が層1 の縮退の実測の頻度を過ぎた量、頻度が空欄の量は「未確認」へ戻す
  const deg = tableWithHeader(sectionLines(d0, /12\.\s*担い手と運用形態/), { after: /^###\s*縮退の3列/ });
  const iQty = colOf(deg.header, /処理できる量/);
  const iMeasured = colOf(deg.header, /実測の日/);
  const iStops = colOf(deg.header, /止める業務/);
  const iRecovery = colOf(deg.header, /復旧/);
  const degradation = aiSeats.map((s) => {
    const base = normKey(String(s.name ?? s.role).split(/[((]/)[0]);
    const row = deg.rows.find((r) => normKey(r[0]) === normKey(s.name) || (base && normKey(r[0]).startsWith(base)));
    const qty = row?.[iQty >= 0 ? iQty : 1] ?? null;
    const at = row && iMeasured >= 0 ? clean(row[iMeasured]) : '';
    const written = isFilledValue(qty) && !/未確認/.test(nfkc(qty));
    let lapse = null;
    if (written) {
      if (!isRealDay(at)) lapse = '実測の日(YYYY-MM-DD)が無い';
      else if (!cycle.degradation) lapse = '層1 の縮退の実測の頻度が空欄';
      else if (!withinInterval(at, cycle.degradation, day)) lapse = `実測の日 ${at} が縮退の実測の頻度(${cycle.degradation.raw})を過ぎている`;
    }
    const measured = written && !lapse;
    return {
      seat: s.name ?? s.role,
      role: s.role,
      fallback: s.fallback === 'stop' ? '止める' : s.fallback === 'human' ? '人へ戻す' : '未記入',
      quantity: !row ? '記載なし(未確認として扱う)' : !written ? '未確認' : lapse ? `未確認(${lapse}。記載: ${qty})` : qty,
      measuredAt: isRealDay(at) ? at : null,
      measured,
      stops: row && isFilledValue(row[iStops >= 0 ? iStops : 2]) ? row[iStops >= 0 ? iStops : 2] : null,
      recovery: row && isFilledValue(row[iRecovery >= 0 ? iRecovery : 3]) ? row[iRecovery >= 0 ? iRecovery : 3] : null,
    };
  });

  // 有事の決定者(節7 の有事の事象の表)。4つの事象 × 3つの決定の12欄。空欄は記載の欠落(テンプレ0「有事の決定者を
  // 決めておく」)。「層1 の項目4 による」は記入として受け付け、層1 の該当行の受容者が空欄でないことを確かめる
  const EMERGENCY_EVENTS = [
    ['重大事故', /重大事故/],
    ['情報漏えい', /情報漏えい/],
    ['契約変更', /契約変更/],
    ['規制変更', /規制変更/],
  ];
  const DECISIONS = ['停止の決定者', '切替の決定者', '顧客説明の決定者'];
  const emergencyRows = tableRows(sectionLines(d0, /7\.\s*障害時の指揮系統/), { after: /^\|\s*有事の事象/ });
  const emergencyMissing = [];
  if (d0) {
    for (const [ev, re] of EMERGENCY_EVENTS) {
      const row = emergencyRows.find((r) => re.test(nfkc(r[0])));
      DECISIONS.forEach((dec, i) => {
        const cell = row ? row[i + 1] : null;
        if (!row) emergencyMissing.push(`${ev}: ${dec}(行が無い)`);
        else if (/層1\s*の?\s*項目\s*4\s*による/.test(nfkc(cell))) {
          const pRow = (policy?.authority ?? []).find((a) => new RegExp(`有事の決定\\s*[::]\\s*${ev}`).test(nfkc(a.target)));
          if (!pRow || !isFilledValue(pRow.role)) emergencyMissing.push(`${ev}: ${dec}(「層1 の項目4 による」と書かれているが、層1 の項目4 の「有事の決定: ${ev}」の受容者が空欄)`);
        } else if (!isFilledValue(cell)) emergencyMissing.push(`${ev}: ${dec}`);
      });
    }
  }
  const emergencyBlank = emergencyMissing.length;

  // コア機能の理解保持者(運用引き継ぎ文書の節2)。本人以外の者が日付を付けて確認した記録を持つ人だけを数える
  // (第3章 3.4.3 の要求事項8)。確認日が層1 の力量の確認の周期を過ぎた行、周期が空欄の場合は数えない
  const handover = readText(HANDOVER_FILE, root);
  const ho = tableWithHeader(sectionLines(handover, /2\.\s*コア機能/));
  const iHolder = colOf(ho.header, /理解保持者|保持者/);
  const iBy = colOf(ho.header, /確認した者/);
  const iRec = colOf(ho.header, /確認の記録|確認日/);
  // 関わる登録した変更種別(第5章 5.4.6。保持者数が1名以下の機能に関わる種別の委任を止める)。
  // 列が無い旧い様式と空欄は、すべての登録した変更種別に関わるものとして扱う(null)。「なし」は関わる種別が無い
  const iTypes = colOf(ho.header, /変更種別/);
  const typesOf = (cell) => {
    const v = nfkc(cell);
    if (/^(なし|無し)$/.test(v)) return [];
    if (!isFilledValue(v)) return null;
    return v.split(/[、,，/／]/).map((x) => x.trim()).filter(Boolean);
  };
  const coreMap = new Map();
  for (const r of ho.rows.filter((x) => isFilledValue(x[0]))) {
    const name = r[0];
    if (!coreMap.has(name)) coreMap.set(name, { name, holders: [], uncounted: [], changeTypes: iTypes >= 0 ? typesOf(r[iTypes]) : null });
    const c = coreMap.get(name);
    if (iTypes >= 0 && c.changeTypes !== null) {
      // 同じ機能の行で書き方が違う場合は、広い側(null はすべての種別)へ倒す
      const more = typesOf(r[iTypes]);
      c.changeTypes = more === null ? null : [...new Set([...c.changeTypes, ...more])];
    }
    const by = iBy >= 0 ? r[iBy] : null;
    const rec = iRec >= 0 ? nfkc(r[iRec]) : '';
    const at = rec.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
    for (const h of clean(r[iHolder >= 0 ? iHolder : 1]).split(/[、,，・/／]|\s+と\s+/).map((x) => x.trim()).filter((x) => isFilledValue(x))) {
      // kind: 'missing'(本人以外の確認の記録を欠く。要求事項8 を欠く)・'lapsed'(確認日が周期を過ぎた)・
      // 'unresolved'(記録は読めるが、書式・層1 の欠けで数えられるか決まらない。集約は離脱に数えず、確かめられない旨を出す。ADR-0147)
      let why = null;
      let kind = null;
      if (iBy < 0) [why, kind] = ['確認した者と確認日の列が無い(旧い様式。名前だけでは数えない)', 'missing'];
      else if (!isFilledValue(by)) [why, kind] = ['確認した者が空欄', 'missing'];
      else if (signerKey(by) === signerKey(h) || samePerson(config, by, h)) [why, kind] = ['確認した者が保持者本人', 'missing'];
      // 日付らしい語(数字の年・月・日の並び)があり YYYY-MM-DD の実在の日に解けないときだけ、書式で決まらない(unresolved)。
      // 日付らしい語が無い(「演習」「未確認」など)は、確認日なしであり、要求事項8 を欠く(missing)
      else if (!at || !isRealDay(at)) [why, kind] = DATE_LIKE.test(rec) ? ['確認日が YYYY-MM-DD の実在の日の書式でない', 'unresolved'] : ['確認日(YYYY-MM-DD)が無い', 'missing'];
      else if (!cycle.competence) [why, kind] = [policy?.present === false ? '層1 なし(周期を読めない)' : '層1 の AI を使わない力量の確認の周期が空欄', 'unresolved'];
      else if (!withinInterval(at, cycle.competence, day)) [why, kind] = [`確認日 ${at} が力量の確認の周期(${cycle.competence.raw})を過ぎている`, 'lapsed'];
      const key = signerKey(h);
      if (why) c.uncounted.push({ name: h, why, kind });
      else if (!c.holders.includes(key)) c.holders.push(key);
    }
  }
  // written = 書いた保持者の異なる名の数。potential = 数えた名と、数えられるか決まらない名(kind unresolved)の和。
  // 集約は potential が1名以下なら、どう読んでも2名に届かない離脱として数える(ADR-0147 決定2)
  const core = [...coreMap.values()].map((c) => ({
    ...c,
    written: new Set([...c.holders, ...c.uncounted.map((u) => signerKey(u.name))]).size,
    potential: new Set([...c.holders, ...c.uncounted.filter((u) => u.kind === 'unresolved').map((u) => signerKey(u.name))]).size,
  }));

  // 退出の予行
  const ex = readExitRehearsals({ root });
  problems.push(...ex.problems);
  const opsAccountable = seats.find((s) => s.role === 'ai-ops')?.accountable ?? null;
  const rehearsals = ex.records.map((r) => {
    const why = [];
    const provider = clean(r?.provider);
    const alt = clean(r?.alternative?.provider);
    if (!isFilledValue(r?.model)) why.push('model が未記入');
    if (!isFilledValue(provider)) why.push('provider(現行の提供者)が未記入');
    if (!isFilledValue(alt)) why.push('alternative.provider(試した提供者)が未記入');
    else if (normKey(alt) === normKey(provider)) why.push('同じ提供者の世代交代は、退出の予行に数えない');
    if (!isRealDay(r?.at)) why.push('at(実施日)が日付でない');
    else if (day && r.at > day) why.push(`実施日 ${r.at} が判定の日より後`);
    const approved =
      isFilledValue(r?.approvedBy) && !nameProblems(config, r.approvedBy, { checkRoster: false }).length && (!opsAccountable || samePerson(config, r.approvedBy, opsAccountable));
    const baseline = clean(r?.baseline);
    const baselineInRepo = isFilledValue(baseline) && !/^[a-z]+:\/\//i.test(baseline) && fs.existsSync(path.join(root, baseline));
    return { model: clean(r?.model), provider, alternative: { provider: alt, model: clean(r?.alternative?.model) }, at: r?.at ?? null, valid: !why.length, why, approved, baseline: baseline || null, baselineInRepo };
  });
  for (const r of rehearsals) if (!r.valid) problems.push(`退出の予行の記録(${r.model || 'model 未記入'} / ${r.at ?? '日付なし'})を数えない: ${r.why.join('。')}`);
  // モデルを替えるときの導入の記録(第3章 3.12.3)
  const adoption = modelAdoptionState(config, { root });
  problems.push(...adoption.problems);
  problems.push(...seatQualificationProblems(aiSeats, adoption));
  // 依存先の欄(第3章 3.12.11 の要求事項2)。通知の期間とデータは記録から導けないため、AI運用担当者が構成の
  // dependencies[] へ書く(/process-change の種別 settings)。提供者の名前か models[] でモデルと対応づける
  const depEntries = Array.isArray(config.dependencies) ? config.dependencies : [];

  // 依存先の一覧
  const models = [...new Map(aiSeats.map((s) => [normKey(s.performer.model ?? ''), s.performer.model ?? null])).values()];
  const matchModel = (m, r) => {
    const a = normKey(m);
    const b = normKey(r.model);
    return Boolean(a && b && (a === b || a.includes(b) || b.includes(a)));
  };
  const dependencies = [];
  for (const m of models) {
    const own = rehearsals.filter((r) => r.valid && m && matchModel(m, r));
    const last = own.map((r) => r.at).sort().at(-1) ?? null;
    const alt = own.filter((r) => r.approved);
    const provider = own[0]?.provider ?? rehearsals.find((r) => m && matchModel(m, r))?.provider ?? null;
    const entry =
      depEntries.find((d) => Array.isArray(d?.models) && d.models.some((x) => m && matchModel(m, { model: x }))) ??
      depEntries.find((d) => provider && normKey(d?.provider) === normKey(provider)) ??
      null;
    // 退出の予行は1回で永続しない(第3章 3.12.3)。間隔が空欄なら記録があっても試していない
    const exitLapse = !own.length ? null : !cycle.exit ? '層1 の退出の予行の間隔が空欄' : !withinInterval(last, cycle.exit, day) ? `最後の予行 ${last} が退出の予行の間隔(${cycle.exit.raw})を過ぎている` : null;
    const notice = isFilledValue(entry?.noticePeriod) ? clean(entry.noticePeriod) : null;
    const data = isFilledValue(entry?.data) ? clean(entry.data) : null;
    dependencies.push({
      kind: 'モデル',
      name: m ?? '未記入',
      provider: provider ?? (isFilledValue(entry?.provider) ? clean(entry.provider) : '未記録'),
      seats: aiSeats.filter((s) => (s.performer.model ?? null) === m).map((s) => s.name ?? s.role),
      alternative: alt.length ? `あり(別の提供者 ${[...new Set(alt.map((r) => r.alternative.provider))].join(' / ')}。AI運用担当者の承認あり)` : 'なし',
      lastExitRehearsal: last ?? '未実施',
      exitLapse,
      noticePeriod: notice ?? '記録なし(構成の dependencies[] に通知の期間が無い)',
      data: data ?? '記録なし(構成の dependencies[] にデータの種別と保持の条件が無い)',
      fieldsBlank: [notice ? null : '通知の期間', data ? null : 'データ'].filter(Boolean),
      hasAlternative: alt.length > 0,
      exitTried: own.length > 0 && !exitLapse,
      // 導入の承認(第3章 3.12.3)。記録が無い構成は「導入の記録なし」と出す(欠落にはしない)
      adoption: (() => {
        const rec = adoption.adoptions.filter((x) => m && matchModel(m, { model: x.model }));
        if (!adoption.present || !rec.length) return '導入の記録なし';
        return rec.some((x) => x.approved) ? '承認あり' : '承認なし(導入の記録に欠け)';
      })(),
    });
  }
  const instructions = [...new Set(aiSeats.map((s) => s.performer.instructions).filter((v) => isFilledValue(v)))];
  dependencies.push({ kind: '指示資産', name: instructions.join(' / ') || 'CLAUDE.md・.claude/', inRepo: !instructions.some((v) => /^[a-z]+:\/\//i.test(clean(v))) });
  const baselines = [...new Set(rehearsals.filter((r) => r.baseline).map((r) => r.baseline))];
  if (aiSeats.length) dependencies.push({ kind: '試すための材料', name: baselines.join(' / ') || '所在の記録なし', inRepo: baselines.length > 0 && rehearsals.filter((r) => r.baseline).every((r) => r.baselineInRepo) });
  const keyPeople = [...new Set(seats.map((s) => s.accountable).filter(Boolean))];
  dependencies.push({ kind: '鍵となる個人', name: `席の責任者 ${keyPeople.length} 名、コア機能の理解保持者(本人以外の確認つき)${new Set(core.flatMap((c) => c.holders)).size} 名` });
  const dataRows = depEntries.filter((d) => isFilledValue(d?.data)).map((d) => `${clean(d.provider) || '提供者未記入'}: ${clean(d.data)}`);
  dependencies.push({ kind: 'データ', name: dataRows.join(' / ') || '記録なし(構成の dependencies[] に記載が無い)' });

  // 単一障害点の一覧(人に書かせない)
  const spof = [];
  for (const d of dependencies.filter((x) => x.kind === 'モデル')) {
    if (!d.hasAlternative) spof.push({ state: '代替の無い依存先', subject: d.name, detail: `提供者 ${d.provider}。3.12.3 で決めた別の提供者の代替が無い` });
    if (!d.exitTried) spof.push({ state: '退出を試していない依存先', subject: d.name, detail: d.exitLapse ? `${d.exitLapse}(第3章 3.12.3)` : '別の提供者で試した記録(退出の予行)が無い' });
    if (d.fieldsBlank.length) spof.push({ state: '通知の期間またはデータが空欄の依存先', subject: d.name, detail: `構成の依存先の欄が空欄(${d.fieldsBlank.join('・')})。単一障害点の候補(第3章 3.12.11 の要求事項4 の(7))`, candidate: true });
  }
  for (const g of degradation) {
    if (g.fallback === '止める') spof.push({ state: '止める席', subject: g.seat, detail: 'AI が使えないときの扱いが「止める」' });
    if (!g.measured) spof.push({ state: '縮退を確かめていない業務', subject: g.seat, detail: `人へ戻したときに処理できる量: ${g.quantity}` });
  }
  for (const s of successors) if (s.vacant) spof.push({ state: '後継不在の席', subject: s.seat, detail: s.reason });
  if (!handover) spof.push({ state: 'コア理解の保持者が1名以下', subject: 'コア機能', detail: `${HANDOVER_FILE} が無く、理解保持者を確かめられない` });
  else if (!core.length) spof.push({ state: 'コア理解の保持者が1名以下', subject: 'コア機能', detail: `${HANDOVER_FILE} の節2 にコア機能の記載が無い` });
  for (const c of core) {
    if (c.holders.length <= 1) {
      spof.push({ state: 'コア理解の保持者が1名以下', subject: c.name, detail: `理解保持者 ${c.holders.length} 名(本人以外の確認つき)${c.uncounted.length ? `。数えなかった名前: ${c.uncounted.map((u) => `${u.name}(${u.why})`).join(' / ')}` : ''}` });
    }
  }
  for (const d of dependencies) {
    if (d.inRepo === false) spof.push({ state: '自組織に無い資産', subject: d.kind, detail: `${d.name}(自組織の管理するリポジトリで所在を確かめられない)` });
  }
  // 確認の周期と後継の表の、組織継続の側の状態へ倒さない欄(項目7 に出す)
  const cycleNotices = [];
  if (!cycle.drill) cycleNotices.push('演習の頻度を定めていない(層1 の「確認の周期と後継」の演習の頻度が空欄)');
  if (!cycle.trainer) cycleNotices.push('育成の担当(役割)が空欄。後継不在の受容を更新できない');

  // 受容の記録(D-0 節15)と照合する
  const acceptLines = sectionLines(d0, /15\.\s*組織継続の状態の受容/);
  const acceptRows = tableRows(acceptLines).filter((r) => r.some((c) => isFilledValue(c)));
  const acceptances = acceptRows.map((r) => {
    const [state, subject, by, until, version] = r;
    const why = [];
    const re = AUTHORITY_OF_STATE[nfkc(state)];
    if (!re) why.push(`状態「${state}」は、一覧の語に当たらない`);
    if (!isRealDay(until)) why.push('受容の期限が日付(YYYY-MM-DD)でない(期限の無い受容は数えない)');
    if (!isFilledValue(version)) why.push('照らした層1 の版が未記入');
    const auth = checkAuthority(config, policy, re ?? /^$/, by, {});
    why.push(...auth.problems);
    // 育成の担当が空欄の層1 では、後継不在の受容を更新できない(テンプレ11「確認の周期と後継」の空欄の扱い)
    if (nfkc(state) === '後継不在の席' && !cycle.trainer) why.push('層1 の育成の担当(役割)が空欄のため、後継不在の受容を受け付けない');
    // 受容の記名の帰属(#428 突合 M-1)。期限内の受容は単一障害点の記載の欠落を外す効力を持つため、受容の行を今の形で入れた変更の
    // 作成者・承認者に受容した者のアカウントがあるかを、呼び出し側(出荷の集約)が渡す acceptanceBacking で確かめる。期限を過ぎた受容は
    // 効力を持たない(欠落のまま)ため確かめない。渡さない呼び出し(next・単体の実行など手元の道具)は名前で照合する
    const notes = [...auth.notes];
    let attribution = null;
    if (!why.length && acceptanceBacking && (!day || until >= day)) {
      const line = acceptLines.find((l) => l.trimStart().startsWith('|') && [state, subject, by, until].every((v) => !isFilledValue(v) || l.includes(String(v).trim()))) ?? null;
      attribution = acceptanceBacking({ state: nfkc(state), subject, by, until, line });
      if (!attribution?.backed) why.push(`受容の記名の帰属を確かめられない(名前の一致だけでは数えない): ${attribution?.why ?? '受容の行を入れた変更の記録を読めない'}`);
      else notes.push(`帰属: ${attribution.note}`);
    }
    return { state: nfkc(state), subject, by, until, version, valid: !why.length, why, notes, attribution };
  });
  const expired = [];
  for (const item of spof) {
    const subj = normKey(item.subject);
    const own = acceptances.filter((a) => a.state === item.state && subj && (normKey(a.subject).includes(subj) || subj.includes(normKey(a.subject))) && isFilledValue(a.subject));
    const valid = own.filter((a) => a.valid);
    const current = valid.filter((a) => !day || a.until >= day);
    if (current.length) item.acceptance = { status: 'accepted', by: current[0].by, until: current[0].until, version: current[0].version, notes: current[0].notes };
    else if (valid.length) {
      const last = valid.map((a) => a.until).sort().at(-1);
      item.acceptance = { status: 'expired', until: last, by: valid.find((a) => a.until === last).by };
      expired.push(item);
    } else if (own.length) item.acceptance = { status: 'invalid', why: own.flatMap((a) => a.why) };
    else item.acceptance = { status: 'none' };
  }

  return {
    d0Present: Boolean(d0),
    d0Policy,
    successors,
    degradation,
    emergencyBlank: d0 ? emergencyBlank : null,
    emergencyMissing,
    // 記録の無い非推奨の兼務(第3章 3.5。#312)。D-0 が無ければ読まない
    discouragedUnrecorded: discouragedUnrecorded(config, d0),
    cycle: { drill: cycle.drill?.raw ?? null, exit: cycle.exit?.raw ?? null, degradation: cycle.degradation?.raw ?? null, competence: cycle.competence?.raw ?? null, successorMin: cycle.successorMin, trainer: cycle.trainer },
    cycleNotices,
    core,
    rehearsals,
    dependencies,
    spof,
    acceptances,
    expired,
    problems,
    adoptionNotes: adoption.notes,
  };
}

// ---------------------------------------------------------------- 測定の記録・席の責任者の力量・実環境の統制(#288 第6巡)
//
// 出荷の集約(aggregate-evidence)と次の一手(next.mjs)と導入前の検証(adoption-trial)が同じ読み取りを使う。
// 変化点の後の失効・後継不在・未確認が、出荷の直前の集約でしか現れない状態(第5巡の穴N)を無くすため、
// 読み取りをここへ置き、next.mjs が注記として出す。要約・評価は足さない

/** 検出能力の測定の記録。記録の置き場(導入前の検証の tally が書き、コミットされる)を先に読む。evidence/ は記録の置き場が空のときの経路 */
export const SEEDED_SOURCES = ['docs/adoption-trial/seeded-errors.json', 'evidence/seeded-errors.json'];
/** 実環境の統制の確認の記録(附属書I I.11 の要件⑦。adoption-trial env-check が書く) */
export const ENV_CHECK_FILE = 'docs/adoption-trial/env-check.json';
export { JUDGE_SEATS };

/** 測定の記録を読む。採った出所と、読まなかった記録(記録の置き場に記録があるときの evidence/)を返す */
export function readSeededRecord({ root = ROOT } = {}) {
  const candidates = SEEDED_SOURCES.filter((p) => fs.existsSync(path.join(root, p)))
    .map((p) => {
      try {
        return { source: p, value: JSON.parse(fs.readFileSync(path.join(root, p), 'utf8')) };
      } catch (e) {
        return { source: p, value: null, error: e.message };
      }
    })
    .filter((c) => c.value && typeof c.value === 'object');
  const pick = candidates.find((c) => c.source === SEEDED_SOURCES[0]) ?? candidates[0] ?? null;
  const value = pick?.value ?? null;
  return {
    source: pick?.source ?? null,
    value,
    ignored: candidates.filter((c) => c !== pick),
    human: value ? (value.human ?? (value.ai === undefined ? value : null)) : null,
    ai: value?.ai ?? null,
  };
}

/** AI の担い手の識別(モデル / 指示資産の版)。測定の記録の performers[] と現在の構成を同じ形で比べる */
export const performerIdentity = (p) => `${p?.model ?? '(モデル未記入)'} / ${p?.instructions ?? '(指示資産の版 未記入)'}`;

/**
 * AI の層の測定した担い手の識別(記録の performers[])と、現在の構成の識別の差。記録に識別が無ければ null
 * (日付の比較で補うのは呼び出し側)。差が1つでもあれば、その層の値は失効している(附属書H H.6 項目6。#288 第5巡 I)
 */
export function aiIdentityMismatch(config, seededAi) {
  const recorded = Array.isArray(seededAi?.performers) ? seededAi.performers : null;
  if (!seededAi || !recorded) return null;
  const performerSeats = (config.seats ?? []).filter((s) => s.performer);
  const now = performerSeats.map((s) => ({ seat: s.name ?? s.role, role: s.role, id: performerIdentity(s.performer) }));
  const rec = recorded.map((p) => ({ seat: p.seat ?? p.role ?? null, role: p.role ?? null, id: performerIdentity(p) }));
  const diffs = [];
  for (const n of now) {
    const r = rec.find((x) => (x.role && x.role === n.role) || (x.seat && x.seat === n.seat));
    if (!r) diffs.push(`${n.seat}: 測定の記録に無い席(現在 ${n.id})`);
    else if (r.id !== n.id) diffs.push(`${n.seat}: 測定 ${r.id} → 現在 ${n.id}`);
  }
  for (const r of rec) if (!now.some((n) => (r.role && r.role === n.role) || (r.seat && r.seat === n.seat))) diffs.push(`${r.seat ?? '(席の記録なし)'}: 測定した席が現在の構成に無い`);
  return diffs;
}

/** 名簿の体制の内の人か(外部の確認者と組織上の任命権者は体制の内に数えない) */
function inRosterInside(config, name) {
  const p = resolveSigner(config, name);
  return Boolean(p) && p.external !== true && p.appointer !== true;
}

/**
 * 人の層の測定した見つける者と、現在の独立レビュアの席の責任者・名簿の対応(#288 第6巡 O)。
 *
 * 人の層の検出率は、測定した見つける者(個人の集合)の能力の値である。測定の後に見つける者が席を離れれば、値は
 * 現在の体制の検出能力を示さない。AI の層の失効(担い手の識別の不一致)と同じ理屈が当たる。規則は次のとおり。
 *   (a) 測定した見つける者の全員が、名簿(体制の内)にも独立レビュアの席にも居なければ、失効
 *   (b) 一部が名簿から離れた場合、記録に各人の指摘(perFinder[].hits)があれば、残る者の指摘の和集合で値を読み直す
 *       (読み直した値も目隠しの測定である)。無ければ失効(離れた者の指摘を除いた値を読み直せない)
 *   (c) 現在の独立レビュアの席の責任者が測定した見つける者に含まれなければ、注記(再測定の契機)。層1 の「人の層の
 *       再測定の契機」に「席の責任者の交代」とあれば失効。「見つける者の離脱」とあれば、(b) の読み直しをせず失効
 * 旧い記録(finders が無い)は対応を出せない。その旨を返す(失効にはしない。測定時点の体制を機械で示せないため)
 */
export function humanFinderState(config, policy, seededHuman) {
  if (!seededHuman || typeof seededHuman !== 'object') return null;
  const finders = [...new Set([...(Array.isArray(seededHuman.finders) ? seededHuman.finders : []), ...(isFilledValue(seededHuman.finder) && !Array.isArray(seededHuman.finders) ? [seededHuman.finder] : [])].map((x) => String(x ?? '').trim()).filter(Boolean))];
  const seat = (config.seats ?? []).find((s) => s.role === 'independent-reviewer');
  const accountable = seat?.accountable ? resolveSigner(config, seat.accountable)?.name ?? seat.accountable : null;
  const trigger = policy?.cycle?.humanRemeasure ?? parseHumanRemeasure(null);
  if (!finders.length) {
    return { recorded: false, finders: [], accountable, accountableIncluded: null, departed: [], remaining: [], expired: false, why: null, recomputed: null, trigger, notes: ['測定した見つける者の記録が無い(旧い記録)。現在の席の責任者・名簿との対応を出せない。tally をやり直すと記録に見つける者が入る'] };
  }
  const mapping = finders.map((name) => ({ name, isAccountable: Boolean(accountable) && samePerson(config, name, accountable), inRoster: inRosterInside(config, name) }));
  const accountableIncluded = Boolean(accountable) && mapping.some((m) => m.isAccountable);
  const departed = mapping.filter((m) => !m.inRoster && !m.isAccountable).map((m) => m.name);
  const remaining = mapping.filter((m) => m.inRoster || m.isAccountable).map((m) => m.name);
  const notes = [];
  let expired = false;
  let why = null;
  let recomputed = null;
  if (!remaining.length) {
    expired = true;
    why = `測定した見つける者(${finders.join('・')})の全員が、名簿(体制の内)にも独立レビュアの席にも居ない`;
  } else if (accountable && !accountableIncluded && trigger.accountable) {
    expired = true;
    why = `層1 の「人の層の再測定の契機」(${trigger.raw})に当たる。現在の独立レビュアの席の責任者 ${accountable} が、測定した見つける者(${finders.join('・')})に含まれない`;
  } else if (departed.length && trigger.departure) {
    expired = true;
    why = `層1 の「人の層の再測定の契機」(${trigger.raw})に当たる。測定した見つける者のうち ${departed.join('・')} が名簿(体制の内)から離れた`;
  } else if (departed.length) {
    // (b) 残る者の指摘の和集合で読み直す。各人の指摘(hits: 注入の添字)が記録に無い旧い記録は読み直せない
    const per = seededHuman.perFinder && typeof seededHuman.perFinder === 'object' ? seededHuman.perFinder : {};
    const hitsOf = (who) => {
      const key = Object.keys(per).find((k) => samePerson(config, k, who)) ?? null;
      return key && Array.isArray(per[key]?.hits) ? per[key].hits : null;
    };
    const lists = remaining.map(hitsOf);
    if (lists.every((l) => Array.isArray(l))) {
      const union = new Set(lists.flat().map((x) => String(x)));
      const seeded = Number(seededHuman.seeded ?? seededHuman.injected ?? seededHuman.total ?? 0);
      recomputed = { detected: union.size, seeded, rate: seeded ? union.size / seeded : null, finders: remaining, departed };
      notes.push(`測定した見つける者のうち ${departed.join('・')} が名簿(体制の内)から離れた。値は、残る見つける者(${remaining.join('・')})の指摘の和集合(検出 ${union.size} 件 / 注入 ${seeded} 件)で読み直した。再測定の契機`);
    } else {
      expired = true;
      why = `測定した見つける者のうち ${departed.join('・')} が名簿(体制の内)から離れ、記録に各人の指摘(perFinder[].hits)が無いため、残る者の値を読み直せない`;
    }
  }
  if (accountable && !accountableIncluded && !expired) {
    notes.push(`現在の独立レビュアの席の責任者 ${accountable} は、測定した見つける者(${finders.join('・')})に含まれない。測定値は測定した見つける者の値であり、現在の責任者の検出能力を示さない(再測定の契機。層1 の「人の層の再測定の契機」は${trigger.blank ? '空欄' : `「${trigger.raw}」`})`);
  }
  if (!accountable) notes.push('独立レビュアの席の責任者が未記入のため、席の責任者との対応を出せない');
  return { recorded: true, finders, mapping, accountable, accountableIncluded, departed, remaining, expired, why, recomputed, trigger, notes };
}

/**
 * 席の責任者本人の、AI を使わずに判断できる力量の確認(第3章 3.4.3 要求事項1。#288 第6巡 R)。
 * 記録は構成の seats[].competence(/process-change の種別 accountable で、任命と同時か後に書く)。
 * 確認日が層1 の「AI を使わない力量の確認の周期」を過ぎた確認は失効。周期が空欄なら有効性を判定できない。
 * 記録の無い任命は「確認を経ない任命」(3.4.3 要求事項3。暫定任命として扱う)
 */
export function competenceState(config, policy, { day = null } = {}) {
  const cycle = policy?.cycle ?? NO_CYCLE;
  return JUDGE_SEATS.map(([label, role]) => {
    const seat = (config.seats ?? []).find((s) => s.role === role);
    const accountable = seat?.accountable ? resolveSigner(config, seat.accountable)?.name ?? seat.accountable : null;
    const c = seat?.competence && typeof seat.competence === 'object' ? seat.competence : null;
    let status = 'valid';
    let why = null;
    let nextDue = null;
    if (!accountable) {
      status = 'no-accountable';
      why = '席の責任者が未記入';
    } else if (!c) {
      status = 'missing';
      why = '任命時の力量の確認の記録が無い(確認を経ない任命。暫定任命として扱う。3.4.3 要求事項1・3)';
    } else if (c.person && !samePerson(config, c.person, accountable)) {
      status = 'missing';
      why = `記録は前任(${c.person})のもの。現在の責任者 ${accountable} の確認の記録が無い`;
    } else if (!isRealDay(c.confirmedAt)) {
      status = 'invalid';
      why = '確認日(YYYY-MM-DD)が無い';
    } else if (!isFilledValue(c.confirmedBy) || samePerson(config, c.confirmedBy, accountable)) {
      status = 'invalid';
      why = isFilledValue(c.confirmedBy) ? '確認した者が本人(自己申告は認めない。3.4.3 要求事項2)' : '確認した者が未記入';
    } else if (!cycle.competence) {
      status = 'cycle-blank';
      why = '層1 の AI を使わない力量の確認の周期が空欄のため、確認の有効性を判定できない';
    } else {
      nextDue = intervalEnd(c.confirmedAt, cycle.competence);
      if (!withinInterval(c.confirmedAt, cycle.competence, day)) {
        status = 'expired';
        why = `確認日 ${c.confirmedAt} が力量の確認の周期(${cycle.competence.raw})を過ぎている(失効。期限 ${nextDue})`;
      }
    }
    // 確認した者が人の名簿の外(外部の研修機関・前任の部門長など)の記録は受け付け、注記を付ける(#288 第7巡 T)。
    // 名簿の外の名前は機械で突合できないため、確認の記録に所属・役職を書き、内部監査の観点6(名簿の実在)で確かめる
    const judged = ['valid', 'expired', 'cycle-blank'].includes(status);
    const outsideRoster = judged && isFilledValue(c?.confirmedBy) && !resolveSigner(config, c.confirmedBy);
    const note = outsideRoster ? `確認した者 ${c.confirmedBy} は名簿の外(受け付ける。所属・役職は確認の記録 ${c.record ?? '所在なし'} で示す。内部監査の観点6 で名簿と突合する)` : null;
    return { seat: label, role, accountable, record: c, status, why, nextDue, ok: status === 'valid', outsideRoster, note };
  });
}

/**
 * 席の適合性確認の記録の所在と、確認の対象のモデルの導入の記録(第3章 3.4.2 要求事項2・5、3.12.3。IMPL-0640・IMPL-0643)。
 *   - 0640: 適合性確認の記録(seats[].qualification)があるのに、確認の記録の所在(qualification.record)が無い席を挙げる。実在の有無だけを見る
 *     (所在の指す先の中身、再現と欠陥注入が行われたか、事例の正解の出所は確かめない。確かめる者: AI維持管理者の席の責任者と内部監査)
 *   - 0643: 確認の対象のモデル(qualification.performer.model。無ければ performer.model)が、導入の記録(MODEL_ADOPTION_FILE)に
 *     同じ識別(正規化の一致)で在り、その記録に問題が無いことを求める。導入の記録のファイルが無いときは「確かめられない」と出す。
 *     評価の中身(正解の正しさ・一致の十分さ)は確かめない(IMPL-0405 と同じ)
 * 表示だけで止めない(continuityState の問題の一覧と同じ扱い)。
 */
export function seatQualificationProblems(aiSeats, adoption) {
  const out = [];
  for (const s of aiSeats) {
    const q = s.qualification;
    if (!q) continue;
    const label = s.name ?? s.role;
    if (!isFilledValue(q.record)) out.push(`${label}: 適合性確認の記録の所在(seats[].qualification.record)が無い。確認に用いた再現と欠陥注入の記録の所在を書く(第3章 3.4.2 要求事項2・5)`);
    const model = q.performer?.model ?? s.performer?.model;
    if (!isFilledValue(model)) continue;
    if (!adoption.present) {
      out.push(`${label}: 適合性確認の対象のモデル ${model} は、3.12.3 で決めた記録を確かめられない(${MODEL_ADOPTION_FILE} が無い)`);
      continue;
    }
    // 導入の記録(model-adoption.mjs の norm)と同じ正規化: NFKC・小文字・空白の除去だけ。括弧は除かない(x(1) と x1 を同じモデルに数えない)
    const modelKey = (v) => nfkc(String(v ?? '').trim()).toLowerCase().replace(/\s+/g, '');
    const rec = adoption.adoptions.find((a) => modelKey(a.model) === modelKey(model));
    if (!rec) out.push(`${label}: 適合性確認の対象のモデル ${model} が導入の記録(${MODEL_ADOPTION_FILE})に無い。3.12.3 で決めていないモデルを席の確認の対象にしない(第3章 3.4.2)`);
    else if (!rec.approved) out.push(`${label}: 適合性確認の対象のモデル ${model} の導入の記録に問題がある(${rec.why.slice(0, 2).join('。')})。3.12.3 で決めていないモデルを席の確認の対象にしない(第3章 3.4.2)`);
  }
  return out;
}

/**
 * 判断を担う4席の外の席の、任命の確認の記録(seats[].competence。第3章 3.4.1 要求事項1〜3。IMPL-0636)。
 * 4席の外では任意。書いた席は4席と同じ照合(本人以外・日付・所在)を当て、欠けは注意として返す(失敗にしない)。
 * 要求事項5 の確認の有効期間は4席の外では確かめない(周期を照らさない)。確認の中身は確かめない(確かめる者: 任命する者。D-0 表1)
 */
export function appointmentConfirmationState(config) {
  const out = [];
  for (const seat of config.seats ?? []) {
    if (JUDGE_SEATS.some(([, id]) => id === seat.role)) continue;
    const accountable = seat.accountable ? resolveSigner(config, seat.accountable)?.name ?? seat.accountable : null;
    if (!accountable) continue;
    const c = seat.competence && typeof seat.competence === 'object' ? seat.competence : null;
    let status = 'recorded';
    let why = null;
    if (!c) {
      status = 'unrecorded';
      why = '任命の確認の記録なし(4席の外では任意)';
    } else if (c.person && !samePerson(config, c.person, accountable)) {
      status = 'unrecorded';
      why = `任命の確認の記録は前任(${c.person})のもの。現在の責任者 ${accountable} の記録なし`;
    } else if (!isRealDay(c.confirmedAt)) {
      status = 'invalid';
      why = '確認日(YYYY-MM-DD)が無い';
    } else if (!isFilledValue(c.confirmedBy) || samePerson(config, c.confirmedBy, accountable)) {
      status = 'invalid';
      why = isFilledValue(c.confirmedBy) ? '確認した者が本人(自己申告は認めない)' : '確認した者が未記入';
    } else if (!isFilledValue(c.record)) {
      status = 'invalid';
      why = '確認の記録の所在が未記入';
    }
    out.push({ seat: seat.name ?? seat.role, role: seat.role, accountable, record: c, status, why, ok: status === 'recorded' });
  }
  return out;
}

/**
 * 第5章 5.4.7「AI を用いない実施」の機会の確保(IMPL-1021・1022)。保証の開示の項目7 に出す状態を、記録から導く。
 * 止めない(記載の欠落・組織継続の側の状態に入れない。ADR-0179 決定2)。実施の中身と事実は確かめない(EV-0322)。
 *   範囲  scope = L3 の範囲の変更種別の id(autonomy.mjs の l3ScopeIds。D-0 の表と同じ導き方)。無ければ空を返す
 *   層1   層1 そのものが無い案件は、頻度の表示(freqNotice)だけを重ねて出さない(別の欠落として出る)。記録が無いの表示は層1 に依らず出す。層1 があり行が無い・空欄は「空欄」
 *   記録  D-0 節12 の「AI を用いない実施の記録」(実施した日・対象領域・実施者)。数える行 = 実施した日が実在の日で基準日以前、
 *         対象領域が範囲の名と一致(先頭の「登録した変更種別」は除く)、実施者が1名以上で、そのすべてが人の名簿にあり AI の名義でない
 *   基準日 day(呼び出し側が渡す)。頻度を過ぎる日は practiceDue(月末を繰り越さない)
 * 実施者の名は返さない(組織の外へ渡す形でも、範囲の名・日付・頻度だけを出せる)
 */
export function aiFreePracticeState(config, policy, { root = ROOT, day = null, scope = [] } = {}) {
  const ids = [...new Set((scope ?? []).map((v) => String(v ?? '')))].filter(Boolean);
  const empty = { scope: ids, day, freq: { blank: false, raw: null, readable: false }, freqNotice: null, ranges: [], d0Present: false, tablePresent: false };
  if (!ids.length) return empty;
  const noPolicy = policy?.present === false;
  const cycle = noPolicy ? NO_CYCLE : (policy?.cycle ?? NO_CYCLE);
  const d0 = readText(D0_FILE, root);
  const t = tableWithHeader(sectionLines(d0, /12\.\s*担い手と運用形態/), { after: /^\*\*AI を用いない実施の記録/ });
  const iDay = colOf(t.header, /実施した日/);
  const iArea = colOf(t.header, /対象領域/);
  const iBy = colOf(t.header, /実施者/);
  const counted = t.rows
    .map((r) => {
      const at = clean(r[iDay >= 0 ? iDay : 0]);
      const area = nfkc(r[iArea >= 0 ? iArea : 1]).replace(/^登録した変更種別\s*/, '').trim();
      const names = String(r[iBy >= 0 ? iBy : 2] ?? '')
        .split(/[、,，/／]/)
        .map((n) => clean(n))
        .filter(Boolean);
      const okBy = names.length > 0 && names.every((n) => resolveSigner(config, n) && !aiNameBlocked(config, n));
      const okDay = isRealDay(at) && (!day || at <= day);
      return okBy && okDay ? { at, area } : null;
    })
    .filter(Boolean);
  const freq = cycle.aiFree;
  const ranges = ids.map((id) => {
    const rows = counted.filter((c) => c.area === nfkc(id).trim());
    const last = rows.map((c) => c.at).sort().pop() ?? null;
    const due = last && freq ? practiceDue(last, freq) : null;
    const status = !last ? 'no-record' : due && day && due < day ? 'overdue' : 'ok';
    return { id, last, due, status };
  });
  return {
    scope: ids,
    day,
    freq: { blank: !isFilledValue(cycle.aiFreeRaw), raw: cycle.aiFreeRaw, readable: Boolean(freq), interval: freq },
    freqNotice: freq || noPolicy ? null : `AI を用いない実施の頻度を定めていない(層1 の値: ${cycle.aiFreeRaw ?? '空欄'})`,
    ranges,
    d0Present: Boolean(d0),
    tablePresent: t.header.length > 0,
  };
}

/** aiFreePracticeState の表示の文(保証の開示の項目7)。実施者の名は含めない */
export function aiFreePracticeTexts(st) {
  const out = [];
  if (!st?.scope?.length) return out;
  if (st.freqNotice) out.push(st.freqNotice);
  for (const r of st.ranges) {
    if (r.status === 'no-record') out.push(`AI を用いない実施の記録が無い(範囲: ${r.id})`);
    else if (r.status === 'overdue') out.push(`AI を用いない実施が頻度を過ぎている(範囲: ${r.id}、最後の実施の日: ${r.last}、頻度: ${st.freq.raw}、期限: ${r.due})`);
  }
  return out;
}

/** 名簿の外の確認した者の注記の短い形(D-0 節9・集約・次の一手で同じ語) */
export const OUTSIDE_ROSTER = '(名簿の外)';

/** 実環境の統制の確認の項目(附属書I I.11 要件⑦。#315 R-4 で旧来のブランチ保護・CODEOWNERS・バイパスの主体を足した) */
export const ENV_CHECK_ITEMS = [
  ['ruleset', 'ルールセットの適用(必須チェック gate-g5。G-6 が有効なら要求する承認の数・最後の push の後の承認・コードオーナー)'],
  ['classicProtection', '旧来のブランチ保護との重なり(gh api …/branches/<branch>/protection)'],
  ['codeowners', '効いている CODEOWNERS の所在と codeowners/errors の結果'],
  ['bypass', 'ルールセットのバイパスの主体(bypass_actors)'],
  ['prReviews', 'PR のレビューの取得(gate-g5 が PR_REVIEWS に渡す gh api …/pulls/N/reviews)'],
  ['shipEvidence', 'ship-evidence の成果物の取得(gate-g5 の実行の license-scan・test-results)'],
  // 配備の統制を狭める措置の事実(process-compass #346 / ADR-0090)。標準 第4章 G-8 の適合の判定には使わない。
  // GITHUB_TOKEN の書き込みは、これらの設定では参照に限れない(未達の経路を狭めるだけ)
  ['workflowPermissions', 'Workflow permissions の既定(GITHUB_TOKEN の既定の権限。上限ではなく出発点)'],
  ['actionsApproval', 'Actions による PR の承認の可否(can_approve_pull_request_reviews)'],
  ['environments', 'Environment の配備の参照の限定(delegated-merge を含む)'],
];

/**
 * 記録用ブランチ(records)の所見(#321 段階 2 / pit-in-template #54)。env-check が同じ記録の findings へ書き、/pit の注記と
 * 出荷の集約(項目4 の表)が表示する。**項目(ENV_CHECK_ITEMS)へは昇格させない**。確認済みの判定(confirmed)に入れない理由は 2 つ。
 * (1) 記録用ブランチは最初のマージで record-copy.yml が作るため、初期化の直後は無いのが正常で、未確認に倒すと採用の前に確かめられない。
 * (2) 既定ブランチの bypass actor と、GITHUB_TOKEN/App の承認が required approving review に数えられるかは、強制層の縮小の有無を
 * 示す事実であり、構成との一致・不一致で判定する項目ではない。
 * 一致しない所見(mismatch)は、保護の欠落または強制層の縮小であり、/pit が AI維持管理者の席へ、集約が保証の開示へ出す(欠落にはしない)
 */
export const ENV_CHECK_FINDINGS = [
  ['recordsBranch', '記録用ブランチ(records)の存在と保護(non_fast_forward・deletion。bypass actor なし)'],
  ['recordCopy', 'record-copy.yml の存在と直近の実行の成否'],
  ['recordsCopy', '最新のマージ済み PR の写し(records/reviews/pr-<n>.json)の到着'],
  ['defaultBypass', '既定ブランチのルールセットの bypass actor(Integration など)'],
  ['approvalCounting', 'GITHUB_TOKEN/App の承認が required approving review に数えられる組織設定'],
];

/** 所見の状態の語(/pit・集約・導入前の検証の記録で同じ語) */
export const FINDING_STATUS_LABEL = { confirmed: '確認済み', mismatch: '一致しない', unknown: 'API で取れない', unconfirmed: '未確認(読めない)' };

/** 記録の findings を、所見の一覧(id・label・status・detail・evidence)にする。記録が無い・所見が無い記録は、理由を detail に書く */
export function envFindingsOf(record, { recordMissing = false } = {}) {
  return ENV_CHECK_FINDINGS.map(([id, label]) => {
    const f = record?.findings?.[id] ?? null;
    if (recordMissing) return { id, label, status: 'unconfirmed', detail: '記録なし', evidence: null };
    if (!record?.findings) return { id, label, status: 'unconfirmed', detail: '記録に所見(findings)が無い(段階 2 より前の env-check。実行し直す)', evidence: null };
    if (!f) return { id, label, status: 'unconfirmed', detail: '記録に所見の項目が無い', evidence: null };
    const status = ['confirmed', 'mismatch', 'unknown'].includes(f.status) ? f.status : 'unconfirmed';
    return { id, label, status, detail: String(f.detail ?? '詳細なし'), evidence: f.evidence && typeof f.evidence === 'object' ? f.evidence : null };
  });
}

/** 所見の 1 行の要約(一致しない所見を先に。無ければ null) */
export function envFindingsText(findings) {
  if (!Array.isArray(findings) || !findings.length) return null;
  const order = { mismatch: 0, unconfirmed: 1, unknown: 2, confirmed: 3 };
  return [...findings]
    .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9))
    .map((f) => `${f.label.split('(')[0]} ${f.status === 'mismatch' ? '**一致しない**' : FINDING_STATUS_LABEL[f.status] ?? f.status}(${f.detail})`)
    .join(' / ');
}

/**
 * env-check の結果の4値(#315 R-4)。確認済み / 不一致 / 未確認(理由つき)/ 対象外。
 * 対象外は確認済みに数えない(V-1: 2値では「確かめる項目なし」が確認済みに重なっていた)。
 * 読めた空の一覧は「不一致」、読めなかった場合は「未確認」で区別する
 */
export const ENV_STATUS_TEXT = { confirmed: '確認済み', mismatch: '不一致', unconfirmed: '未確認', notApplicable: '対象外' };

/** 未確認の理由。権限不足で読めない・実行していない を区別する(#315 R-4) */
export const ENV_REASON_TEXT = {
  permission: '権限不足で読めない',
  plan: 'プランの制約で使えない(権限を上げても直らない。公開か有料のプランで使える)',
  'not-run': '実行していない',
  unreadable: '読めない(gh が無い・未認証・模擬)',
  'no-subject': '確かめる対象がまだ無い',
  'no-evidence': '実環境の識別を欠く',
  legacy: '旧い形の記録(4値より前)',
  'na-not-allowed': '対象外にできない項目・場合',
};

/**
 * 項目を対象外と読んでよい場合(#315 突合 X-1)。書く側(env-check)が対象外を出す2つの場合に限り、読む側でも同じ条件を確かめる。
 * 記録はリポジトリの中のファイルで手で書けるため、対象外を重ねて全体を確認済みに至る経路を読む側で塞ぐ。
 * ルールセット・旧来の保護・PR のレビュー・ship-evidence は対象外にしない。CODEOWNERS は現在の構成がコードオーナーの承認を
 * 要しない場合だけ、バイパスは同じ記録のルールセットが「不一致」で読めた一覧が空の場合だけ。null なら許す、文字列なら許さない理由
 */
export function envNotApplicableRefusal(id, config, record) {
  if (id === 'codeowners') {
    const rs = config?.ruleset ?? null;
    return rs === 'regulated' || rs === 'safety' ? `現在の構成(ルールセット ${rs})はコードオーナーの承認を要するため、CODEOWNERS を対象外にできない` : null;
  }
  if (id === 'bypass') {
    const rsItem = record?.items?.ruleset;
    const ids = rsItem?.evidence?.rulesetIds;
    const noRuleset = Array.isArray(ids) && ids.length === 0;
    // 効いているルールセットが無い場合だけ。ルールセットの項目が不一致か、旧来のブランチ保護だけで確認済み(X-17)のとき
    const viaClassic = rsItem?.status === 'confirmed' && typeof rsItem?.evidence?.classicProtectionUrl === 'string';
    return noRuleset && (rsItem?.status === 'mismatch' || viaClassic)
      ? null
      : 'バイパスの主体を対象外にできるのは、同じ記録で効いているルールセットが無い場合だけ(ルールセットの項目が「不一致」で読めた一覧が空、または旧来のブランチ保護だけで確認済み)';
  }
  if (id === 'environments') {
    // Environment が1つも無く(読めた空の一覧)、リポジトリの秘密情報と変数の名前を読めて、委任のトークンが Environment の外に
    // 無い場合だけ(#346 突合 X-7)。Environment が無いことだけでは、リポジトリの秘密情報に置いた委任のトークンを見逃す
    const e = record?.items?.environments?.evidence;
    const names = e?.environmentNames;
    const scopes = Array.isArray(e?.credentialScopes) ? e.credentialScopes : [];
    const read = ENV_CREDENTIAL_SCOPES.every((x) => scopes.includes(x));
    const clean = Array.isArray(e?.delegatedTokenOutside) && e.delegatedTokenOutside.length === 0;
    return Array.isArray(names) && names.length === 0 && read && clean
      ? null
      : 'Environment を対象外にできるのは、同じ記録で読めた Environment の一覧が空で、リポジトリの秘密情報と変数の名前を読めて、委任のトークンが Environment の外に無い場合だけ';
  }
  return 'この項目は対象外にできない(書く側の env-check が対象外を出さない項目)';
}

/** 項目の状態の短い表示(記録の節3・集約・次の一手・env-check の出力で同じ語) */
export function envStatusLabel(item) {
  if (item?.status === 'unconfirmed') return `未確認(${ENV_REASON_TEXT[item.reason] ?? '理由不明'})`;
  return ENV_STATUS_TEXT[item?.status] ?? '未確認(理由不明)';
}

/**
 * 確認済みの項目が伴うべき、実環境の API の応答の識別(#288 第7巡 V)。確認した者の記名だけでは、固定の応答で作った記録と
 * 実環境で作った記録を区別できない。査察で GitHub の画面と突合できる鍵(ルールセットの id、レビューの id、実行の id と URL)を
 * 記録に要し、無い確認済みは「実環境の証拠を欠く」として未確認に倒す
 */
/** Environment の項目で、委任のトークンの名前を読む範囲(値は読まない。#346 突合 X-7) */
export const ENV_CREDENTIAL_SCOPES = ['repository-secrets', 'repository-variables'];

export const ENV_EVIDENCE_KEYS = {
  // ルールセットの id。旧来のブランチ保護だけで効かせている構成(#315 突合 X-17)は、ルールセットの id の代わりに旧来の保護の所在
  ruleset: [['rulesetIds', (v, e) => (Array.isArray(v) && v.length > 0) || (Array.isArray(v) && typeof e?.classicProtectionUrl === 'string' && e.classicProtectionUrl.length > 0)]],
  // 旧来の保護: 保護が無い(404 Branch not protected)なら protected: false。有れば応答の url(API の保護の所在)
  classicProtection: [['protected', (v) => typeof v === 'boolean']],
  // 効いている CODEOWNERS の所在と、既定ブランチ上の blob の sha(手元の git hash-object と突合できる)
  codeowners: [
    ['path', (v) => typeof v === 'string' && v.length > 0],
    ['blobSha', (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v)],
  ],
  bypass: [['rulesetIds', (v) => Array.isArray(v) && v.length > 0]],
  prReviews: [
    ['pr', (v) => Number.isFinite(Number(v)) && Number(v) > 0],
    ['reviewIds', (v) => Array.isArray(v) && v.length > 0],
  ],
  shipEvidence: [
    ['runId', (v) => Number.isFinite(Number(v)) && Number(v) > 0],
    ['runUrl', (v) => typeof v === 'string' && /^https?:\/\//.test(v)],
  ],
  // Actions の既定の権限の応答は識別(id)を持たない。読めた値そのもの(read / write、真偽)を鍵にする(#346)
  workflowPermissions: [['defaultWorkflowPermissions', (v) => v === 'read' || v === 'write']],
  actionsApproval: [['canApprovePullRequestReviews', (v) => typeof v === 'boolean']],
  // Environment の id(設定画面の URL とは別。API の応答の識別)。秘密情報と変数の名前を読んだ範囲と、Environment の外の
  // 委任のトークンが無いこと(#346 突合 X-7)。判定の構造の値 findings が空であること(説明の文ではなく値で確かめる。X-6)
  environments: [
    ['environmentIds', (v) => Array.isArray(v) && v.length > 0 && v.every((x) => Number.isFinite(Number(x)) && Number(x) > 0)],
    ['credentialScopes', (v) => Array.isArray(v) && ENV_CREDENTIAL_SCOPES.every((x) => v.includes(x))],
    ['delegatedTokenOutside', (v) => Array.isArray(v) && v.length === 0],
    ['findings', (v) => Array.isArray(v) && v.length === 0],
  ],
};

/** 項目 id の確認済みに欠けている識別の鍵の一覧(空なら足りている) */
export function envEvidenceMissing(id, evidence) {
  const keys = ENV_EVIDENCE_KEYS[id] ?? [];
  if (!evidence || typeof evidence !== 'object') return keys.map(([k]) => k);
  return keys.filter(([k, ok]) => !ok(evidence[k], evidence)).map(([k]) => k);
}

/** 記録の実環境の識別を1行で(記録の節3・集約の項目4・次の一手で同じ文)。識別が1つも無ければ null */
export function envEvidenceText(env) {
  if (!env?.record) return null;
  const parts = [];
  if (env.record.repoUrl) parts.push(`リポジトリ ${env.record.repoUrl}`);
  for (const i of env.items ?? []) {
    const e = i.evidence;
    if (!e || typeof e !== 'object') continue;
    if (i.id === 'ruleset' && Array.isArray(e.rulesetIds) && e.rulesetIds.length) parts.push(`ルールセット id ${e.rulesetIds.join('・')}`);
    if (i.id === 'ruleset' && typeof e.classicProtectionUrl === 'string') parts.push(`旧来のブランチ保護 ${e.classicProtectionUrl}`);
    if (i.id === 'classicProtection' && typeof e.protected === 'boolean') parts.push(`旧来のブランチ保護 ${e.protected ? `あり(${e.url ?? 'url なし'})` : 'なし'}`);
    if (i.id === 'codeowners' && e.path) parts.push(`CODEOWNERS ${e.path}${e.blobSha ? `(blob ${String(e.blobSha).slice(0, 12)})` : ''}`);
    if (i.id === 'bypass' && Array.isArray(e.rulesetIds) && e.rulesetIds.length) parts.push(`バイパスの主体を読んだルールセット id ${e.rulesetIds.join('・')}`);
    if (i.id === 'prReviews' && Array.isArray(e.reviewIds) && e.reviewIds.length) parts.push(`PR #${e.pr} のレビュー id ${e.reviewIds.join('・')}${e.lastSubmittedAt ? `(最後の提出 ${e.lastSubmittedAt})` : ''}`);
    if (i.id === 'workflowPermissions' && typeof e.defaultWorkflowPermissions === 'string') parts.push(`Workflow permissions の既定 ${e.defaultWorkflowPermissions}`);
    if (i.id === 'actionsApproval' && typeof e.canApprovePullRequestReviews === 'boolean') parts.push(`Actions による PR の承認 ${e.canApprovePullRequestReviews ? '可' : '不可'}`);
    if (i.id === 'environments' && Array.isArray(e.environmentNames)) parts.push(`Environment ${e.environmentNames.length ? e.environmentNames.join('・') : 'なし'}${Array.isArray(e.environmentIds) && e.environmentIds.length ? `(id ${e.environmentIds.join('・')})` : ''}`);
    if (i.id === 'shipEvidence' && e.runId) parts.push(`gate-g5 の実行 ${e.runId}(${e.runUrl ?? 'URL なし'}${Array.isArray(e.artifactIds) && e.artifactIds.length ? `。成果物 id ${e.artifactIds.join('・')}` : ''})`);
  }
  const fetched = (env.items ?? []).map((i) => i.evidence?.fetchedAt).filter((v) => typeof v === 'string').sort();
  if (fetched.length) parts.push(`応答の取得 ${fetched[0].slice(0, 19)}${fetched.length > 1 && fetched.at(-1) !== fetched[0] ? `〜${fetched.at(-1).slice(0, 19)}` : ''}`);
  return parts.length ? parts.join(' / ') : null;
}

/**
 * 実環境の統制の確認の記録を読む(#288 第6巡)。記録が無い・項目が確認済みでない・記録の対象のリポジトリや
 * 構成が現在と違う場合は「未確認」として表示し続ける(未達のゲートと同じ扱い。消さない)
 */
export function readEnvCheck(config, { root = ROOT } = {}) {
  const p = path.join(root, ENV_CHECK_FILE);
  // findings: 記録用ブランチの所見(ENV_CHECK_FINDINGS)。確認済みの判定(confirmed)に入れない。attention は一致しない所見
  const out = { present: fs.existsSync(p), record: null, items: [], findings: [], attention: [], findingsText: null, confirmed: false, problems: [], committed: null, summary: '', baseJudge: null };
  out.baseJudge = baseJudgeOf(null);
  if (!out.present) {
    out.summary = `未確認(${ENV_CHECK_FILE} が無い。採用者が実環境の gh で node scripts/gate/adoption-trial.mjs env-check --by <氏名> を実行し、記録をコミットする)`;
    out.items = ENV_CHECK_ITEMS.map(([id, label]) => ({ id, label, status: 'unconfirmed', reason: 'not-run', detail: '記録なし' }));
    out.findings = envFindingsOf(null, { recordMissing: true });
    out.findingsText = envFindingsText(out.findings);
    return out;
  }
  try {
    out.record = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    out.problems.push(`${ENV_CHECK_FILE} を JSON として読めない(${e.message})`);
    out.summary = `未確認(${out.problems[0]})`;
    out.items = ENV_CHECK_ITEMS.map(([id, label]) => ({ id, label, status: 'unconfirmed', reason: 'unreadable', detail: '記録を読めない' }));
    out.findings = ENV_CHECK_FINDINGS.map(([id, label]) => ({ id, label, status: 'unconfirmed', detail: '記録を読めない', evidence: null }));
    out.findingsText = envFindingsText(out.findings);
    return out;
  }
  const r = out.record;
  out.findings = envFindingsOf(r);
  out.attention = out.findings.filter((f) => f.status === 'mismatch');
  out.findingsText = envFindingsText(out.findings);
  out.items = ENV_CHECK_ITEMS.map(([id, label]) => {
    const it = r.items?.[id] ?? null;
    let status = ['confirmed', 'mismatch', 'notApplicable', 'unconfirmed'].includes(it?.status) ? it.status : 'unconfirmed';
    let reason = status === 'unconfirmed' ? (ENV_REASON_TEXT[it?.reason] ? it.reason : it ? 'unreadable' : 'not-run') : null;
    let detail = it?.detail ?? '記録に項目が無い(4値より前の記録、または実行していない)';
    // 4値より前の記録(#315 R-4)は「確かめる項目なし」を confirmed + notApplicable で書いていた。対象外を確認済みに数えないため、
    // 旧い形は確認済みにも対象外にも読み替えず、未確認(旧い形の記録)に倒す。env-check を実行し直す
    if (status === 'confirmed' && it?.notApplicable === true) {
      status = 'unconfirmed';
      reason = 'legacy';
      detail = `旧い形の記録(確かめる項目なしを確認済みとして書いていた。env-check を実行し直す)。元の記載: ${detail}`;
    }
    // 対象外は、書く側が対象外を出す場合に限って受け入れる。それ以外は未確認(対象外にできない項目)に倒す(#315 突合 X-1)
    if (status === 'notApplicable') {
      const refusal = envNotApplicableRefusal(id, config, r);
      if (refusal) {
        status = 'unconfirmed';
        reason = 'na-not-allowed';
        detail = `${refusal}。env-check を実行し直す。元の記載: ${detail}`;
      }
    }
    // 確認済みは、実環境の API の応答の識別を伴う。識別の無い確認済みは実環境の証拠を欠くため未確認に倒す(#288 第7巡 V)
    if (status === 'confirmed') {
      const missing = envEvidenceMissing(id, it?.evidence);
      if (missing.length) {
        status = 'unconfirmed';
        reason = 'no-evidence';
        detail = `実環境の証拠を欠く(記録に応答の識別 ${missing.join('・')} が無い。第7巡より前の記録、または識別を返さない gh。env-check を実行し直す)。元の記載: ${detail}`;
      }
    }
    return { id, label, status, reason, detail, evidence: it && typeof it.evidence === 'object' ? it.evidence : null };
  });
  if (!isFilledValue(r.checkedBy) || aiNameReason(String(r.checkedBy))) out.problems.push('確認した者(checkedBy)が未記入、または AI の名義');
  if (!isRealDay(String(r.checkedAt ?? '').slice(0, 10))) out.problems.push('確認日(checkedAt)が日付でない');
  const want = Math.max(1, Number(config.review?.reviewerCount ?? config.review?.requiredApprovals ?? 1) || 1);
  if (r.config && Number(r.config.reviewerCount) !== want) out.problems.push(`記録の時点の承認者の数(${r.config.reviewerCount})が現在の構成(${want})と違う。確認し直す`);
  if (r.config && (config.ruleset ?? null) && r.config.ruleset !== config.ruleset) out.problems.push(`記録の時点のルールセット(${r.config.ruleset ?? 'なし'})が現在の構成(${config.ruleset})と違う。確認し直す`);
  // G-6 の有効・無効でルールセットの項目の中身(承認の規則を確かめるか)が変わる。記録の時点と現在が違えば確認し直す(#315 突合 X-1)
  if (r.config && 'g6' in r.config && (r.config.g6 ?? null) !== (config.gates?.g6?.state ?? null)) out.problems.push(`記録の時点の G-6 の状態(${r.config.g6 ?? 'なし'})が現在の構成(${config.gates?.g6?.state ?? 'なし'})と違う。確認し直す`);
  try {
    const committed = execFileSync('git', ['log', '-1', '--format=%cI', '--', ENV_CHECK_FILE], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', ENV_CHECK_FILE], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    out.committed = Boolean(committed) && !dirty;
    if (!committed) out.problems.push(`${ENV_CHECK_FILE} がコミットされていない`);
    else if (dirty) out.problems.push(`${ENV_CHECK_FILE} にコミットの後の変更がある`);
  } catch {
    out.committed = null;
  }
  // 全体の確認済みは、各項目が確認済みか対象外で、かつ確認済みが1つ以上あること。対象外の項目は確認済みに数えず、件数を分けて出す
  out.counts = Object.fromEntries(Object.keys(ENV_STATUS_TEXT).map((k) => [k, out.items.filter((i) => i.status === k).length]));
  const allOk = out.items.every((i) => i.status === 'confirmed' || i.status === 'notApplicable') && out.counts.confirmed > 0;
  out.confirmed = allOk && !out.problems.length;
  const itemText = out.items.map((i) => `${i.label.split('(')[0]} ${i.status === 'confirmed' || i.status === 'notApplicable' ? envStatusLabel(i) : `**${envStatusLabel(i)}**`}(${i.detail})`).join(' / ');
  out.evidenceText = envEvidenceText(out);
  out.summary = out.confirmed
    ? `確認済み(${String(r.checkedAt).slice(0, 10)} ${r.checkedBy}。対象 ${r.repo ?? 'リポジトリ未記録'}。確認済み ${out.counts.confirmed} 項目・対象外 ${out.counts.notApplicable} 項目。対象外は確認済みに数えない)。${itemText}${out.evidenceText ? `。実環境の識別: ${out.evidenceText}` : ''}`
    : `未確認(${[...out.items.filter((i) => i.status !== 'confirmed' && i.status !== 'notApplicable').map((i) => `${i.label.split('(')[0]}: ${envStatusLabel(i)}。${i.detail}`), ...out.problems].join(' / ')})`;
  out.baseJudge = baseJudgeOf(r);
  return out;
}

/** 基底から読む判定の3値の表示(process-compass #371 / ADR-0115) */
export const BASE_JUDGE_TEXT = { satisfied: '満たす', unsatisfied: '満たさない', unconfirmed: '確かめていない' };

/**
 * env-check の記録の「基底から読む判定」(gate-g5-base が既定ブランチの定義で動き、必須チェックとして効いているか)。3値の
 * satisfied / unsatisfied / unconfirmed。記録が無い、#371 より前の記録、読めない値は unconfirmed(標準 第4章 G-5「判定のコードの読み元」。
 * process-compass #371 / ADR-0115 / EV-0233)。満たさない・確かめていないは未達として保証の開示に出し、欠落には数えない
 */
export function baseJudgeOf(record) {
  if (!record) return { status: 'unconfirmed', detail: `記録なし(${ENV_CHECK_FILE} が無い)` };
  const b = record.baseJudge;
  if (!b || typeof b !== 'object') return { status: 'unconfirmed', detail: '記録に項目が無い(2026-11-05 より前の env-check で、この項目が無い。実行し直す)' };
  const status = Object.hasOwn(BASE_JUDGE_TEXT, b.status) ? b.status : 'unconfirmed';
  return { status, detail: String(b.detail ?? ''), evidence: b.evidence && typeof b.evidence === 'object' ? b.evidence : null };
}

// ---------------------------------------------------------------- 10名以上の規則(第8章 軸A)の項目1 の文

/**
 * コア機能の独立レビューに別チームを含むか(構成 review.mode: internal-plus-core-external)の値の文。
 * 出荷の集約の項目1 と次の一手(/pit)で同じ文を出す(#288 第7巡 U)。cr は集約が出す independence.coreReview
 */
export function coreReviewText(cr) {
  if (!cr) return null;
  if (cr.why) return `判定できない(${cr.why})`;
  const same = Array.isArray(cr.sameTeamOnly) ? cr.sameTeamOnly : [];
  const und = Array.isArray(cr.undetermined) ? cr.undetermined : [];
  return `コア機能(保護するパス)に触れ、独立した人の確認に数えた変更 ${cr.coreChanges} 件のうち、作成を指示した者と別の所属の承認者を含む ${cr.withOtherTeam} 件 / 同じ所属の承認者だけ ${same.length} 件${same.length ? `(${same.join(', ')})` : ''} / 判定できない ${und.length} 件${und.length ? `(${und.join(', ')})` : ''}`;
}

/** 出荷判定は QA 部門・専任者か(構成 approverMode: dedicated-qa)の値の文。qa は集約が出す independence.qaAffiliation */
export function qaAffiliationText(qa) {
  if (!qa) return null;
  if (qa.why) return `確かめられない(${qa.why})`;
  return qa.separate
    ? `出荷判定者 ${qa.qa} の所属 ${qa.qaTeam}(開発者の席の責任者の所属 ${qa.devTeam} と別)`
    : `**出荷判定者 ${qa.qa} の所属 ${qa.qaTeam} が、開発者の席の責任者の所属と同じ**(QA 部門・専任の形でない)`;
}

// ---------------------------------------------------------------- 停止の申し立て(第7章 7.11)

export const STOP_LABEL = 'state:stop-requested';
export const STOP_GATE = '停止の申し立ての解除';

/**
 * 解除の記録(ゲート判定記録の様式で、ゲート欄が「停止の申し立ての解除」のもの)を読む。text は記録の本文。
 * 解除を受け付けない理由を problems に出す
 */
export function parseStopRelease(config, policy, file, text) {
  const t = String(text ?? '').replace(/\r\n/g, '\n');
  const gate = rowValue(t, 'ゲート');
  if (!gate || !nfkc(gate).includes(STOP_GATE)) return null;
  const target = rowValue(t, '対象');
  const judge = rowValue(t, '判定者');
  const at = rowValue(t, '判定日時');
  const result = clean(rowValue(t, '結果'));
  const requester = rowValue(t, '申し立てた者');
  const reason = rowValue(t, '解除の理由');
  const rejected = nfkc(rowValue(t, '申し立てた者の見解を退けたか'));
  const escalation = rowValue(t, '上申先と日付');
  const problems = [];
  if (result !== '通過') problems.push(`結果が「通過」(解除する)でない(${result || '未記入'})`);
  if (!isFilledValue(judge)) problems.push('解除した者(判定者)の記名が無い');
  if (!isFilledValue(reason)) problems.push('解除の理由が未記入');
  if (!isFilledValue(requester)) problems.push('申し立てた者が未記入');
  const day = String(at ?? '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;
  if (!isRealDay(day)) problems.push('判定日時(解除の日時)が日付で始まらない');
  const declined = /^退けた/.test(rejected);
  if (!/^退けた|^退けていない/.test(rejected)) problems.push('「申し立てた者の見解を退けたか」が「退けた」「退けていない」のどちらでもない');
  if (declined && !(isFilledValue(escalation) && /\d{4}-\d{2}-\d{2}/.test(nfkc(escalation)))) problems.push('申し立てた者の見解を退けた解除に、上申先と日付の記録が無い');
  const auth = isFilledValue(judge) ? checkAuthority(config, policy, /停止の申し立ての解除/, judge, { fallbackSeat: 'biz-approver', requireRoster: true }) : { problems: [], notes: [] };
  problems.push(...auth.problems);
  const selfReleased = isFilledValue(judge) && isFilledValue(requester) && samePerson(config, judge, requester);
  return { file, target, judge, at, day, requester, declined, escalation, valid: problems.length === 0, problems, notes: auth.notes, selfReleased };
}

// ---------------------------------------------------------------- 単体の実行(#288 第5巡)
//
// 層1 の有効性・必須行の空欄・成立条件のうち構成と記録から出せるもの(条件1、条件6 のうち D-0 表4 の空欄)・
// 組織継続の状態(単一障害点の一覧と受容の状態)を出す。変更ごとの条件(2〜6 の残り)は出荷の集約が出す。
// 要約・評価は足さない。読むのは出荷の集約と同じ関数である

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  const today = localDay();
  const policy = readPolicy(config, { today });
  const ct = continuityState(config, policy, { day: today });
  const acceptanceText = (a) => {
    if (!a || a.status === 'none') return '受容なし';
    if (a.status === 'accepted') return `受容あり(${a.by}。期限 ${a.until})`;
    if (a.status === 'expired') return `受容の期限切れ(${a.until}。記載の欠落)`;
    return `受容が成立しない(${(a.why ?? []).join('。')})`;
  };
  const summary = {
    policy: { file: POLICY_FILE, present: policy.present, valid: policy.valid, label: policy.label, signer: policy.signer ?? null, problems: policy.problems, requiredBlank: policy.requiredBlank ?? [], tolerance: policy.tolerance?.raw ?? null },
    conditions: [
      { id: 1, label: '層1 の方針と受容の基準が、トップマネジメントの記名で有効である', ok: policy.valid, reason: policy.valid ? null : policy.problems.join(' / ') },
      { id: 6, label: '(一部)D-0 表4 の有事の決定者に空欄が無い(記載の欠落。全体は出荷の集約が出す)', ok: !ct.emergencyMissing.length, reason: ct.emergencyMissing.length ? `空欄 ${ct.emergencyMissing.length} 欄: ${ct.emergencyMissing.slice(0, 6).join(' / ')}${ct.emergencyMissing.length > 6 ? ' ほか' : ''}` : null },
    ],
    notMachineHere: '成立条件2〜5 と条件6 の残り(記録の欠落・受容しない条件に当たる事実)は、出荷の集約(node scripts/gate/aggregate-evidence.mjs)が変更ごとに出す',
    continuity: {
      d0Present: ct.d0Present,
      d0Policy: ct.d0Policy,
      spof: ct.spof.map((s) => ({ state: s.state, subject: s.subject, detail: s.detail, candidate: s.candidate === true, acceptance: acceptanceText(s.acceptance) })),
      expired: ct.expired.map((s) => `${s.state}: ${s.subject}`),
      cycle: ct.cycle,
      cycleNotices: ct.cycleNotices ?? [],
      problems: ct.problems,
    },
  };
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const L = [];
    L.push('## 層1(品質保証の方針と受容の基準)と組織継続の状態(単体の読み取り。出荷の集約と同じ関数)');
    L.push('');
    L.push(`- 層1: ${policy.present ? `${POLICY_FILE}(版 ${policy.label}。記名者 ${policy.signer ?? '未記入'}${policy.signerFrom === 'registry' ? '(体制の登録)' : ''})` : `無し(${POLICY_FILE} が無い)`} → ${policy.valid ? '有効' : '**無効**'}`);
    if (policy.present && policy.signerFrom === 'registry') L.push(`  - ${signerDisclosure(policy)}`);
    if (policy.present && policy.cosignUnchecked) L.push('  - 連署者が AI の名義でないかは、機械では確かめていない(連署の記録の所在の先を、出荷判定者が確かめる)');
    for (const n of policy.notices ?? []) L.push(`  - ${n}`);
    for (const p of policy.problems) L.push(`  - ${p}`);
    L.push(`- 項目4 の必須行の空欄: ${(policy.requiredBlank ?? []).length ? `**${policy.requiredBlank.length} 行**(${policy.requiredBlank.join(' / ')})` : 'なし'}`);
    L.push(`- 検出能力の未測定を許容する期間(項目1): ${policy.tolerance?.raw ?? '未記入(許容しないとして扱う)'}`);
    L.push(`- 項目4「AI の利用の拡大」の水準: ${policy.delegationLock?.locked ? `**委任の登録を認めない(構成の錠。/process-change の種別 mode・performer は委任の登録を拒否する)**` : policy.delegationLock?.unclear ? `「${policy.delegationLock.level}」(語「認めない」を含むが、機械が読む形(欄の先頭が「認めない」)でない。錠は掛からない。意図が「認めない」なら欄の先頭に書く)` : policy.delegationLock?.level ? `「${policy.delegationLock.level}」(委任の登録は構成で拒否しない。登録には項目4 の受容者の受容を要する)` : '未記入'}`);
    for (const c of policy.conditions.filter((x) => x.kind === '未測定')) L.push(`- 印 [${c.tag}]: ${c.layer === 'human' ? '人の層だけに当たる' : c.layer === 'ai' ? 'AI の層だけに当たる' : '人の層・AI の層の両方に当たる'}(項目1 の許容期間に依らず、未測定の最初の出荷から)${c.periodWords ? `。文に期間の表現(「${c.periodWords}」)がある。意図が猶予なら印を外し、即時なら「依らず」と書く(人が確かめる)` : ''}`);
    L.push('');
    L.push('### 成立条件(構成と記録だけから出せるもの)');
    L.push('');
    for (const c of summary.conditions) L.push(`- 条件${c.id} ${c.label}: ${c.ok ? '満たす' : `**満たさない**(${c.reason})`}`);
    L.push(`- ${summary.notMachineHere}`);
    L.push('');
    L.push('### 組織継続の状態(単一障害点の一覧と受容)');
    L.push('');
    if (!ct.d0Present) L.push(`- D-0(${D0_FILE})が無い。節9・節12・節15 を読めない`);
    if (!ct.spof.length) L.push('- 単一障害点なし');
    for (const s of summary.continuity.spof) L.push(`- ${s.state}: ${s.subject}(${s.detail})${s.candidate ? '【候補】' : ''} → ${s.acceptance}`);
    if (summary.continuity.expired.length) L.push(`- 期限を過ぎた受容(記載の欠落): ${summary.continuity.expired.join(' / ')}`);
    for (const n of summary.continuity.cycleNotices) L.push(`- 注記: ${n}`);
    for (const p of ct.problems) L.push(`- 問題: ${p}`);
    L.push('');
    L.push('要約・評価は出しません。受容は層1 の項目4 の権限者が D-0 節15 に記名します。出荷の判断は出荷の集約の出力によります。');
    console.log(L.join('\n'));
  }
  process.exit(policy.valid && !ct.emergencyMissing.length ? 0 : 1);
}
