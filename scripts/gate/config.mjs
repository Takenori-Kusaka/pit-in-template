// 構成ファイルとアダプタの読み込み。ゲートのスクリプトが共通で使う。
// 依存パッケージなし。

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectionValueProblems } from './detection-values.mjs';
import { recordFromForm } from './records.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function loadConfig() {
  const p = path.join(ROOT, 'process.config.json');
  if (!fs.existsSync(p)) {
    throw new Error('process.config.json がありません。/process-init を実行してください');
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function loadAdapter(config) {
  const stack = config.adapters?.stack ?? 'none';
  const p = path.join(ROOT, 'adapters', `${stack}.json`);
  if (!fs.existsSync(p)) {
    throw new Error(`adapters/${stack}.json がありません。process.config.json の adapters.stack を確認してください`);
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** ゲートが有効か(required / simplified を有効とみなす) */
export function isGateActive(config, key) {
  const s = config.gates?.[key]?.state;
  return s === 'required' || s === 'simplified';
}

export function gateState(config, key) {
  return config.gates?.[key]?.state ?? 'required';
}

// ---------------------------------------------------------------- 席と運用形態

/** 運用形態の語彙(標準 第5章 5.5.2)。並びは統制の厳しい順 */
export const SEAT_MODES = ['human', 'collab', 'delegated'];
export const MODE_LABEL = { human: '人確定', collab: '協働', delegated: '委任' };

/**
 * 席ごとの運用形態の上限(標準 第5章 5.5.6)。ここに無い席の上限は delegated。
 *
 * 構成ファイルではなく検査の側に置く。構成に書いた上限は書き換えられるため、
 * 案件単位で上限を引き上げる経路になる(第8章 テーラリングの禁止事項)。
 */
export const SEAT_CEILING = {
  'biz-approver': 'human',
  'ai-ops': 'human',
  'qa-gatekeeper': 'collab',
  'ai-maintainer': 'collab',
};

/**
 * 体制の変化点の種別と、標準の番号(第3章 3.13.1)。番号を持たない種別は null。
 * schedule-only と outage は変化点に数えない。記録のためだけに置く(第3章 3.13.2)
 */
export const CHANGE_KINDS = {
  init: null,
  accountable: 1,
  headcount: 2,
  mode: 3,
  performer: 4,
  axis: 5,
  'schedule-only': null,
  outage: null,
  settings: null,
  notice: null,
  // 従う本標準の版の切り替え(標準 第1章 1.10.3)と、適用の終了(同 1.10.4)。体制の変化点に数えない。
  // どちらも適用の開始を動かさない(同 1.10.1)。process-compass #313 / ADR-0083
  edition: null,
  end: null,
  // 構成の形式の移行(process-compass #315 / ADR-0085)。体制の変化点に数えない。値を変えない。強制層の要約値を記録し直さない
  migrate: null,
  // 準拠テンプレートの更新の取り込み(#315 突合 X-6・X-18)。強制層の要約値を記録し直す唯一の経路で、記名の自然人の決定を要する。
  // 取り直す直前の乖離と、取り込みの前後の知識ベースの版(作業中の版の切り替え)を道具が書く。体制の変化点に数えない。値を変えない
  intake: null,
};

/** 変化点に数えない種別の表示名 */
export const KIND_NOTE = {
  'schedule-only': '納期だけの変更(変化点に数えない)',
  outage: 'AI が使えない期間(変化点に数えない)',
  settings: '個別の値の変更(変化点に数えない)',
  notice: '即時通知の記録(変化点に数えない)',
  edition: '従う本標準の版の切り替え(変化点に数えない。適用の開始を動かさない)',
  end: '適用の終了(変化点に数えない)',
  migrate: '構成の形式の移行(変化点に数えない。値を変えない)',
  intake: '準拠テンプレートの更新の取り込み(変化点に数えない。値を変えない)',
};

// ---------------------------------------------------------------- 本標準の版・適用の終了・主張の名(標準 第1章 1.10。process-compass #313 / ADR-0083)
//
// 版は、標準の保守者が発行したものだけを指す(「第N版」、要求事項を変えない改訂は「第N版 修正M」)。
// 発行していない状態は作業中の版で、適用の表明に限りコミットとともに名指せる。2つの適合の主張は発行した版を要する。構成の standard.edition が
// 無い旧い構成と null の構成は、作業中の版に従うものとして読む(後方互換。欄を足さない)

/** 版の書式。第N版、または 第N版 修正M */
export const EDITION_PATTERN = /^第([1-9][0-9]*)版( 修正([1-9][0-9]*))?$/;
/** 発行していない状態の表示 */
export const WORKING_DRAFT = '作業中の版(未発行)';

/** 構成が従う版。発行した版でなければ null(作業中の版) */
export function standardEdition(config) {
  const e = config?.standard?.edition ?? null;
  return typeof e === 'string' && EDITION_PATTERN.test(e) ? e : null;
}

/**
 * 作業中の版の表示。複製した知識ベースの source(edition が null のとき)から、最後に発行した版(basedOn)と
 * 生成元のコミットを添える。作業中の版は、適用の表明に限り、コミットとともに名指せる(標準 第1章 1.10.3。ADR-0083 X-4)
 */
export function workingDraftLabel(kbSource) {
  const after = kbSource?.basedOn ? `${kbSource.basedOn}の後` : '未発行';
  const commit = typeof kbSource?.commit === 'string' && /^[0-9a-f]{7,40}$/.test(kbSource.commit) ? `。標準のコミット ${kbSource.commit.slice(0, 12)}` : '';
  return `作業中の版(${after}${commit})`;
}

/** 版の表示。作業中の版は「作業中の版(未発行。標準のコミット …)」 */
export function editionLabel(config, kbSource = null) {
  return standardEdition(config) ?? (kbSource ? workingDraftLabel(kbSource) : WORKING_DRAFT);
}

/** 適用の終了の理由の区分(標準 第1章 1.10.4) */
export const END_REASONS = {
  closed: '案件の完了・中止',
  'operation-ended': '運用の終了',
  withdrawn: '採用の取り下げ',
};

/** 適用の終了の記録。最後の end の記録を返す。無ければ null(適用を続けているものとして扱う) */
export function applicationEnd(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e?.kind === 'end') {
      return { index: i, date: String(e.date ?? '').slice(0, 10), reason: e.end?.reason ?? null, reasonLabel: END_REASONS[e.end?.reason] ?? '理由の区分なし', decidedBy: e.decidedBy ?? null };
    }
  }
  return null;
}

/**
 * 逸脱の閉じた列挙(標準 第1章 1.10.2)。本標準が条項で条件と代償措置を定めて認めた離脱に限る。
 * 構成の deviations[] には、条件と代償措置を定めていない兼務(1〜2名の体制で成立しない兼務禁止)も入る。
 * 初期化と構成の変更は、項目ごとに区分(category: listed / unlisted)を書く(process-compass #316 / ADR-0086)。
 * 区分を持たない旧い構成は書き換えず(要約値を保つため)、読むときにこの列挙で分ける。区分の正本はこの列挙であり、
 * 書かれた区分と列挙が食い違えば、契約検査が失敗にする(区分の記載で逸脱へ格上げさせない)
 */
export const CLOSED_DEVIATIONS = [
  { id: 'D-1', label: '開発ライン × 出荷判定者の兼務', clause: '第3章 3.5.2', match: (d) => d?.gate === 'g7' },
];

/** deviations[] の1件の区分。閉じた列挙に当たれば listed、当たらなければ unlisted(書かれた category は見ない) */
export function deviationCategory(d) {
  return CLOSED_DEVIATIONS.some((c) => c.match(d)) ? 'listed' : 'unlisted';
}

/**
 * deviations[] の書かれた区分(category)と、閉じた列挙から導いた区分の食い違い。区分を持たない旧い記録は問わない。
 * 書かれた区分で、列挙に無い離脱を逸脱へ格上げさせない(標準 第1章 1.10.2。process-compass #316 / ADR-0086)
 */
export function deviationCategoryProblems(config) {
  const out = [];
  for (const d of config?.deviations ?? []) {
    if (d?.category === undefined) continue;
    const want = deviationCategory(d);
    if (d.category !== want) out.push(`deviations の ${d.gate ?? d.separationId ?? '(識別子なし)'}: 区分 "${d.category}" が逸脱の閉じた列挙(第1章 1.10.2)と一致しません(正しくは "${want}")`);
  }
  return out;
}

/** 区分の値(構成の deviations[].category) */
export const DEVIATION_CATEGORIES = { listed: '逸脱(閉じた列挙)', unlisted: '列挙に無い離脱' };

/** 構成の deviations[] を、閉じた列挙の逸脱(listed)と、列挙に無い離脱(unlisted)に分ける */
export function classifyDeviations(config) {
  const listed = [];
  const unlisted = [];
  for (const d of config?.deviations ?? []) {
    const hit = CLOSED_DEVIATIONS.find((c) => c.match(d));
    if (hit) listed.push({ ...d, closedListId: hit.id, clause: hit.clause });
    else unlisted.push(d);
  }
  return { listed, unlisted };
}

/**
 * 兼務を禁止した組(構成の separations。実行主体の文脈の単位の規則 unit: 'context' は除く)の2席の担い手が、同じ数値の識別子の
 * 専用のアカウントを申告している組。{ roles, names, id }。標準 第1章 1.10.2 の認証情報の2つの行のうち、
 * (1) 兼務を禁止した組の席どうしの担い手が同じ認証情報を使う構成だけを数える(第3章 3.5.3 のレーンの条件1 と両方の読みで離脱に当たる。ADR-0147)。
 * 兼務を禁止していない組の席どうし(AI の担い手どうしを含む)の共有は、離脱に数えない(ADR-0225 決定3。人が確かめる)。
 * (2) 別の自然人どうしが同じ認証情報を使う構成(帰属の崩れ)は、構成に申告されない共有であり、ここでは数えない。
 * D-0 節12 の表に記録し、個別の認証の記録の実在と突合は採用者が確かめる(IMPL-1030・IMPL-1004。決定5)
 */
export function sharedCredentialForbiddenPairs(config, states = performerAccountStates(config)) {
  const out = [];
  const byRole = new Map(states.filter((st) => st.kind === 'dedicated' && st.account?.id != null).map((st) => [st.role, st]));
  const seen = new Set();
  for (const sep of Array.isArray(config?.separations) ? config.separations : []) {
    if (sep?.unit === 'context') continue;
    const [a, b] = sep?.roles ?? [];
    const sa = byRole.get(a);
    const sb = byRole.get(b);
    if (!a || !b || a === b || !sa || !sb || sa.account.id !== sb.account.id) continue;
    const key = [a, b].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ roles: [a, b], names: [sa.name, sb.name], id: sa.account.id });
  }
  return out;
}

/**
 * 適用の表明に併記する事項の値の行(標準 第1章 1.10.2。IMPL-0120。ADR-0165 決定1)。値だけを出し、表明の文は書かない(表明する者が述べる)。
 * 0 件と「無し」も省かない。記録の欠落などの件数(gapCount)は、集約が名を下げる式と同じ欠落の一覧の件数を渡す(別の数え方を作らない)。
 * 例外承認の件数は別の行(IMPL-0573)
 */
export const STATEMENT_FACTS_NOTE = '配備の資格情報を参照に結び付けていない構成は、この一覧に数えていません(表明する者が確かめる。標準 ADR-0165)';
export function statementFactsLine({ editionLabel: label, edition = null, kbCommit = null, unmet = [], gapCount = 0, listed = [], unlisted = [] } = {}) {
  const hasCommit = typeof kbCommit === 'string' && /^[0-9a-f]{7,40}$/.test(kbCommit);
  const ed = `従う版: ${label}` + (edition === null && !hasCommit ? '(コミットの識別なし。作業中の版の適用の表明に要る併記を欠く)' : '');
  const cnt = (n) => `${n} 件`;
  const lst = (v) => (v.length ? v.join(' / ') : '無し');
  return (
    `${ed}。未達のゲート ${cnt(unmet.length)}。記録の欠落など(集約の欠落の一覧) ${cnt(gapCount)}。` +
    `逸脱: ${lst(listed)}。列挙に無い離脱: ${lst(unlisted)}。例外承認の件数は次の行(IMPL-0573)。${STATEMENT_FACTS_NOTE}`
  );
}

/**
 * 構成だけから決まる、述べられる表明と主張(標準 第1章 1.10.2・1.10.3・1.10.4)。
 * 記録の欠落は出荷の証跡の集約が数えるため、ここでは判定しない(「記録の欠落が無い範囲に限る」と添える)。
 * 値の行は出す(statementFactsLine)。表明・主張の文そのものは出さない(IMPL-0120)
 */
export function claimStatus(config, { kbSource = null, ignoreEnd = false } = {}) {
  const edition = standardEdition(config);
  const ended = applicationEnd(config);
  const { listed, unlisted: declaredUnlisted } = classifyDeviations(config);
  // AI の担い手の名義を名簿の人と共有する構成、または申告していない構成(第1章 1.10.2、第3章 3.5.3。process-compass #429)。
  // 名義の申告(seats[].performerAccount。#430)。担い手を宣言した席で専用と申告していないものと、共有と申告した席を離脱に数える
  // env-check の照合で名簿の人に当たった席は、申告が専用でも共有として数える(#430 突合 H-1)
  const paStates = performerAccountStates(config);
  const undeclaredSeats = paStates.filter((st) => st.kind !== 'dedicated');
  // 専用の申告で、その席の担い手の環境での照合(env-check --seat)が確認済みでないもの。1.10.2 の「申告と実行環境での照合で確かめている」を
  // 満たさないため、名義の照合が無い列挙に無い離脱として数える(名義の数え方では専用のまま扱う)
  const unverifiedSeats = paStates.filter((st) => st.kind === 'dedicated' && !st.envConfirmed);
  // 兼務を禁止した組の2席の担い手が、同じ数値の識別子の専用のアカウントを申告した構成(構成だけで決まる。process-compass #354 項目2 / ADR-0147)。
  // 禁止の組は構成の separations(知識ベース + 出荷判定者 × 事業決裁者 + 規模の組。生成が書く)から読む。
  // 禁止でない組の共有、ホスティングのアカウントの外の認証情報は数えない(人が確かめる)
  const sharedCredentialPairs = sharedCredentialForbiddenPairs(config, paStates);
  const unlisted = [
    ...declaredUnlisted,
    ...(sharedCredentialPairs.length
      ? [
          {
            label: `AI の担い手が、兼務を禁止した組の席どうしで同じ専用のアカウントを申告している(${sharedCredentialPairs.map((x) => `${x.names[0]} × ${x.names[1]} id ${x.id}`).join('・')})`,
            derived: 'performer-credential-shared',
            pairs: sharedCredentialPairs.map((x) => ({ roles: x.roles, id: x.id })),
          },
        ]
      : []),
    ...(undeclaredSeats.length
      ? [
          {
            label: `AI の担い手の名義の共有・未申告(${undeclaredSeats.map((st) => `${st.role} ${PERFORMER_ACCOUNT_LABEL[st.kind]}${st.env?.override ? '(照合で名簿の人に当たった)' : ''}`).join('・')})`,
            derived: 'performer-account',
            seats: undeclaredSeats.map((st) => ({ role: st.role, kind: st.kind, person: st.person?.id ?? null, ...(st.env?.override ? { envOverride: true } : {}) })),
          },
        ]
      : []),
    ...(unverifiedSeats.length
      ? [
          {
            label: `AI の担い手の名義の照合が無い(${unverifiedSeats.map((st) => `${st.role} 専用`).join('・')}。env-check --seat の照合が確認済みでない)`,
            derived: 'performer-account-unverified',
            seats: unverifiedSeats.map((st) => ({ role: st.role, kind: 'dedicated' })),
          },
        ]
      : []),
    // 判定記録の置き場(記録用ブランチ)の履歴の書き換えと削除を、ホスティングの規則で止めていない構成(process-compass #379 突合 M-8)
    ...(recordsProtectionState(config).status === 'mismatch'
      ? [{ label: `判定記録の置き場の履歴の書き換えと削除を、ホスティングの規則で止めていない(${recordsProtectionState(config).detail})`, derived: 'records-protection' }]
      : []),
  ];
  const unmet = derivedUnmet(config).map((u) => u.label ?? u.gate);
  const blockers = [];
  // 作業中の版は、適用の表明に限り、コミットとともに名指せる。2つの適合の主張は発行した版を要する(第1章 1.10.2・1.10.3)
  if (!edition) blockers.push(`従う版が作業中の版です。適用の表明は作業中の版をコミットとともに名指せますが、適合の主張と逸脱を伴う適合の主張は発行した版を要します(第1章 1.10.3)`);
  if (ended && !ignoreEnd) blockers.push(`適用を終えています(${ended.date}。${ended.reasonLabel})。現在形の適用の表明をしません(第1章 1.10.4)`);
  if (unmet.length) blockers.push(`未達のゲートがあります(${unmet.join(' / ')})。適合の主張を述べられません`);
  if (unlisted.length) blockers.push(`逸脱の閉じた列挙に無い離脱があります(${unlisted.map((d) => d.label).join(' / ')})。適合の主張を述べられません`);
  let name;
  if (ended && !ignoreEnd) name = null;
  else if (!edition || unmet.length || unlisted.length) name = '適用の表明';
  else if (listed.length) name = '逸脱を伴う適合の主張';
  else name = '適合の主張';
  return { edition, editionLabel: editionLabel(config, kbSource), ended, unmet, listed, unlisted, blockers, name };
}

/**
 * 適用の開始のコミット(configured が true になった最初のコミット)の構成が、構成の初期化の記録
 * (changeLog[0] の init)を持つか。この記録は見本の道具のもので、標準の要求ではない。持たなければ注意の文を返す。境は動かさない(標準 第1章 1.10.1)
 */
export function initRecordProblem(configAtInit) {
  const first = Array.isArray(configAtInit?.changeLog) ? configAtInit.changeLog[0] : undefined;
  if (first?.kind === 'init') return null;
  return first
    ? `適用の開始のコミットの構成の changeLog[0] が、構成の初期化の記録(種別 init)ではありません(種別 "${first.kind}")`
    : '適用の開始のコミットの構成に、構成の初期化の記録(changeLog[0] の種別 init)がありません';
}

/**
 * 適用の開始のコミットの構成が、事前点検の結果の記録(changeLog[0].preflight)を持つか。初期化を経ない経路(設定済みの構成の複製、
 * --dry-run の出力の流用)で欠ける。この欄は見本の道具のもので、標準の要求ではない。持たなければ注意の文を返す(欠落に数えない。
 * initRecordProblem と同じ扱い)。標準が求めるのは、既存の統制の資産の一覧である(第1章 1.10.1)
 */
export function preflightMissingNote(configAtInit) {
  const first = Array.isArray(configAtInit?.changeLog) ? configAtInit.changeLog[0] : undefined;
  if (first?.kind !== 'init') return null; // 初期化の記録そのものの欠けは initRecordProblem が出す
  if (first.preflight && typeof first.preflight === 'object') return null;
  return '適用の開始の記録(changeLog[0])に、事前点検の結果(preflight)がありません。初期化を経ずに構成を置いた(複製・--dry-run の出力の流用)か、#315 より前の初期化です';
}

/**
 * 事前点検の結果の記録(changeLog[0].preflight)に、止める項目が残っているか、資産を1件以上検出したのに適用の開始のコミットに
 * 一覧が無いか(#315 突合 X-2。第1章 1.10.1「既存のリポジトリで適用を始める場合」)。記録の欠落であり、合否に使うかは呼び出す側が決める
 * (契約検査は注記、出荷の証跡の集約は適用の開始のコミットを範囲に含む場合に記録の欠落。ADR-0083 決定3 と同じ扱い)。
 * initHash を渡すと、一覧の有無をそのコミットで確かめる。問題が無ければ null
 */
export function preflightRecordProblem(configAtInit, { root = ROOT, initHash = null } = {}) {
  const first = Array.isArray(configAtInit?.changeLog) ? configAtInit.changeLog[0] : undefined;
  const pf = first?.kind === 'init' ? first.preflight : null;
  if (!pf || typeof pf !== 'object') return null; // 記録そのものの欠けは initRecordProblem・preflightMissingNote が出す
  if (Number(pf.stops) > 0) return `適用の開始の記録の事前点検に、止める項目が ${pf.stops} 件あります`;
  if (Number(pf.assets) > 0) {
    const rel = pf.inventory?.path ?? 'docs/adoption-inventory.md';
    if (!pf.inventory) return `事前点検は既存の統制の資産を ${pf.assets} 件検出しましたが、記録に資産の一覧(${rel})がありません`;
    if (initHash) {
      try {
        execFileSync('git', ['cat-file', '-e', `${initHash}:${rel}`], { cwd: root, stdio: ['ignore', 'ignore', 'ignore'] });
      } catch {
        return `事前点検は既存の統制の資産を ${pf.assets} 件検出しましたが、適用の開始のコミットに資産の一覧(${rel})がありません`;
      }
    }
  }
  return null;
}

/** AI が使えない期間の扱い(D-0 節12「AI が使えないときの扱い」と同じ語彙) */
export const OUTAGE_HANDLING = { human: '人へ戻した', stop: '止めた' };

/**
 * 変化点の向きの表示名。arising は、未達・逸脱・列挙に無い離脱の発生(決定ではなく事実。第3章 3.13.3)。
 * 人が実際に減った変化点に限って付く。人が減っていないのに統制を下げる変更は loosen である
 */
export const DIRECTION_LABEL = {
  loosen: '緩める',
  // 席の責任者の任免。統制の向きにかかわらず決定として扱い、決定者の記名と理由を要する(第3章 3.13.3)
  appoint: '任免の決定',
  tighten: '厳しくする',
  arising: '未達・逸脱・列挙に無い離脱の発生',
  none: '—',
};

/** 決定した者の記名と理由を要する向き */
export const SIGNED_DIRECTIONS = ['loosen', 'appoint'];

/**
 * 変化点の記録の差分の行ごとの種類(changeLog[].rowKinds。diff と同じ順。標準 第3章 3.13.4、process-compass #376 / ADR-0110 決定3)。
 * none は、いずれにも当たらない行(名簿への追加、回答の変更など)。旧い記録には rowKinds が無く、種類の区分の無い記録として扱う
 */
export const ROW_KIND_LABEL = {
  appoint: '任免',
  loosen: '緩める',
  rename: '名簿の表記の変更',
  tighten: '厳しくする',
  arising: '未達の発生',
  none: '—',
};

/**
 * 変化点の向きの表示名(記録1件から)。単一値の向きは要約であり、記名の要件の根拠に使わない(ADR-0110 決定1)。
 * 緩める行と任免の行を両方含む記録は「緩める(任免を含む)」と出す。行ごとの種類の無い旧い記録は、向きの表示名のまま
 */
export function directionLabel(e) {
  if (e?.direction === 'loosen' && Array.isArray(e.rowKinds) && e.rowKinds.includes('appoint')) return '緩める(任免を含む)';
  return DIRECTION_LABEL[e?.direction] ?? e?.direction ?? '—';
}

/** 行ごとの種類の欄の問題(欄の無い記録は問わない。欄があれば、diff の行と数が合い、値が既知であること) */
export function rowKindsProblems(e, i) {
  if (!e || e.rowKinds === undefined) return [];
  if (!Array.isArray(e.rowKinds)) return [`changeLog[${i}]: rowKinds(差分の行ごとの種類)は配列で書きます`];
  const out = [];
  const n = Array.isArray(e.diff) ? e.diff.length : 0;
  if (e.rowKinds.length !== n) out.push(`changeLog[${i}]: rowKinds(差分の行ごとの種類)が ${e.rowKinds.length} 件で、差分の行(${n} 件)と数が合いません(第3章 3.13.4)`);
  const unknown = [...new Set(e.rowKinds.filter((k) => !(k in ROW_KIND_LABEL)))];
  if (unknown.length) out.push(`changeLog[${i}]: rowKinds に不明な種類があります(${unknown.join(', ')})`);
  // 要約の向きと行ごとの種類の整合(突合 F-3)。緩める向きの記録は緩める行を、任免の決定の記録は任免か名簿の表記の変更の行を持つ
  if (e.direction === 'loosen' && !e.rowKinds.includes('loosen')) out.push(`changeLog[${i}]: 向きが緩めるなのに、rowKinds に緩める行がありません`);
  if (e.direction === 'appoint' && !e.rowKinds.some((k) => k === 'appoint' || k === 'rename')) out.push(`changeLog[${i}]: 向きが任免の決定なのに、rowKinds に任免・名簿の表記の変更の行がありません`);
  return out;
}

/** 行ごとの種類を持たない種別(体制の変化点の手続を経ない記録。構成の生成・形式の移行・テンプレートの取り込み) */
export const ROW_KINDS_EXEMPT = ['init', 'migrate', 'intake'];

/**
 * 変化点の記録の並び全体の行ごとの種類の問題(突合 F-8)。旧い記録は、欄の有無ではなく並びの位置で見分ける。
 * 最初に rowKinds を持つ記録より前は旧い記録として問わない。それより後の記録(ROW_KINDS_EXEMPT を除く)が欄を欠けば問題にする
 */
export function rowKindsLogProblems(log) {
  const list = Array.isArray(log) ? log : [];
  const out = [];
  const first = list.findIndex((e) => e && e.rowKinds !== undefined);
  list.forEach((e, i) => {
    out.push(...rowKindsProblems(e, i));
    if (first >= 0 && i > first && e && e.rowKinds === undefined && !ROW_KINDS_EXEMPT.includes(e.kind)) {
      out.push(`changeLog[${i}]: 行ごとの種類(rowKinds)がありません。changeLog[${first}] から後の変化点の記録は、差分の行ごとの種類を持ちます(第3章 3.13.4 記録7)`);
    }
  });
  return out;
}

/** D-0 の改訂履歴の欄「変更の行ごとの種類」の表示(種類ごとの行の数。欄の無い旧い記録は「—」) */
export function rowKindsSummary(e) {
  if (!Array.isArray(e?.rowKinds)) return '—';
  const parts = Object.keys(ROW_KIND_LABEL)
    .filter((k) => k !== 'none')
    .map((k) => [k, e.rowKinds.filter((x) => x === k).length])
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${ROW_KIND_LABEL[k]} ${n}`);
  return parts.length ? parts.join(' / ') : '区分する行なし';
}

export function modeRank(mode) {
  return SEAT_MODES.indexOf(mode);
}

/** 担い手の識別(モデルの版・指示資産の版・権限の組)を比較できる形にする */
export function performerKey(p) {
  return p ? JSON.stringify([p.model ?? null, p.instructions ?? null, p.permissions ?? null]) : null;
}

// ---------------------------------------------------------------- 人の名簿
//
// 責任者・決定者・承認者は記名の自然人である(標準 第5章 5.5.1 / 5.5.7)。
// 構成は人の名簿(people[])を持ち、記名の欄を名簿と照合する。名簿は人が D-0 体制図の
// 節1 と合わせて記入する。AI を示す名義は、名簿に書かれていても受け付けない。

/** 全角の英数字・記号と半角の片仮名は、互換の形へ寄せてから比べる(NFKC) */
const normName = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

/** AI を示す語。名義に含まれていれば、自然人の記名として受け付けない */
const AI_NAME_RULES = [
  [/(?<![A-Za-z])AI(?![A-Za-z])|ＡＩ|人工知能/, 'AI の表記を含む'],
  [/(?<![A-Za-z])agent(?![A-Za-z])|エージェント/i, 'agent の表記を含む'],
  [/Agent(?![a-z])/, 'agent の表記を含む'],
  [/(?<![A-Za-z])bot(?![A-Za-z])|ボット|dependabot|renovate|github-actions/i, 'bot の表記を含む'],
  [/Bot(?![a-z])/, 'bot の表記を含む'],
  [
    /(?<![A-Za-z])(claude|anthropic|gpt|chatgpt|openai|gemini|copilot|codex|llama|mistral|grok|deepseek|qwen|sonnet|opus|haiku|fable|mythos|llm|assistant|model|devin|cursor|windsurf|cline|aider|replit|tabnine|codewhisperer|kiro|perplexity)(?![A-Za-z])|モデル/i,
    'モデル名または提供者名を含む',
  ],
  // 片仮名の読み。語の一致であり、別の文字種・役職名による回避は閉じない(監査観点6 で確かめる)
  [/エーアイ/, 'AI の表記を含む'],
  [
    /クロード|デビン|ウィンドサーフ|アンソロピック|チャットジーピーティー|ジーピーティー|オープンエーアイ|ジェミニ|コパイロット|コーデックス|ミストラル|グロック|ディープシーク|ソネット|オーパス|フェイブル|ミトス|アシスタント/,
    'モデル名または提供者名を含む',
  ],
];

/**
 * 名義が AI を示す語を含む場合、その理由を返す。含まなければ null。
 *
 * 語の一致による機械検査であり、同じ語を含む実在の氏名も当たる。名簿の該当者に、人が確認した旨
 * (people[].nameConfirmed)がある場合の扱いは aiNameBlocked による。
 * account を真にすると、ホスティングのアカウント名の表記([bot])も見る
 */
export function aiNameReason(name, { account = false } = {}) {
  const n = normName(name);
  if (account && /\[bot\]$/i.test(n)) return 'bot の表記を含む';
  for (const [re, why] of AI_NAME_RULES) if (re.test(n)) return why;
  return null;
}

/** 名簿から人を引く。id または氏名で一致させる */
export function findPerson(config, ref) {
  const n = normName(ref);
  if (!n) return null;
  const roster = Array.isArray(config.people) ? config.people : [];
  return roster.find((p) => p?.id === n || normName(p?.name) === n) ?? null;
}

/** 同一人物かを比べるためのキー。名簿にあれば id、無ければ氏名の文字列 */
export function personKey(config, ref) {
  const n = normName(ref);
  if (!n) return null;
  return findPerson(config, n)?.id ?? n;
}

/**
 * G-7 を判定する席の責任者が、開発ラインの席(開発者・独立レビュアの席)の責任者を兼ねないと、席の割り当てで確かめられるか。判定する席は judgeRole で渡す(approverMode が value-owner-merged の構成では value-owner、それ以外は qa-gatekeeper)。
 * 3つの席のすべてに名簿の人が割り当てられ、互いに異なるときだけ true。未割当・名簿が空・名簿に無い名義は、確かめられない(false)。
 * G-7 の判定者を価値責任者へ移した構成(approverMode が value-owner-merged)で、D-1 を出すかどうかの条件に使う。
 * IMPL-0988 (process-compass #351)
 */
export function shippingSeparatedFromDevLine(config, judgeRole = 'qa-gatekeeper') {
  const seats = Array.isArray(config?.seats) ? config.seats : [];
  const holder = (role) => {
    const who = seats.find((s) => s?.role === role)?.accountable;
    const person = findPerson(config ?? {}, who);
    return person ? personKey(config, who) : null;
  };
  const qa = holder(judgeRole);
  const dev = holder('dev-verifier');
  const rev = holder('independent-reviewer');
  return Boolean(qa && dev && rev && qa !== dev && qa !== rev);
}

/** 表示に使う氏名。名簿にあれば名簿の氏名 */
export function personName(config, ref) {
  return findPerson(config, ref)?.name ?? normName(ref);
}

/** 名簿の体制の内の人(外部の確認者・任命権者を除く)の数。氏名の確認で本人の記名を受け付けるかに使う */
export function insiderCount(config) {
  return (Array.isArray(config?.people) ? config.people : []).filter((p) => p && p.external !== true).length;
}

/**
 * 氏名の確認(nameConfirmed)の記録。変化点の記録(changeLog[].nameConfirmations の { id } と decidedBy)のうち、AI の名義でない
 * 名簿の人が記名したもの。キーは名簿の id、値は { decidedBy, date, self }。self は確認された本人の記名(自己申告)。
 * 本人の記名を有効に数えるのは、体制の内の人が1名の名簿に限る(nameConfirmationState。process-compass #296 裁定 8 の付記と追加の裁定)
 */
export function confirmedNames(config) {
  const out = new Map();
  for (const e of config?.changeLog ?? []) {
    for (const c of Array.isArray(e?.nameConfirmations) ? e.nameConfirmations : []) {
      if (!c?.id || !e.decidedBy) continue;
      const by = findPerson(config, e.decidedBy)?.id ?? null;
      if (!by) continue;
      const self = by === c.id;
      // 本人以外の記名は、AI を示す語を含まない名義に限る。本人の記名は、確認される氏名そのものが語を含むため、語では落とさない
      if (!self && aiNameReason(e.decidedBy)) continue;
      const prev = out.get(c.id);
      // 本人以外の記名があれば、それを優先する
      if (!prev || (prev.self && !self)) out.set(c.id, { decidedBy: e.decidedBy, date: e.date ?? null, self });
    }
  }
  return out;
}

/**
 * 名簿の人の氏名の確認の状態。nameConfirmed: true でなければ null。
 *   'other'       本人以外が記名した記録がある(効く)
 *   'self'        本人が記名した記録がある。体制の内の人が1名の名簿でだけ効き、自己申告の氏名として開示する
 *   'unrecorded'  記録が無い(#296 より前に書いた確認を含む)。体制の内の人が1名の名簿では効かせ、未記録として出す
 *   'invalid'     2名以上の名簿で、本人以外の記名の記録が無い(効かない。契約検査が落とす)
 *   'pending'     確認待ち。体制の内の人が1名から2名以上へ移る変化点で、前の名簿で効いていた本人の自己申告(本人の記名・未記録)の確認。
 *                 その変化点の評価に限って効かせる(/process-change が評価用の構成へ nameConfirmPending を載せる。構成へは書かない)。
 *                 書き出した構成では 'invalid' になり、契約検査と出荷の証跡の集約が欠落として扱う(process-compass #375 追加の裁定 AR-2)
 */
export function nameConfirmationState(config, person) {
  if (person?.nameConfirmed !== true || !person.id) return null;
  const rec = confirmedNames(config).get(person.id);
  if (rec && !rec.self) return 'other';
  const single = insiderCount(config) === 1;
  if (!single) return Array.isArray(config?.nameConfirmPending) && config.nameConfirmPending.includes(person.id) ? 'pending' : 'invalid';
  return rec ? 'self' : 'unrecorded';
}

/**
 * 確認待ちの氏名の id(2名以上の名簿で、本人の記名の記録だけがある確認)。本人の記名の記録は、体制の内の人が1名の名簿でだけ
 * 受け付けられる(2名以上では拒否する)ため、この人が記名した既存の記録は、記名した時点では効いていた。
 * 既存の記録の記名者を、氏名の確認の状態の移り変わり(自己申告 → 確認待ち → 確認済み)を理由に照らし直さないために使う
 * (process-compass #375 追加の裁定 2 の AR-4)。新しい記録の記名者の資格には使わない
 */
export function awaitingConfirmationIds(config) {
  const recs = confirmedNames(config);
  return (Array.isArray(config?.people) ? config.people : [])
    .filter((p) => p?.id && p.nameConfirmed === true && aiNameReason(p.name) && recs.get(p.id)?.self === true && nameConfirmationState(config, p) === 'invalid')
    .map((p) => p.id);
}

/**
 * この変化点の記名者による氏名の確認が、記録を足した後の構成で数えられるか(process-compass #434 / ADR-0120 決定1)。
 * 数え方の関数(confirmedNames と nameConfirmationState)そのものに、この変化点の記録1件だけを渡して照らす。
 * 'other'(本人以外の記名として数える)・'self'(体制の内の人が1名の名簿の本人の記名として数える)・null(数えない)を返す。
 * 確認待ちの本人の記名(AR-5)・AI を示す語を含む氏名の人の記名(本人以外の確認が済んでいても)・名簿に無い人の記名・
 * 2名以上の名簿の本人の記名は、どれも null になる
 */
export function nameConfirmationCount(config, id, decidedBy) {
  const person = (Array.isArray(config?.people) ? config.people : []).find((p) => p?.id === id);
  if (!person || !decidedBy) return null;
  const { nameConfirmPending, ...rest } = config;
  const st = nameConfirmationState({ ...rest, changeLog: [{ decidedBy, nameConfirmations: [{ id }] }] }, person);
  return st === 'other' || st === 'self' ? st : null;
}

/**
 * 本人以外の確認による、既存の記録の記名者の照合(process-compass #434 / ADR-0120 決定2)。変化点の記録の laterSignerCheck を
 * 古い順に返す。{ date, decidedBy, confirmations, records }。照合の日付と記名者は、その変化点の記録から読む(別の欄を持たない)。
 * 既存の記録が作られた時点の確認ではない。判定の出力と保証の開示で、作られた時点の照合と区別して出す
 */
export function laterSignerChecks(config) {
  return (config?.changeLog ?? [])
    .filter((e) => Array.isArray(e?.laterSignerCheck?.records) && e.laterSignerCheck.records.length)
    .map((e) => ({ date: e.date ?? null, decidedBy: e.decidedBy ?? null, confirmations: e.laterSignerCheck.confirmations ?? [], records: e.laterSignerCheck.records }));
}

/** 既存の記録の記名者を、その記録が作られた時点の効力で照らすための構成(AR-4)。確認待ちの氏名を効かせる。構成へは書かない */
export function recordSignerContext(config) {
  const ids = awaitingConfirmationIds(config);
  if (!ids.length) return config;
  return { ...config, nameConfirmPending: [...new Set([...(Array.isArray(config.nameConfirmPending) ? config.nameConfirmPending : []), ...ids])] };
}

/** 名簿の人の氏名の確認が効くか */
export function nameConfirmedValid(config, person) {
  const st = nameConfirmationState(config, person);
  return st === 'other' || st === 'self' || st === 'unrecorded' || st === 'pending';
}

const RECORD_NAME_CONFIRMATION = '/process-change(種別 accountable)で、名簿をそのまま渡し、決定した者の記名(decidedBy)と理由を付けて記録します';

/** 名簿の nameConfirmed のうち、2名以上の名簿で本人以外の記名の記録が無い確認(契約検査が落とす) */
export function nameConfirmationProblems(config) {
  const out = [];
  for (const p of config?.people ?? []) {
    if (p?.nameConfirmed !== true || !aiNameReason(p.name)) continue;
    if (nameConfirmationState(config, p) === 'invalid') {
      out.push(
        `人の名簿 ${p.name} の氏名の確認(nameConfirmed)は確認待ちです。本人以外が記名した変化点の記録がありません。体制の内の人が2名以上の名簿では、この確認は効かず、名義は AI の名義として拒否されます` +
          '(1名の体制の本人の記名と未記録の確認は、2人目が名簿に加わると確認待ちになります)。確認されるまで、契約検査と出荷の証跡の集約は欠落として扱います。' +
          `次の変化点で確認します: ${RECORD_NAME_CONFIRMATION}。記名するのは本人以外の、その変化点より前から名簿にいる人です(2人目を足した変化点と同じ PR に入れてかまいません。#296 より前に書いた確認も、記名し直します)`
      );
    }
  }
  return out;
}

/** 落とさないが知らせる氏名の確認(体制の内の人が1名の名簿の、自己申告の確認と記録の無い確認)。/pit と契約検査の注記へ出す */
export function nameConfirmationNotices(config) {
  const out = [];
  for (const p of config?.people ?? []) {
    if (p?.nameConfirmed !== true || !aiNameReason(p.name)) continue;
    const st = nameConfirmationState(config, p);
    if (st === 'unrecorded') {
      out.push(`人の名簿 ${p.name} の氏名の確認(nameConfirmed)に、変化点の記録がありません(未記録の確認)。1名の体制のため効かせていますが、記録してください: ${RECORD_NAME_CONFIRMATION}`);
    } else if (st === 'self') {
      out.push(`人の名簿 ${p.name} の氏名は、本人の記名による確認です(自己申告の氏名。1名の体制のため受け付けています)。2人目が名簿に加わったら、本人以外が記名し直します`);
    }
  }
  return out;
}

/** 名義の機械検査を上書きした確認の内訳。{ name, how }。how は 'other' / 'self'(自己申告)/ 'unrecorded'(未記録) */
export function nameOverrideDetails(config) {
  const roster = Array.isArray(config?.people) ? config.people : [];
  return roster
    .filter((p) => aiNameReason(p?.name) && nameConfirmedValid(config, p))
    .map((p) => ({ name: normName(p.name), how: nameConfirmationState(config, p) }));
}

/**
 * 記名として受け付けない理由を返す。受け付ける場合は null。
 *
 * AI を示す語に当たった名義は、既定では拒否する。名簿の該当者に、人が確認した旨(nameConfirmed: true)があり、
 * その確認を本人以外が記名した記録がある場合(体制の内の人が1名の名簿では、本人の記名と未記録も)に限り通す(nameConfirmedValid)。通した名義は nameOverrides が返し、出力へ表示する。
 * 担い手の識別と同じ文字列と、名簿に無い名義の拒否は、上書きできない(nameProblems)
 */
export function aiNameBlocked(config, name) {
  const person = findPerson(config, name);
  const why = aiNameReason(person?.name ?? name);
  if (!why) return null;
  return nameConfirmedValid(config, person) ? null : why;
}

/** 名義の機械検査を、人が上書きした名簿の人(氏名の一覧。効いている確認に限る。内訳は nameOverrideDetails) */
export function nameOverrides(config) {
  const roster = Array.isArray(config.people) ? config.people : [];
  return roster.filter((p) => nameConfirmedValid(config, p) && aiNameReason(p.name)).map((p) => normName(p.name));
}

/** 担い手の識別に使われている文字列の一覧。責任者の欄へ同じ文字列を書く経路を塞ぐ */
function performerStrings(config) {
  const out = new Set();
  for (const s of config.seats ?? []) {
    for (const p of [s.performer, s.qualification?.performer]) {
      for (const v of Object.values(p ?? {})) if (v) out.add(normName(v));
    }
  }
  return out;
}

/**
 * 記名の欄に書かれた名義の問題を返す。空なら自然人の記名として受け付ける。
 *
 * requireRoster が真のときは、名簿に無い名義を拒否する。名簿が1件でも記入されていれば、
 * requireRoster によらず照合する。名簿が空のあいだは、未記入として表示するにとどめる。
 */
/**
 * AI の名義として拒否した記名の案内。原因(名簿に無い / 確認の旨が無い / 確認の旨に有効な記録が無い)ごとに分ける。
 * 確認はその人を席に置くのと同じ変化点で出せること、確認の記名者の要件を案内する(process-compass #375 / ADR-0111 決定1・2)
 */
const NAME_CONFIRM_SIGNER = '確認の記名者は、確認される本人以外で、AI の名義でない名簿の人に限る(/process-change では、その変化点より前から名簿にいる人。初回の記入を除く)';
function aiNameHint(config, name) {
  const person = findPerson(config, name);
  if (!person) return `(同じ語を含む実在の氏名の場合は、名簿へ足し、人が実在を確かめたうえで nameConfirmed: true を書く。${NAME_CONFIRM_SIGNER})`;
  if (person.nameConfirmed !== true) {
    return `(同じ語を含む実在の氏名の場合は、人が実在を確かめたうえで、名簿の該当者へ nameConfirmed: true を書く。${NAME_CONFIRM_SIGNER}。確認は、その人を席に置くのと同じ変化点で出せる)`;
  }
  return `(名簿の nameConfirmed: true に、確認される本人以外が記名した変化点の記録が無い。${NAME_CONFIRM_SIGNER}。確認は、その人を席に置くのと同じ変化点で出せる)`;
}

export function nameProblems(config, name, { requireRoster = false, checkRoster = true } = {}) {
  const n = normName(name);
  if (!n) return ['記名がない'];
  const out = [];
  // 名簿の id で書かれた記名は、名簿の氏名で確かめる
  const ai = aiNameBlocked(config, n);
  if (ai) out.push(`"${n}" は ${ai}。記名は自然人の氏名に限る。AI の名義を受け付けない${aiNameHint(config, n)}`);
  if (performerStrings(config).has(n)) {
    out.push(`"${n}" は担い手の識別(performer)と同じ文字列である。担い手を責任者・決定者・承認者にできない`);
  }
  const roster = Array.isArray(config.people) ? config.people : [];
  // checkRoster を偽にすると、記録時点の記名(離任した適合性確認の実施者など)を現在の名簿と照合しない
  if (checkRoster && (requireRoster || roster.length) && !findPerson(config, n)) {
    out.push(
      roster.length
        ? `"${n}" は人の名簿(people[])にない`
        : `人の名簿(people[])が未記入のため、"${n}" を照合できない。名簿は人が /process-change の people で記入する`
    );
  }
  return out;
}

/** 名簿そのものの問題を返す */
export function rosterProblems(config) {
  const roster = config.people;
  if (roster === undefined) return [];
  if (!Array.isArray(roster)) return ['people が配列ではない'];
  const out = [];
  const ids = new Set();
  const names = new Set();
  const accounts = new Set();
  // 数値の識別子 → 書いたアカウント、ログイン名 → 数値の識別子(process-compass #430)
  const accountIdOwners = new Map();
  const loginIds = new Map();
  const performers = performerStrings(config);
  roster.forEach((p, i) => {
    const at = `people[${i}]`;
    if (!p?.id || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(p.id)) out.push(`${at}: id がない、または英数字の識別子ではない`);
    else if (ids.has(p.id)) out.push(`${at}: id "${p.id}" が重複している`);
    ids.add(p?.id);
    const n = normName(p?.name);
    if (!n) {
      out.push(`${at}: 氏名(name)がない`);
      return;
    }
    if (names.has(n)) out.push(`${at}: 氏名 "${n}" が重複している。同姓同名は区別できる表記にする`);
    names.add(n);
    const ai = aiNameReason(n);
    if (ai && p.nameConfirmed !== true) {
      out.push(
        `${at}: "${n}" は ${ai}。名簿に書けるのは自然人だけである` +
          '(同じ語を含む実在の氏名の場合は、人が確認したうえで nameConfirmed: true を書く)'
      );
    }
    if (p.nameConfirmed !== undefined && typeof p.nameConfirmed !== 'boolean') out.push(`${at}: nameConfirmed は true / false で書く`);
    if (p.accountsConfirmed !== undefined) {
      if (!Array.isArray(p.accountsConfirmed) || p.accountsConfirmed.some((c) => typeof c !== 'string' || !accountKey(c))) out.push(`${at}: accountsConfirmed はアカウント名の配列で書く`);
      else {
        const own = new Set((Array.isArray(p.accounts) ? p.accounts : []).map(accountKey));
        for (const c of p.accountsConfirmed) if (!own.has(accountKey(c))) out.push(`${at}: accountsConfirmed の "${c}" は、この人の accounts に無い`);
      }
    }
    if (performers.has(n)) out.push(`${at}: "${n}" は担い手の識別(performer)と同じ文字列である`);
    if (p.external !== undefined && typeof p.external !== 'boolean') out.push(`${at}: external は true / false で書く`);
    for (const q of reviewCompetenceProblems(config, p)) out.push(`${at}: ${q}`);
    // 組織上の任命権者(第3章 3.13.3)。体制の外の人として記載する。実際に任命の権限を持つかは、機械で確かめない
    if (p.appointer !== undefined && typeof p.appointer !== 'boolean') out.push(`${at}: appointer は true / false で書く`);
    else if (p.appointer === true && p.external !== true) {
      out.push(`${at}: "${n}" を組織上の任命権者(appointer: true)とするなら、体制の外の人(external: true)として記載する(標準 第3章 3.13.3)`);
    }
    // リポジトリ上のアカウント。承認したアカウントを名簿の人へ対応づけるために使う。要素はログイン名の文字列か、
    // ログイン名と数値の識別子の組 { login, id }。ホスティングの記録との照合は数値の識別子で行い、識別子の無い要素へは
    // 対応づけない(identifyAccount。標準 第4章「アカウントと人の対応表」。process-compass #430 / ADR-0108)。
    // 記載が正しいかは機械で確かめない(架空の2人目を書ける)。監査観点6 で確かめる
    if (p.accounts !== undefined) {
      if (!Array.isArray(p.accounts)) out.push(`${at}: accounts は配列で書く(リポジトリ上のアカウント名、または { "login": "...", "id": 数値 })`);
      else {
        for (const a of p.accounts) {
          const key = accountKey(a);
          const login = accountLoginOf(a);
          if (a !== null && typeof a === 'object' && !Array.isArray(a)) {
            if (!key) {
              out.push(`${at}: accounts の要素 ${JSON.stringify(a)} に login(ログイン名)が無い`);
              continue;
            }
            const unknown = Object.keys(a).filter((k) => !['login', 'id'].includes(k));
            if (unknown.length) out.push(`${at}: accounts の "${login}" に知らない欄(${unknown.join(', ')})がある。書けるのは login と id だけ`);
            const num = accountIdOf(a);
            if (num === null) out.push(`${at}: accounts の "${login}" の id は、ホスティングがアカウントに与える数値の識別子(正の整数)で書く`);
            else {
              const prev = accountIdOwners.get(num);
              if (prev && prev.key !== key) out.push(`${at}: 数値の識別子 ${num} が、アカウント "${prev.login}"(people[${prev.i}])と "${login}" の両方に書かれている。1つの識別子は1つのアカウントに対応する`);
              else if (prev) out.push(`${at}: 数値の識別子 ${num} が重複している`);
              else accountIdOwners.set(num, { key, login, i });
              const prevId = loginIds.get(key);
              if (prevId !== undefined && prevId !== num) out.push(`${at}: アカウント "${login}" に、別の数値の識別子(${prevId} と ${num})が書かれている`);
              loginIds.set(key, num);
            }
          } else if (typeof a !== 'string' || !key) {
            out.push(`${at}: accounts に空の値、または文字列でない値がある`);
            continue;
          }
          const bot = aiNameReason(login, { account: true });
          // 人が確認したアカウント(accountsConfirmed)は、AI を示す語に当たっても名簿に置ける。ただし [bot] の表記は上書きしない。
          // 確認は名簿の変更として、本人以外が記名した変化点の記録を要する(accountConfirmationProblems。#296)
          const confirmed = Array.isArray(p.accountsConfirmed) && p.accountsConfirmed.some((c) => accountKey(c) === key) && !/\[bot\]$/i.test(login.trim());
          if (bot && !confirmed) {
            out.push(
              `${at}: アカウント "${login}" は ${bot}。人のアカウントに限る。AI・bot のアカウントを、人の名簿へ書かない` +
                '(同じ語を含む実在の人のアカウントは、本人以外の記名で accountsConfirmed へ書く)'
            );
          }
          if (accounts.has(key)) {
            // 同じログイン名に別の識別子を書いた場合は、上の識別子の検査が出す。ここでは重複だけを出す
            out.push(`${at}: アカウント "${login}" が重複している。1つのアカウントは1人に対応づける`);
          }
          accounts.add(key);
        }
      }
    }
  });
  // 記名の照合(resolveSigner)は、氏名・名簿の id・アカウントを同じ並びで引く。ある人の氏名と別の人のアカウント、
  // アカウントと別の人の id のように、別の人の識別と重なる記入は、記名を1人へ対応づけられないため拒否する(K75)。
  // 同じ種類どうしの重複は上で数える。氏名どうしは、空白・括弧書き・敬称を落として初めて重なる場合だけをここで数える
  const owners = new Map();
  roster.forEach((p, i) => {
    const keys = [
      ['id', typeof p?.id === 'string' ? p.id.toLowerCase() : '', p?.id],
      ['氏名', signerKey(p?.name), p?.name],
      ...(Array.isArray(p?.accounts) ? p.accounts : []).filter((a) => accountLoginOf(a)).map((a) => ['アカウント', accountKey(a), accountLoginOf(a)]),
    ];
    for (const [what, key, raw] of keys) {
      if (!key) continue;
      const o = owners.get(key);
      if (!o) owners.set(key, { i, what, raw });
      else if (o.i !== i && (o.what !== what || (what === '氏名' && normName(o.raw) !== normName(raw)))) {
        out.push(`people[${i}]: ${what} "${raw}" が、people[${o.i}] の${o.what} "${o.raw}" と重なる。記名を1人へ対応づけられないため、別の人の氏名・id・アカウントと重ならない表記にする`);
      }
    }
  });
  return out;
}

/** アカウント名を比べるためのキー(大文字と小文字を区別しない。先頭の @ は落とす) */
export function accountKey(account) {
  const login = accountLoginOf(account);
  return login ? login.normalize('NFKC').trim().replace(/^@/, '').toLowerCase() : '';
}

/**
 * 名簿の accounts の要素(ログイン名の文字列、または { login, id })のログイン名。先頭の @ は落とす。読めなければ ''。
 * 名簿の表示・CODEOWNERS の生成・確認の照合は、要素をこの値で扱う(process-compass #430)
 */
export function accountLoginOf(entry) {
  const raw = typeof entry === 'string' ? entry : entry && typeof entry === 'object' && typeof entry.login === 'string' ? entry.login : '';
  return raw.trim().replace(/^@/, '');
}

/**
 * 数値の識別子を正の整数へ寄せる。数値の文字列(GraphQL・写しの値)も受ける。読めなければ null
 */
export function numericAccountId(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? v : null;
  if (typeof v === 'string' && /^[1-9]\d*$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** 名簿の accounts の要素の数値の識別子(正の整数)。文字列の要素・id の無い要素は null */
export function accountIdOf(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  return typeof entry.id === 'number' ? numericAccountId(entry.id) : null;
}

/**
 * ホスティングの記録(レビュー・PR・写し)の書き手の { login, id }。gh pr view の author{login}、REST の user{login,id}、
 * 写しの user{id,login}・author{id,login}、GraphQL の databaseId を読む。数値の識別子が読めなければ id: null
 */
export function accountRefOf(rec) {
  // 書き手の欄を持たない { login, id } はそのまま読む。レビューの id(レビューの識別子)を書き手の識別子と取り違えない
  const who = rec?.author ?? rec?.user ?? (typeof rec?.login === 'string' ? rec : null);
  const login = typeof who === 'string' ? who : who?.login ?? '';
  const id = who && typeof who === 'object' ? numericAccountId(who.id ?? who.databaseId ?? null) : null;
  return { login: String(login ?? '').replace(/^@/, ''), id };
}

/**
 * ホスティングの記録の書き手(login と数値の識別子)を、名簿の人へ対応づける(標準 第4章「アカウントと人の対応表」。
 * process-compass #430 / ADR-0108 / IMPL-0426)。照合は数値の識別子で行う。戻り値は { person, how, problem, candidate }。
 *   - how 'id': 名簿の要素に同じ識別子がある。ログイン名が違っても同じ人(改名)として対応づけ、problem に改名を書く
 *   - how 'mismatch': 同じログイン名の要素が別の識別子を持つ。対応づけない(改名の後の他人の取得の疑い)
 *   - how 'login-only': ログイン名だけが一致する(名簿か記録に識別子が無い)。同定できたものとして扱わない
 *   - how 'none': 名簿に当たらない
 * candidate はログイン名で当たった人(対応づけなかった理由を出すために使う。照合の結果として使わない)。
 * 人が書いた記載(PR の本文の @アカウント、記名など)の名の解決は findPersonByAccount を使う
 */
export function identifyAccount(config, ref = {}) {
  const login = accountLoginOf(ref?.login ?? '');
  const key = accountKey(login);
  const id = numericAccountId(ref?.id ?? null);
  const roster = Array.isArray(config?.people) ? config.people : [];
  const entries = roster.flatMap((p) => (Array.isArray(p?.accounts) ? p.accounts : []).map((a) => ({ p, a })));
  if (id !== null) {
    const hit = entries.find(({ a }) => accountIdOf(a) === id);
    if (hit) {
      const was = accountLoginOf(hit.a);
      const renamed = key && accountKey(was) !== key;
      return {
        person: hit.p,
        how: 'id',
        problem: renamed ? `数値の識別子 ${id} は名簿では "${was}"、記録では "${login}"(改名)。名簿のログイン名を /process-change(種別 accountable)で直す` : null,
        candidate: hit.p,
      };
    }
  }
  const byLogin = key ? entries.find(({ a }) => accountKey(a) === key) : null;
  if (!byLogin) return { person: null, how: 'none', problem: null, candidate: null };
  const rosterId = accountIdOf(byLogin.a);
  if (id === null) return { person: null, how: 'login-only', problem: '記録に数値の識別子が無い', candidate: byLogin.p };
  if (rosterId === null) return { person: null, how: 'login-only', problem: '名簿に数値の識別子が無い', candidate: byLogin.p };
  return {
    person: null,
    how: 'mismatch',
    problem: `ログイン名が一致し数値の識別子が異なる(名簿 ${rosterId}、記録 ${id}。改名の後の他人の取得の疑い)`,
    candidate: byLogin.p,
  };
}

/** identifyAccount で対応づかなかった理由の文(名簿に当たらなければ「名簿の人へ対応づかない」) */
export function identifyWhy(res) {
  if (res?.person) return null;
  return res?.problem ? `名簿の人へ対応づけない: ${res.problem}` : '名簿の人へ対応づかない';
}

/** 名簿のアカウントのうち、数値の識別子を持たない要素([{ person, login }])。/pit と roster-ids.mjs が使う */
export function accountsWithoutId(config) {
  const roster = Array.isArray(config?.people) ? config.people : [];
  return roster.flatMap((p) =>
    (Array.isArray(p?.accounts) ? p.accounts : []).filter((a) => accountLoginOf(a) && accountIdOf(a) === null).map((a) => ({ person: p, login: accountLoginOf(a) }))
  );
}

/**
 * レビューの書き手のリポジトリとの関係(GitHub の author_association)が、書き込みの権限を持つ者の値か。
 * 値が無ければ(古い写し・手元の実行)null を返し、呼び出し側は判定に使わない。名簿のログイン名を、改名・削除の後に
 * 他人が取得した場合、その者の承認は書き込みの権限を持たない関係(NONE・CONTRIBUTOR など)として現れる
 * (標準 第4章「アカウントと人の対応表」。process-compass #429 / ADR-0108)
 */
export const WRITE_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
export function hasWriteAssociation(review) {
  const v = review?.author_association ?? review?.authorAssociation ?? null;
  if (v === null || v === undefined || v === '') return null;
  return WRITE_ASSOCIATIONS.includes(String(v).toUpperCase());
}

/** アカウントから名簿の人を引く。対応づかなければ null */
export function findPersonByAccount(config, account) {
  const key = accountKey(account);
  if (!key) return null;
  const roster = Array.isArray(config.people) ? config.people : [];
  return roster.find((p) => (Array.isArray(p?.accounts) ? p.accounts : []).some((a) => accountKey(a) === key)) ?? null;
}

// ---------------------------------------------------------------- AI の担い手の名義
//
// 担い手の名義(標準 第3章 3.5.3「人と AI の担い手の名義」。process-compass #430 / ADR-0107)は、担い手の操作をホスティングが
// どのアカウントの操作として記録するか。構成の seats[].performerAccount で申告する:
//   { "kind": "dedicated", "account": { "login": "...", "id": 数値 } }  担い手の専用のアカウント・アプリ(人の名簿に書かない)
//   { "kind": "shared", "person": "<名簿の id>" }                       名簿の人のアカウントとして承認・レビュー・records への push を作れる
//   無記入                                                              未申告。担い手を宣言した席では、その席の責任者と共有するものとして扱う
// 名義は担い手の識別(performerKey)に含めない(要求事項1 の権限の組は実行環境の設定。ADR-0107 決定4)。
// 申告は自己申告であり、機械が確かめるのは名簿との重なりと、env-check を実行した環境で認証したアカウントとの照合だけである

export const PERFORMER_ACCOUNT_KINDS = ['dedicated', 'shared'];
/** 名義の状態の表示名(保証の開示の項目1・D-0 表7・PROCESS-PROFILE.md と同じ語) */
export const PERFORMER_ACCOUNT_LABEL = { dedicated: '専用', shared: '共有', undeclared: '未申告' };

/** 名義の申告が意味を持つ席。担い手を宣言した席と、名義を書いた席 */
function accountSeats(config) {
  return (Array.isArray(config?.seats) ? config.seats : []).filter((s) => s && (s.performer || (s.performerAccount !== undefined && s.performerAccount !== null)));
}

/**
 * 席の担い手の名義を読む。{ role, name, kind: 'dedicated' | 'shared' | 'undeclared', account: { login, id } | null,
 * person: 名簿の人 | null, personByDefault: 共有の相手を席の責任者から補ったか }。
 * 未申告と、共有の相手(person)を書いていない共有は、その席の責任者と共有するものとして扱う(要求事項1)
 */
export function performerAccountOf(config, seat, { env = null } = {}) {
  const declared = declaredPerformerAccountOf(config, seat);
  // env-check の照合(--seat を付けた、その席の担い手の環境での照合。#430 突合 H-1)。認証したアカウントが名簿の人に当たった席は、
  // 申告に依らず、その人と名義を共有する席として扱う(要求事項5)。専用の申告は、申告と同じアカウントの照合が確認済みのときだけ
  // envConfirmed を立てる(述べられる名が読む。第1章 1.10.2「申告と実行環境での照合で確かめている」)
  const entry = env && typeof env === 'object' ? env[seat?.role] ?? null : null;
  if (!entry) return declared;
  const hit = entry.person?.id ? (Array.isArray(config?.people) ? config.people : []).find((p) => p?.id === entry.person.id) ?? null : null;
  const envInfo = { checkedAt: entry.checkedAt ?? null, account: entry.account ?? null, status: entry.status ?? null };
  if (hit) return { ...declared, kind: 'shared', person: hit, personByDefault: false, declaredKind: declared.kind, env: { ...envInfo, override: true } };
  if (declared.kind === 'dedicated') {
    const confirmed = entry.status === 'confirmed' && declared.account?.id != null && numericAccountId(entry.account?.id ?? null) === declared.account.id && numericAccountId(entry.declared?.account?.id ?? null) === declared.account.id;
    return { ...declared, envConfirmed: confirmed, env: envInfo };
  }
  return { ...declared, env: envInfo };
}

/** env-check の記録の置き場(org-assurance.mjs の ENV_CHECK_FILE と同じ) */
export const PERFORMER_ENV_RECORD = 'docs/adoption-trial/env-check.json';
const performerEnvCache = new Map();
/**
 * env-check の記録のうち、席ごとの名義の照合(performerAccountBySeat。--seat を付けた照合だけ。席ごとに最後の照合)。無ければ null。
 * 構成に performerEnvCheck(試験・呼び出し側が渡す値。null は記録なし)があればそれを使う。鮮度は env-check の記録と同じく
 * 作業ツリーの記録をそのまま読み、期限を置かない。専用の確認は、記録の時点の申告と現在の申告のアカウントが一致するときだけ効く
 */
/**
 * 記録用ブランチの規則の適用の状態(実環境の統制の確認の所見 recordsBranch。adoption-trial.mjs env-check が書く)。
 * { status: 'confirmed' | 'mismatch' | 'unconfirmed', detail }。mismatch は、ブランチがあるのに履歴の書き換えと削除を規則で止めて
 * いない(ルールセットを使えないプランを含む)構成で、標準 第1章 1.10.2 の列挙に無い離脱に当たる(第4章「判定記録を基底ブランチへ
 * 入れる操作」の置き場の要求の1つ目を満たさない。process-compass #379 突合 M-8)。構成に recordsProtection があればそれを読む(試験)
 */
export function recordsProtectionState(config, { root = ROOT } = {}) {
  if (config && typeof config === 'object' && 'recordsProtection' in config) return config.recordsProtection ?? { status: 'unconfirmed', detail: '記録なし' };
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(root, PERFORMER_ENV_RECORD), 'utf8'));
    const f = rec?.findings?.recordsBranch;
    if (!f) return { status: 'unconfirmed', detail: '実環境の統制の確認の記録に、記録用ブランチの所見が無い' };
    return { status: ['confirmed', 'mismatch'].includes(f.status) ? f.status : 'unconfirmed', detail: String(f.detail ?? '') };
  } catch {
    return { status: 'unconfirmed', detail: `実環境の統制の確認の記録(${PERFORMER_ENV_RECORD})が無い、または読めない` };
  }
}

export function performerEnvRecord(config, { root = ROOT } = {}) {
  if (config && typeof config === 'object' && 'performerEnvCheck' in config) return config.performerEnvCheck ?? null;
  const p = path.join(root, PERFORMER_ENV_RECORD);
  if (!performerEnvCache.has(p)) {
    let v = null;
    try {
      const rec = JSON.parse(fs.readFileSync(p, 'utf8'));
      v = rec?.performerAccountBySeat && typeof rec.performerAccountBySeat === 'object' ? rec.performerAccountBySeat : null;
    } catch {
      v = null;
    }
    performerEnvCache.set(p, v);
  }
  return performerEnvCache.get(p);
}

/** 構成の申告だけから読んだ名義(D-0 の生成区間・変化点の差分・env-check の照合が使う。照合の結果を混ぜない) */
export function declaredPerformerAccountOf(config, seat) {
  const pa = seat?.performerAccount;
  const base = { role: seat?.role ?? null, name: seat?.name ?? seat?.role ?? null, account: null, person: null, personByDefault: false };
  const holder = seat?.accountable ? findPerson(config, seat.accountable) : null;
  if (pa && typeof pa === 'object' && pa.kind === 'dedicated') {
    const a = pa.account && typeof pa.account === 'object' ? { login: accountLoginOf(pa.account), id: numericAccountId(pa.account.id ?? null) } : null;
    return { ...base, kind: 'dedicated', account: a };
  }
  if (pa && typeof pa === 'object' && pa.kind === 'shared') {
    const named = typeof pa.person === 'string' && pa.person.trim() ? (Array.isArray(config?.people) ? config.people : []).find((p) => p?.id === pa.person.trim()) ?? null : null;
    if (named) return { ...base, kind: 'shared', person: named };
    return { ...base, kind: 'shared', person: typeof pa.person === 'string' && pa.person.trim() ? null : holder, personByDefault: !(typeof pa.person === 'string' && pa.person.trim()) };
  }
  return { ...base, kind: 'undeclared', person: holder, personByDefault: true };
}

/** 名義の申告の一覧(名義の申告が意味を持つ席だけ)。保証の開示の項目1・D-0 表7・PROCESS-PROFILE.md が読む */
export function performerAccountStates(config, { env } = {}) {
  const e = env === undefined ? performerEnvRecord(config) : env;
  return accountSeats(config).map((s) => performerAccountOf(config, s, { env: e }));
}

/**
 * 名義を共有する人(標準 第4章 G-6「名義を共有する人(第3章 3.5.3。未申告を含む)」)。名簿の id → { person, seats: [{ role, name, kind }] }。
 * 共有と申告した席の相手と、担い手を宣言して名義を申告していない席の責任者。担い手のいない席の未申告は数えない
 */
export function sharingPeople(config) {
  const out = new Map();
  for (const st of performerAccountStates(config)) {
    if (st.kind === 'dedicated' || !st.person) continue;
    const e = out.get(st.person.id) ?? { person: st.person, seats: [] };
    e.seats.push({ role: st.role, name: st.name, kind: st.kind });
    out.set(st.person.id, e);
  }
  return out;
}

/** 名簿の人が、AI の担い手と名義を共有するか。共有する席の一覧([{ role, name, kind }])か null */
export function sharingOf(config, person) {
  if (!person?.id) return null;
  return sharingPeople(config).get(person.id)?.seats ?? null;
}

/** 名義の共有の表示(「開発者の席の担い手と共有」「…未申告」) */
export function sharingText(seats) {
  return (seats ?? []).map((s) => `${s.name}の担い手(${s.kind === 'shared' ? '共有と申告' : '名義が未申告'})`).join('・');
}

/**
 * 専用と申告した担い手のアカウント(数値の識別子で照合する。G-6 の承認を、AI を示す語の有無に依らず数えない。標準 第4章 G-6)。
 * ref は { login, id }。識別子が一致した席を返す。記録に識別子が無ければ照合しない(null)。
 * ログイン名だけの一致は照合に使わない(改名の後の取得を取り違えない)
 */
export function dedicatedSeatOf(config, ref) {
  const id = numericAccountId(ref?.id ?? null);
  if (id === null) return null;
  // 申告した専用のアカウントは、照合で席が共有へ倒れても、AI の担い手のアカウントとして承認を数えない(申告だけで読む)
  return performerAccountStates(config, { env: null }).find((st) => st.kind === 'dedicated' && st.account?.id === id) ?? null;
}

/**
 * `gh api --paginate` の出力を読む(#430 突合 C-3)。gh の版によっては頁ごとの配列をそのまま連結して出す(`[...][...]`)ため、
 * 文字列の中を除いて最上位の JSON の値に切り分け、配列は連結して1つの配列に戻す。値が1つならその値を返す。読めなければ例外
 */
export function parsePagedJson(text) {
  const s = String(text ?? '');
  const values = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      if (depth === 0 && start < 0) start = i;
      continue;
    }
    if (ch === '[' || ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        values.push(JSON.parse(s.slice(start, i + 1)));
        start = -1;
      }
    }
  }
  if (!values.length) return JSON.parse(s);
  if (values.length === 1) return values[0];
  return values.every(Array.isArray) ? values.flat() : values;
}

/** env-check の名義の照合の範囲の注記(要求事項5。出力と記録に必ず書く) */
export const PERFORMER_ENV_SCOPE = 'この照合は、env-check を実行した環境(その環境の gh が認証したアカウント)と時点に限る。担い手が別の環境・別の認証情報で動く場合は確かめていない';

/**
 * env-check の名義の照合(標準 第3章 3.5.3 要求事項5。process-compass #430 / IMPL-0421)。user は実行した環境の gh が認証した
 * アカウント(gh api user の { login, id })。名簿の people[].accounts と各席の performerAccount に照合し、席ごとの所見を返す。
 * 名簿の人に当たり、その環境で動く担い手の申告が専用(または未申告)なら一致しない所見を出す(名簿の人に当たった担い手を専用として
 * 扱ってはならない)。seatRoles を渡すと、その席の担い手だけを「この環境で動く担い手」として照合する(省くと名義を申告する全席)。
 * 構成を書き換えない(申告を直すのは人の /process-change)。{ status, detail, account, person, seats: [{ role, name, kind, status, detail }], scope }
 */
export function performerAccountEnvFinding(config, user, { seatRoles = null } = {}) {
  const account = user && typeof user === 'object' ? { login: accountLoginOf(user.login ?? ''), id: numericAccountId(user.id ?? null) } : null;
  const base = { account, scope: PERFORMER_ENV_SCOPE };
  // どの席の担い手の環境かを指定しない照合は、席ごとの判定に使わない(#430 突合 L-6)。人が自分の環境で実行したときに、
  // 担い手の環境を見ていない共有の申告へ「一致する」と出さないため
  if (!Array.isArray(seatRoles) || !seatRoles.length) {
    return { ...base, status: 'notSpecified', person: null, detail: 'どの席の担い手の環境かを指定していない(--seat <ロール>)。席ごとの名義の照合に使わない', seats: [] };
  }
  // 照合は構成の申告と比べる(前の照合の結果を混ぜない)
  const states = performerAccountStates(config, { env: null }).filter((st) => seatRoles.includes(st.role));
  if (!account || account.id === null) {
    return { ...base, status: 'unconfirmed', person: null, detail: 'この環境の gh が認証したアカウント(gh api user の login と id)を読めない(未認証・模擬の gh)', seats: states.map((st) => ({ role: st.role, name: st.name, kind: st.kind, status: 'unconfirmed', detail: '認証したアカウントを読めない' })) };
  }
  if (!states.length) return { ...base, status: 'notApplicable', person: null, detail: '名義を申告する席(担い手を宣言した席・名義を書いた席)が無い', seats: [] };
  const ident = identifyAccount(config, account);
  const person = ident.person && ident.person.appointer !== true ? ident.person : null;
  const dedicatedHit = dedicatedSeatOf(config, account);
  const who = `@${account.login}(#${account.id})`;
  const seats = states.map((st) => {
    // 照合の時点の申告(読む側は、現在の申告と同じアカウントのときだけ専用の確認に数える)
    const row = { role: st.role, name: st.name, kind: st.kind, declared: st.kind === 'dedicated' ? { kind: 'dedicated', account: st.account } : { kind: st.kind } };
    if (person) {
      if (st.kind === 'dedicated') return { ...row, status: 'mismatch', detail: `認証したアカウント ${who} は名簿の人 ${person.name} のもの。この環境で動く担い手を専用として扱えない(共有。kind: "shared", person: "${person.id}" へ /process-change(種別 performer)で改める)` };
      if (st.kind === 'undeclared') return { ...row, status: 'mismatch', detail: `名義が未申告。認証したアカウント ${who} は名簿の人 ${person.name} のもの(共有として申告する。kind: "shared", person: "${person.id}")` };
      if (st.person && st.person.id !== person.id) return { ...row, status: 'mismatch', detail: `共有の相手の申告(${st.person.name})と、認証したアカウントの人(${person.name})が異なる` };
      return { ...row, status: 'confirmed', detail: `共有の申告(${person.name})と、認証したアカウント ${who} が一致する` };
    }
    if (st.kind === 'dedicated') {
      if (st.account?.id === account.id) return { ...row, status: 'confirmed', detail: `認証したアカウント ${who} は、専用と申告したアカウントと数値の識別子が一致し、名簿の人のアカウントに当たらない` };
      return { ...row, status: 'mismatch', detail: `認証したアカウント ${who} は、専用と申告したアカウント(${st.account?.login ? `@${st.account.login} #${st.account.id}` : '記載なし'})と異なる。この環境で動く担い手のアカウントか確かめる` };
    }
    if (dedicatedHit) return { ...row, status: 'mismatch', detail: `認証したアカウント ${who} は、${dedicatedHit.name}の担い手が専用と申告したアカウント。この席の申告(${PERFORMER_ACCOUNT_LABEL[st.kind]})と食い違う` };
    return { ...row, status: 'unknown', detail: `認証したアカウント ${who} は名簿の人にも専用と申告したアカウントにも当たらない${ident.problem ? `(${ident.problem})` : ''}` };
  });
  const status = seats.some((s) => s.status === 'mismatch') ? 'mismatch' : seats.every((s) => s.status === 'confirmed') ? 'confirmed' : 'unknown';
  // 名簿のログイン名に当たり識別子の無い要素は、名簿へ識別子を入れる提案だけを出す(名簿を書き換えない。入れるのは人。ADR-0108)
  const propose = !person && ident.how === 'login-only' && ident.problem === '名簿に数値の識別子が無い' ? `名簿の ${ident.candidate?.name} の "${account.login}" に数値の識別子 ${account.id} を入れる提案(人が /process-change 種別 accountable で記入する)` : null;
  const detail =
    `認証したアカウント ${who}: ${person ? `名簿の人 ${person.name}` : dedicatedHit ? `${dedicatedHit.name}の担い手の専用の名義` : '名簿の人・専用の名義のどちらにも当たらない'}。` +
    seats.map((s) => `${s.name} ${PERFORMER_ACCOUNT_LABEL[s.kind]}: ${FINDING_WORD[s.status]}`).join(' / ') +
    (propose ? `。${propose}` : '');
  return { ...base, status, person: person ? { id: person.id, name: person.name } : null, detail, seats, ...(propose ? { proposal: propose } : {}) };
}
const FINDING_WORD = { confirmed: '一致する', mismatch: '一致しない', unknown: '照合できない', unconfirmed: '読めない' };

/** 2席が、構成の兼務を禁止した組(unit: 'context' を除く)か */
function forbiddenPairOf(config, a, b) {
  return (Array.isArray(config?.separations) ? config.separations : []).some((sep) => sep?.unit !== 'context' && (sep?.roles ?? []).length === 2 && sep.roles.includes(a) && sep.roles.includes(b) && a !== b);
}

/**
 * 名義の申告の契約検査(要求事項1〜3)。{ problems, notes }。
 * problems: kind の値、dedicated の account(login と正の整数の id)、名簿の人のアカウント(login・id)との重なり、
 * shared の person が名簿に無い、知らない欄。notes: 共有の相手が未記入(席の責任者と共有として扱う)
 */
export function performerAccountProblems(config) {
  const problems = [];
  const notes = [];
  const roster = Array.isArray(config?.people) ? config.people : [];
  const rosterIds = new Map();
  const rosterLogins = new Map();
  for (const p of roster) {
    for (const a of Array.isArray(p?.accounts) ? p.accounts : []) {
      const id = accountIdOf(a);
      if (id !== null) rosterIds.set(id, p);
      if (accountKey(a)) rosterLogins.set(accountKey(a), p);
    }
  }
  const dedicatedIds = new Map();
  for (const s of Array.isArray(config?.seats) ? config.seats : []) {
    const pa = s?.performerAccount;
    // 未申告の席で席の責任者が未記入(#430 突合 L-3)
    if ((pa === undefined || pa === null) && s?.performer && !s.accountable) {
      notes.push(`${s.name ?? s.role} の担い手の名義が未申告で、席の責任者も未記入のため、名義を共有する人が分からない。G-6 の印と効力を持つ記録の帰属の確認が誰にも掛からない(述べられる名は離脱に数える)`);
    }
    if (pa === undefined || pa === null) continue;
    const label = `${s.name ?? s.role} の担い手の名義(performerAccount)`;
    if (typeof pa !== 'object' || Array.isArray(pa)) {
      problems.push(`${label}: { "kind": "dedicated", "account": { "login": "...", "id": 数値 } } か { "kind": "shared", "person": "<名簿の id>" } で書く。申告しないときは書かない(未申告)`);
      continue;
    }
    if (!PERFORMER_ACCOUNT_KINDS.includes(pa.kind)) {
      problems.push(`${label}: kind "${pa.kind}" は不正。dedicated(専用)/ shared(共有)のいずれか。申告しないときは欄を書かない(未申告。標準 第3章 3.5.3 要求事項1)`);
      continue;
    }
    const allowed = pa.kind === 'dedicated' ? ['kind', 'account'] : ['kind', 'person'];
    const unknown = Object.keys(pa).filter((k) => !allowed.includes(k));
    if (unknown.length) problems.push(`${label}: 知らない欄(${unknown.join(', ')})がある。${pa.kind} で書けるのは ${allowed.join(' / ')} だけ`);
    if (pa.kind === 'dedicated') {
      const a = pa.account;
      const login = a && typeof a === 'object' ? accountLoginOf(a) : '';
      const id = a && typeof a === 'object' && typeof a.id === 'number' ? numericAccountId(a.id) : null;
      if (!a || typeof a !== 'object' || Array.isArray(a)) {
        problems.push(`${label}: 専用の名義は、担い手が操作に使うアカウントを account: { "login": "...", "id": 数値 } で書く(ホスティングが与える数値の識別子。標準 第3章 3.5.3 要求事項3)`);
        continue;
      }
      const unknownA = Object.keys(a).filter((k) => !['login', 'id'].includes(k));
      if (unknownA.length) problems.push(`${label}: account に知らない欄(${unknownA.join(', ')})がある。書けるのは login と id だけ`);
      if (!login) problems.push(`${label}: account の login(ログイン名)が無い`);
      if (id === null) problems.push(`${label}: account の id は、ホスティングがアカウントに与える数値の識別子(正の整数)で書く`);
      // 担い手のアカウントを人の名簿に書いてはならない(要求事項3)。名簿の人のアカウントに当たれば、その担い手は共有である
      const byId = id !== null ? rosterIds.get(id) : null;
      const byLogin = login ? rosterLogins.get(accountKey(login)) : null;
      if (byId) problems.push(`${label}: 専用と申告したアカウントの数値の識別子 ${id} が、人の名簿の ${byId.name}(${byId.id})のアカウントにある。名簿の人のアカウントで動く担い手は「共有」(kind: "shared", person: "${byId.id}")で申告する`);
      else if (byLogin) problems.push(`${label}: 専用と申告したアカウント "${login}" が、人の名簿の ${byLogin.name}(${byLogin.id})のアカウントと同じログイン名である。担い手のアカウントを人の名簿に書かない(標準 第3章 3.5.3 要求事項3)`);
      if (id !== null) {
        const prevs = dedicatedIds.get(id) ?? [];
        const prev = prevs[0];
        // 同じ id を申告した席が兼務を禁止した組なら、拒否せず注記を出す(拒否すると構成を記録できず、離脱を表示できない。ADR-0147)
        for (const pv of prevs) if (forbiddenPairOf(config, pv.role, s.role)) notes.push(`${label}: 兼務を禁止した組の ${pv.seat} の担い手と同じ数値の識別子 ${id} を申告している。席ごとに認証情報を分けていない列挙に無い離脱として、述べられる名は適用の表明までになる(標準 第1章 1.10.2)`);
        if (prev && prev.login && login && accountKey(prev.login) !== accountKey(login)) problems.push(`${label}: 数値の識別子 ${id} が、${prev.seat} の担い手の "${prev.login}" と "${login}" の両方に書かれている`);
        else dedicatedIds.set(id, [...prevs, { login, seat: s.name ?? s.role, role: s.role }]);
      }
    } else {
      const ref = typeof pa.person === 'string' ? pa.person.trim() : pa.person;
      if (ref === undefined || ref === null || ref === '') {
        if (!s.accountable) notes.push(`${label}: 共有の相手(person)も席の責任者も未記入のため、名義を共有する人が分からない。G-6 の印と効力を持つ記録の帰属の確認が誰にも掛からない(述べられる名は離脱に数える)`);
        notes.push(`${label}: 共有の相手(person)が未記入。この席の責任者(${s.accountable ? personName(config, s.accountable) : '未記入'})と名義を共有するものとして扱う。名簿を記入した後、/process-change(種別 performer)で person に名簿の id を書く(標準 第3章 3.5.3 要求事項2)`);
      } else if (typeof ref !== 'string') problems.push(`${label}: person は人の名簿の id を文字列で書く`);
      else if (!roster.some((p) => p?.id === ref)) problems.push(`${label}: person "${ref}" が人の名簿(people[].id)に無い。誰のアカウントかを名簿の id で書く(標準 第3章 3.5.3 要求事項2)`);
    }
  }
  return { problems, notes };
}

/**
 * 記名を照合するためのキー。空白・括弧書き(肩書きなど)・末尾の敬称・先頭の @ を落とす。
 * 「山田太郎」「山田　太郎」「山田 太郎(開発)」「山田 太郎 様」を同じ記名として扱う
 */
export function signerKey(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[(][^()]*[)]/g, '')
    .replace(/\s+/g, '')
    .replace(/^@/, '')
    .replace(/(さん|さま|様|殿|氏|くん|君)$/u, '')
    .toLowerCase();
}

/**
 * 記名(氏名・名簿の id・アカウント)を名簿の人へ対応づける。対応づかない、または複数の人に当たる記名は null。
 * 例外承認の承認した者、作成を指示した者、即時通知の通知先の照合に使う(文字列の完全一致で比べない)
 */
export function resolveSigner(config, ref) {
  const direct = findPerson(config, ref);
  if (direct) return direct;
  const key = signerKey(ref);
  if (!key) return null;
  const roster = Array.isArray(config.people) ? config.people : [];
  const hits = new Set(roster.filter((p) => p?.id?.toLowerCase() === key || signerKey(p?.name) === key));
  const byAccount = findPersonByAccount(config, key);
  if (byAccount) hits.add(byAccount);
  return hits.size === 1 ? [...hits][0] : null;
}

/** git の引用符つきのパス(diff の --- / +++ の行)("b/src/\346\227\245.js")を戻す。C の8進のエスケープは UTF-8 のバイトとして読む */
export function unquoteGitPath(p) {
  const s = String(p ?? '');
  if (!(s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes = [];
  const body = s.slice(1, -1);
  const SIMPLE = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) {
      const o = body.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(o)) {
        bytes.push(parseInt(o, 8));
        i += 3;
        continue;
      }
      const nx = body[i + 1];
      if (SIMPLE[nx] !== undefined) {
        bytes.push(SIMPLE[nx]);
        i += 1;
        continue;
      }
    }
    for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * 記入があるか。空欄、「—」「-」、「未定」「未記入」「なし」などの記入でない値、様式の説明(<…>)を残した値は、
 * 記入なしとして扱う。変更種別の登録の根拠(basis)と、例外承認の記録の欄で、同じ判定を使う
 */
export function isFilledValue(v) {
  const s = String(v ?? '').replace(/\*/g, '').normalize('NFKC').trim();
  if (!s) return false;
  if (/^[—\-–ー―‐_.。・?]+$/.test(s)) return false;
  if (/^(未定|未記入|未作成|なし|無し|特になし|該当なし|不明|空欄|tbd|todo|n\/?a|none|null|undefined|x+)$/i.test(s)) return false;
  // 様式の置き場の文字列(<…>)。全体が置き場のもの、または日本語の置き場を含むもの
  if (/^<.*>$/.test(s) || /<[^<>]*[^\x00-\x7F][^<>]*>/.test(s)) return false;
  return true;
}

/**
 * 例外承認の「対象」が、変更でなくゲートの判定を指すか(#286)。`G-2 F-001`・`G-1 P-001` の形(ゲートと、判定記録の
 * 対象)。この形の行は、変更(PR・コミット)の例外承認として対応づけない。指さなければ null
 */
export function gateExceptionTarget(target) {
  const m = /^(G-[1-8]|SG\d?)\s+([A-Za-z]+-\d+|v?\d+(?:\.\d+)*[\w.-]*)$/i.exec(String(target ?? '').replace(/[*`]/g, '').normalize('NFKC').trim());
  return m ? { gate: m[1].toUpperCase(), subject: m[2] } : null;
}

/** 例外承認の行が有効を示す状態の値。完全一致で判定する(前方一致で判定しない) */
export const ACTIVE_EXCEPTION_STATES = ['未返却', '未回収', '有効'];

// 技術負債台帳(テンプレ3)の欄は見出し行の欄名で読む。見出し行に「区分」と「状態」を持たない旧い台帳は、
// 位置で読む(区分=2列目、内容=3列目、状態=最後の列)。旧い台帳は「対象」と「承認した者」の欄を持たない
const LEDGER_COLUMNS = {
  kind: ['区分'],
  target: ['対象'],
  content: ['内容'],
  reason: ['受容した理由', '受容理由'],
  due: ['返却の目安', '返却目安'],
  state: ['状態'],
  approver: ['承認した者'],
  recorder: ['記録者'],
};

/**
 * 技術負債台帳の本文から、全行を読む。出荷判定の証跡の集約(例外承認の対応づけ)と、G-5 の PR の検査
 * (基底ブランチの台帳にある例外承認)が、同じ読み方を使う
 */
export function parseLedger(text) {
  const rows = [];
  let header = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (cells.includes('区分') && cells.includes('状態')) {
      header = cells;
      continue;
    }
    if (!/^\**D-\d+/.test(cells[0] ?? '')) continue;
    const at = (key) => {
      if (!header) return null;
      const i = header.findIndex((h) => LEDGER_COLUMNS[key].includes(h.replace(/\*/g, '')));
      return i >= 0 ? (cells[i] ?? '') : null;
    };
    rows.push(
      header
        ? {
            id: cells[0].replace(/\*/g, ''),
            kind: String(at('kind') ?? '').replace(/\*/g, ''),
            target: at('target'),
            content: at('content') ?? '',
            reason: at('reason'),
            due: at('due'),
            state: at('state') ?? '',
            approver: at('approver'),
            recorder: at('recorder'),
            text: cells.join(' '),
          }
        : {
            id: cells[0].replace(/\*/g, ''),
            kind: String(cells[1] ?? '').replace(/\*/g, ''),
            target: null,
            content: cells[2] ?? '',
            reason: null,
            due: null,
            state: cells[cells.length - 1] ?? '',
            approver: null,
            recorder: null,
            text: cells.join(' '),
          }
    );
  }
  return rows;
}

/** 期限の欄から日付(YYYY-MM-DD または YYYY/MM/DD)を取り出す。実在する日付として解釈できなければ null */
export function dueDayOf(v) {
  const text = String(v ?? '').normalize('NFKC');
  // 「承認の日。期限の日 まで」のように日付が複数あるとき、「まで」の直前の日付を期限とする(無ければ最初の日付)
  const m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*まで/.exec(text) ?? /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(text);
  if (!m) return null;
  const day = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return isRealDay(day) ? day : null;
}

/** 名簿の人が、組織上の任命権者(体制の外の人。appointer: true)か */
export function isAppointer(config, ref) {
  const p = findPerson(config, ref);
  return p?.external === true && p?.appointer === true;
}

/**
 * 出荷判定者 × 事業決裁者の兼務禁止(標準 第3章 3.5)。異議を書く者と、残存リスクを受容する者が
 * 同一になり、受容が自己完結する。3名以上は拒否、1〜2名は列挙に無い離脱として記録する。
 *
 * 知識ベース(scripts/vendor/tailoring-kb.json の separations)が同じ2席の組を持てば、そちらを使う。
 * 持たない版の知識ベースでも働くよう、構成の生成が足す(generate-profile.mjs の buildConfig)
 */
export const SHIPPING_BUSINESS_SEPARATION = {
  id: 'sep-shipping-business',
  roles: ['qa-gatekeeper', 'biz-approver'],
  scope: 'same-project',
  reason: '異議を書く者と、残存リスクを受容する者が同一である(G-8 の受容が自己完結する)',
  exception: '1〜2名体制で分離が成立しない場合に限り、列挙に無い離脱として記録し、保証の開示の項目1 へ表示する(第3章 3.5)',
  gate: null,
  source: 'https://takenori-kusaka.github.io/process-compass/phase4-process-design/roles-responsibilities/',
};

/**
 * 独立レビュー(G-6)が成立しているか。適用する状態で、未達の記録が無い場合に限る。
 * 成立から未達・成立しないへ変わる変化は、即時通知の対象である(標準 第3章 3.13.6 の事象5)
 */
export function g6Established(config) {
  const s = config?.gates?.g6?.state;
  return (s === 'required' || s === 'simplified') && !(config?.unmet ?? []).some((u) => u.gate === 'g6');
}

/**
 * D-0 表1「体制と運用形態」の決定者の席(標準 第5章 5.5.4 / 第3章 3.13.3)。既定は事業決裁者。
 * 構成(governance.structureDecider)を正とし、D-0 の検査が表1 の記入との一致を確かめる
 */
export const DEFAULT_STRUCTURE_DECIDER = 'biz-approver';
export function structureDeciderSeat(config) {
  const role = config.governance?.structureDecider;
  return (config.seats ?? []).some((s) => s.role === role) ? role : DEFAULT_STRUCTURE_DECIDER;
}

/** 表示に使う、決定者の席の呼び名 */
export function structureDeciderLabel(config) {
  const role = structureDeciderSeat(config);
  const name = (config.seats ?? []).find((s) => s.role === role)?.name ?? '事業決裁者';
  return `${name}の席の責任者(D-0 表1「体制と運用形態」の決定者)`;
}

/**
 * 統制を緩める向きの決定をしてよい人(標準 第5章 5.5.7 / 第3章 3.13.3)。
 * 対象の席の責任者、または D-0 表1「体制と運用形態」の決定者(既定は事業決裁者の席の責任者)に限る。
 * 席を特定できない決定(ゲートの状態、軸の入力)は、後者に限る。
 */
export function allowedDeciders(config, seatRole = null) {
  const keys = new Set();
  for (const role of [seatRole, structureDeciderSeat(config)]) {
    const seat = role ? (config.seats ?? []).find((s) => s.role === role) : null;
    const key = personKey(config, seat?.accountable);
    // 独立レビュアの席の責任者に置いた外部の確認者には、その席の統制を緩める向きの決定権を与えない
    // (標準 第3章 3.5・3.13.3。#307 / ADR-0060 決定2)。決定できるのは D-0 表1「体制と運用形態」の決定者である
    if (role === 'independent-reviewer' && role === seatRole && findPerson(config, seat?.accountable)?.external === true) continue;
    if (key) keys.add(key);
  }
  return keys;
}

/** 委任の規則を決定した者が、現在の席の責任者、または D-0 表1「体制と運用形態」の決定者かを確かめる */
export function ruleDeciderProblems(config, rule) {
  const out = [];
  if (!rule?.decidedBy || !rule?.reason) {
    out.push('決定した者(decidedBy)または理由(reason)がない。委任の範囲は人が記名で定める');
    return out;
  }
  const hint = `責任者が交代したときは、新しい責任者が規則を確かめて記名し直す(/process-change の入力へ "takeover": "${rule.seat}" と、新しい責任者の decidedBy・reason を書くと、規則の記名のし直し・適合性確認の承認し直し・委任への復帰を1つの入力で受け付ける)`;
  const named = nameProblems(config, rule.decidedBy, { requireRoster: true });
  out.push(...named.map((p) => `決定した者の記名を受け付けられない(${p})。${hint}`));
  if (named.length) return out;
  if (!allowedDeciders(config, rule.seat).has(personKey(config, rule.decidedBy))) {
    out.push(
      `決定した者 "${rule.decidedBy}" は、対象の席の責任者でも、${structureDeciderLabel(config)}でもない。` +
        hint
    );
  }
  return out;
}

/** 委任の規則の変更を承認する席(標準 第3章 3.11.2: 指示資産・強制層の承認権限) */
export const RULE_APPROVER_SEAT = 'ai-maintainer';

/**
 * ブランチ保護が強制する承認の数と、構成の承認者の数(review.reviewerCount)の比較(標準 第8章 軸E の読み方。process-compass #318 /
 * ADR-0088 決定6)。強制が下回れば問題、上回れば注記。上回る構成は不適合ではないが、外から見える承認の数と、記録が保証する
 * 人数(第4章 G-6 の4条件を満たす承認者を、構成の人数まで数える)の食い違いを隠さない
 * @returns {{ enforced: number|null, required: number, problems: string[], notes: string[] }}
 */
export function enforcedApprovalFindings(config, ruleset) {
  const pr = (ruleset?.rules ?? []).find((r) => r.type === 'pull_request');
  const enforced = pr ? Number(pr.parameters?.required_approving_review_count ?? 0) || 0 : null;
  // 下回るかは、承認の要求と承認者の数の大きいほうと比べる(手で書いた構成で requiredApprovals < reviewerCount の穴を塞ぐ。#318 突合 X-6)
  const counted = config?.review?.reviewerCount ?? Math.max(1, config?.review?.requiredApprovals ?? 1);
  // コア機能のパスで承認を掛ける構成は、ブランチ保護が承認の数を強制しない(承認は gate-g5-base が、コア機能に触れる PR にだけ必須にする)
  const required = approvalByPathsOrRange(config) ? 0 : Math.max(1, config?.review?.requiredApprovals ?? 1, config?.review?.reviewerCount ?? 0);
  const problems = [];
  const notes = [];
  if (enforced === null) return { enforced, required, counted, problems, notes };
  if (enforced < required) problems.push(`G-6 は承認 ${required} 件を要求しますが(構成 review.requiredApprovals・review.reviewerCount の大きいほう)、ルールセットは ${enforced} 件です`);
  else if (enforced > counted) {
    notes.push(
      `ルールセット ${ruleset?.name ?? config?.ruleset} は承認 ${enforced} 件を強制しますが、構成の承認者は ${counted} 名です。上回る構成は不適合ではありません。` +
        `上回る承認は保証の主張に数えません(独立した人の確認として数えるのは、第4章 G-6 の4条件を満たす承認者で ${counted} 名まで。標準 第8章 軸E。ADR-0067 決定5・ADR-0088 決定6)。保証の開示の項目1 に並べて出すのは、この見本の選択です`
    );
  }
  return { enforced, required, counted, problems, notes };
}

/**
 * 委任の規則に、AI維持管理者の承認があるかを確かめる(標準 第5章 5.5.7 / ADR-0038)。
 *
 * 委任の該当を判定する機械の規則は強制層である。規則の追加と範囲の拡大は、事前の承認という
 * 遮断を外す変更であり、統制の弱化として扱う。委任するという決定(席の責任者)とは別に、
 * 規則そのものの変更を AI維持管理者の席の責任者が承認する。席の責任者と同一人物でもよい。
 * その場合も、どの席で判断したかを記録に残す。承認の無い規則では、委任を有効にしない。
 */
export function ruleApprovalProblems(config, rule) {
  if (!rule?.approvedBy) {
    return ['AI維持管理者の承認(approvedBy)がない。規則の追加・拡大は統制の弱化であり、AI維持管理者の席の責任者が承認する(state:needs-platform)'];
  }
  const out = nameProblems(config, rule.approvedBy, { requireRoster: true }).map((p) => `規則の承認者の記名を受け付けられない(${p})`);
  const maintainer = (config.seats ?? []).find((s) => s.role === RULE_APPROVER_SEAT)?.accountable;
  if (!maintainer) out.push('AI維持管理者の席の責任者が未記入のため、規則の承認者を照合できない');
  else if (personKey(config, maintainer) !== personKey(config, rule.approvedBy)) {
    out.push(
      `規則の承認者 "${rule.approvedBy}" は、AI維持管理者の席の責任者ではない。` +
        '責任者が交代したときは、新しい責任者が規則を確かめて承認し直す'
    );
  }
  return out;
}

/**
 * 構成に書かれた記名(席の責任者、適合性確認の承認者)の問題を返す。
 * 名簿との照合は、委任を宣言した席で必須にする。名簿が記入済みなら、すべての席で照合する。
 */
export function namingProblems(config) {
  const out = rosterProblems(config).map((p) => `人の名簿: ${p}`);
  for (const s of config.seats ?? []) {
    const label = s.name ?? s.role;
    const requireRoster = s.mode === 'delegated';
    if (s.accountable) {
      for (const p of nameProblems(config, s.accountable, { requireRoster })) out.push(`${label} の責任者: ${p}`);
      if (isAppointer(config, s.accountable)) {
        out.push(`${label} の責任者: "${personName(config, s.accountable)}" は組織上の任命権者(体制の外の人)として名簿にある。任命権者を席の責任者にしない(標準 第3章 3.13.3)`);
      }
    }
    // 承認者が離脱して失効した確認は、記録として残す。離任した人の記名を、現在の名簿と照合しない
    if (s.qualification?.approvedBy && !s.qualification.lapsed) {
      for (const p of nameProblems(config, s.qualification.approvedBy, { requireRoster })) {
        out.push(`${label} の適合性確認の承認者: ${p}`);
      }
    }
  }
  out.push(...externalSeatProblems(config));
  return out;
}

/**
 * 外部の確認者(名簿の external)を席の責任者に置く構成の問題(標準 第3章 3.5。process-compass #357 / ADR-0127 決定1・3)。
 *
 * - 外部の確認者を責任者に置ける席は、独立レビュアの席に限る(体制の規模によらない)。ほかの席の責任者は体制の内の人とし、
 *   体制の人数に数える。受託で発注側に置く席の人も同じ。D-0 表1「体制と運用形態」の決定者は席(governance.structureDecider)で
 *   表すため、外部の確認者が決定者になる経路も、この拒否で塞がる(#370 / IMPL-0463)
 * - 独立レビュアの席の責任者に置く外部の確認者は、(イ)の3条件を満たす。任免の決定者の記名は変化点の入口が要する(受託・委託の構成の席の任免は、表1 の決定者に限らず、名簿の自然人で任命権者でない外部の確認者以外の記名を受け付ける。IMPL-0513)。
 *   残る2つ(力量の確認 3.4.1 と、席の規定に従う書面の合意)の記録の有無を確かめる。中身は確かめない(IMPL-0116)
 *
 * namingProblems から呼ぶため、変化点の入口・契約の検査・出荷の証跡の集約(記録の欠落)の3か所で効く
 */
export function externalSeatProblems(config) {
  const out = [];
  for (const s of config.seats ?? []) {
    if (!s?.accountable) continue;
    const person = findPerson(config, s.accountable);
    if (person?.external !== true || person?.appointer === true) continue;
    const label = s.name ?? s.role;
    if (s.role !== 'independent-reviewer') {
      out.push(
        `${label} の責任者: "${person.name}" は外部の確認者(external: true)として名簿にある。外部の確認者を責任者に置ける席は、独立レビュアの席に限る。` +
          'ほかの席の責任者は体制の内の人として名簿に載せ(external: false)、体制の人数に数える。受託で発注側に置く席の人も体制の内である(標準 第3章 3.5・第8章 軸D)'
      );
      continue;
    }
    const missing = [];
    if (reviewCompetenceProblems(config, person).length || !person.reviewCompetence) missing.push('力量の確認の記録(名簿の人の reviewCompetence。第3章 3.4.1)');
    if (agreementProblems(s.agreement).length || !s.agreement) missing.push('席の規定に従う書面の合意の所在(seats.independent-reviewer.agreement)');
    if (missing.length) {
      out.push(
        `${label} の責任者: 外部の確認者 "${person.name}" を独立レビュアの席の責任者に置く条件(標準 第3章 3.5 の(イ))のうち、${missing.join('と、')}が無い。` +
          '条件を満たすまでは、名簿に載せるだけの置き方((ア))にする'
      );
    }
  }
  return out;
}

/** 名簿の人の力量の確認の記録(第3章 3.4.1)の形の問題。記録の無い人は [] */
export function reviewCompetenceProblems(config, person) {
  const c = person?.reviewCompetence;
  if (c === undefined || c === null) return [];
  const at = `"${person?.name ?? person?.id}" の reviewCompetence`;
  if (typeof c !== 'object' || Array.isArray(c)) return [`${at} は { "confirmedAt": "YYYY-MM-DD", "confirmedBy": "<本人以外の確認した者>", "record": "<確認の記録の所在>" } で書く`];
  const out = [];
  const unknown = Object.keys(c).filter((k) => !['confirmedAt', 'confirmedBy', 'record'].includes(k));
  if (unknown.length) out.push(`${at} に書けない欄がある(${unknown.join(', ')})。書けるのは confirmedAt / confirmedBy / record だけ`);
  if (!(typeof c.confirmedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.confirmedAt))) out.push(`${at}.confirmedAt は YYYY-MM-DD で書く`);
  if (!(typeof c.confirmedBy === 'string' && c.confirmedBy.trim())) out.push(`${at}.confirmedBy(確認した者)が無い。自己申告は認めない`);
  else {
    if (aiNameReason(normName(c.confirmedBy))) out.push(`${at}.confirmedBy "${c.confirmedBy}" は AI の名義である。確認した者は自然人に限る`);
    if (person?.id && personKey(config, c.confirmedBy) === person.id) out.push(`${at}.confirmedBy "${c.confirmedBy}" は本人である。本人以外の者が確認する`);
  }
  if (!(typeof c.record === 'string' && c.record.trim())) out.push(`${at}.record(確認の記録の所在。独立レビュアでは実際の差し戻しの記録)が無い`);
  return out;
}

/** 独立レビュアの席の書面の合意の所在の形の問題。記録の無い席は [] */
export function agreementProblems(a) {
  if (a === undefined || a === null) return [];
  if (typeof a !== 'object' || Array.isArray(a)) return ['agreement は { "at": "YYYY-MM-DD", "record": "<書面の合意の所在>" } で書く'];
  const out = [];
  const unknown = Object.keys(a).filter((k) => !['at', 'record'].includes(k));
  if (unknown.length) out.push(`agreement に書けない欄がある(${unknown.join(', ')})。書けるのは at / record だけ`);
  if (!(typeof a.at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.at))) out.push('agreement.at(合意の日)は YYYY-MM-DD で書く');
  if (!(typeof a.record === 'string' && a.record.trim())) out.push('agreement.record(書面の合意の所在。本文は構成へ写さない)が無い');
  return out;
}

/** 名簿の人の行に書ける欄(標準 第6章 表5-2。process-compass #357 / ADR-0127 決定10)。これ以外の欄は変化点の入口で拒む */
export const PERSON_KEYS = ['id', 'name', 'external', 'accounts', 'nameConfirmed', 'accountsConfirmed', 'team', 'appointer', 'reviewCompetence'];

// ---------------------------------------------------------------- 承認権限の一時制限(標準 第7章 7.9。process-compass #357 / ADR-0127 決定5)
//
// 発動と解除は人(品質保証の機能)が記録する。機械は発動しない(7.9.6)。記録された制限を出荷の証跡の集約が照らし、解除されていない
// 制限の範囲(paths)に触れる変更で、独立した人の確認に数えた承認が2名に満たないものを記録の欠落にする(7.9.2 の字義)。
// 強制する承認の数(reviewersRequiredOf・ブランチ保護)には入れない(ADR-0088 決定6。範囲の限定を全 PR へ広げない)。期限の欄は置かない(7.9.3)

const RESTRICTION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
/** 根拠の区分(標準 第7章 7.9.1 の1 は "7.9.1-1"=見逃しの反復、2 は "7.9.1-2"=意図的な違反)。真偽の判別は人(品質保証の機能)。機械は cause と person の整合だけを確かめる */
const RESTRICTION_CAUSES = ['7.9.1-1', '7.9.1-2'];

/**
 * 構成の変化点の記録から、制限の発動と解除を読む。active は解除されていない制限、
 * legacy は範囲(paths)の無い旧い発動の記録、causeless は範囲はあるが根拠の区分(cause)の無い旧い発動の件数(両者は別の概念)。
 * 要素は対象の人(person)を持たない。person は記録の欄にだけ残し、集約の出力へ出さない
 * (ADR-0161 決定5: 対象の人は 7.9.1 の2 による発動だけに書き、5.6.3 の措置との照合のためだけに使う)。cause は無ければ null
 */
export function restrictionState(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const active = new Map();
  const released = [];
  let legacy = 0;
  let causeless = 0;
  log.forEach((e, index) => {
    if (e?.kind !== 'notice' || e.noticeFor != null) return;
    const r = e.restriction;
    // 時点は記録した時刻(at。オフセットつき)で比べる。無い記録は発効日(date)の始まりとする
    const when = String(e.at ?? e.date ?? '');
    if (e.event === 'restriction-release' && r?.id) {
      if (active.has(r.id)) released.push({ ...active.get(r.id), releasedAt: when, releasedIndex: index });
      active.delete(r.id);
    } else if (r?.id && Array.isArray(r.paths)) {
      const cause = RESTRICTION_CAUSES.includes(r.cause) ? r.cause : null;
      if (cause === null) causeless++;
      active.set(r.id, { id: r.id, cause, paths: r.paths, basis: r.basis ?? null, recordedBy: r.recordedBy ?? null, at: when, index });
    } else if (!r && (e.notice?.reasons ?? []).some((x) => String(x).includes('一時制限') && String(x).includes('発動'))) {
      legacy++;
    }
  });
  return { active: [...active.values()], released, legacy, causeless };
}

/** 種別 notice の制限の入力の問題(変化点の入口)。prior は変化点の前の構成 */
export function restrictionInputProblems(prior, change) {
  const r = change?.restriction;
  const isRelease = change?.event === 'restriction-release';
  const shape = isRelease
    ? '{ "id": "<発動の記録の識別子>", "basis": "<解除の根拠。7.9.3 の連続2回の検出>", "recordedBy": "<記録した者>" }'
    : '{ "id": "<識別子>", "cause": "7.9.1-1", "paths": ["<範囲のパスのパターン>"], "basis": "<根拠となった測定結果の所在>", "recordedBy": "<記録した者>" }(7.9.1 の1 見逃しの反復)、'
      + 'または { "id": "<識別子>", "cause": "7.9.1-2", "person": "<7.9.1 の2 の対象の人>", "paths": ["<範囲のパスのパターン>"], "basis": "<根拠となった測定結果の所在>", "recordedBy": "<記録した者>" }(7.9.1 の2 意図的な違反)';
  if (!r || typeof r !== 'object' || Array.isArray(r)) return [`restriction を ${shape} で書きます(標準 第7章 7.9.6 の「対象とした範囲」「根拠となった測定結果」)`];
  const out = [];
  const allowed = isRelease ? ['id', 'basis', 'recordedBy'] : ['id', 'cause', 'person', 'paths', 'basis', 'recordedBy'];
  const unknown = Object.keys(r).filter((k) => !allowed.includes(k));
  if (unknown.length) out.push(`restriction に書けない欄があります(${unknown.join(', ')})。書けるのは ${allowed.join(' / ')} です`);
  const ctx = { ...prior, people: change.people ?? prior?.people ?? [] };
  const st = restrictionState(prior);
  if (!(typeof r.id === 'string' && RESTRICTION_ID.test(r.id))) out.push('restriction.id は英数字の識別子で書きます(解除の記録が同じ識別子を引きます)');
  else if (isRelease && !st.active.some((a) => a.id === r.id)) {
    out.push(`restriction.id "${r.id}" は、解除されていない制限の発動の記録にありません${st.active.length ? `(解除されていない制限: ${st.active.map((a) => a.id).join(' / ')})` : ''}`);
  } else if (!isRelease && [...st.active, ...st.released].some((a) => a.id === r.id)) out.push(`restriction.id "${r.id}" は既に使われています。発動ごとに別の識別子を書きます`);
  if (!isRelease) {
    // 根拠の区分と対象の人の整合(ADR-0161 決定5)。cause の真偽(1 と2 のどちらに当たるか)は人の判断で、機械は確かめない
    if (!RESTRICTION_CAUSES.includes(r.cause)) out.push('restriction.cause(根拠の区分。標準 第7章 7.9.1 の1 は "7.9.1-1"、2 は "7.9.1-2")を書きます');
    else if (r.cause === '7.9.1-1') {
      if (r.person != null) out.push('7.9.1 の1(見逃しの反復)による発動に、対象の人(person)を書きません(7.9.6。見逃しは範囲で数え、人で数えない)');
    } else if (!(typeof r.person === 'string' && r.person.trim()) || !resolveSigner(ctx, r.person)) {
      out.push('restriction.person(7.9.1 の2 の区分の対象の人。5.6.3 の措置との照合のためだけに記録する)を、人の名簿の氏名または id で書きます');
    }
    if (!Array.isArray(r.paths) || !r.paths.length || r.paths.some((p) => !(typeof p === 'string' && p.trim()))) {
      out.push('restriction.paths(見逃した欠陥の類型に対応する範囲。パスのパターンの配列)を書きます。範囲を限定しない制限は 7.9.2 の「適用の範囲」に反します');
    }
  }
  if (!(typeof r.basis === 'string' && r.basis.trim())) out.push(`restriction.basis(${isRelease ? '解除の判定の根拠' : '根拠となった測定結果の所在'})を書きます`);
  if (!(typeof r.recordedBy === 'string' && r.recordedBy.trim())) out.push('restriction.recordedBy(記録した者。品質保証の機能を担う人)を書きます');
  else {
    if (aiNameReason(normName(r.recordedBy))) out.push(`restriction.recordedBy "${r.recordedBy}" は AI の名義です。発動と解除は人が記録します(機械による発動は行わない。7.9.6)`);
    else if (!resolveSigner(ctx, r.recordedBy)) out.push(`restriction.recordedBy "${r.recordedBy}" が人の名簿にありません`);
  }
  return out;
}

/**
 * 変更が、その時点で解除されていない制限の範囲に触れるか。day は変更を取り込んだ日(YYYY-MM-DD。不明なら現在の状態で照らす)。
 * 当たれば { hit: true, restrictions: [...] }。照らすのは範囲のパスだけで、対象の人が承認したかに依らない(7.9.2 の字義)
 */
export function restrictionHit(config, files, day = null) {
  const st = restrictionState(config);
  // 時刻で比べる(時刻帯の違いで日付がずれないように)。日付だけの値は、その日の始まり(UTC)として読む
  const t = (v) => {
    const ms = Date.parse(String(v ?? ''));
    return Number.isNaN(ms) ? null : ms;
  };
  const d = typeof day === 'string' ? t(day) : null;
  const live = [...st.active, ...st.released].filter((r) => {
    if (d === null) return !r.releasedAt;
    const from = t(r.at);
    const to = r.releasedAt ? t(r.releasedAt) : null;
    return (from === null || from <= d) && (to === null || to > d);
  });
  const list = Array.isArray(files) ? files : [];
  const hits = live.filter((r) => list.some((f) => r.paths.some((g) => matchGlob(g, f))));
  return { hit: hits.length > 0, restrictions: hits };
}

// ---------------------------------------------------------------- 組織上の距離の段の反証(標準 第1章 1.4。process-compass #357 / ADR-0127 決定6)
//
// 段は、判定記録に書いた段と根拠を、求める段と比べる。段2 以上の距離そのものは機械では確かめない(名簿に直属の上長・部門・
// 法人を持たせない)。構成から導ける反証だけを使い、記録した段を引き下げて数える。満たす向きには使わない
//   - 出荷判定者・事業決裁者の席の責任者は、リリースの権限を持つ。段2 以上に数えない(段2 の「確認者が対象のリリースの権限を持たない」)
//   - 名簿の所属(team)が、比べる相手(実装の責任者・判定者など)と同じ値の人は、作成の部門から独立していない。段3 以上に数えない

/** リリースの権限を持つ席(第1章 1.4 の段2。出荷判定者・事業決裁者) */
export const RELEASE_AUTHORITY_SEATS = ['qa-gatekeeper', 'biz-approver'];

/**
 * 確認者・評価者 ref の段の上限。against は比べる相手(実装の責任者・作成を指示した者・判定者)の記名の配列。
 * 反証が無ければ { ceiling: 4, reasons: [] }
 */
export function stepCeiling(config, ref, against = []) {
  const person = findPerson(config, ref);
  const key = person?.id ?? null;
  const reasons = [];
  let ceiling = 4;
  if (key) {
    const releaseSeats = (config?.seats ?? []).filter((s) => RELEASE_AUTHORITY_SEATS.includes(s.role) && personKey(config, s.accountable) === key);
    if (releaseSeats.length) {
      ceiling = Math.min(ceiling, 1);
      reasons.push(`${releaseSeats.map((s) => s.name ?? s.role).join('・')}の席の責任者で、リリースの権限を持つ(段2 以上に数えない)`);
    }
    const team = typeof person.team === 'string' && person.team.trim() ? person.team.trim() : null;
    if (team) {
      const same = against.map((a) => findPerson(config, a)).filter((p) => p && p.id !== key && typeof p.team === 'string' && p.team.trim() === team);
      if (same.length) {
        ceiling = Math.min(ceiling, 2);
        reasons.push(`名簿の所属(team: ${team})が ${[...new Set(same.map((p) => p.name))].join('・')} と同じで、作成の部門から独立していない(段3 以上に数えない)`);
      }
    }
  }
  return { ceiling, reasons };
}

/**
 * 受託・委託の構成で、様式 08(docs/ai-sla.md)の「価値責任者(発注側が選任した者)」の行と、構成の価値責任者の席の責任者を照らす
 * (標準 第8章 軸D「価値責任者の所属」。process-compass #357 / ADR-0127 決定7)。値は構成へ写さない(ADR-0087 決定3)。
 * { applies, state: 'match' | 'blank' | 'mismatch' | 'no-sla', text }。一致しても、発注側の人であることは機械では確かめていない
 */
export const VALUE_OWNER_ROW = '価値責任者(発注側が選任した者)';
export function valueOwnerAgreementState(config, slaText) {
  if (!['outsourcer', 'vendor'].includes(config?.answers?.['q-dev-form'])) return { applies: false };
  const holder = (config.seats ?? []).find((s) => s.role === 'value-owner')?.accountable ?? null;
  if (slaText == null) return { applies: true, state: 'no-sla', text: '委託・受託の構成だが、docs/ai-sla.md が無い。価値責任者(発注側が選任した者)を照らせない' };
  const line = slaText.split(/\r?\n/).find((l) => l.startsWith(`| ${VALUE_OWNER_ROW} |`));
  const cell = line ? (line.split('|')[2] ?? '').trim() : '';
  // 明示の値「置かない」(NFKC で正規化した完全一致だけ)。発注側が価値責任者を置かない委託で、G-2 を受注側の判定で代えない(IMPL-0755)。空欄は注記のまま(ADR-0127 決定7)
  if (cell.normalize('NFKC').trim() === '置かない') {
    return { applies: true, state: 'not-placed', text: `docs/ai-sla.md の「${VALUE_OWNER_ROW}」が「置かない」。価値責任者が置かれないため、要件合意(G-2)は受注側の判定で代えず、未達として表示する` };
  }
  if (!cell || cell.startsWith('<')) {
    return { applies: true, state: 'blank', text: `docs/ai-sla.md の「${VALUE_OWNER_ROW}」が空欄(雛形の記入例のまま、または旧い様式で行が無い)。次の締結・改訂で、発注側が選任した者の氏名を当事者が記入する(AI が氏名を推測で埋めない)` };
  }
  const named = resolveSigner(config, cell.replace(/[((].*$/, '').trim()) ?? null;
  if (!holder || !named || personKey(config, holder) !== named.id) {
    return {
      applies: true,
      state: 'mismatch',
      text: `docs/ai-sla.md の「${VALUE_OWNER_ROW}」(${cell})と、構成の価値責任者の席の責任者(${holder ? personName(config, holder) : '未記入'})が一致しない。受託では価値責任者を発注側に置き、受注側の人を置かない(標準 第8章 軸D)`,
    };
  }
  return { applies: true, state: 'match', text: `価値責任者 ${named.name} は docs/ai-sla.md の「${VALUE_OWNER_ROW}」と一致する。発注側の人であることは機械では確かめていない` };
}

/** 記録へ書く制限(氏名を名簿の氏名へ正規化する) */
export function normalizeRestriction(config, change) {
  const r = change.restriction ?? {};
  const nm = (x) => (x ? (resolveSigner(config, x)?.name ?? String(x).trim()) : null);
  return change.event === 'restriction-release'
    ? { id: r.id, basis: String(r.basis).trim(), recordedBy: nm(r.recordedBy) }
    : { id: r.id, cause: r.cause, ...(r.person != null ? { person: nm(r.person) } : {}), paths: r.paths.map((p) => String(p).trim()), basis: String(r.basis).trim(), recordedBy: nm(r.recordedBy) };
}

/**
 * 適合性確認の実施者と承認者が、標準の定める者かを確かめる(標準 第3章 3.4.2 の要求事項4)。
 * 実施は AI維持管理者の席の責任者、承認は当該の席の責任者に限る。
 *
 * 失効の契機は2つある。確認の記録(事例と結果)の失効は、担い手の識別の変化による。承認の失効は、
 * 承認した席の責任者の交代による(離脱を含む。前の責任者が名簿に残るかどうかに依らない。要求事項9)。
 * 承認は新しい責任者へ引き継がれない。記録は有効なまま残り、新しい責任者が承認し直すまで協働を上限とする。
 * 失効の印(qualification.lapsed)は /process-change が付け、qualificationProblems が失効として返す
 */
export function qualificationAuthorityProblems(config, seat, { reapproval = false } = {}) {
  const q = seat?.qualification;
  if (!q) return [];
  const out = [];
  const label = seat.name ?? seat.role;
  const maintainer = (config.seats ?? []).find((s) => s.role === RULE_APPROVER_SEAT)?.accountable;
  // 承認し直し(責任者の交代で失効した承認を、新しい責任者が書く)では、確認の記録は当時のままであり、
  // 実施者を現在の席と照合しない
  // 承認し直しでも、実施者の名義が AI を示す語を含む記録は受け付けない(名簿とは照合しない)
  for (const p of nameProblems(config, q.performedBy, { requireRoster: true, checkRoster: !reapproval })) out.push(`${label} の適合性確認の実施者: ${p}`);
  for (const p of nameProblems(config, q.approvedBy, { requireRoster: true })) out.push(`${label} の適合性確認の承認者: ${p}`);
  if (out.length) return out;
  if (reapproval) {
    // 実施者は照合しない
  } else if (!maintainer) out.push(`${label} の適合性確認: AI維持管理者の席の責任者が未記入のため、実施者を照合できない`);
  else if (personKey(config, maintainer) !== personKey(config, q.performedBy)) {
    out.push(`${label} の適合性確認の実施者 "${q.performedBy}" は、AI維持管理者の席の責任者ではない(標準 第3章 3.4.2: 実施は AI維持管理者が行う)`);
  }
  if (!seat.accountable) out.push(`${label} の適合性確認: 席の責任者が未記入のため、承認者を照合できない`);
  else if (personKey(config, seat.accountable) !== personKey(config, q.approvedBy)) {
    out.push(`${label} の適合性確認の承認者 "${q.approvedBy}" は、この席の責任者ではない(標準 第3章 3.4.2: 承認は席の責任者が行う)`);
  }
  return out;
}

/**
 * 最小体制を割っている理由を返す。割っていなければ null(標準 第8章 軸A・軸E)。
 *
 * 安全重要度 CL1 以上と規制業は、1〜2名の体制で成立しない。初期化では拒否する。
 * 設定済みの構成で人の離脱などにより生じた場合は、拒否せずに反映し、出荷できない状態
 * (shipBlocked)として表示する。旧い構成のまま止めると、実態と構成が食い違う(第3章 3.13.3)
 */
export function belowMinimumStaffing(answers, cause = 'headcount') {
  if (answers?.['q-team-size'] !== 'size-1-2') return null;
  const why = [];
  const cl = answers['q-criticality'];
  if (['cl1', 'cl2', 'cl3'].includes(cl)) why.push(`安全重要度 ${cl.toUpperCase()}`);
  if (answers['q-quality'] === 'quality-regulated') why.push('規制業');
  if (!why.length) return null;
  // 原因で書き分ける。人数の減少(headcount)と、1〜2名の体制のまま区分が上がった場合(criticality)
  return cause === 'criticality'
    ? `1〜2名の体制のまま、案件が CL1 以上・規制業になった(${why.join('、')}。体制は 1〜2名)。出荷できない(第5章 5.5.7、ADR-0028)`
    : `CL1 以上・規制業で体制が3名を割った(${why.join('、')}。体制は 1〜2名)。出荷できない(第5章 5.5.7、ADR-0028)`;
}

/** 出荷できない状態の記録と、回答の整合を確かめる */
export function shipBlockedProblems(config) {
  const reason = belowMinimumStaffing(config.answers);
  const sb = config.shipBlocked ?? null;
  if (reason && !sb) {
    return ['安全重要度 CL1 以上または規制業を 1〜2名の体制で扱う構成ですが、出荷できない状態(shipBlocked)の記録がありません(第8章 軸A・軸E)'];
  }
  if (!reason && sb) return ['shipBlocked がありますが、回答は最小体制を割っていません。/process-change で構成を再生成してください'];
  if (sb && !(sb.reason && sb.since)) return ['shipBlocked に理由(reason)または発生日(since)がありません'];
  return [];
}

/**
 * 体制の人数と、チーム規模の回答のずれを返す(標準 第3章 3.13.1 の変化点2)。
 *
 * 体制の内の人は、席の責任者と人の名簿から数える。外部の確認者(external)は数えない。
 * 人が離れて3名を割ったのに回答が3名以上のままの構成は、成立しない分離を成立と表示する。
 */
export function headcountProblems(config, { requireRoster = true } = {}) {
  const out = [];
  const size = config.answers?.['q-team-size'];
  const insiders = new Set(
    (config.seats ?? [])
      .map((s) => s.accountable)
      .filter((n) => n && findPerson(config, n)?.external !== true)
      .map((n) => personKey(config, n))
  ).size;
  const rosterInsiders = (Array.isArray(config.people) ? config.people : []).filter((p) => p?.external !== true).length;
  const headcount = Math.max(insiders, rosterInsiders);
  if (size === 'size-1-2' && headcount >= 3) {
    out.push(
      `体制の内の人が ${headcount} 名いますが(席の責任者と人の名簿から数えた)、チーム規模の回答は 1〜2名のままです。人数の境界の通過は体制の変化点です(answers の q-team-size を改めます)`
    );
  }
  // 10名の境界。レビューの方式、出荷判定者の方式、分離を必須とする組が変わる(第8章 軸A)
  if (size === 'size-3-9' && headcount >= 10) {
    out.push(
      `体制の内の人が ${headcount} 名いますが(席の責任者と人の名簿から数えた)、チーム規模の回答は 3〜9名のままです。10名の境界の通過は体制の変化点です(answers の q-team-size を size-10plus へ改めます)`
    );
  }
  if (size === 'size-10plus' && rosterInsiders >= 3 && rosterInsiders < 10) {
    out.push(
      `人の名簿の体制の内の人は ${rosterInsiders} 名ですが、チーム規模の回答は 10名以上のままです。10名の境界の通過は体制の変化点です(answers の q-team-size を size-3-9 へ改めます。席の責任者でない担い手も、名簿へ記入します)`
    );
  }
  // 3名以上の回答で、D-0 を作成済み(追随する版を取得済み)なのに、名簿の体制の内の人が0名。名簿が空だと、兼務の禁止・分離の検査が
  // 空振りする(IMPL-0278。process-compass #351 の H-2)。数え方は変えない: 存在だけを見る。初期化の途中として出さない段は2つ:
  // D-0 の作成前(d0Version が無い構成)と、D-0 の版を取得しただけの段(変更履歴が init だけ)。名簿は D-0 表5-2 を記入した後に
  // /process-change で取り込む(変化点を経て入る)ため、版の取得の直後は名簿が空であるのが正常な途中である。変化点が1つでも
  // 受け付けられた後も名簿が空なら出す
  const pastInit = (Array.isArray(config.changeLog) ? config.changeLog : []).some((e) => e?.kind && e.kind !== 'init');
  // requireRoster=false は、名簿を埋める変化点そのものの受け付け(席・名簿を足す途中の段階を止めない)
  if (requireRoster && size && size !== 'size-1-2' && rosterInsiders === 0 && config.d0Version != null && config.d0Version !== '' && pastInit) {
    out.push(
      `チーム規模の回答は 3名以上ですが、人の名簿に体制の内の人が1名もいません(D-0 の版 ${config.d0Version} に追随済みで、変化点も受け付け済み)。名簿が空だと、兼務の禁止と分離の検査が働きません(answers の q-team-size を改めるか、D-0 体制図の表5-2 へ体制の内の人を記入し、/process-change で反映します)`
    );
  }
  if (size && size !== 'size-1-2' && rosterInsiders > 0 && rosterInsiders < 3) {
    out.push(
      `人の名簿の体制の内の人は ${rosterInsiders} 名ですが、チーム規模の回答は 3名以上のままです。人の離脱で成立しなくなった統制は、未達・逸脱・列挙に無い離脱として即時に反映します(answers の q-team-size を size-1-2 へ改めます。席の責任者でない担い手も、名簿へ記入します)`
    );
  }
  return out;
}

/**
 * 回答と、席・名簿の記入の矛盾を返す(標準 第3章 3.13.5)。
 *
 * 1〜2名の体制で「作成を指示した本人以外の確認者はいない」と回答した構成は、独立レビュー(G-6)を
 * 未達として表示する。その構成で、独立レビュアの席に開発者の席と別の人を記入すると、表示は未達の
 * まま、変更ごとの集計では「独立した人の確認あり」に数えられる。どちらかが実態と合っていない
 */
export function answersRosterProblems(config) {
  const out = [];
  const a = config.answers ?? {};
  const seat = (role) => (config.seats ?? []).find((s) => s.role === role);
  const dev = seat('dev-verifier')?.accountable;
  const rev = seat('independent-reviewer')?.accountable;
  if (
    a['q-team-size'] === 'size-1-2' &&
    a['q-external-reviewer'] === 'reviewer-no' &&
    personKey(config, dev) &&
    personKey(config, rev) &&
    personKey(config, dev) !== personKey(config, rev)
  ) {
    out.push(
      `回答は「作成を指示した本人以外の確認者はいない」(q-external-reviewer: reviewer-no)ですが、独立レビュアの席の責任者(${personName(config, rev)}${
        findPerson(config, rev)?.external ? '。外部の確認者' : ''
      })は、開発者の席の責任者(${personName(config, dev)})と別の人です。` +
        '確認できる人がいるなら、回答を reviewer-yes へ改めます(G-6 が成立し、承認を強制する設定が入ります)。いないなら、独立レビュアの席へ別の人を記入しません'
    );
  }
  return out;
}

/**
 * 1〜2名の体制で、作成を指示した本人以外の確認者を、人の名簿と席から確かめられるか
 * (標準 第4章 G-6。#302 / ADR-0065 決定5)。
 *
 * 確かめられるのは、開発者の席と独立レビュアの席の責任者がどちらも記入されており、別の人である場合に限る。
 * テーラリングの設問(q-external-reviewer)への回答は、判定の根拠にしない。席が未記入のあいだは、確かめられない側
 * (未達)へ倒す。3名以上の体制には当てない(applies: false)
 */
export function confirmerOnRoster(config) {
  if (config?.answers?.['q-team-size'] !== 'size-1-2') return { applies: false, shown: true, why: null, blank: [] };
  const seat = (role) => (config.seats ?? []).find((s) => s.role === role);
  const dev = personKey(config, seat('dev-verifier')?.accountable);
  const rev = personKey(config, seat('independent-reviewer')?.accountable);
  const blank = [!dev ? '開発者' : null, !rev ? '独立レビュア' : null].filter(Boolean);
  if (blank.length) return { applies: true, shown: false, why: 'blank', blank };
  if (dev === rev) return { applies: true, shown: false, why: 'same', blank: [] };
  return { applies: true, shown: true, why: null, blank: [] };
}

/**
 * 回答と名簿の食い違いのうち、「確認者がいる」と回答して、名簿と席からは確認者を確かめられない向き
 * (標準 第4章 G-6。#302 / ADR-0065 決定5)。
 *
 * 逆の向き(「いない」と回答して、席へ別の人を記入)は answersRosterProblems が拒否する。この向きは拒否しない。
 * 人の離脱で確認者がいなくなった構成を、回答の書き換えを待たずに未達へ反映するためである(第3章 3.13.3)。
 * 独立レビュー(G-6)は未達として表示され、ここで返す文は注記として出る
 */
export function answersRosterNotices(config) {
  const c = confirmerOnRoster(config);
  if (!c.applies || c.shown || config.answers?.['q-external-reviewer'] !== 'reviewer-yes') return [];
  const why = c.why === 'same' ? '独立レビュアの席の責任者が、開発者の席の責任者と同一人物' : `${c.blank.join('・')}の席の責任者が未記入`;
  return [
    `回答は「作成を指示した本人以外の確認者がいる」(q-external-reviewer: reviewer-yes)ですが、人の名簿と席からは確認者を確かめられません(${why})。` +
      '回答は判定の根拠にしません。独立レビュー(G-6)は未達として表示します。確認できる人がいるなら、人の名簿へ記入し、独立レビュアの席の責任者にします。いないなら、回答を reviewer-no へ改めます',
  ];
}

/**
 * 構成だけから確かめられる整合を、まとめて返す(契約検査のうち、リポジトリの設定ファイルに依らない部分)。
 *
 * 出荷の証跡の集約が呼ぶ。PR を経ない体制では、契約検査が走らないまま出荷へ進む場合があるため、
 * 集約の時点でも、変化点を経ない書き換え(要約値の連鎖)と、回答・名簿・席の食い違いを確かめる。
 * 返した問題は、記録の欠落として扱う。要約値ごと書き換えた偽造は、ここでも検出できない
 */
export function configIntegrityProblems(config) {
  if (!config || config.configured === false) return [];
  const out = [];
  const chain = chainProblems(config);
  if (chain.legacy) {
    out.push('変化点の記録(changeLog[])に要約値がありません(旧い構成)。構成が変化点を経ずに書き換えられていないかを確かめられません。/process-change を1回実行すると、要約値の連鎖が始まります');
  }
  out.push(...chain.problems);
  out.push(...answersRosterProblems(config), ...headcountProblems(config), ...shipBlockedProblems(config));
  for (const p of namingProblems(config)) out.push(`記名を受け付けられません: ${p}`);
  // 確認待ちの氏名(本人以外の記名の記録が無い確認)も欠落として扱う(process-compass #375 追加の裁定 AR-2)
  out.push(...nameConfirmationProblems(config));
  // AI の担い手の名義の申告(第3章 3.5.3。#430)。名簿の人のアカウントを専用と申告した構成などを、集約の時点でも確かめる
  for (const p of performerAccountProblems(config).problems) out.push(`担い手の名義: ${p}`);
  for (const s of config.seats ?? []) {
    const ceiling = SEAT_CEILING[s.role] ?? 'delegated';
    if (!SEAT_MODES.includes(s.mode) || modeRank(s.mode) > modeRank(ceiling)) {
      out.push(`${s.name ?? s.role}: 運用形態「${MODE_LABEL[s.mode] ?? s.mode}」は、席の上限「${MODE_LABEL[ceiling]}」を超えています(第5章 5.5.6)`);
    }
  }
  const a = config.answers ?? {};
  if ((a['q-criticality'] !== 'cl0' || a['q-quality'] === 'quality-regulated') && config.delegation?.allowed === true) {
    out.push('delegation.allowed が true ですが、安全重要度 CL1 以上、または規制業では委任を適用しません(第5章 5.5.4 条件1)');
  }
  for (const p of changeTypeProblems(config, { checkRegistrant: false })) out.push(`標準変更カタログ: ${p}`);
  out.push(...protectedPathsProblems(config));
  for (const p of delegationSamplingProblems(config)) out.push(p);
  for (const p of observationWindowProblems(config)) out.push(`観測の窓: ${p}`);
  for (const p of detectionValueProblems(config)) out.push(p);
  for (const p of reworkBaselineProblems(config)) out.push(`手戻り率の基準値: ${p}`);
  (Array.isArray(config.changeLog) ? config.changeLog : []).forEach((e, i) => {
    if (SIGNED_DIRECTIONS.includes(e?.direction) && !(e.decidedBy && e.reason)) {
      out.push(`changeLog[${i}]: ${DIRECTION_LABEL[e.direction]}向きの変更に、決定した者の記名または理由がありません(第3章 3.13.3)`);
    }
  });
  out.push(...rowKindsLogProblems(config.changeLog));
  return out;
}

// ---------------------------------------------------------------- 委任の規則

/**
 * 委任の規則が対象にできないパス。強制層・構成の正本・判定の記録は、規則に当たっても
 * 委任の範囲へ入れない(標準 第5章 5.5.5: 委任の範囲の決定と指示資産の確定は、人が行う)
 */
export const NEVER_DELEGATED = [
  'process.config.json',
  'PROCESS-PROFILE.md',
  'CLAUDE.md',
  'AGENTS.md',
  'CODEOWNERS',
  '.claude/**',
  '.githooks/**',
  '.github/**',
  'adapters/**',
  'scripts/gate/**',
  'scripts/init/**',
  'scripts/vendor/**',
  'docs/gates/**',
  'docs/D-0-governance.md',
  // 第5章 5.4.6 の停止を導く元の記録。委任された変更が自らの停止を解けないようにする(process-compass #311 X-1)
  'docs/defect-ledger.md',
  'docs/handover.md',
];

/**
 * 対象のパスの指定が広すぎる場合、その理由を返す。
 *
 * 委任の範囲は、標準変更カタログに登録した変更種別に当たる変更に限る(標準 第3章 3.7.4)。
 * リポジトリの全域、ルート直下の全体、先頭の階層を特定しない指定は、種別を特定しない。
 */
export function broadPathReason(glob) {
  const g = String(glob ?? '').trim().replace(/\\/g, '/').replace(/^(\.?\/)+/, '');
  if (!g) return '空の指定である';
  if (g.split('/').includes('..')) return '上位の階層を指している';
  if (g.split('/')[0].includes('*')) {
    return 'リポジトリの全域またはルート直下の全体に当たる。先頭の階層を特定する(例: src/i18n/**)';
  }
  return null;
}

/**
 * 標準変更カタログへ登録した変更種別の一覧(delegation.changeTypes[])の問題を返す(標準 第3章 3.7.4)。
 *
 * 登録するのはリリース判定会(B-4)、置かない体制では D-0 表1「体制と運用形態」の決定者である
 * (governance.catalogRegistrar。'b4' は会議体を指し、構成員かどうかは機械で確かめない)。
 * 登録した者は記名の自然人とし、名簿と照合する。checkRegistrant を偽にすると、過去の登録者を
 * 現在の名簿・席と照合しない(離任した人の登録を残すため。AI の名義だけを拒否する)
 */
/**
 * 変更種別の登録の根拠(標準 第5章 5.5.4「登録の根拠の記録」)。4点の記録が無い種別は登録しない。
 * 機械が確かめるのは記入の有無だけである。内容は、登録する者が判定する(4点目の手段が停止を強制するかも確かめない。ADR-0158)
 */
export const CHANGE_TYPE_BASIS = [
  ['detection', '第5章 5.4.6 の第2区分の検知条件ごとの、算出の所在'],
  ['rollback', '取り消しを実行した実績の所在'],
  ['tests', '既存のテストで検出できることの根拠'],
  ['enforcement', '第3章 3.12.10 の実行の単位ごとの、停止条件を強制する手段の所在(その単位を使わない種別は、該当なし(理由))'],
];

/**
 * basis.enforcement(4点目)に書く実行の単位(標準 第3章 3.12.10 の要求事項1・要求事項5)。単位ごとに、停止条件を強制する手段の所在を書く。
 * その単位を使わない種別は「該当なし(理由)」と書く(理由を括弧で添える。「該当なし」だけは記入として扱わない)。
 * 準拠テンプレートが強制するのは start を呼んだ自己修正の単位だけである(IMPL-0272)
 */
export const CHANGE_TYPE_ENFORCEMENT = [
  ['selfCorrection', '自己修正のループ'],
  ['aiReviewRound', 'AI の確認側と作成側の往復'],
];

/** 登録の根拠の enforcement のうち、記入のある実行の単位のキー(登録の検査と表示が同じ判定を使う) */
export function enforcementFilled(basis) {
  const e = basis?.enforcement;
  if (e === null || typeof e !== 'object' || Array.isArray(e)) return [];
  return CHANGE_TYPE_ENFORCEMENT.map(([k]) => k).filter((k) => typeof e[k] === 'string' && isFilledValue(e[k]));
}

/** 登録の根拠の enforcement が、全ての実行の単位で記入済みか */
export function enforcementComplete(basis) {
  return enforcementFilled(basis).length === CHANGE_TYPE_ENFORCEMENT.length;
}

/**
 * basis.detection に書く検知条件(標準 第5章 5.4.6 の第2区分)。検知条件ごとに、算出の所在
 * (算出元の記録と、算出する手段の置き場)を書く。1つの文にまとめた記入は、記入なしとして扱う
 */
export const CHANGE_TYPE_DETECTION = [
  ['rejectionRate', '差し戻し率'],
  ['reworkRate', '手戻り率'],
];

/**
 * 検知条件から外した欄(process-compass ADR-0081)。旧い構成に残っていても読まない。登録の要件にも数えない。
 * 残っている種別を、次の一手の注記へ出す(消すかどうかは /process-change で人が決める)
 */
export const RETIRED_DETECTION = ['duplicationRate']; // retired-ok: 外した旧い欄の名を、読まずに警告するために持つ

/** 外した検知条件の欄が残っている変更種別の ID */
export function retiredDetectionTypes(config) {
  const list = Array.isArray(config?.delegation?.changeTypes) ? config.delegation.changeTypes : [];
  return list
    .filter((t) => t?.basis?.detection && typeof t.basis.detection === 'object' && RETIRED_DETECTION.some((k) => k in t.basis.detection))
    .map((t) => String(t.id ?? '').trim());
}

/** 登録の根拠の detection のうち、記入のある検知条件のキー(登録の検査と表示が同じ判定を使う) */
export function detectionFilled(basis) {
  const d = basis?.detection;
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return [];
  return CHANGE_TYPE_DETECTION.map(([k]) => k).filter((k) => typeof d[k] === 'string' && isFilledValue(d[k]));
}

/** 登録の根拠の detection が、全ての検知条件で記入済みか(登録の検査を通る条件。拒否される構成では表示を出さないために使う) */
export function detectionComplete(basis) {
  return detectionFilled(basis).length === CHANGE_TYPE_DETECTION.length;
}

/** 登録の根拠のうち、記入が無いものを [キー, 名前] の配列で返す */
function missingBasis(basis) {
  const out = [];
  const d = basis?.detection;
  if (d === null || typeof d !== 'object' || Array.isArray(d)) {
    out.push(['detection', `${CHANGE_TYPE_BASIS[0][1]}(${CHANGE_TYPE_DETECTION.map(([k, label]) => `${k}: ${label}`).join('・')} を、それぞれ書く)`]);
  } else {
    const filled = detectionFilled(basis);
    for (const [k, label] of CHANGE_TYPE_DETECTION) {
      if (!filled.includes(k)) out.push([`detection.${k}`, `${label}の算出の所在`]);
    }
  }
  for (const [k, label] of CHANGE_TYPE_BASIS.slice(1, 3)) {
    if (typeof basis?.[k] !== 'string' || !isFilledValue(basis[k])) out.push([k, label]);
  }
  // 4点目: 実行の単位ごとに記入する。1つの文にまとめた記入は、記入なしとして扱う
  const e = basis?.enforcement;
  if (e === null || typeof e !== 'object' || Array.isArray(e)) {
    out.push(['enforcement', `${CHANGE_TYPE_BASIS[3][1]}(${CHANGE_TYPE_ENFORCEMENT.map(([k, label]) => `${k}: ${label}`).join('・')} を、それぞれ書く)`]);
  } else {
    const filled = enforcementFilled(basis);
    for (const [k, label] of CHANGE_TYPE_ENFORCEMENT) {
      if (!filled.includes(k)) out.push([`enforcement.${k}`, `${label}の、停止条件を強制する手段の所在(使わない単位は 該当なし(理由))`]);
    }
  }
  return out;
}

/**
 * 区分の下限の規則(riskFloor.rules[]。下限 R1・R2)のパスと文字列で同一のパターン(IMPL-0664。標準 第3章 3.7.4 B-4)。
 * 標準変更カタログへ登録できる種別は R3 だけである。種別の範囲(種別を指す委任の規則の paths)が、下限 R1・R2 の規則のパターンと
 * 同一なら、その範囲の変更は R1・R2 であり、登録の対象にならない。文字列の同一だけを見る(包含・重なりは判定しない。
 * 重なりは、変更ごとの条件2(R3 を求める。IMPL-0663)が止める)
 */
export function riskFloorOverlapPatterns(config, typeId) {
  const floor = (Array.isArray(config?.riskFloor?.rules) ? config.riskFloor.rules : [])
    .filter((r) => ['R1', 'R2'].includes(String(r?.floor ?? '').trim().toUpperCase()))
    .flatMap((r) => (Array.isArray(r?.paths) ? r.paths : []))
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => p.normalize('NFKC').trim());
  const mine = (Array.isArray(config?.delegation?.rules) ? config.delegation.rules : [])
    .filter((r) => String(r?.changeType ?? '').trim() === typeId)
    .flatMap((r) => {
      // 規則の excludePaths に同じ文字列があるパターンは、その規則の範囲から外れている。同一に数えない(低-2)
      const ex = (Array.isArray(r?.excludePaths) ? r.excludePaths : []).filter((p) => typeof p === 'string').map((p) => p.normalize('NFKC').trim());
      return (Array.isArray(r?.paths) ? r.paths : []).filter((p) => typeof p === 'string' && p.trim() && !ex.includes(p.normalize('NFKC').trim()));
    })
    .map((p) => p.normalize('NFKC').trim());
  return [...new Set(mine.filter((p) => floor.includes(p)))];
}

/**
 * baseConfig を渡すと(IMPL-0834・IMPL-0664。契約検査用)、基底の構成に既にあった欠けを problems でなく onInherited(注記)へ回す。
 * 対象は、4点目(enforcement)だけの欠けと、区分の下限 R1・R2 の規則との同一のパターンのうち、基底にも同じ欠けがあり、
 * かつ登録の内容(種別。同一のパターンは、その種別を指す委任の規則と、パターンを持つ区分の下限の規則も)が基底と同じものだけ。
 * 基底と内容が違う登録(種別・規則)で欠けがあれば、欠けが基底にもあっても problems で拒む(欠けたままの登録の書き換えは「変える」に当たる)。
 * 新しく足す・変える登録は problems のまま拒む。委任の停止(autonomy.mjs)はこの関数を通らず、常に止める。
 * baseConfig が null(基底を読めない実行)は、同じ欠けを全て注記にとどめる(onInherited の第2引数は 'unread'。基底と比べていないため、
 * 基底に既にあるかを確かめていない旨を出す。PR と既定ブランチへの push の契約検査は基底を解決して比べ、解決できなければ別に失敗にする)。基底を読んだ実行の第2引数は 'base'。
 * undefined(既定)は、従来どおり全て problems
 */
export function changeTypeProblems(config, { checkRegistrant = true, only = null, existingConfig = null, baseConfig, onInherited = null } = {}) {
  const list = config.delegation?.changeTypes;
  if (list === undefined) return [];
  if (!Array.isArray(list)) return ['delegation.changeTypes が配列ではない'];
  const out = [];
  const ids = new Set();
  const registrar = config.governance?.catalogRegistrar ?? structureDeciderSeat(config);
  list.forEach((t, i) => {
    const id = String(t?.id ?? '').trim();
    const at = `delegation.changeTypes[${i}]`;
    if (!id) {
      out.push(`${at}: 変更種別の名称(id)がない`);
      return;
    }
    if (ids.has(id)) out.push(`${at}: 変更種別 "${id}" が重複している`);
    ids.add(id);
    if (!t.registeredBy || !isRealDay(t.registeredAt)) {
      out.push(`${at}: 変更種別 "${id}" に、登録した者(registeredBy)または登録日(registeredAt。実在する日付を YYYY-MM-DD で書く)がない`);
      return;
    }
    // 照らす対象に入らない既存の登録は、existingConfig(登録した時点の効力。AR-4)で照らす
    const nameCtx = only && !only.has(id) && existingConfig ? existingConfig : config;
    if (aiNameBlocked(nameCtx, t.registeredBy)) {
      out.push(`${at}: 変更種別 "${id}" を登録した者 "${t.registeredBy}" は ${aiNameBlocked(nameCtx, t.registeredBy)}。AI の名義の記名を受け付けない`);
      return;
    }
    if (only && !only.has(id)) return;
    // 様式の文言(<…>)や「—」「未定」などの記入でない値は、記入なしとして扱う(例外承認の記録の判定と同じ関数)
    const missing = missingBasis(t.basis);
    const baseType = baseConfig && Array.isArray(baseConfig.delegation?.changeTypes) ? baseConfig.delegation.changeTypes.find((b) => String(b?.id ?? "").trim() === id) : null;
    const baseMissingKeys = new Set(baseType ? missingBasis(baseType.basis).map(([k]) => k) : []);
    const inheritable = baseConfig !== undefined && typeof onInherited === "function";
    const enforcementOnly = missing.length > 0 && missing.every(([k]) => k.startsWith("enforcement"));
    const sameType = baseType !== null && baseType !== undefined && canonicalJson(t) === canonicalJson(baseType);
    const inheritedBasis = inheritable && enforcementOnly && (baseConfig === null || (sameType && missing.every(([k]) => baseMissingKeys.has(k))));
    const inheritNote = (m) => onInherited(m, baseConfig === null ? 'unread' : 'base');
    if (missing.length) {
      (inheritedBasis ? { push: inheritNote } : out).push(
        `${at}: 変更種別 "${id}" に、登録の根拠(basis)がない(${missing.map(([k, label]) => `${k}: ${label}`).join(' / ')})。` +
          '4点の記録が無い種別は登録しない(標準 第5章 5.5.4)。detection は、検知条件(差し戻し率・手戻り率)ごとに算出の所在を書く。' +
          'enforcement は、実行の単位(selfCorrection: 自己修正のループ / aiReviewRound: AI の確認側と作成側の往復)ごとに、停止条件を強制する手段の所在を書く。使わない単位は「該当なし(理由)」と書く。' +
          '様式の文言(<…>)、「—」「未定」「なし」などは記入として扱わない。' +
          '機械が確かめるのは記入の有無だけであり、内容は登録する者が判定する'
      );
    }
    // 標準変更カタログへ登録できる種別は R3 だけ(標準 第3章 3.7.4 B-4。IMPL-0664)。区分の下限 R1・R2 の規則のパターンと同一の範囲は登録しない
    const overlap = riskFloorOverlapPatterns(config, id);
    const baseOverlap = baseConfig ? riskFloorOverlapPatterns(baseConfig, id) : [];
    // 同一のパターンの継承は、種別の登録と、その種別を指す委任の規則・パターンを持つ区分の下限の規則の内容が、基底と同じときだけ
    const overlapScope = (cfg) => {
      const dRules = (Array.isArray(cfg?.delegation?.rules) ? cfg.delegation.rules : []).filter((r) => String(r?.changeType ?? '').trim() === id);
      const fRules = (Array.isArray(cfg?.riskFloor?.rules) ? cfg.riskFloor.rules : []).filter(
        (r) => Array.isArray(r?.paths) && r.paths.some((p) => typeof p === 'string' && overlap.includes(p.normalize('NFKC').trim()))
      );
      return canonicalJson({ dRules, fRules });
    };
    const sameOverlapScope = baseConfig ? sameType && overlapScope(config) === overlapScope(baseConfig) : false;
    const inheritedOverlap = inheritable && overlap.length > 0 && (baseConfig === null || (sameOverlapScope && overlap.every((p) => baseOverlap.includes(p))));
    if (overlap.length) {
      (inheritedOverlap ? { push: inheritNote } : out).push(
        `${at}: 変更種別 "${id}" の範囲のパターン(${overlap.map((p) => `${p}`).join('・')})が、区分の下限 R1・R2 の規則(riskFloor.rules[])のパターンと同一である。` +
          '標準変更カタログへ登録できる種別は R3 だけであり、R1・R2 の範囲は登録しない(標準 第3章 3.7.4)。同一の文字列だけを検査する。重なりは変更ごとの条件2(R3 を求める)が止める'
      );
    }
    if (!checkRegistrant) return;
    for (const p of nameProblems(config, t.registeredBy, { requireRoster: true })) {
      out.push(`${at}: 変更種別 "${id}" を登録した者の記名を受け付けられない(${p})`);
    }
    if (registrar !== 'b4') {
      const seat = (config.seats ?? []).find((s) => s.role === registrar);
      if (!seat?.accountable || personKey(config, seat.accountable) !== personKey(config, t.registeredBy)) {
        out.push(
          `${at}: 変更種別 "${id}" を登録した者 "${t.registeredBy}" は、${seat?.name ?? registrar}の席の責任者ではない。` +
            '標準変更カタログへの登録は、D-0 表1「標準変更カタログへの登録」の決定者が行う'
        );
      }
    }
  });
  return out;
}

/**
 * 事後の抜き取りの頻度(delegation.sampling.perMonth。標準 第8章「事後監査の手続」の「組織で定める」値。IMPL-0597)の形式上の問題を返す。
 * キーが無い構成は、既定(月ごとに、G-6 を事後へ移した変更の件数と 5 のうち小さいほう)を使う。値は1以上の整数
 */
export function delegationSamplingProblems(config) {
  const s = config?.delegation?.sampling;
  if (s === undefined) return [];
  if (s === null || typeof s !== 'object' || Array.isArray(s)) return ['delegation.sampling がオブジェクトではない'];
  if (s.perMonth === undefined) return [];
  if (!Number.isInteger(s.perMonth) || s.perMonth < 1) return ['delegation.sampling.perMonth が1以上の整数ではない(月ごとの事後の抜き取りの件数。書かなければ、月の件数と 5 のうち小さいほう)'];
  return [];
}

/**
 * 依存の目印のファイル(マニフェスト・ロックファイル)の名前。依存の一覧(dependency-diff.mjs。G-5 基準8)と、
 * 委任の判定(delegation.mjs の条件2。IMPL-0840)が同じ一覧を使う。ファイル名(ディレクトリを除く)で照合する
 */
export const DEPENDENCY_MANIFESTS = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'requirements.txt',
  'pyproject.toml',
  'poetry.lock',
  'uv.lock',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
];

/** 確約範囲とコア指定のパス(delegation.protectedPaths[])の形式上の問題を返す。キーが無い構成は未宣言 */
export function protectedPathsProblems(config) {
  const list = config.delegation?.protectedPaths;
  if (list === undefined) return [];
  if (!Array.isArray(list)) return ['delegation.protectedPaths が配列ではない'];
  return list.filter((p) => typeof p !== 'string' || !p.trim()).map(() => 'delegation.protectedPaths に空の値、または文字列でない値がある');
}

/**
 * 委任の規則1件の、形式上の問題を返す。決定した者の照合は呼び出し側で行う。
 * config を渡すと、変更種別が標準変更カタログ(delegation.changeTypes[])に登録されているかも確かめる
 */
export function delegationRuleProblems(rule, config = null) {
  const out = [];
  if (!rule?.id) out.push('id がない');
  const changeType = String(rule?.changeType ?? '').trim();
  if (!changeType) {
    out.push('変更種別(changeType)がない。標準変更カタログ(標準 第3章 3.7.4)に登録した変更種別を書く');
  } else if (config && !(config.delegation?.changeTypes ?? []).some((t) => String(t?.id ?? '').trim() === changeType)) {
    out.push(
      `変更種別 "${changeType}" は、標準変更カタログ(delegation.changeTypes[])に登録されていない。` +
        '登録するのはリリース判定会(B-4)、置かない体制では D-0 表1「体制と運用形態」の決定者である(標準 第3章 3.7.4)'
    );
  }
  if (!Array.isArray(rule?.paths) || !rule.paths.length) {
    out.push('対象のパス(paths)がない。該当は観測できる属性で登録する');
  } else {
    for (const p of rule.paths) {
      const why = broadPathReason(p);
      if (why) out.push(`対象のパス "${p}" は${why}`);
    }
  }
  if (rule?.excludePaths !== undefined && !Array.isArray(rule.excludePaths)) out.push('excludePaths が配列ではない');
  return out;
}

/** 旧い指定 olds が、新しい指定 p を覆うか。ワイルドカードは代表値へ展開して確かめる */
function coveredBy(olds, p) {
  if (olds.includes(p)) return true;
  const probes = [
    p.replace(/\*\*/g, 'zq9').replace(/\*/g, 'zq8'),
    p.replace(/\*\*/g, 'zq9/zq7/zq6').replace(/\*/g, 'zq8'),
  ];
  return olds.some((g) => probes.every((x) => matchGlob(g, x)));
}

/**
 * 規則の変更の向きを返す(標準 第5章 5.5.7)。
 *   'same'    対象は変わらない(記名・理由だけの変更)
 *   'narrow'  対象が狭まる。厳しくする向きであり、即時に適用する
 *   'widen'   それ以外。狭まると示せない変更は、広がるものとして扱う
 */
export function ruleChangeDirection(before, after) {
  const bp = before.paths ?? [];
  const ap = after.paths ?? [];
  const be = before.excludePaths ?? [];
  const ae = after.excludePaths ?? [];
  if (before.seat !== after.seat || (before.changeType ?? null) !== (after.changeType ?? null)) return 'widen';
  const same = (x, y) => x.length === y.length && x.every((v) => y.includes(v));
  if (same(bp, ap) && same(be, ae)) return 'same';
  const pathsNarrow = ap.length > 0 && ap.every((p) => coveredBy(bp, p));
  const excludesKept = be.every((e) => coveredBy(ae, e));
  return pathsNarrow && excludesKept ? 'narrow' : 'widen';
}

// ---------------------------------------------------------------- 指示資産の版

/**
 * 指示資産(CLAUDE.md・AGENTS.md・.claude/)の内容から導いた識別子を返す。
 *
 * 担い手の識別のうち「指示資産の版」は自己申告の文字列であり、実ファイルと食い違っても
 * 分からない。performer.instructions の末尾へ `@<この値>` を書いておくと、契約検査が
 * 実ファイルと照合する。構成から生成する区間は、構成の変更記録で追えるため除く。
 */
export function instructionAssetsDigest() {
  const files = [];
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (!/\/(\.self-heal|settings\.local\.json)$/.test(r)) files.push(r);
    }
  };
  walk('.claude');
  for (const f of ['CLAUDE.md', 'AGENTS.md']) if (fs.existsSync(path.join(ROOT, f))) files.push(f);
  const h = crypto.createHash('sha256');
  for (const f of files.sort()) {
    let text = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
    if (f === 'CLAUDE.md') {
      text = text.replace(/<!-- generated:process-rules start -->[\s\S]*?<!-- generated:process-rules end -->/, '');
    }
    h.update(f).update('\0').update(text).update('\0');
  }
  return h.digest('hex').slice(0, 12);
}

/**
 * performer.instructions の申告と、実ファイルの照合。
 * 末尾が `@<16進7桁以上>` でない申告は照合できない(match: null)
 */
export function instructionsCheck(performer) {
  const declared = String(performer?.instructions ?? '').match(/@([0-9a-f]{7,64})$/)?.[1] ?? null;
  if (!declared) return { declared: null, actual: null, match: null };
  const actual = instructionAssetsDigest();
  return { declared, actual, match: actual.startsWith(declared) || declared.startsWith(actual) };
}

/**
 * 適合性確認の記録に欠けているものを返す(標準 第3章 3.4.2)。空なら有効。
 * 担い手の識別が確認時と異なる場合は失効として扱う。
 */
export function qualificationProblems(seat) {
  const q = seat.qualification;
  if (!q) return ['適合性確認の記録がない'];
  // 承認者が名簿から外れた確認は失効として扱う。離脱の変化点を止めない(第3章 3.13.3 / 第5章 5.5.7)
  if (q.lapsed) return [`適合性確認が失効している(${q.lapsed.reason ?? '失効'})`];
  const out = [];
  for (const [k, label] of [
    ['confirmedAt', '実施日'],
    ['performedBy', '実施者'],
    ['approvedBy', '承認者'],
    ['cases', '用いた事例'],
    ['result', '結果'],
  ]) {
    if (!q[k]) out.push(`適合性確認の${label}(${k})がない`);
  }
  if (performerKey(q.performer) !== performerKey(seat.performer)) {
    out.push('適合性確認が失効している(確認した担い手の識別と、現在の担い手の識別が異なる)');
  }
  return out;
}

/** パスが glob に当たるか。** と * だけを解釈する */
export function matchGlob(glob, file) {
  const re = glob
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${re}$`).test(file.replace(/\\/g, '/'));
}

// ---------------------------------------------------------------- 挙動要約の最低限の形(第4章 G-6 基準2・条件4。#288 第8巡 X8)
//
// 承認レビューの本文、または判定記録の「挙動要約」の節が、承認した者自身の挙動要約として数えられる最低限の形。
// 機械が確かめるのは形だけであり、中身(変更の挙動を述べているか、自分の言葉か)は確かめない(内部監査の抜き取り)。
//   - 承認の語だけの本文(LGTM / OK / approve / 承認 / 問題なし など)は数えない
//   - 見出し語「挙動要約」とコメント・記号を除いた本文が、SUMMARY_MIN_CHARS 文字(空白と句読点を除く)以上あること(1〜2文の下限)
export const SUMMARY_MIN_CHARS = 8;
const SUMMARY_STOCK_PHRASES = /^(lgtm|ok|okay|good|fine|approve[d]?|approval|ship ?it|\+1|👍|承認|承認します|問題なし|問題ありません|良い|よい|良さそう|よさそう|確認しました|確認済み|見ました|ok です|okです|了解|rgr)$/i;
/** 本文が挙動要約の最低限の形を満たすか。満たさない理由を返す(満たせば null) */
export function behaviorSummaryShortfall(text) {
  const raw = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .normalize('NFKC');
  const body = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[#>*\-・]+\s*)?(?:\*\*)?挙動要約(?:\*\*)?\s*[::]?\s*/u, '').trim())
    .filter(Boolean)
    .join(' ');
  const letters = body.replace(/[\s\p{P}\p{S}]+/gu, '');
  if (!letters) return '本文が空(見出し語だけ)';
  if (SUMMARY_STOCK_PHRASES.test(letters.toLowerCase().replace(/\s+/g, ' '))) return `承認の語だけ(「${body.slice(0, 20)}」)`;
  if ([...letters].length < SUMMARY_MIN_CHARS) return `${[...letters].length} 文字(${SUMMARY_MIN_CHARS} 文字未満。1〜2文の挙動要約に満たない)`;
  return null;
}
export const hasBehaviorSummary = (text) => behaviorSummaryShortfall(text) === null;

/**
 * 2件の挙動要約が同一の文かを比べるための形(第4章 G-6。#305 / ADR-0067 決定3)。見出し語「挙動要約」・コメント・空白・記号を除き、
 * 英字の大小をそろえた文字の並び。最低限の形を満たさない本文は null(数えないので比べない)。
 * 機械が見るのは文の同一だけであり、言い換えた写しは検出しない(内部監査の抜き取り)
 */
export function behaviorSummaryKey(text) {
  if (behaviorSummaryShortfall(text) !== null) return null;
  return String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .normalize('NFKC')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[#>*\-・]+\s*)?(?:\*\*)?挙動要約(?:\*\*)?\s*[::]?\s*/u, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

// ---------------------------------------------------------------- コア機能のパスと、コア機能の変更に要する承認者の数(第8章 軸C 高。#288 第8巡 Z7)
//
// 「コア機能」の機械の判定は、構成に既にある2つの宣言だけから導く(新しい欄を作らない)。
//   - 確約範囲・コア指定のパス(delegation.protectedPaths。委任を適用しない案件でも種別 mode で宣言できる)
//   - 区分の下限の規則のパス(riskFloor.rules[].paths。下限 R1・R2 のいずれも。kinds は見ない)
// どちらも無い構成では「未宣言」であり、コア機能の変更を判定できない(黙って通さず、未宣言と表示する)
// 宣言したパスが追跡中のファイルに1件も当たらなければ、そのパスは効いていない(誤記・移動の取り残し)。
// tracked(追跡中のファイルの一覧)を渡すと、当たるパスだけを数え、当たらないパスを unmatched に出す。
// 当たるパスが1件も無ければ「未宣言」とする(宣言が空振りしているのを、宣言済みとして扱わない。#296 L-9)。
// tracked を渡さない呼び出し(一覧を得られない場面)は、従来どおり宣言の有無だけで判定する
export function corePathsOf(config, { tracked = null } = {}) {
  const fromProtected = Array.isArray(config?.delegation?.protectedPaths) ? config.delegation.protectedPaths.filter((p) => typeof p === 'string' && p.trim()) : null;
  const fromFloor = (Array.isArray(config?.riskFloor?.rules) ? config.riskFloor.rules : []).flatMap((r) => (Array.isArray(r?.paths) ? r.paths.filter((p) => typeof p === 'string' && p.trim()) : []));
  const declaredPaths = [...new Set([...(fromProtected ?? []), ...fromFloor])];
  const sources = { protectedPaths: fromProtected, riskFloorRules: (config?.riskFloor?.rules ?? []).length };
  if (!Array.isArray(tracked)) {
    const declared = fromProtected !== null || fromFloor.length > 0;
    return { declared, paths: declaredPaths, declaredPaths, unmatched: [], trackedChecked: false, sources };
  }
  const paths = declaredPaths.filter((g) => tracked.some((f) => matchGlob(g, f)));
  const unmatched = declaredPaths.filter((g) => !paths.includes(g));
  return { declared: paths.length > 0, paths, declaredPaths, unmatched, trackedChecked: true, sources };
}
/** 追跡中のファイルの一覧(rev を渡せばその版の一覧)。得られなければ null */
export function trackedFiles(root = ROOT, rev = null) {
  try {
    const out = rev
      ? execFileSync('git', ['ls-tree', '-r', '-z', '--name-only', rev], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 })
      : execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}
/** 当たらないパスの表示(空なら空文字) */
export function unmatchedCoreText(core) {
  return core?.unmatched?.length ? `追跡中のファイルに1件も当たらない宣言のパス(効いていない): ${core.unmatched.map((g) => `\`${g}\``).join(' ')}` : '';
}
/** G-6 に要する独立した人の承認者の数。全変更の数(review.reviewerCount)と、コア機能の変更の数(gates.g6.params.coreReviewerCount)。大きいほうが掛かる */
export function reviewersRequiredOf(config) {
  const all = Math.max(1, Number(config?.review?.reviewerCount ?? config?.review?.requiredApprovals ?? 1) || 1);
  const coreParam = Number(config?.gates?.g6?.params?.coreReviewerCount);
  const core = Number.isFinite(coreParam) && coreParam > 0 ? Math.max(all, coreParam) : all;
  return { all, core, coreDeclared: Number.isFinite(coreParam) && coreParam > 0, coreParam: Number.isFinite(coreParam) ? coreParam : null };
}
/**
 * 承認の強制を、ブランチ保護の人数ではなく、コア機能のパスで掛ける構成か(事業ステージ S1 で G-6 の範囲をコア機能に限る構成。
 * 標準 第8章 軸B)。構成の review.requiredApprovals が 0 で、G-6 が適用・範囲が core-only・承認者が 1 名・安全重要度が CL0・
 * 規制業でないときだけ真。真のとき、ブランチ保護は承認の数を強制せず(必須チェックと PR 経由だけ)、コア機能に触れる PR の承認は
 * 基底から読む判定(gate-g5-base)が必須にする。どれかを欠く構成(S0・S2・CL1 以上・規制業・承認者 2 名)は偽で、現行のまま
 */
export function approvalByCorePaths(config) {
  if (config?.gates?.g6?.state !== 'required' || config?.gates?.g6?.params?.scope !== 'core-only') return false;
  if (config?.review?.requiredApprovals !== 0) return false;
  // 緩めるのは、安全重要度が CL0 と記入されているときだけ。未記入は CL0 とみなさない(緩めない側)
  if (config?.answers?.['q-criticality'] !== 'cl0' || config?.answers?.['q-quality'] === 'quality-regulated') return false;
  return Math.max(1, Number(config?.review?.reviewerCount ?? 1) || 1) < 2;
}
/**
 * 承認の強制を、ブランチ保護の人数ではなく「取り込む前に人が読む範囲」で掛ける構成か(事業ステージ S2。標準 第8章 軸B)。
 * 真のとき、範囲の外の中くらいの変更(R2)と、委任に登録していない R3 の変更は、承認を待たずに取り込める。
 * その変更は、出荷判定(G-7)までに独立レビュアが全件を読み、G-6 の判定記録を残す(取り込む前に読む場合より、読む時点が出荷の前へ移る)。
 * 構成の review.requiredApprovals が 0 で、事業ステージ S2・G-6 が適用(範囲は全変更)・安全重要度 CL0 と記入・
 * 品質が標準・承認者 1 名・委任の規則を登録していないときだけ真。未記入の項目は緩めない側(偽)に倒す。
 * 取り込みが本番への反映を直接起動する構成は、構成から読めないため、変更ごとに workflows を構文で調べて取り込む前に読む側へ倒す(check-pr・集約)
 */
export function approvalByPreRead(config) {
  if (config?.gates?.g6?.state !== 'required' || config?.gates?.g6?.params?.scope === 'core-only') return false;
  if (config?.review?.requiredApprovals !== 0) return false;
  const a = config?.answers ?? {};
  const phase = a['q-biz-phase'];
  // S2 に当たる値(グロース・安定運用。生成の側の値の一覧と同じ)だけ。未記入・S0・S1・未知の値は緩めない側(偽)
  if (phase !== 'growth' && phase !== 'stable') return false;
  if (a['q-criticality'] !== 'cl0' || a['q-quality'] !== 'quality-standard') return false;
  // 委任の規則を登録している構成は使わない(登録した種類の変更は事後の確認が既に働き、形骸化の検知で止めた種類の範囲を範囲に足す判定をまだ持たない。緩めない側)
  if (Array.isArray(config?.delegation?.rules) && config.delegation.rules.length > 0) return false;
  return Math.max(1, Number(config?.review?.reviewerCount ?? 1) || 1) < 2;
}
/** ブランチ保護の必須の承認数を 0 とし、承認を基底から読む判定(gate-g5-base)がパスなどで掛ける構成か(コア機能のパス、または取り込む前に人が読む範囲) */
export function approvalByPathsOrRange(config) {
  return approvalByCorePaths(config) || approvalByPreRead(config);
}
/** 変更したファイルがコア機能のパスに当たるか。未宣言なら null(判定できない) */
export function touchesCore(config, files, { tracked = null } = {}) {
  const core = corePathsOf(config, { tracked });
  if (!core.declared) return null;
  const hit = (files ?? []).filter((f) => core.paths.some((g) => matchGlob(g, f)));
  return { hit: hit.length > 0, files: hit, paths: core.paths, unmatched: core.unmatched };
}

// ---------------------------------------------------------------- 規模の基準値と担保水準の宣言(#295 / ADR-0058)
//
// task.maxChangedLines / maxChangedFiles は「超過で区分の下限を R2 へ上げる基準」であり、遮断の上限ではない。
// 値の域に null(基準なし)を持つ。null は、担保水準 L2 の宣言と根拠が実在し、R1・R2 の変更・確約範囲・コア指定の
// パスに触れない変更だけに効く。それ以外は既定値を使う。
export const DEFAULT_MAX_CHANGED_LINES = 400;
export const DEFAULT_MAX_CHANGED_FILES = 15;
export const ASSURANCE_LEVELS = ['L0', 'L1', 'L2'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 構成 task.assurance({ level, basis, declaredBy, declaredAt, reviewAt })の実効の水準を返す。宣言は記録であり、
 * 緩和を自動で与えない。確かめるのは根拠(basis)の実在と見直し日(reviewAt)だけである。満たさなければ L0 として扱う。
 * exists(path) は、根拠のパスの実在を返す関数(PR の検査では基底ブランチ、手元ではファイルシステム)
 */
export function assuranceOf(config, { exists = () => false, today = new Date().toISOString().slice(0, 10) } = {}) {
  const a = config?.task?.assurance;
  const declared = a && typeof a === 'object' && typeof a.level === 'string' ? a.level : 'L0';
  if (declared === 'L0') return { declared: 'L0', level: 'L0', valid: false, problems: [] };
  const problems = [];
  if (!ASSURANCE_LEVELS.includes(declared)) problems.push(`水準 ${declared} は L0・L1・L2 のいずれでもない`);
  const basis = typeof a.basis === 'string' ? a.basis.trim() : '';
  if (!basis) problems.push('根拠(basis)が未記入');
  else if (!exists(basis)) problems.push(`根拠 ${basis} が実在しない`);
  if (!DAY_RE.test(String(a.reviewAt ?? ''))) problems.push('見直し日(reviewAt)が YYYY-MM-DD でない');
  else if (a.reviewAt < today) problems.push(`見直し日 ${a.reviewAt} を過ぎている`);
  return { declared, level: problems.length ? 'L0' : declared, valid: !problems.length, basis, reviewAt: a.reviewAt ?? null, problems };
}

/** 規模の基準値。null(基準なし)は、呼び出し側が条件(L2 の宣言と根拠、R3、コア外)を確かめたうえで使う */
export function sizeLimitsOf(config) {
  const read = (v, d) => (v === null ? { value: null, explicitNull: true } : Number.isInteger(v) && v > 0 ? { value: v, explicitNull: false } : { value: d, explicitNull: false });
  const l = read(config?.task?.maxChangedLines, DEFAULT_MAX_CHANGED_LINES);
  const f = read(config?.task?.maxChangedFiles, DEFAULT_MAX_CHANGED_FILES);
  return { lines: l.value, files: f.value, nullLines: l.explicitNull, nullFiles: f.explicitNull };
}

/** git の --numstat の出力から、変更行数(追加 + 削除)を合計する */
export function sumNumstat(text) {
  return (text ?? '')
    .split('\n')
    .map((l) => l.split('\t'))
    .reduce((n, [add, del]) => n + (Number(add) || 0) + (Number(del) || 0), 0);
}

/**
 * 変更したファイルの組が委任の範囲に当たるかを、機械の規則で判定する(標準 第5章 5.5.4 条件2)。
 *
 * 1つの規則がすべてのファイルを覆う場合に限り、該当とする。規則で分類できない変更は
 * 該当なし(協働)へ落とす。行為する AI 自身に該当を判定させないための関数であり、
 * 条件3・4(G-5 の全通過、取り消しの実績)はここでは判定しない。条件5 は、構成に登録された
 * 確約範囲とコア指定のパス(delegation.protectedPaths[])に触れる変更を対象外にする。
 * キーが無い構成は未宣言であり、ここでは条件5 を判定しない(protectedPathsChecked: false)。
 * 未宣言の構成を該当なしとする判定は、delegation.mjs が行う。空の配列は「確約範囲・コア指定なし」の宣言
 */
export function classifyDelegation(config, files, ruleId = null, changedLines = null, { seat: seatRole = null } = {}) {
  const d = config.delegation ?? {};
  if (d.allowed !== true) return { rule: null, reasons: ['委任を適用できない構成である'] };
  if (!files.length) return { rule: null, reasons: ['変更したファイルがない'] };
  const guarded = files.filter((f) => NEVER_DELEGATED.some((g) => matchGlob(g, f)));
  if (guarded.length) {
    return {
      rule: null,
      reasons: [`強制層・構成の正本・判定の記録を含む(${guarded.slice(0, 5).join(', ')})。これらは委任の範囲へ入れない`],
    };
  }
  const protectedPaths = (d.protectedPaths ?? []).filter((g) => typeof g === 'string' && g.trim());
  const touched = files.filter((f) => protectedPaths.some((g) => matchGlob(g, f)));
  if (touched.length) {
    return {
      rule: null,
      reasons: [`確約範囲またはコア指定のパスに触れる(${touched.slice(0, 5).join(', ')})。委任の対象にできない(第5章 5.5.4 条件5)`],
    };
  }
  // 委任は変更単位の規模の上限を緩めない(第8章「対象にできる変更の境界」)
  // 委任は自動マージのため、規模の基準値の超過を人の確認で扱う形に代えられない。null(基準なし)でも既定値で縛る(#295)
  // 既定値と、組織が置き換えた値の、小さいほうを超えない(値の引き上げを委任へ及ぼさない)
  const maxFiles = Number.isInteger(config.task?.maxChangedFiles) ? Math.min(config.task.maxChangedFiles, DEFAULT_MAX_CHANGED_FILES) : DEFAULT_MAX_CHANGED_FILES;
  const maxLines = Number.isInteger(config.task?.maxChangedLines) ? Math.min(config.task.maxChangedLines, DEFAULT_MAX_CHANGED_LINES) : DEFAULT_MAX_CHANGED_LINES;
  if (maxFiles && files.length > maxFiles) {
    return { rule: null, reasons: [`変更ファイル数 ${files.length} が上限 ${maxFiles} を超えている`] };
  }
  if (maxLines && changedLines !== null && changedLines > maxLines) {
    return { rule: null, reasons: [`変更行数 ${changedLines} が上限 ${maxLines} を超えている`] };
  }
  const candidates = (d.rules ?? []).filter((r) => (!ruleId || r.id === ruleId) && (!seatRole || r.seat === seatRole));
  if (!candidates.length) {
    const why = ruleId
      ? `規則 ${ruleId} が delegation.rules にない`
      : seatRole
        ? `席 ${seatRole} の委任の規則が登録されていない`
        : '委任の規則が登録されていない';
    return { rule: null, reasons: [why] };
  }
  const reasons = [];
  for (const r of candidates) {
    const seat = (config.seats ?? []).find((s) => s.role === r.seat);
    const formal = delegationRuleProblems(r, config);
    if (formal.length) {
      reasons.push(`${r.id}: 規則が登録の要件を満たしていない(${formal[0]})`);
      continue;
    }
    // 承認待ち・決定した者を欠く規則は無効である。同じ席に有効な規則があっても、無効な規則では該当としない
    // 変更種別の登録(登録の根拠と、登録した者)を欠く規則も有効でない(第5章 5.5.4。生成側の ruleStanding と同じ)
    const standing = [
      ...ruleDeciderProblems(config, r),
      ...ruleApprovalProblems(config, r),
      ...changeTypeProblems(config, { only: new Set([String(r.changeType ?? '').trim()]) }),
    ];
    if (standing.length) {
      reasons.push(`${r.id}: 規則が有効でない(${standing[0]})`);
      continue;
    }
    if (seat?.mode !== 'delegated') {
      reasons.push(`${r.id}: ${seat?.name ?? r.seat} は委任を宣言していない`);
      continue;
    }
    if (qualificationProblems(seat).length) {
      reasons.push(`${r.id}: ${seat.name} の適合性確認が未実施または失効している`);
      continue;
    }
    const outside = files.filter(
      (f) => !(r.paths ?? []).some((g) => matchGlob(g, f)) || (r.excludePaths ?? []).some((g) => matchGlob(g, f))
    );
    if (outside.length) {
      reasons.push(`${r.id}: 規則の対象外のファイルを含む(${outside.slice(0, 5).join(', ')})`);
      continue;
    }
    return { rule: r.id, seat: seat.name, reasons: [], protectedPathsChecked: Array.isArray(d.protectedPaths) };
  }
  return { rule: null, reasons };
}

/**
 * ゲート判定記録(docs/gates/*.md)の冒頭の表から欄を読む。
 * 様式の選択肢を残したままの欄(「人確定 / 協働 / 委任」など)は未記入として扱う。
 */
export function readGateRecords() {
  const dir = path.join(ROOT, 'docs/gates');
  if (!fs.existsSync(dir)) return [];
  // 欄の読み方は records.mjs の recordFromForm(記録用ブランチの様式と同じ)。「対象」だけは ` / ` を許す。推奨の書き方
  // (`F-012 / PR #34`、`F-012 / 1a2b3c4`)が区切りに使うため。ほかの欄の ` / ` は様式の選択肢が残ったものとして未記入に数える(#321 段階2)
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => recordFromForm(fs.readFileSync(path.join(dir, f), 'utf8'), `docs/gates/${f}`, 'base'));
}

// ---------------------------------------------------------------- 変化点の記録の連鎖
//
// 構成(process.config.json)を書き換えるのは /process-change だけである。手で書き換えた構成を
// 検出するため、changeLog[] の各記録へ、適用後の構成の要約値(stateHash)と、直前の記録の
// 要約値(prevHash)を持たせる。最後の記録の stateHash が現在の構成と一致しなければ、構成は
// 変化点を経ずに書き換えられている。記録の切り詰め・差し替えは、連鎖の不一致として現れる。
//
// 限界: 要約値ごと書き換える改ざんは、ローカルだけでは検出できない。PR では基底ブランチの
// 構成と比べる(baseChainProblems)。過去の記録の書き換えはそこで止まるが、構成を手で書き換えて
// 要約値を計算し直した記録を追記する偽造は通る。要約値は鍵を持たず、記名した本人の決定を証明しない。
// 止めるのは、構成が強制層であること(変更は AI維持管理者の承認を要する)と、人による確認である。

/** 連鎖を持つ構成の schemaVersion。0 は連鎖を持たない旧い構成 */
export const CHAINED_SCHEMA_VERSION = 1;

/** キーの並びに依らない JSON の表現。要約値の計算に使う */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** changeLog を除いた構成の要約値 */
export function configDigest(config) {
  const { changeLog, ...rest } = config ?? {};
  return sha256(canonicalJson(rest));
}

/** 変化点の記録1件の要約値(記録の全体。stateHash と prevHash を含む) */
export function recordDigest(entry) {
  return sha256(canonicalJson(entry));
}

/**
 * 記録 i が持つべき prevHash。直前の記録が要約値を持てば、その記録の要約値(連鎖)。
 * 持たなければ(連鎖の起点)、それより前の旧い記録の全体の要約値とし、旧い記録の書き換えも検出する
 */
function prevDigest(log, i) {
  if (i === 0) return null;
  return log[i - 1]?.stateHash ? recordDigest(log[i - 1]) : sha256(canonicalJson(log.slice(0, i)));
}

/** 連鎖が始まっているか(要約値を持つ記録が1件でもあるか) */
export function chainStarted(config) {
  return (config?.changeLog ?? []).some((e) => e?.stateHash);
}

/**
 * 最後の記録へ要約値を書く。構成を書き出す直前に呼ぶ。
 * 旧い構成(要約値なし)へ最初に追記する記録は、連鎖の起点(chainStart)になる
 */
export function sealChangeLog(config) {
  const log = config.changeLog ?? [];
  const last = log.at(-1);
  if (!last) return config;
  const prev = log.at(-2) ?? null;
  if (prev && !prev.stateHash) last.chainStart = true;
  last.prevHash = prevDigest(log, log.length - 1);
  config.schemaVersion = CHAINED_SCHEMA_VERSION;
  last.stateHash = configDigest(config);
  return config;
}

/** 連鎖の検査。問題の一覧を返す。連鎖が始まっていない構成は legacy を真にして返す */
export function chainProblems(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const first = log.findIndex((e) => e?.stateHash);
  if (first < 0) return { legacy: true, problems: [] };
  const problems = [];
  if ((config.schemaVersion ?? 0) < CHAINED_SCHEMA_VERSION) {
    problems.push(`schemaVersion が ${config.schemaVersion ?? 0} です。要約値の連鎖を持つ構成は ${CHAINED_SCHEMA_VERSION} 以上です`);
  }
  for (let i = first; i < log.length; i++) {
    const e = log[i];
    if (!e?.stateHash) {
      problems.push(`changeLog[${i}]: 要約値(stateHash)がありません。連鎖の途中の記録が差し替えられています`);
      continue;
    }
    if ((e.prevHash ?? null) !== prevDigest(log, i)) {
      problems.push(`changeLog[${i}]: 直前の記録の要約値(prevHash)が一致しません。記録の書き換え・切り詰め・差し替えの疑いがあります`);
    }
    if (i === first && first > 0 && e.chainStart !== true) {
      problems.push(`changeLog[${i}]: 連鎖の起点(chainStart)の印がありません。これより前の記録が差し替えられた疑いがあります`);
    }
  }
  const last = log.at(-1);
  if (last?.stateHash && last.stateHash !== configDigest(config)) {
    problems.push(
      '構成が、変化点の記録を経ずに書き換えられています(最後の記録の要約値と、現在の構成が一致しません)。' +
        '構成を書き換えるのは /process-change だけです。手での編集を戻し、/process-change で変化点として反映してください'
    );
  }
  return { legacy: false, problems };
}

/**
 * 基底ブランチの構成との比較(PR で使う)。問題の一覧を返す。
 *
 * 構成が変わっているのに changeLog の追記が無い場合と、基底の changeLog が先頭部分として
 * 保たれていない場合(書き換え・切り詰め)を検出する。要約値ごと書き換えた構成も、ここで止まる
 */
export function baseChainProblems(base, head) {
  if (!base || base.configured !== true) return [];
  const problems = [];
  if (head?.configured !== true) {
    return ['基底ブランチの構成は設定済みですが、この変更は構成を未設定へ戻しています'];
  }
  const bl = Array.isArray(base.changeLog) ? base.changeLog : [];
  const hl = Array.isArray(head.changeLog) ? head.changeLog : [];
  const broken = bl.findIndex((e, i) => i >= hl.length || canonicalJson(e) !== canonicalJson(hl[i]));
  if (broken >= 0) {
    problems.push(
      `基底ブランチの changeLog[${broken}] が保たれていません。変化点の記録は追記だけを認めます(書き換え・切り詰め・差し替えを認めません)`
    );
  }
  if (configDigest(base) !== configDigest(head) && hl.length <= bl.length) {
    problems.push('基底ブランチから構成が変わっていますが、changeLog への追記がありません。構成を書き換えるのは /process-change だけです');
  }
  if (chainStarted(base) && !chainStarted(head)) {
    problems.push('基底ブランチの構成は要約値の連鎖を持ちますが、この変更は連鎖を外しています');
  }
  return problems;
}

/**
 * AI が使えない期間の一覧を返す(保証の開示の項目7 へ出す)。
 *
 * 開始だけを記録した期間は、後の記録(outage.closes が添字を指す)で終了日を書いて閉じる。
 * 過去の記録は書き換えない。閉じていない期間は to が null(継続中)
 */
export function outagePeriods(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const closer = new Map(log.filter((e) => e?.kind === 'outage' && Number.isInteger(e.outage?.closes)).map((e) => [e.outage.closes, e.outage]));
  return log
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => e?.kind === 'outage' && e.outage && !Number.isInteger(e.outage.closes))
    .map(({ e, index }) => {
      const c = e.outage.to ? null : closer.get(index);
      return {
        index,
        from: e.outage.from,
        to: e.outage.to ?? c?.to ?? null,
        handling: c?.handling ?? e.outage.handling,
        switched: e.outage.switched === true,
        ongoing: !(e.outage.to ?? c?.to),
      };
    });
}

/**
 * 即時通知(標準 第3章 3.13.6)の記録が済んでいない変化点を返す。
 *
 * 即時通知の対象になった記録は notice: { to, at, reasons } を持つ。通知先と通知日が未記入の
 * 記録は、後から追記された種別 notice の記録(noticeFor が添字を指す)で埋まる。
 * 過去の記録は書き換えない
 */
export function pendingNotices(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const filled = (n) => Boolean(n?.to && n?.at);
  const later = new Set(log.filter((e) => e?.kind === 'notice' && Number.isInteger(e.noticeFor) && filled(e.notice)).map((e) => e.noticeFor));
  return log
    .map((e, index) => ({ e, index }))
    .filter(({ e, index }) => e?.notice && !filled(e.notice) && !later.has(index))
    .map(({ e, index }) => ({ index, date: e.date ?? null, kind: e.kind, reasons: e.notice.reasons ?? [] }));
}

// ---------------------------------------------------------------- 日付と時刻
//
// スクリプトが自動で書く日付は、手元の時刻帯の日付で書く。協定世界時の日付で書くと、人が書く日付
// (判定記録の判定日時など)と、時刻帯によって1日ずれる。順序の比較には、オフセットつきの時刻を使う。

/** 手元の時刻帯の、オフセットつきの時刻(ISO 8601。例 2026-10-01T08:30:00+09:00) */
export function localIso(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** 手元の時刻帯の日付(YYYY-MM-DD) */
export function localDay(d = new Date()) {
  return localIso(d).slice(0, 10);
}

/** 実在する日付(YYYY-MM-DD)か。2026-02-31 のような、暦に無い日付を受け付けない */
export function isRealDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

// ---------------------------------------------------------------- 観測の窓(第5章 5.4.6。process-compass #349)

/** 観測の窓(月)の名目の値。定めていないとき、表示と取得の長さにだけ使う。既定ではなく、下限でもない(検知は働かない) */
export const OBSERVATION_WINDOW_DEFAULT = 2;
/** 観測の窓の下限(月で数える構造上の下限。値の下限ではない) */
export const OBSERVATION_WINDOW_MIN = 1;

/**
 * 評価の日 day に効く観測の窓(月)。構成の observationWindow.history のうち、記録した日(recordedAt)が評価の日より前の
 * 最後の値。同じ日に記録した値は、その日の評価には効かない(前の値)。遡って当てない。履歴が無ければ未定義で、名目の値(2)を返す(検知は働かない)。
 * 構成の形: observationWindow = { months, history: [{ months, recordedAt, decidedBy, reason }] }。最小標本数の欄は持たない
 */
export function observationWindowAt(config, day) {
  const h = Array.isArray(config?.observationWindow?.history) ? config.observationWindow.history : [];
  let months = OBSERVATION_WINDOW_DEFAULT;
  for (const e of h) {
    if (Number.isInteger(e?.months) && e.months >= OBSERVATION_WINDOW_MIN && isRealDay(e.recordedAt) && String(e.recordedAt) < String(day)) months = e.months;
  }
  return months;
}

/** 評価の日 day に効く観測の窓の値と、その値を記録した者・日(定めていないなら null)。表示に使う */
export function observationWindowInfo(config, day) {
  const h = Array.isArray(config?.observationWindow?.history) ? config.observationWindow.history : [];
  let entry = null;
  for (const e of h) {
    if (Number.isInteger(e?.months) && e.months >= OBSERVATION_WINDOW_MIN && isRealDay(e.recordedAt) && String(e.recordedAt) < String(day)) entry = e;
  }
  const months = entry ? entry.months : OBSERVATION_WINDOW_DEFAULT;
  return { months, defined: entry !== null, decidedBy: entry?.decidedBy ?? null, recordedAt: entry?.recordedAt ?? null, reason: entry?.reason ?? null };
}

/**
 * 評価の日 day にまだ効いていない、新しい観測の窓の値(記録した日が day 以後のもの。最後の1件)。無ければ null。
 * 効くのは、記録した日より後の最初の評価の日(翌月1日)から。表示に使う
 */
export function observationWindowPending(config, day) {
  const h = Array.isArray(config?.observationWindow?.history) ? config.observationWindow.history : [];
  let entry = null;
  for (const e of h) {
    if (Number.isInteger(e?.months) && e.months >= OBSERVATION_WINDOW_MIN && isRealDay(e.recordedAt) && String(e.recordedAt) >= String(day)) entry = e;
  }
  if (!entry) return null;
  const [y, mo] = String(entry.recordedAt).split('-').map(Number);
  return { months: entry.months, decidedBy: entry.decidedBy ?? null, recordedAt: entry.recordedAt, from: new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10) };
}

/**
 * 観測の窓の長さの文。常に出す。定めているときは、決定した者と日付を併記する。定めていないときは、定めていないと出す。
 * pending(observationWindowPending の値)があるときは、まだ効いていない新しい値を「次の評価の日から」で併記する
 */
export function windowLengthText(info, pending = null) {
  const defined = info.defined ?? (info.recordedAt != null || info.decidedBy != null);
  const now = defined
    ? `観測の窓 ${info.months}か月(決定: ${info.decidedBy ?? '記録なし'}、記録した日 ${info.recordedAt ?? '記録なし'})`
    : `観測の窓 定めていない(名目の ${info.months}か月で表示。差し戻し率 0% の継続の検知と手戻り率の検知は働いていない)`;
  return pending
    ? `${now}。次の評価の日(${pending.from})から ${pending.months}か月(決定: ${pending.decidedBy ?? '記録なし'}、記録した日 ${pending.recordedAt})`
    : now;
}

/**
 * 観測の窓の欄の検査。整数・下限 1・記名と理由・日付の順・最後の値と months の一致。向きは問わない(長くも短くもできる。決定した者と理由を残す)。
 * 欄が無い構成は問題なし(未定義)。AI を示す語を含む名義の記名は受け付けない
 */
export function observationWindowProblems(config) {
  const w = config?.observationWindow;
  if (w === undefined || w === null) return [];
  const out = [];
  if (typeof w !== 'object' || Array.isArray(w)) return ['observationWindow はオブジェクトで書く'];
  const okMonths = (v) => Number.isInteger(v) && v >= OBSERVATION_WINDOW_MIN;
  if (!okMonths(w.months)) out.push(`months は ${OBSERVATION_WINDOW_MIN} 以上の整数で書く(月で数える構造の下限)`);
  const h = w.history;
  if (!Array.isArray(h)) {
    out.push('history(値・記録した日・決定した者・理由の履歴)を配列で書く');
    return out;
  }
  let prev = null;
  h.forEach((e, i) => {
    if (!okMonths(e?.months)) out.push(`history[${i}].months は ${OBSERVATION_WINDOW_MIN} 以上の整数で書く`);
    if (!isRealDay(e?.recordedAt)) out.push(`history[${i}].recordedAt は実在する日付(YYYY-MM-DD)で書く`);
    else if (prev !== null && String(e.recordedAt) < prev) out.push(`history[${i}].recordedAt が前の記録より前の日付である(日付の順に並べる)`);
    if (isRealDay(e?.recordedAt)) prev = String(e.recordedAt);
    if (typeof e?.decidedBy !== 'string' || !e.decidedBy.trim()) out.push(`history[${i}].decidedBy(決定した者の記名)が無い`);
    else if (aiNameReason(e.decidedBy, { account: true })) out.push(`history[${i}].decidedBy "${e.decidedBy}" は ${aiNameReason(e.decidedBy, { account: true })}。観測の窓の決定は人が記名する`);
    if (typeof e?.reason !== 'string' || !e.reason.trim()) out.push(`history[${i}].reason(理由)が無い`);
  });
  const last = h.length ? h[h.length - 1]?.months : null;
  if (okMonths(w.months) && w.months !== last) out.push(`months(${w.months})が履歴の最後の値(${last ?? '無し'})と一致しない。値は履歴を経ずに変えられない`);
  return out;
}

// ---------------------------------------------------------------- 手戻り率の基準値(第5章 5.4.6。process-compass #348)

/**
 * 構成の手戻り率の基準値(百分率)の形: reworkBaseline = { percent: 0〜100 の数値 | null, history: [{ percent, method?, recordedAt, decidedBy, reason }] }。
 * method は基準値の決め方(pre-measurement = 実測前の組織の値 / measured = 実測から。IMPL-1006)。値を置く記録は入口(settings)が必須にする。
 * 構成の検査は、在るなら列挙の値であることだけを確かめる(無い旧い記録は問題にしない。「決め方の記録なし」と表示する)。決め方は L3 の導出に効かせない。
 * 既定値を置かない(根拠が無い)。欄が無い構成・外した構成(percent が null)は「基準値が未設定」であり、登録した変更種別を止める(適用の条件の欠落。ADR-0158)。
 * 効力日は観測の窓と同じ: 記録した日(recordedAt)が評価の日より前の最後の値。同じ日に記録した値は、その日の評価には効かない(遡らない)
 */
export const REWORK_BASELINE_METHODS = ['pre-measurement', 'measured'];
const validBaselinePercent = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;

/** 評価の日 day に効く手戻り率の基準値(百分率)。未設定なら null */
export function reworkBaselineAt(config, day) {
  return reworkBaselineInfo(config, day).percent;
}

/** 評価の日 day に効く基準値と、その値の決め方(method。無い旧い記録は null)、記録した者・日・理由。未設定なら percent が null */
export function reworkBaselineInfo(config, day) {
  const h = Array.isArray(config?.reworkBaseline?.history) ? config.reworkBaseline.history : [];
  let entry = null;
  for (const e of h) {
    if ((e?.percent === null || validBaselinePercent(e?.percent)) && isRealDay(e?.recordedAt) && String(e.recordedAt) < String(day)) entry = e;
  }
  const percent = validBaselinePercent(entry?.percent) ? entry.percent : null;
  const method = percent !== null && REWORK_BASELINE_METHODS.includes(entry?.method) ? entry.method : null;
  return { percent, method, decidedBy: entry?.decidedBy ?? null, recordedAt: entry?.recordedAt ?? null, reason: entry?.reason ?? null };
}

/** 手戻り率の基準値の欄の検査。範囲(0〜100)・決め方 method(在るなら列挙の値)・記名と理由・日付の順・最後の値と percent の一致。欄が無い構成は問題なし(未設定) */
export function reworkBaselineProblems(config) {
  const w = config?.reworkBaseline;
  if (w === undefined || w === null) return [];
  const out = [];
  if (typeof w !== 'object' || Array.isArray(w)) return ['reworkBaseline はオブジェクトで書く'];
  const ok = (v) => v === null || validBaselinePercent(v);
  if (!ok(w.percent)) out.push('percent は 0〜100 の数値(外した状態は null)で書く');
  const h = w.history;
  if (!Array.isArray(h)) {
    out.push('history(値・記録した日・決定した者・理由の履歴)を配列で書く');
    return out;
  }
  let prev = null;
  h.forEach((e, i) => {
    if (!ok(e?.percent) || e?.percent === undefined) out.push(`history[${i}].percent は 0〜100 の数値(外した記録は null)で書く`);
    if (e?.method !== undefined && !REWORK_BASELINE_METHODS.includes(e.method)) out.push(`history[${i}].method は ${REWORK_BASELINE_METHODS.join(' か ')} で書く(基準値の決め方。実測前の組織の値 / 実測から)`);
    if (!isRealDay(e?.recordedAt)) out.push(`history[${i}].recordedAt は実在する日付(YYYY-MM-DD)で書く`);
    else if (prev !== null && String(e.recordedAt) < prev) out.push(`history[${i}].recordedAt が前の記録より前の日付である(日付の順に並べる)`);
    if (isRealDay(e?.recordedAt)) prev = String(e.recordedAt);
    if (typeof e?.decidedBy !== 'string' || !e.decidedBy.trim()) out.push(`history[${i}].decidedBy(決定した者の記名)が無い`);
    else if (aiNameReason(e.decidedBy, { account: true })) out.push(`history[${i}].decidedBy "${e.decidedBy}" は ${aiNameReason(e.decidedBy, { account: true })}。手戻り率の基準値の決定は人が記名する`);
    if (typeof e?.reason !== 'string' || !e.reason.trim()) out.push(`history[${i}].reason(理由)が無い`);
  });
  const last = h.length ? h[h.length - 1]?.percent : null;
  if (ok(w.percent) && w.percent !== (last ?? null)) out.push(`percent(${w.percent})が履歴の最後の値(${last ?? '無し'})と一致しない。値は履歴を経ずに変えられない`);
  return out;
}

/** GitHub Actions の注釈として出す(ローカル実行では素の行として出る) */
export function notice(msg) {
  console.log(`::notice::${msg}`);
}
export function warn(msg) {
  console.log(`::warning::${msg}`);
}
export function fail(msg) {
  console.log(`::error::${msg}`);
}

// ---------------------------------------------------------------- アダプタの対象(標準 第4章 G-5「検査対象が存在しない場合の扱い」。process-compass #363)
//
// 製品のコードの所在は、アダプタの projectDir(リポジトリの直下からの相対のパス。既定は直下)で決める。アダプタのコマンドは
// そこで実行する。秘匿情報の検査(基準7)だけは、所在に依らずリポジトリの直下から全体を検査する(対象なしを認めない)。
// 目印が所在に無く、下の階層にある場合は「対象なし」にしない(実装が存在する段階で対象なしを用いないため)。

/** スタックの系統ごとの目印のファイル(基本名)。preflight.mjs の STACK_MARKERS と同じ形 */
export const TARGET_MARKERS = {
  node: /^package\.json$/,
  python: /^(pyproject\.toml|setup\.py|setup\.cfg|Pipfile|requirements[^/]*\.txt)$/,
  go: /^go\.mod$/,
};
/** 下の階層の目印を探すときに見ない置き場 */
const TARGET_SKIP_DIRS = /(^|\/)(node_modules|\.git|vendor|\.venv|venv|dist|build|target|coverage|evidence|graft)\//;
/** 対象なしを認めない検査(基準7)。所在に依らず、リポジトリの直下で実行する */
export const ALWAYS_PHASES = new Set(['secretScan']);

/** アダプタの系統(目印の種類)。runtime が node・python・go のものはその系統。none・undetermined は null */
export function adapterFamily(adapter) {
  const r = adapter?.runtime;
  return r && Object.hasOwn(TARGET_MARKERS, r) ? r : null;
}

/** アダプタの projectDir を正規化する(直下は '.')。絶対パスと、直下の外を指すパスは例外にする */
export function adapterProjectDir(adapter) {
  const raw = adapter?.projectDir;
  if (raw === undefined || raw === null || String(raw).trim() === '' || String(raw).trim() === '.') return '.';
  const v = String(raw).trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (path.isAbsolute(v) || /^[A-Za-z]:/.test(v) || v.split('/').includes('..')) {
    throw new Error(`アダプタ ${adapter.id} の projectDir "${raw}" は、リポジトリの直下からの相対のパスで書いてください(直下の外は指せません)`);
  }
  return v.replace(/^\.\//, '');
}

/**
 * projectDir が指すディレクトリが無ければ例外にする。書き誤った所在で検査を「対象なし」として通さないため。
 * 目印が直下にあっても同じ(process-compass #363 の突合 X-1)
 */
export function assertProjectDirExists(adapter, root = ROOT) {
  const dir = adapterProjectDir(adapter);
  if (dir === '.') return;
  const abs = path.join(root, dir);
  if (!(fs.existsSync(abs) && fs.statSync(abs).isDirectory())) {
    throw new Error(
      `アダプタ ${adapter.id} の projectDir "${dir}" のディレクトリがありません。製品のコードの所在を書き直してください。` +
        '書き誤った所在で検査を「対象なし」として通さないため、失敗させます(標準 第4章 G-5「検査対象が存在しない場合の扱い」)'
    );
  }
}

/**
 * アダプタの対象の状態。{ present, dir, nested }
 *   present: 所在(projectDir)に目印がある(none は test などのコマンドが書かれている)
 *   dir: 所在(直下は '.')
 *   nested: present が偽のとき、所在の外の下の階層で見つけた目印(追跡しているファイルと、無視されていない未追跡のファイル)
 */
export function targetState(adapter, root = ROOT) {
  const dir = adapterProjectDir(adapter);
  assertProjectDirExists(adapter, root);
  if (adapter.id === 'undetermined') return { present: false, dir, nested: [] };
  if (adapter.id === 'none') {
    // 秘匿情報の検査のコマンドは対象の有無の根拠にしない(対象なしでも実行するため)
    const cmds = Object.entries(adapter.commands ?? {}).filter(([k]) => !ALWAYS_PHASES.has(k));
    return { present: cmds.some(([, c]) => (c ?? '').trim().length > 0), dir, nested: [] };
  }
  const family = adapterFamily(adapter);
  if (!family) return { present: true, dir, nested: [] };
  const re = TARGET_MARKERS[family];
  const abs = path.join(root, dir);
  let present = false;
  try {
    present = fs.readdirSync(abs, { withFileTypes: true }).some((e) => e.isFile() && re.test(e.name));
  } catch {
    present = false;
  }
  if (present) return { present, dir, nested: [] };
  let listed = null;
  try {
    listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
  } catch {
    listed = null;
  }
  const nested = (listed ?? '')
    .split('\0')
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, '/'))
    // 所在の外の目印。所在が直下でなければ、直下の目印も数える(突合 X-1)
    .filter((f) => !TARGET_SKIP_DIRS.test(f) && re.test(f.slice(f.lastIndexOf('/') + 1)))
    .filter((f) => path.posix.dirname(f) !== dir)
    .sort();
  return { present: false, dir, nested };
}

/** アダプタの対象が所在にあるか(targetState の present) */
export function hasTarget(adapter, root = ROOT) {
  return targetState(adapter, root).present;
}

/** 対象が所在に無く、下の階層に目印があるときの失敗の文。無ければ null */
export function nestedTargetProblem(adapter, state) {
  if (state.present || !state.nested.length) return null;
  const where = state.dir === '.' ? 'リポジトリの直下' : `所在 ${state.dir}`;
  const list = `${state.nested.slice(0, 5).join(', ')}${state.nested.length > 5 ? ` ほか ${state.nested.length - 5} 件` : ''}`;
  return (
    `アダプタ ${adapter.id}: ${where}に目印のファイルが無く、所在の外(下の階層、または直下)にあります(${list})。製品のコードがあるため、「対象なし」として通しません。` +
    `adapters/${adapter.id}.json の projectDir に製品のコードの所在(例: "${path.posix.dirname(state.nested[0])}")を書いてください。` +
    'アダプタの変更は統制の設定の変更です(標準 第4章 G-5「検査対象が存在しない場合の扱い」「統制の設定の変更の承認」)'
  );
}

// ---------------------------------------------------------------- 承認と承認した版(標準 第4章 G-6。process-compass #296)
//
// 承認は、承認した差分に対して数える。差分を変える更新の後は数えない。差分が同一であることを機械で確かめられない
// 更新は、差分を変える更新として扱う。ここでは、承認したコミット(レビューの commit)と、取り込んだ PR の先頭のコミットを
// 比べる。異なれば、承認の後に更新があった(差分の同一を確かめていない)として数えない。承認の版が記録に無ければ、
// 確かめられないとして数えない。

/** 承認が取り込んだ版に対するものか。'bound'(同じ版)/ 'stale'(承認の後に更新があった)/ 'unknown'(承認の版を確かめられない) */
export function approvalBinding(review, headOid) {
  // 写しから起こしたレビュー(reviewsOfCopy)は commitId に承認の版を持つ(#321 との統合)
  const oid = review?.commit?.oid ?? review?.commit_id ?? review?.commitId ?? null;
  if (!headOid || !oid) return 'unknown';
  return String(oid).toLowerCase() === String(headOid).toLowerCase() ? 'bound' : 'stale';
}

/**
 * gh がレビューの承認した版(reviews[].commit.oid)を返す最初の版。cli/cli の api/query_builder.go の prReviews の断片が
 * v2.30.0 から commit{oid} を含む(v2.20.0 には無い。2026-10-23 に確かめた。process-compass #296 突合 X-7)
 */
export const GH_MIN_REVIEW_COMMIT = '2.30.0';
/** `gh --version` の出力から版を読む。読めなければ null */
export function parseGhVersion(text) {
  return String(text ?? '').match(/gh version (\d+\.\d+\.\d+)/)?.[1] ?? null;
}
/** 版 v が min より前か。v が null なら null(判定できない) */
export function versionBelow(v, min) {
  if (!v) return null;
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}
/** 承認した版を確かめられない承認(unknown)の原因の文。gh の版が古い・読めない場合に、その旨を返す。問題が無ければ null */
export function unboundCauseText(ghVersion) {
  const below = versionBelow(ghVersion, GH_MIN_REVIEW_COMMIT);
  if (below === false) return null;
  return below === null
    ? `gh の版を読めません。gh ${GH_MIN_REVIEW_COMMIT} より前の gh はレビューの承認した版(commit.oid)を返さず、すべての承認が「確かめられない」になります。gh --version を確かめてください`
    : `gh ${ghVersion} は ${GH_MIN_REVIEW_COMMIT} より前の版で、レビューの承認した版(commit.oid)を返しません。すべての承認が「確かめられない」として数えられません。gh を ${GH_MIN_REVIEW_COMMIT} 以上へ上げてください`;
}

// ---------------------------------------------------------------- アカウント名の確認済みの上書き(#296)
//
// アカウント名が AI を示す語(Devin・Kiro・Cline など)に当たる実在の人のアカウントは、機械の検査では AI と区別できない。
// 名簿の人の accountsConfirmed に書いたアカウントを、人のアカウントとして扱う。ただし、確認は名簿の変更として、
// そのアカウントの本人以外が記名した変化点の記録(changeLog[].accountConfirmations と decidedBy)に限る。
// 本人の記名・AI の名義・記録の無い確認は効かない。[bot] の表記と、ホスティングが bot と返す名義(is_bot)は上書きしない。
// 上書きで数えた承認の件数は、出荷の証跡の集約が保証の開示へ出す。名簿の記載が正しいかは監査の観点6 で確かめる

/** 変化点の記録から、有効なアカウントの確認(本人以外の記名)を引く。キーは accountKey、値は { id, decidedBy, date } */
export function confirmedAccounts(config) {
  const out = new Map();
  for (const e of config?.changeLog ?? []) {
    for (const c of Array.isArray(e?.accountConfirmations) ? e.accountConfirmations : []) {
      const key = accountKey(c?.account);
      if (!key || !c?.id || !e.decidedBy) continue;
      if (aiNameReason(e.decidedBy)) continue;
      const by = personKey(config, e.decidedBy);
      if (!by || by === c.id) continue;
      out.set(key, { id: c.id, decidedBy: e.decidedBy, date: e.date ?? null });
    }
  }
  return out;
}

/**
 * この変化点の記名者によるアカウント名の確認が、記録を足した後の構成で数えられるか(process-compass #434 / ADR-0120 決定1)。
 * 数え方の関数(confirmedAccounts)そのものに、この変化点の記録1件だけを渡して照らす
 */
export function accountConfirmationCounts(config, id, account, decidedBy) {
  if (!decidedBy || !id) return false;
  const v = confirmedAccounts({ ...config, changeLog: [{ decidedBy, accountConfirmations: [{ id, account }] }] }).get(accountKey(account));
  return Boolean(v && v.id === id);
}

/** 名簿の accountsConfirmed のうち、本人以外の記名の記録が無い確認(契約検査が落とす) */
export function accountConfirmationProblems(config) {
  const valid = confirmedAccounts(config);
  const out = [];
  for (const p of config?.people ?? []) {
    for (const a of Array.isArray(p?.accountsConfirmed) ? p.accountsConfirmed : []) {
      const v = valid.get(accountKey(a));
      if (!v || v.id !== p.id) {
        out.push(
          `人の名簿 ${p.name} のアカウント "${a}" の確認(accountsConfirmed)に、本人以外が記名した変化点の記録がありません。` +
            '確認は /process-change(種別 accountable)で、本人以外の決定した者の記名(decidedBy)を付けて行います'
        );
      }
    }
  }
  return out;
}

/**
 * アカウントが AI・bot の名義か。理由を返す(人のアカウントなら null)。bot はホスティングが返す is_bot。
 * 名簿で本人以外が確認したアカウントは、語の一致を上書きする(overridden: true を返す呼び出しは aiAccountCheck)
 */
export function aiAccountCheck(config, login, bot = false) {
  if (bot) return { reason: 'bot の表記を含む(ホスティングの bot)', overridden: false };
  const reason = aiNameReason(login ?? '', { account: true });
  if (!reason) return { reason: null, overridden: false };
  if (/\[bot\]$/i.test(String(login ?? '').trim())) return { reason, overridden: false };
  const key = accountKey(login);
  const person = findPersonByAccount(config, login);
  const listed = Boolean(person) && (Array.isArray(person.accountsConfirmed) ? person.accountsConfirmed : []).some((c) => accountKey(c) === key);
  const v = confirmedAccounts(config).get(key);
  if (listed && v && v.id === person.id) return { reason: null, overridden: true, by: v.decidedBy };
  return { reason, overridden: false };
}

/**
 * 適用の開始のコミット。process.config.json の configured が true になった最初のコミット(標準 第1章 1.10.1)。
 * changeLog は読まずに境を決める(changeLog[0] は切り詰め・書き換えができ、境を後から動かせるため。ADR-0083)。
 * 返す config は、そのコミットの構成。初期化の記録の有無は initRecordProblem で確かめる。
 * 境は、HEAD(既定ブランチ)の第1親の連鎖の上で探す(process-compass #315 / ADR-0085 決定3)。併合した別の履歴の中の
 * configured が true のコミットを境にしない。全履歴を歩くと、併合した別の履歴の古いコミットが先に見つかり、
 * 境が別の履歴へ移る(品質保証の委員の V-4。test-adoption.mjs が再現する)
 */
export function findInitCommit(cwd = ROOT) {
  let hashes = [];
  try {
    hashes = execFileSync('git', ['log', '--first-parent', '--reverse', '--format=%H', '--', 'process.config.json'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .filter(Boolean);
  } catch {
    return null;
  }
  for (const h of hashes) {
    try {
      const c = JSON.parse(execFileSync('git', ['show', `${h}:process.config.json`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
      if (c?.configured === true) return { hash: h, config: c };
    } catch {
      // 読めない版は飛ばす
    }
  }
  return null;
}

// ---------------------------------------------------------------- 構成の形式の版と移行(process-compass #315 / ADR-0085 決定5)
//
// 構成は形式の版(formatVersion)を持つ。schemaVersion(要約値の連鎖の有無)の意味は変えない。
// 欄の無い構成は形式の版 0 として読む。読み込み時に既定値で補うのは、判定の結果が補う前と同じか、より厳しくなる場合に限る
// (版 0 → 1 は欄を足すだけで、判定に効く値を持たない)。緩める向きの補いは置かない。補いが必要な値は、移行の PR で人が確定する。
// 知らない版(この準拠テンプレートが知るより大きい版)の構成は、読まずに失敗にする。黙って通さない(外部の前例はどれも未知の版を拒む)。
// 移行は /process-change の種別 migrate で、版ごとに現行の版への直接の変換を1つずつ持つ(連鎖しない)。
// 移行は、ゲートの状態・席・名簿・閾値などの値を変えない。値を変える必要がある構成(規則の強化で落ちる構成)は、
// 移行の後も契約の検査で落ち、記名を伴う構成の変更(accountable・settings など)で直す。猶予の期間は置かない

/** 現行の形式の版 */
export const FORMAT_VERSION = 1;

/** 構成の形式の版。欄の無い構成は 0 */
export function formatVersionOf(config) {
  return config?.formatVersion === undefined ? 0 : config.formatVersion;
}

/** 版の欄の検査。知らない版(既知より大きい formatVersion・schemaVersion)、整数でない値を問題として返す */
export function versionProblems(config) {
  const out = [];
  const fv = formatVersionOf(config);
  if (!Number.isInteger(fv) || fv < 0) out.push(`formatVersion "${config.formatVersion}" は 0 以上の整数で書きます`);
  else if (fv > FORMAT_VERSION) {
    out.push(
      `構成の形式の版(formatVersion ${fv})は、この準拠テンプレートが知る版(${FORMAT_VERSION})より新しいです。知らない版の構成を読まずに失敗にします。` +
        '構成を生成した版の準拠テンプレートを取り込んでから検査します'
    );
  }
  const sv = config?.schemaVersion ?? 0;
  if (!Number.isInteger(sv) || sv < 0) out.push(`schemaVersion "${config?.schemaVersion}" は 0 以上の整数で書きます`);
  else if (sv > CHAINED_SCHEMA_VERSION) {
    out.push(`構成の schemaVersion ${sv} は、この準拠テンプレートが知る版(${CHAINED_SCHEMA_VERSION})より新しいです。知らない版の構成を読まずに失敗にします`);
  }
  return out;
}

/**
 * 版ごとの、現行の版への直接の変換。キーは移行元の版。各変換は現行の版の構成を返し、値を変えない。
 * 形式の版を上げる更新は、ここへ旧い版ごとの変換を足す(保守者の義務。community/standard-editions の「既存の採用者を落とす変更」)
 */
export const MIGRATIONS = {
  // 版 0 → 1: 形式の版の欄を足す。取り込んだテンプレートの記録(template)は書かない(種別 intake が記名で書く。#315 突合 X-6)
  0: (c) => ({ ...c, formatVersion: FORMAT_VERSION }),
};

/** 移行で変わってよい欄。これ以外の欄が変われば、移行は値を変えている */
export const MIGRATION_FREE_KEYS = ['formatVersion', 'schemaVersion', 'template', 'changeLog'];

/** 構成を現行の形式の版へ移す。変換の無い版・知らない版は例外 */
export function migrateConfig(config) {
  const from = formatVersionOf(config);
  if (from === FORMAT_VERSION) return { ...JSON.parse(JSON.stringify(config)), formatVersion: FORMAT_VERSION };
  const fn = MIGRATIONS[from];
  if (!fn) throw new Error(`形式の版 ${from} から現行の版 ${FORMAT_VERSION} への移行の手段がありません`);
  return fn(JSON.parse(JSON.stringify(config)));
}

/** 移行の前後で値が変わった欄(移行で変わってよい欄を除く) */
export function migrationValueChanges(before, after) {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter((k) => !MIGRATION_FREE_KEYS.includes(k));
  return keys.filter((k) => canonicalJson(before?.[k] ?? null) !== canonicalJson(after?.[k] ?? null));
}

// ---------------------------------------------------------------- 取り込んだ準拠テンプレートの記録(process-compass #315 / ADR-0085 決定6)
//
// 構成の template は、取り込んだ準拠テンプレートのコミット(commit)と、記録の時点の強制層のファイルの要約値(digests)を持つ。
// 書くのは初期化と /process-change の種別 intake(記名の自然人の決定)だけで、手で書かない。種別 migrate は記録し直さない(#315 突合 X-6)。記録は来歴の主張であって、配布したファイルと
// 一致することの証明ではない(要約値も同じリポジトリの中の値であり、改ざんを止めない)。要約値と現在のファイルの不一致は
// 表示に使い、合否に使わない。採用者の正当な書き足し(常駐の規則の前後への追記など)があるため

/**
 * 要約値を記録する強制層のファイル。スキル(手順と禁止の追記)は案件ごとに書き換えないため含める(#315 突合 X-16)。
 * 権限設定(.claude/settings.json)と遮断の定義(.claude/guard.json)も含める。初期化はテーラリングした後の内容で記録し、
 * 取り込み(種別 intake)はその時点のファイルで記録する。権限設定の緩みが乖離として出るようにするため(process-compass #317 /
 * ADR-0087 決定2。ADR-0085 決定6 の要約値の範囲を置き換える)。乖離は表示に使い、合否に使わない
 */
export const ENFORCEMENT_DIGEST_GLOBS = ['.claude/settings.json', '.claude/guard.json', '.claude/hooks/**', '.claude/skills/**', '.github/workflows/**', '.github/rulesets/**', 'scripts/gate/**', 'scripts/init/**', 'scripts/vendor/**', 'adapters/**', '.githooks/**'];

/** 強制層のファイルの要約値。{ 相対パス: SHA-256 }。キーは並べて返す */
export function enforcementDigests(root = ROOT) {
  const out = {};
  const walk = (rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      for (const e of fs.readdirSync(abs).sort()) walk(rel ? `${rel}/${e}` : e);
      return;
    }
    if (ENFORCEMENT_DIGEST_GLOBS.some((g) => matchGlob(g, rel))) out[rel] = sha256(fs.readFileSync(abs));
  };
  for (const top of ['.claude', '.github', '.githooks', 'scripts', 'adapters']) walk(top);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** 要約値へ、書く前の内容の要約値を差し込む。{ 相対パス: 内容 }。範囲外のパスは入れない。キーは並べて返す */
export function enforcementDigestsWith(digests, texts) {
  const out = { ...digests };
  for (const [rel, text] of Object.entries(texts)) {
    if (ENFORCEMENT_DIGEST_GLOBS.some((g) => matchGlob(g, rel))) out[rel] = sha256(Buffer.from(text, 'utf8'));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** テンプレートのコミットの識別の書式(7〜40 桁の16進) */
export const TEMPLATE_COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

/** 取り込みの記録を作る。commit は人が渡す識別(分からなければ null) */
export function templateRecord(commit, root = ROOT, at = null) {
  // kbCommit: 記録の時点の知識ベースの生成元のコミット。従う作業中の版の識別に使う(#315 突合 X-18)
  return { commit: commit ?? null, recordedAt: at, kbCommit: templateImplements(root).commit, digests: enforcementDigests(root) };
}

/**
 * 記録した要約値と現在のファイルの差。{ recorded, changed: [パス], missing: [パス], added: [パス] }。記録が無ければ null。
 * 表示に使い、合否に使わない
 */
export function templateDrift(config, root = ROOT) {
  const rec = config?.template;
  if (!rec || typeof rec !== 'object' || !rec.digests || typeof rec.digests !== 'object') return null;
  const now = enforcementDigests(root);
  const changed = [];
  const missing = [];
  for (const [p, d] of Object.entries(rec.digests)) {
    if (!(p in now)) missing.push(p);
    else if (now[p] !== d) changed.push(p);
  }
  const added = Object.keys(now).filter((p) => !(p in rec.digests));
  return { commit: rec.commit ?? null, recordedAt: rec.recordedAt ?? null, changed, missing, added };
}

/** 準拠テンプレートの検査が実装する本標準の版(複製した知識ベースの source による)。{ edition, basedOn, commit } */
export function templateImplements(root = ROOT) {
  try {
    const kb = JSON.parse(fs.readFileSync(path.join(root, 'scripts/vendor/tailoring-kb.json'), 'utf8'));
    const s = kb.source ?? {};
    return { edition: s.edition ?? null, basedOn: s.basedOn ?? null, commit: typeof s.commit === 'string' ? s.commit : null };
  } catch {
    return { edition: null, basedOn: null, commit: null };
  }
}

// ---------------------------------------------------------------- フックの登録と CODEOWNERS(process-compass #315 / ADR-0085 決定2)

/**
 * テンプレートのフックの登録。既存の .claude/settings.json を持つリポジトリへ持ち込むと、上書きしない複製では既存の側が残り、
 * 登録が黙って外れる(5.8.5 の禁止事項3 の機械の遮断が効かない)。初期化はこの登録を併合し、契約の検査は required の登録を確かめる
 */
export const TEMPLATE_HOOKS = [
  { event: 'PreToolUse', matcher: 'Edit|Write|MultiEdit|NotebookEdit', command: 'node .claude/hooks/guard-write.mjs', timeout: 15, required: true },
  // ホスティングへの書き込みの操作の遮断(抑止の層。標準 第3章 3.5.3、ADR-0107。process-compass #429)。分離ではないため、登録の欠けを契約の不備にしない
  { event: 'PreToolUse', matcher: 'Bash', command: 'node .claude/hooks/guard-bash.mjs', timeout: 15, required: false },
  { event: 'SessionStart', matcher: null, command: 'node scripts/gate/next.mjs --brief', timeout: 15, required: false },
];

/** settings に、フックの登録 h があるか(同じ事象で、コマンドが一致する登録。PreToolUse は書き込みの道具をすべて覆う照合子) */
function hookRegistered(settings, h) {
  const groups = settings?.hooks?.[h.event];
  if (!Array.isArray(groups)) return false;
  return groups.some((g) => {
    const cmds = Array.isArray(g?.hooks) ? g.hooks : [];
    if (!cmds.some((x) => x?.type === 'command' && String(x.command ?? '').trim() === h.command)) return false;
    if (!h.matcher) return true;
    const m = String(g?.matcher ?? '');
    if (m === '' || m === '*') return true;
    return h.matcher.split('|').every((tool) => m.split('|').map((t) => t.trim()).includes(tool));
  });
}

/** 登録の欠け。{ problems: [必須の登録の欠け・読めない設定], missing: [欠けた登録(必須以外を含む)] } */
export function hookRegistrationProblems(settings) {
  const problems = [];
  if (!settings || typeof settings !== 'object') return { problems: ['.claude/settings.json を読めない(無い、または JSON でない)'], missing: TEMPLATE_HOOKS };
  if (settings.disableAllHooks === true) problems.push('.claude/settings.json の disableAllHooks が true です。フックがすべて止まります');
  if (settings.hooks !== undefined && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) problems.push('.claude/settings.json の hooks がオブジェクトでない');
  const missing = TEMPLATE_HOOKS.filter((h) => !hookRegistered(settings, h));
  for (const h of missing.filter((x) => x.required)) problems.push(`.claude/settings.json に、テンプレートのフックの登録(${h.event}: ${h.command})が無い。5.8.5 の禁止事項3 の機械の遮断が効かない`);
  return { problems, missing };
}

/** フックの登録を併合した settings を返す(既存の登録は残し、欠けた登録だけを足す)。元の値は変えない */
export function mergeHookRegistration(settings) {
  const out = JSON.parse(JSON.stringify(settings ?? {}));
  if (!out.hooks || typeof out.hooks !== 'object' || Array.isArray(out.hooks)) out.hooks = {};
  for (const h of TEMPLATE_HOOKS) {
    if (hookRegistered(out, h)) continue;
    if (!Array.isArray(out.hooks[h.event])) out.hooks[h.event] = [];
    out.hooks[h.event].push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command: h.command, timeout: h.timeout }] });
  }
  return out;
}

/** CODEOWNERS の置き場。GitHub は、この順で最初に見つけた1つだけを使う */
export const CODEOWNERS_PLACES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];

/** CODEOWNERS の状態。{ places: [あるファイル], effective: 効くファイル, owner: 雛形の所有者 @OWNER が残る行 } */
export function codeownersState(root = ROOT) {
  const places = CODEOWNERS_PLACES.filter((p) => fs.existsSync(path.join(root, p)));
  const effective = places[0] ?? null;
  const owner = [];
  if (effective) {
    fs.readFileSync(path.join(root, effective), 'utf8')
      .split(/\r?\n/)
      .forEach((l, i) => {
        const body = l.replace(/#.*$/, '').trim();
        if (body && /(^|\s)@OWNER(\s|$)/.test(body)) owner.push(i + 1);
      });
  }
  return { places, effective, owner };
}

// --- IMPL-0738: CL1 以上と規制業は、人の確認の未達を解くまで出荷しない(第8章 テーラリングの表。ADR-0218) ---

/** G-3 の未達の条件(generate-profile.mjs の detectUnmet と、下の導き直しが共有する 1 つの関数)。 */
export function g3UnmetCondition(answers, stack) {
  return stack === 'undetermined' && answers?.['q-biz-phase'] !== 'poc';
}

/** G-3 の未達の記載(detectUnmet が unmet[] へ入れる形と、導き直しの欠落の文が同じ値を使う)。 */
export function g3UnmetEntry() {
  return {
    gate: 'g3',
    label: 'G-3 技術設計判断',
    reason: 'MVP構築（S1以降）フェーズに入っていますが、技術スタックが未確定（undetermined）のままです',
    whyNotAi: '技術スタックの決定および技術設計の判断は、AIに意思決定を委譲することができない極めて重要な設計・技術判断です。',
    compensation: [],
    reviewSourcing: null,
    howToResolve: [
      '技術的な検証（S0探索）を終え、採用する技術スタック（node, python, python-poetry, python-uv, go, none）を決定する',
      '決定したスタックを、/process-change(種別 settings の settings.stack)で構成へ反映する。process.config.json を手で編集しない',
    ],
  };
}

// IMPL-0738: 止める未達の範囲の唯一の所在(第8章 テーラリングの表。ADR-0218)
export const UNMET_SHIP_SCOPE = Object.freeze({
  g2: 'stop', // 価値責任者を置かない委託
  g6: 'stop', // 独立した人の確認者を置けない
  'provisional-cosign': 'stop', // 暫定任命の判定の併記が無い
  g3: 'disclose', // 体制に由来しない。開示の表示にとどめる
});
export const unmetStopsShip = (u) => UNMET_SHIP_SCOPE[u?.gate] !== 'disclose';

/** 開示に出す未達。構成の unmet[] と、回答とスタックから導き直した G-3 の和。CL に依らない */
export function derivedUnmet(config) {
  const out = [...(config?.unmet ?? [])];
  if (g3UnmetCondition(config?.answers ?? {}, config?.adapters?.stack ?? 'none') && !out.some((u) => u.gate === 'g3')) out.push(g3UnmetEntry());
  return out;
}

/** 出荷を止める未達。CL1 以上か規制業のとき、開示の未達のうち止める範囲のものと extra を返す。CL0 で規制業でない案件は空 */
export function unmetShipBlockers(config, { extra = [] } = {}) {
  const a = config?.answers ?? {};
  const applies = ['cl1', 'cl2', 'cl3'].includes(a['q-criticality']) || a['q-quality'] === 'quality-regulated';
  return applies ? [...derivedUnmet(config), ...extra].filter(unmetStopsShip) : [];
}

/** 集約の記載の欠落の文。止まるのは出荷判定(集約の exit 1)で、マージは止めない。 */
export function unmetShipGaps(config, opts = {}) {
  return unmetShipBlockers(config, opts).map((u) =>
    `未達のゲートがあります: ${u.label ?? u.gate}(${u.reason ?? '理由の記録なし'})。CL1 以上の案件と規制業の案件は、人の確認の未達を解くまで出荷しません。` +
      `例外承認は未達を解きません(第8章、第7章 7.3)。解き方: ${(u.howToResolve ?? [])[0] ?? '未達の理由の記録を確かめてください'}`
  );
}
