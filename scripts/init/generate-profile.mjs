// 回答からプロセス構成を導出し、PROCESS-PROFILE.md と process.config.json を書き出す。
//
//   node scripts/init/generate-profile.mjs --answers answers.json [--stack node] [--project-id P-001] [--dry-run]
//
// 体制の変化点を反映するとき(標準 第3章 3.13 / 第8章「再テーラリングの契機」):
//
//   node scripts/init/generate-profile.mjs --change change.json [--dry-run]
//
// change.json の書式は .claude/skills/process-change/SKILL.md にあります。
//
// 開発の基盤(初回の G-5 を通す最小のファイル)だけを作るとき(初期化は自動で作る。スタックを変えた後に使う):
//
//   node scripts/init/generate-profile.mjs --scaffold
//
// 既存の .claude/settings.json へ、テンプレートのフックの登録を併合するとき(既存の登録は残す。構成は書かない。
// 事前点検 scripts/gate/preflight.mjs がフックの登録の欠けで止めたときに使う):
//
//   node scripts/init/generate-profile.mjs --merge-hooks
//
// 初期化は、構成(configured: true)を書く前に事前点検を実行し、止める項目が1つでもあれば構成を書きません。
// 取り込んだ準拠テンプレートのコミットは --template-commit <コミット> で渡します(構成の template.commit。道具だけが書く)。
//
// answers.json の例:
//   {
//     "q-team-size": "size-1-2",
//     "q-biz-phase": "poc",
//     "q-quality": "quality-standard",
//     "q-criticality": "cl0",
//     "q-dev-form": "inhouse",
//     "q-external-reviewer": "reviewer-no",
//     "q-existing-gates": "gates-none",
//     "q-ai-constraint": "ai-free"
//   }
//
// 依存パッケージなし。Node 22 以上で動く。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, visibleQuestions } from '../vendor/tailoring-engine.mjs';
import { g3UnmetCondition, g3UnmetEntry, DEFAULT_MAX_CHANGED_LINES, DEFAULT_MAX_CHANGED_FILES } from '../gate/config.mjs';
import { readPolicy, discouragedPairings, discouragedText, discouragedUnrecorded } from '../gate/org-assurance.mjs';
import { enforcementComplete, CHANGE_TYPE_ENFORCEMENT, REWORK_BASELINE_METHODS } from '../gate/config.mjs';
import { DETECTION_UNVERIFIED, safetyPartStop, autonomyCap, capRefusal, levelRank, l3ScopeIds, capFromAnswers } from '../gate/autonomy.mjs';
import { minSampleOf, definedValue } from '../gate/detection-values.mjs';
const minSampleText = (config) => (minSampleOf(config) === null ? '最小標本数は未定義(検知は働かない)' : `最小標本数 ${minSampleOf(config)} 件`);
import { provisionalLicenseProblems } from '../gate/license-allowlist.mjs';
import { preflight, printPreflight, preflightRecord } from '../gate/preflight.mjs';
import { recordsBranchNotice } from '../gate/records.mjs';
import { reductionProblems, readF2Q1, readF2Q1Text } from '../gate/cl-judgment.mjs';
import {
  isFilledValue,
  reviewersRequiredOf,
  approvalByCorePaths,
  approvalByPreRead,
  corePathsOf,
  trackedFiles,
  unmatchedCoreText,
  SEAT_CEILING,
  MODE_LABEL,
  CHANGE_KINDS,
  KIND_NOTE,
  OUTAGE_HANDLING,
  FORMAT_VERSION,
  formatVersionOf,
  versionProblems,
  migrateConfig,
  migrationValueChanges,
  templateRecord,
  templateDrift,
  TEMPLATE_COMMIT_PATTERN,
  hookRegistrationProblems,
  mergeHookRegistration,
  enforcementDigestsWith,
  DIRECTION_LABEL,
  directionLabel,
  rowKindsSummary,
  modeRank,
  performerKey,
  qualificationProblems,
  readGateRecords,
  personKey,
  shippingSeparatedFromDevLine,
  personName,
  nameProblems,
  namingProblems,
  agreementProblems,
  PERSON_KEYS,
  headcountProblems,
  allowedDeciders,
  ruleDeciderProblems,
  ruleApprovalProblems,
  RULE_APPROVER_SEAT,
  belowMinimumStaffing,
  nameOverrides,
  nameConfirmationState,
  confirmedNames,
  insiderCount,
  delegationRuleProblems,
  ruleChangeDirection,
  findPerson,
  aiNameReason,
  structureDeciderSeat,
  structureDeciderLabel,
  approvalRoleOf,
  APPROVAL_ROLE_KEYS,
  DEFAULT_STRUCTURE_DECIDER,
  qualificationAuthorityProblems,
  recordSignerContext,
  nameConfirmationCount,
  accountConfirmationCounts,
  laterSignerChecks,
  aiNameBlocked,
  changeTypeProblems,
  protectedPathsProblems,
  delegationSamplingProblems,
  CHAINED_SCHEMA_VERSION,
  configDigest,
  chainProblems,
  sealChangeLog,
  pendingNotices,
  outagePeriods,
  SEAT_MODES,
  localIso,
  localDay,
  isRealDay,
  isAppointer,
  SHIPPING_BUSINESS_SEPARATION,
  g6Established,
  NEVER_DELEGATED,
  matchGlob,
  SIGNED_DIRECTIONS,
  answersRosterProblems,
  resolveSigner,
  accountKey,
  accountLoginOf,
  accountIdOf,
  EDITION_PATTERN,
  END_REASONS,
  WORKING_DRAFT,
  standardEdition,
  applicationEnd,
  claimStatus,
  classifyDeviations,
  deviationCategory,
  performerAccountOf,
  performerAccountStates,
  performerAccountProblems,
  PERFORMER_ACCOUNT_KINDS,
  PERFORMER_ACCOUNT_LABEL,
  canonicalJson as canonicalJsonOf,
  detectionFilled,
  detectionComplete,
} from '../gate/config.mjs';

/** 隔離の既定の宛先。テンプレート自身の手順(npx による検査器の取得・gh)が通信する宛先だけ(IMPL-0506)。社内レジストリなどは採用者が足す */
export const SANDBOX_DEFAULT_DOMAINS = ['registry.npmjs.org', 'github.com', 'api.github.com'];

const normName = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

/** 名簿の行の種別の表記(変化点の差分に出す) */
const rosterTag = (x) => (x.appointer === true ? '(組織上の任命権者)' : x.external ? '(外部の確認者)' : '');
/** アカウントの並びを比べるためのキー(配列、または変更記録の「a, b」の文字列。大文字と小文字・並び順を区別しない) */
const accountSetKey = (v) =>
  (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((a) => accountKey(typeof a === 'string' ? a.replace(/\(#\d+\)\s*$/, '') : a))
    .filter(Boolean)
    .sort()
    .join(', ');
/**
 * 名簿のアカウントの表示。数値の識別子があれば `login(#id)`。識別子を足す・変えることは、
 * アカウントの表記の変更として変化点の記録(rosterEdits)に残り、決定者の記名を要する
 */
const accountText = (a) => {
  const login = accountLoginOf(a);
  const id = accountIdOf(a);
  return id !== null ? `${login}(#${id})` : login;
};

/**
 * 名簿の行を、名簿へ足したときの氏名とアカウント(K74)。変更記録の表記の変更(rosterEdits)を新しい順に
 * 戻し、その行の追加の記録(差分「人の名簿: 追加 …」)に当たったところで止める。同じ id を消して足し直した
 * 行は、足し直したときの値になる。変更記録に表記の変更が残っていない旧い構成では、残っている範囲で戻す
 */
export function rosterOrigin(config, row) {
  let name = row.name;
  let accounts = accountSetKey(row.accounts);
  const log = Array.isArray(config.changeLog) ? config.changeLog : [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i] ?? {};
    for (const x of e.rosterEdits ?? []) {
      if (x?.id !== row.id) continue;
      if (x.field === 'name' && normName(x.to) === normName(name)) name = x.from;
      if (x.field === 'accounts' && accountSetKey(x.to) === accounts) accounts = accountSetKey(x.from);
    }
    const added = new Set(['', '(組織上の任命権者)', '(外部の確認者)'].map((t) => `人の名簿: 追加 ${name}${t}`));
    if ((e.diff ?? []).some((l) => added.has(String(l)))) break;
  }
  return { name, accounts };
}

/** 名簿の表記の変更1件の表示(変化点の記録・D-0 の改訂履歴・品質レポートの項目7) */
export function rosterEditText(x) {
  return (
    `${x.id} の${x.field === 'name' ? '氏名' : 'アカウント'} ${x.from ?? '未記入'} → ${x.to ?? '未記入'}` +
    (x.seats?.length ? `(席の責任者の行: ${x.seats.join('・')})` : '') +
    (x.selfIdAddition ? '(本人の記名による数値の識別子の追加。1名の体制)' : '')
  );
}
/** 即時通知の通知先が1つも定まらない場合に、通知先の欄へ記録する値(K70 / 第3章 3.13.6) */
const NO_NOTICE_TARGET = '通知先なし(出荷判定者の席・前任者・D-0 表1 の決定者・品質保証部門の通知先がいずれも無い)';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** アダプタが変更の範囲のカバレッジを測れるか(行単位の被覆の置き場 coverageDetail を持つか) */
function adapterMeasuresChanged(stack) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters', `${stack}.json`), 'utf8'));
    return typeof a.coverageDetail === 'string' && a.coverageDetail.length > 0;
  } catch {
    return false;
  }
}
const KB = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/vendor/tailoring-kb.json'), 'utf8'));

/** engine のゲート id → 構成ファイルの短縮キー */
const GATE_KEY = Object.fromEntries(KB.gates.map((g) => [g.id, g.label.replace('-', '').toLowerCase()]));
const GATE_BY_KEY = Object.fromEntries(KB.gates.map((g) => [GATE_KEY[g.id], g]));

/**
 * D-0 体制図の版を読む。実行主体のロール宣言が体制図の改訂に追随しているかを
 * 機械的に検査するための基準点になる。D-0 は G-1 の前提条件であり、
 * 初期化の時点では存在しないことがある。その場合は null を返す。
 */
function readD0Version() {
  const file = path.join(ROOT, 'docs/D-0-governance.md');
  if (!fs.existsSync(file)) return null;
  const m = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m?.[1].match(/^version:\s*(.+)$/m)?.[1].trim().replace(/^["']|["']$/g, '') ?? null;
}

/** D-0 の版の形式。N.N に限る(1.0.0・v1.1・全角数字は、前後を比べられないため受け付けない。K75) */
export const D0_VERSION_FORMAT = /^\d+\.\d+$/;

/** どの構成でも省略できないゲート(附属書A / 第2章 2.5) */
const NEVER_OMITTABLE = new Set(['g4', 'g5']);

/** 判定を実施する状態か(簡略化も実施に含む) */
const isActiveState = (s) => s === 'required' || s === 'simplified';


/** deviations[] の1件の呼び名。閉じた列挙の逸脱(D-1)か、列挙に無い離脱か(標準 第1章 1.10.2) */
const deviationTerm = (d) => (deviationCategory(d) === 'listed' ? '逸脱' : '列挙に無い離脱');

const ROLES_URL = 'https://takenori-kusaka.github.io/process-compass/phase4-process-design/roles-responsibilities/';

/**
 * カバレッジの下限の由来の表示(標準 第4章 G-5)。
 * 「較正により変更」は、由来が較正の場合だけに出す。代償措置の値と由来の分からない値を、較正と表示しない
 */
export function coverageOriginNote(ci) {
  const value = ci?.coverageThreshold;
  const derived = ci?.derivedCoverageThreshold;
  const origin = ci?.coverageOrigin;
  if (origin === 'compensation') {
    return `(未達の代償措置。基準値は ${ci.coverageBaseline}%。未達を解く変化点の差分に、基準値へ戻す行が出る)`;
  }
  if (origin === 'calibrated') {
    return derived != null && derived !== value ? `(標準の導出値は ${derived}%。較正により変更)` : '(較正した値)';
  }
  if (derived == null || derived === value) return '';
  if (origin === 'derived') return `(標準の導出値は ${derived}%。導出値が下がった後も下げていない。下げるのは記名の決定)`;
  // 由来の欄の無い旧い構成(unknown を含む)
  return `(由来の記録が無い。標準の導出値は ${derived}%。戻すかは記名で決める)`;
}

/**
 * 取り込み(種別 intake)で出す、再導出すると緩める向きの差分になる値の案内(標準 community/standard-editions.md
 * 「再導出すると緩める向きの差分になる変更を出すとき」)。
 * 値は変えない。緩める向きの適用は、採用者の記名を伴う構成の変更だけで行う
 */
export function relaxationNotices(config) {
  const out = [];
  const ci = config?.ci ?? {};
  if (typeof ci.coverageThreshold === 'number' && (ci.coverageOrigin === undefined || ci.coverageOrigin === 'unknown')) {
    // 代償措置の印の付いた強化を除いて導く(回答を評価できない構成は、既定の 80 を候補にする)
    const ruleDerived = baseCiStrengthened(config.answers ?? {}) ? 90 : 80;
    const unmetComp = (config.unmet ?? []).some((u) => (u.compensation ?? []).includes('ci-strict'));
    const candidate = unmetComp ? Math.max(ruleDerived, 90) : ruleDerived;
    if (ci.coverageThreshold > candidate) {
      out.push(
        `カバレッジの下限 ${ci.coverageThreshold}% は、由来(導出・代償措置・較正)の記録が無い。戻す候補は ${candidate}%(${unmetComp ? '未達の代償措置の間の値' : '標準の導出値'})である。` +
          '未達の代償措置で上がった値なら、未達が解けた後は戻せる。戻すかは採用者が記名で決める(/process-change の種別 settings で ci.coverageThreshold に "derived"、または較正した値として数値を書く)。黙って下げない'
      );
    }
  }
  if (config?.ruleset === 'regulated' && (config.review?.reviewerCount ?? 0) < 2) {
    out.push(
      `ブランチ保護 regulated(承認 2)は、構成の承認者 ${config.review?.reviewerCount ?? 0} 名を上回る。CL2 の承認者は1名であり、現行のテンプレートは承認 1 のルールセット safety を導く。` +
        'このままでも不適合ではない。2件目の承認は、保証の主張に数えない。safety へ移るなら、/process-change の種別 settings の空の入力で再導出し、緩める向きの差分(ブランチ保護 regulated → safety)を決定者が記名する'
    );
  }
  return out;
}

/**
 * 代償措置の印(compensation: true)の付いた調整を除いて評価したとき、G-5(g-ci)が強化されるか。
 * カバレッジの下限の基準値(導出)は、代償措置を除いた規則から導く
 */
export function baseCiStrengthened(answers, kb = KB) {
  const base = { ...kb, rules: (kb.rules ?? []).map((r) => ({ ...r, adjustments: (r.adjustments ?? []).filter((a) => a.compensation !== true) })) };
  try {
    return evaluate(base, answers ?? {}).profile['gate:g-ci']?.state === 'strengthen';
  } catch {
    return false;
  }
}

/**
 * 未適用の厳格化(標準 第8章「再実行の時点と向き」)。
 * 構成は /process-change でしか変えられないため、知識ベースを取り込んでも既存の構成は書き換わらない。
 * 現行の規則で再導出すると厳しくなるゲートの差を、適用されるまで表示し続ける。構成は書き換えない(AI が書き換えない)。
 * 安全重要度 CL1 以上で G-6・G-7 が規則より緩いまま残る差は blocking(出荷の証跡の集約が欠落として数える。
 * CL1 以上は未達のまま出荷しない)
 */
export function pendingTightenings(config) {
  if (!config?.answers || !config?.gates || config.configured === false) return [];
  let result;
  try {
    result = evaluate(KB, config.answers);
  } catch {
    return [];
  }
  const cl1 = ['cl1', 'cl2', 'cl3'].includes(config.answers['q-criticality']);
  const out = [];
  for (const g of KB.gates) {
    const key = GATE_KEY[g.id];
    const cur = config.gates[key];
    // 未達は体制の表示であり、規則の状態と比べない(未達の CL1 以上は、別に出荷できない状態として扱う)
    if (!cur?.state || cur.state === 'unmet') continue;
    const p = result.profile[`gate:${g.id}`];
    let rule = toGateState(p?.state);
    if (NEVER_OMITTABLE.has(key) && rule !== 'required' && rule !== 'simplified') rule = 'required';
    const blocking = cl1 && (key === 'g6' || key === 'g7');
    const label = `${g.label} ${g.name}`;
    const tail = '。/process-change の種別 settings の空の入力で再導出して適用する(厳しくする向きのため記名は要らない)。適用されるまで表示し続ける' +
      (blocking ? '。安全重要度 CL1 以上のため、適用されるまで出荷の証跡の集約が欠落として数える(未達のまま出荷しない)' : '');
    if (gateRank(cur.state) < gateRank(rule)) {
      out.push({ gate: key, from: cur.state, to: rule, blocking, text: `未適用の厳格化: ${label} は構成で ${cur.state}、現行の規則の再導出では ${rule}${tail}` });
    } else if (key === 'g6' && rule === 'required' && cur.params?.scope === 'core-only' && p?.params?.scope !== 'core-only') {
      out.push({ gate: key, from: 'core-only', to: p?.params?.scope ?? 'all', blocking, text: `未適用の厳格化: ${label} の範囲は構成でコア機能に限るが、現行の規則の再導出では全変更${tail}` });
    }
  }
  return out;
}

/**
 * 構成の回答から、あるゲートの設定(param)を決めた規則の注記だけを返す(保証の開示の項目2 の理由)。
 * 構成の why はゲートの全注記を持つため、範囲の限定の理由として読ませる行に、別の設定の注記が混ざらないようにする
 */
export function paramNotes(config, gateKey, param) {
  if (!config?.answers) return [];
  let result;
  try {
    result = evaluate(KB, config.answers);
  } catch {
    return [];
  }
  const id = Object.entries(GATE_KEY).find(([, k]) => k === gateKey)?.[0];
  return result.trace
    .filter((e) => e.status === 'applied' && e.action === 'set' && e.param === param && e.target?.type === 'gate' && e.target?.id === id)
    .map((e) => e.note)
    .filter(Boolean);
}

/** engine の state → 構成ファイルのゲート状態 */
function toGateState(state) {
  if (!state || state === 'standard' || state === 'strengthen') return 'required';
  if (state === 'simplify') return 'simplified';
  if (state === 'omit') return 'omitted';
  if (state.startsWith('merged-into:')) {
    const target = state.slice('merged-into:'.length);
    return `merged-into-${GATE_KEY[target] ?? target}`;
  }
  return 'required';
}

function readAnswers(argv) {
  const i = argv.indexOf('--answers');
  if (i < 0) throw new Error('--answers <file> が必要です');
  const raw = JSON.parse(fs.readFileSync(argv[i + 1], 'utf8'));
  return raw.answers ?? raw;
}

/**
 * 初期化の問い「AI に GitHub を操作させるとき、どのアカウントで動かすか」の回答(標準 第3章 3.5.3 要求事項1。/
 * IMPL-0428)。回答ファイルの performerAccount(回答を answers で包む形では answers と同じ階層、包まない形では設問と同じ階層)。
 *   { "kind": "dedicated", "account": { "login": "...", "id": 数値 } }  AI 専用のアカウント・アプリ(login と id は人が書く)
 *   { "kind": "shared" }                                                 自分たちのアカウント(名簿が空のため、相手は席の責任者から補う)
 *   "undecided" または null                                              まだ決めていない(未申告)
 * 問いの回答が無ければ undefined(未申告として扱い、その旨を出す)
 */
export function initPerformerAccountOf(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  if (raw.answers && typeof raw.answers === 'object') return raw.performerAccount;
  return raw.performerAccount;
}

/** 初期化の名義の回答の問題(拒否の理由)。名簿は初期化では空のため、共有の相手(person)は書けない */
export function initPerformerAccountProblems(v) {
  if (v === undefined || v === null || v === 'undecided') return [];
  if (typeof v !== 'object' || Array.isArray(v)) return ['performerAccount は { "kind": "dedicated", "account": { "login": "...", "id": 数値 } }、{ "kind": "shared" }、"undecided" のいずれかで書きます'];
  if (v.kind === 'shared' && v.person !== undefined) return ['初期化では人の名簿が空のため、共有の相手(person)を書けません。{ "kind": "shared" } とし、名簿を記入した後に /process-change(種別 performer)で person を書きます'];
  return performerAccountProblems({ people: [], seats: [{ role: 'init', name: '初期化の回答', performerAccount: v }] }).problems;
}

function arg(argv, name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
}

function labelOf(qid, oid) {
  const q = KB.questions.find((x) => x.id === qid);
  const o = q?.options.find((x) => x.id === oid);
  return o ? o.label : oid;
}

/**
 * 不変条件の検査。テーラリングで外してはならない条件に触れる回答を拒否する。
 * 標準の禁止事項(第8章)と constraints.yaml に対応する。
 */
export function checkConstraints(answers, { reflectBelowMinimum = false } = {}) {
  const errors = [];
  // 設定済みの構成で最小体制を割った場合は、拒否せず、出荷できない状態として反映する
  if (reflectBelowMinimum && belowMinimumStaffing(answers)) {
    if (['cl2', 'cl3'].includes(answers['q-criticality']) && answers['q-ai-constraint'] === 'ai-unavailable') {
      errors.push('AI を利用しない構成では、本テンプレートの前提が成立しません。');
    }
    return errors;
  }
  const size = answers['q-team-size'];
  const cl = answers['q-criticality'];
  const quality = answers['q-quality'];

  if (size === 'size-1-2' && ['cl1', 'cl2', 'cl3'].includes(cl)) {
    errors.push(
      `安全重要度 ${cl.toUpperCase()} を 1〜2名の体制で扱えません。危害の深刻度は体制の都合で下がりません(第8章 軸E)。\n` +
        '    選択肢は3つです。\n' +
        '      1. 設計を変えて危害の帰結そのものを下げる(例: 物理削除を取り消し可能な方式へ変える)。\n' +
        '         区分が実際に下がった場合に限り、下げた区分で回答し直せます。次の記録が必要です。\n' +
        '           - 低減の前後の区分と根拠となる設計(CL2 以上は安全リスクアセスメント、CL1 以下は ADR)\n' +
        '           - 設計上の制約を、該当機能の受入基準へ必須制約として書き込む\n' +
        '           - 採らなかった選択肢(体制の確保・機能の非実施)とその理由を ADR へ含める\n' +
        '         人体への危害・外部へ出た情報・確定した取引は、この経路で下げられません。\n' +
        '      2. 外部の評価者を含めて体制を確保する。\n' +
        '      3. 当該の機能を実施しない。\n' +
        '    記録を伴わない引き下げは、回答の書き換えです。'
    );
  }
  if (size === 'size-1-2' && quality === 'quality-regulated') {
    errors.push(
      '規制業では判定の時点そのものが監査要件になるため、1〜2名の体制で成立しません(第8章 軸A)。'
    );
  }
  if (['cl2', 'cl3'].includes(cl) && answers['q-ai-constraint'] === 'ai-unavailable') {
    errors.push('AI を利用しない構成では、本テンプレートの前提が成立しません。');
  }
  return errors;
}

/**
 * 未達(unmet)の判定。
 *
 * 独立レビュー(G-6)は、作成を指示した本人以外が挙動を確認することを求める。
 * 独立は人の単位で定義するため、2名体制では作成を指示していない側の確認で成立する。
 * 1〜2名で、作成を指示した本人以外の確認者がいない場合、この条件を満たす構成が存在しない。
 * 標準は AI の確認を独立した人の確認に数えないため、省略ではなく未達として扱う。
 */
export function detectUnmet(answers, gates, stack, { reviewerIsAuthor = null, soleAuthor = null, seatBlank = null } = {}) {
  const unmet = [];
  const small = answers['q-team-size'] === 'size-1-2';
  const noReviewer = small && answers['q-external-reviewer'] === 'reviewer-no';
  // 確認者を置けるかどうかは、人の名簿と席から導く。設問への回答は判定の根拠にしない(標準 第4章 G-6)。
  // 未達は体制の表示であり、事業ステージで変わらない。G-6 を省略する構成(S0)にも当てる(同 決定2)。
  // 「いない」と回答して省略になった構成は、従来どおり未達にする(byAnswer)。この構成で席へ別の人を記入する変更は、
  // 回答と名簿の矛盾として拒否される(answersRosterProblems)ので、受け付けた構成では回答と名簿が食い違わない
  const state = gates.g6.state;
  const counts = isActiveState(state) || state === 'omitted';
  const byAnswer = noReviewer && state === 'omitted';
  // 確認者がいると回答していても、独立レビュアの席の責任者が開発者の席と同一人物なら、
  // 1〜2名の体制では確認者がいないことが確定する。人の離脱で生じた場合も、決定を待たずに
  // 未達として反映する(第3章 3.13.3)
  const sameReviewer = small && !byAnswer && reviewerIsAuthor && counts;
  // 名簿に、開発者の席の責任者のほかに人がいない(外部の確認者も含めて)。独立レビュアの席を空けたままでも、
  // 確認者を置けないことが確定する
  const noConfirmer = small && !byAnswer && !sameReviewer && soleAuthor && counts;
  // 開発者の席または独立レビュアの席の責任者が未記入で、確認者を名簿と席から確かめられない。未記入のあいだは未達の側へ倒す
  const unshown = small && !byAnswer && !sameReviewer && !noConfirmer && Boolean(seatBlank) && counts;
  // 回答が「いる」のまま、名簿と席からは確認者を確かめられない(回答と名簿の食い違い)。拒否はせず、未達の理由に出す
  const answerNote =
    (sameReviewer || noConfirmer || unshown) && answers['q-external-reviewer'] === 'reviewer-yes'
      ? '。設問への回答は「確認者がいる」(q-external-reviewer: reviewer-yes)だが、回答は判定の根拠にしない'
      : '';

  if (byAnswer || sameReviewer || noConfirmer || unshown) {
    gates.g6.state = 'unmet';
    unmet.push({
      gate: 'g6',
      label: 'G-6 独立レビュー',
      reason:
        (sameReviewer
          ? `作成を指示した本人以外が挙動を確認する条件を満たす構成が存在しない(独立レビュアの席の責任者が、開発者の席の責任者と同一人物: ${reviewerIsAuthor})`
          : noConfirmer
            ? `作成を指示した本人以外が挙動を確認する条件を満たす構成が存在しない(人の名簿に、開発者の席の責任者(${soleAuthor})のほかに確認できる人がいない)`
            : unshown
              ? `作成を指示した本人以外が挙動を確認する構成を、人の名簿と席から確かめられない(${seatBlank}の席の責任者が未記入。別の人が記入されるまで未達として表示する)`
              : '作成を指示した本人以外が挙動を確認する条件を満たす構成が存在しない(最小体制3名未満、かつ作成を指示した本人以外の確認者がいない)') + answerNote,
      whyNotAi:
        '独立は責任者(人)の単位で定義する。責任者が同一人物なら、AI を何体に分けても、モデルの系統を変えても独立は成立しない。AI の確認は検出の層であり、判定に数えない。生成物の確認を生成器へ委ねる構成は自動化バイアスによって見落としを増やす',
      compensation: ['ci-strict', 'post-release-audit'],
      reviewSourcing: null,
      source: '第8章(未達と省略の区別)',
      sourceUrl: 'https://takenori-kusaka.github.io/process-compass/phase4-process-design/tailoring-guide/',
      howToResolve: [
        ...(unshown
          ? ['確認できる人がいるなら、/process-change(種別 accountable)で人の名簿へ記入し、開発者の席と独立レビュアの席の責任者を別の人にする。設問への回答だけでは、確認者を置いたことにならない']
          : []),
        '2名体制では、作成を指示していない側の人が確認する(相手も作成の指示に関与した変更は除く)',
        'リポジトリを公開し、コミュニティのレビューを受ける',
        '他の個人開発者と相互レビューの取り決めをする',
        '有償のコードレビューを利用する',
        '確認者を置けたら、/process-change で変化点として反映する(確認者は人の名簿 people[] へ記入する)',
      ],
    });
  }

  if (g3UnmetCondition(answers, stack)) {
    if (gates.g3) gates.g3.state = 'unmet';
    unmet.push(g3UnmetEntry());
  }
  return unmet;
}

/**
 * 代償措置つきの逸脱(deviation)の判定。
 *
 * 未達(unmet)と区別する。未達はゲートの目的を達成する構成が存在しない状態を指す。
 * 逸脱(第1章 1.10.2 の閉じた列挙。いまは D-1 の G-7 の兼務だけ)は、
 * 判定を実施したうえで、代償措置つきで属性(独立性など)を欠く状態を指す。
 * 出荷判定(G-7)は、1〜2名の体制では価値責任者が兼ねる構成になる。判定と突合は
 * 単独で実行できるため未達ではないが、開発ラインからの独立は失われる(第3章 3.5.2)。
 * 簡略化して適用する構成(simplified)でも判定は実施するため、逸脱として記録する。
 */
export function detectDeviations(answers, gates, { seats = [], people = [] } = {}) {
  const deviations = [];

  // G-7 を判定する席(value-owner-merged では価値責任者の席)の責任者が、開発者・独立レビュアの席の責任者と別の名簿の人だと席の割り当てで確かめられたときは、
  // 兼ねていないので D-1 を出さない。未割当・名簿が空・識別できないときは出す(IMPL-0988)
  const separated = shippingSeparatedFromDevLine({ seats, people }, 'value-owner'); // value-owner-merged では G-7 を判定する席は価値責任者の席
  if (gates.g7?.params?.approverMode === 'value-owner-merged' && isActiveState(gates.g7.state) && !separated) {
    deviations.push({
      gate: 'g7',
      category: 'listed',
      label: 'G-7 出荷判定',
      rule: '開発ライン × 出荷判定者(同一案件)の兼務の禁止(第3章 3.5)',
      reason:
        '3名未満の体制では、開発ラインから独立した出荷判定者を置けない。判定と基準の突合は単独で実行できるため未達ではないが、判定者の独立性は失われる',
      compensation: [
        'G-7 の判定記録を必須とし、基準の各項目との突合を記録に残す',
        'リリース後の抜き取り確認を定常作業として置く',
        '兼務の事実と代償措置を D-0 体制図へ明記する',
      ],
      resolveWhen: '体制が3名以上になり、開発ラインの外から出荷判定者を置けるようになった時点',
      source: '第3章 3.5.2',
      sourceUrl: ROLES_URL,
    });
  }
  return deviations;
}

/**
 * ロールの構成を導出する。
 *
 * 役割の割り当てを人へ書いただけでは実行主体に届かないため、判定してよいゲートと
 * 担ってはならない工程を機械可読の形で出す(標準 第3章 3.5.3)。
 * 「担ってはならない工程」は知識ベースの兼務禁止表(separations)から**導出する**。
 * 手で書かせる欄にしない。
 */
export function buildRoles(gates, separations = KB.separations ?? [], { g7JudgeSeparated = false } = {}) {
  const gateKeyById = Object.fromEntries(KB.gates.map((g) => [g.id, GATE_KEY[g.id]]));
  const owner = {};
  const notes = {};
  for (const g of KB.gates) {
    if (g.approverRole) (owner[g.approverRole] ??= []).push(GATE_KEY[g.id]);
  }

  // 出荷判定者の兼務(3名未満の例外)。判定者が価値責任者へ移ることを構成へ反映する。
  // 反映しないと、体制図の兼務不可と構成の導出が衝突したまま可視化されない(第3章 3.5.2)
  if (gates.g7?.params?.approverMode === 'value-owner-merged') {
    owner['qa-gatekeeper'] = (owner['qa-gatekeeper'] ?? []).filter((k) => k !== 'g7');
    (owner['value-owner'] ??= []).push('g7');
    // 判定する席の責任者が開発者・独立レビュアの席の責任者と別の名簿の人と確かめられたときは、逸脱と言わない(D-1 と同じ判定。IMPL-0988)
    notes['value-owner'] = g7JudgeSeparated
      ? ['G-7 を判定する(責任者が開発者の席・独立レビュアの席の責任者とは別の人であることを、席の割り当てで確かめた。逸脱ではない)']
      : ['G-7 を兼務する(代償措置つきの逸脱。判定記録と抜き取り確認を要する)'];
    notes['qa-gatekeeper'] = g7JudgeSeparated
      ? ['判定は価値責任者の席が担う。判定する席は開発ラインから分離できている']
      : ['この構成では分離できていない。判定は価値責任者が兼ねる'];
  }

  const isActive = (key) => {
    const s = gates[key]?.state;
    return s === 'required' || s === 'simplified' || String(s ?? '').startsWith('merged-into-');
  };

  return (KB.roles ?? []).map((r) => {
    const owned = owner[r.id] ?? [];
    const pairs = separations.filter((s) => (s.roles ?? []).includes(r.id));

    // 相手方が判定するゲート。このロールは判定者になれない
    const mustNotJudge = [];
    for (const s of pairs) {
      const key = s.gate ? gateKeyById[s.gate] : null;
      if (key && !owned.includes(key)) mustNotJudge.push(key);
    }
    // AI はどのゲートの判定者にもなれない(第5章 役割境界。提案はするが承認しない)
    if (r.id === 'ai-agent') mustNotJudge.push(...KB.gates.map((g) => GATE_KEY[g.id]));

    return {
      id: r.id,
      name: r.name,
      responsibility: r.responsibility,
      source: r.source ?? null,
      gatesOwned: owned.filter(isActive),
      gatesUnmet: owned.filter((k) => gates[k]?.state === 'unmet'),
      mustNotAlso: pairs.map((s) => ({
        separationId: s.id,
        role: (s.roles ?? []).find((x) => x !== r.id) ?? null,
        scope: s.scope,
        reason: s.reason,
        exception: s.exception ?? 'none',
      })),
      mustNotJudge,
      notes: notes[r.id] ?? [],
    };
  });
}

/**
 * 席(ロール)ごとの責任者・担い手・運用形態を導出する(標準 第5章 5.5)。
 *
 * 席は体制が変わっても変わらない。変わるのは責任者と担い手であり、再生成のたびに
 * 既存の記入を引き継ぐ。AI は担い手であって席ではないため、席の一覧に入れない。
 * 運用形態(mode)は上限の宣言であり、変更ごとのリスク区分の判定がそれを下げる。
 */
export function buildSeats(prevSeats = []) {
  const prev = Object.fromEntries((prevSeats ?? []).map((s) => [s.role, s]));
  return (KB.roles ?? [])
    .filter((r) => r.id !== 'ai-agent')
    .map((r) => {
      const p = prev[r.id] ?? {};
      const ceiling = SEAT_CEILING[r.id] ?? 'delegated';
      return {
        role: r.id,
        name: r.name,
        accountable: p.accountable ?? null,
        mode: p.mode ?? (ceiling === 'human' ? 'human' : 'collab'),
        modeCeiling: ceiling,
        delegable: ceiling === 'delegated',
        performer: p.performer ?? null,
        // AI の担い手の名義(標準 第3章 3.5.3)。担い手の識別(performer)に含めない。
        // 無記入は未申告(担い手を宣言した席では、席の責任者と共有として扱う)。鍵は申告した席にだけ置く(旧い構成の要約値を保つ)
        ...(p.performerAccount && typeof p.performerAccount === 'object' ? { performerAccount: p.performerAccount } : {}),
        fallback: p.fallback ?? null,
        qualification: p.qualification ?? null,
        // 席の責任者本人の、AI を使わずに判断できる力量の確認の記録(第3章 3.4.3 要求事項1)。
        // 判断を担う席で読む。{ confirmedAt, confirmedBy, record, person }。責任者が替われば消える(前任の記録を引き継がない)。
        // 鍵は記録を書いた席にだけ置く(旧い構成の変化点を経ない再生成で構成が変わらないように)
        ...(p.competence !== undefined ? { competence: p.competence } : {}),
        // 外部の確認者を独立レビュアの席の責任者に置く条件の1つ、席の規定に従う書面の合意の所在(第3章 3.5 の(イ))。
        // { at, record }。本文は構成へ写さない。責任者が替われば消える
        ...(p.agreement ? { agreement: p.agreement } : {}),
        // 席の責任者が委任を宣言し、規則が AI維持管理者の承認待ちであるあいだ、宣言した意図と決定者を保持する。
        // 承認が入った変化点で、委任を有効にする(再宣言を要求しない)
        ...(p.intent ? { intent: p.intent } : {}),
      };
    });
}

/**
 * 委任の範囲を定める機械の規則の置き場(標準 第5章 5.5.4)。
 *
 * 規則が空なら委任は無い。安全重要度が CL1 以上、または規制業では委任を適用できない
 * (条件1)。該当の判定は機械の規則で行い、行為する AI 自身に判定させない(条件2)。
 */
export function buildDelegation(answers, prev = {}) {
  const blockedBy = [];
  if (answers['q-criticality'] !== 'cl0') blockedBy.push('安全重要度が CL1 以上');
  if (answers['q-quality'] === 'quality-regulated') blockedBy.push('規制業に該当する');
  // 委任の登録は L3 の適用である(第5章 5.4.4)。準拠テンプレートは L2 を支えないため、上限が L3 未満なら委任しない
  const cap = capFromAnswers(answers, KB);
  if (levelRank(cap) < levelRank('L3')) blockedBy.push(`AI自律レベルの上限が ${cap}(テーラリング)`);
  return {
    allowed: blockedBy.length === 0,
    blockedBy,
    rules: prev?.rules ?? [],
    // 標準変更カタログへ登録した変更種別(第3章 3.7.4)。規則の changeType は、この一覧にあるものだけを受け付ける
    changeTypes: prev?.changeTypes ?? [],
    // 保護するパス(第5章 5.5.4 条件5)。触れる変更は委任の対象にしない。
    // キーが無いあいだは未宣言であり、条件5 を判定できないため、どの変更も委任に該当しない。
    // 該当するパスが無い案件は、空の配列を宣言する。宣言するのは人である
    ...(Array.isArray(prev?.protectedPaths) ? { protectedPaths: prev.protectedPaths } : {}),
    source: 'https://takenori-kusaka.github.io/process-compass/phase4-process-design/human-ai-boundary/',
  };
}

/**
 * 委任の規則1件が、有効に成立しているかを確かめる。問題の一覧を返す(空なら有効)。
 * pending は、AI維持管理者の承認が未記入なだけで、ほかの要件は満たしている規則(承認待ち)
 */
export function ruleStanding(ctx, rule) {
  const formal = [
    ...delegationRuleProblems(rule, ctx),
    ...ruleDeciderProblems(ctx, rule),
    // 変更種別を登録した者が、いまも登録の権限を持つ者であること(離任・交代で外れたら、登録し直すまで無効)
    ...changeTypeProblems(ctx, { only: new Set([String(rule.changeType ?? '').trim()]) }),
  ];
  const approval = ruleApprovalProblems(ctx, rule);
  return { problems: [...formal, ...approval], pending: !formal.length && approval.length > 0 && !rule.approvedBy };
}

/**
 * 上限を超える運用形態を引き下げる。厳しくする向きは判定を待たずに適用する(第5章 5.5.7)。
 * 引き下げた席と理由を返す。返り値の inactiveRules は、有効でない規則(席は委任のままでも、
 * その規則では委任は働かない)。
 *
 * 席を委任にできるのは、有効な規則が1つ以上ある場合である。未承認の規則を足しても、承認済みの
 * 既存の規則による委任は協働へ落とさない。承認待ちになるのは、足した・広げた規則だけである
 */
export function clampSeats(
  seats,
  delegation,
  people = [],
  governance = null,
  { changeLog = [], priorChangeLog = changeLog, nameConfirmPending = [], laterConfirmation = null, existingRuleIds = null } = {}
) {
  const clamps = [];
  clamps.inactiveRules = [];
  // 本人以外の確認で記名者を照合した既存の規則。{ id, seat, seatName }
  clamps.laterChecked = [];
  // 評価の時点は2類に分ける。
  //   類A 付与される者の前提条件(席の責任者・適合性確認の実施者と承認者に置かれる人の名義): この変化点の記録を足した後の構成
  //   類B 記名・承認する者の資格(委任の規則の決定者・承認者): 変化点の前の構成
  // 確認待ちの氏名(AR-2)は、その変化点の評価に限り、両方の類で効かせる(前の名簿で効いていた確認であるため)
  const ctx = { seats, people, delegation, governance, changeLog, ...(nameConfirmPending.length ? { nameConfirmPending } : {}) };
  // 規則の成立は、既存の規則・変更種別の記名者を、記録した時点の効力で照らす(氏名の確認の状態の移り変わりで照らし直さない。
  // 追加の裁定 2 の AR-4)。この変化点で追加・変更した規則の記名者は、/process-change が前の構成で別に照らして拒否する
  const ctxPrior = recordSignerContext({ ...ctx, changeLog: priorChangeLog });
  // 本人以外の確認を記録する変化点に限り、既存の規則(この変化点で追加・変更していない規則)の記名者を、その確認を数えた後の構成で照らす。
  // 照合はこの変化点の日付の照合であり、既存の記録を書き換えない。確認する人の資格は /process-change が前の構成で照らす
  const ctxLater = laterConfirmation && existingRuleIds ? recordSignerContext({ ...ctx, changeLog: [...priorChangeLog, laterConfirmation] }) : null;
  const standingOf = (s, r) => {
    const before = ruleStanding(ctxPrior, r);
    if (!ctxLater || !existingRuleIds.has(r.id) || !before.problems.length) return before;
    const later = ruleStanding(ctxLater, r);
    if (later.problems.length < before.problems.length) clamps.laterChecked.push({ id: r.id, seat: s.role, seatName: s.name });
    return later;
  };
  for (const s of seats) {
    let limit = s.modeCeiling;
    let why = '席の上限(第5章 5.5.6)';
    let pendingApproval = false;
    if (limit === 'delegated') {
      const rules = delegation.rules.filter((r) => r.seat === s.role);
      // 委任の範囲を定めるのは人である。規則の形式、決定した者の記名、AI維持管理者の承認を確かめる(類B)
      const standing = rules.map((r) => ({ id: r.id ?? '(id なし)', ...standingOf(s, r) }));
      const inactive = standing.filter((x) => x.problems.length);
      for (const x of inactive) clamps.inactiveRules.push({ id: x.id, seat: s.role, seatName: s.name, reason: x.problems[0], pending: x.pending });
      let block = null;
      if (!delegation.allowed) block = `委任を適用できない案件(${delegation.blockedBy.join('、')})`;
      else if (!s.accountable) block = '責任者が未記入';
      else if (nameProblems(ctx, s.accountable, { requireRoster: true }).length) {
        block = `責任者の記名を受け付けられない(${nameProblems(ctx, s.accountable, { requireRoster: true })[0]})`;
      } else if (!s.performer) block = 'AI の担い手の識別が未記入';
      else if (qualificationProblems(s).length) block = qualificationProblems(s)[0];
      // 実施者が名簿から外れても、確認の記録は有効なまま残る(第3章 3.4.2)。現在の名簿とは照合しない
      else if (nameProblems(ctx, s.qualification.performedBy, { checkRoster: false }).length) {
        block = `適合性確認の実施者の記名を受け付けられない(${nameProblems(ctx, s.qualification.performedBy, { checkRoster: false })[0]})`;
      } else if (nameProblems(ctx, s.qualification.approvedBy, { requireRoster: true }).length) {
        block = `適合性確認の承認者の記名を受け付けられない(${nameProblems(ctx, s.qualification.approvedBy, { requireRoster: true })[0]})`;
      } else if (personKey(ctx, s.qualification.approvedBy) !== personKey(ctx, s.accountable)) {
        block = '適合性確認の承認者が、この席の責任者ではない(承認者が交代したため、承認が失効。記録は有効。新しい責任者の承認を要する)';
      } else if (!rules.length) block = '委任の範囲を定める機械の規則が未登録';
      else if (!s.fallback) block = 'AI が使えないときの扱いが未記入';
      else if (inactive.length === standing.length) {
        // 有効な規則が1つも無い。規則の追加・拡大は統制の弱化であり、AI維持管理者の承認を要する。
        // 承認が未記入なだけなら、承認待ちとして扱う。委任するという決定は拒否しない
        block = `委任の規則 ${inactive[0].id}: ${inactive[0].problems[0]}`;
        pendingApproval = inactive.every((x) => x.pending);
      }
      if (block) {
        limit = 'collab';
        why = block;
      }
    }
    if (modeRank(s.mode) > modeRank(limit)) {
      clamps.push({ role: s.role, name: s.name, from: s.mode, to: limit, reason: why, pendingApproval });
      s.mode = limit;
    }
  }
  return clamps;
}

export function buildConfig(answers, opts = {}) {
  const errors = checkConstraints(answers, { reflectBelowMinimum: opts.reflectBelowMinimum === true });
  if (errors.length) {
    const e = new Error('不変条件に反する回答です');
    e.details = errors;
    throw e;
  }

  const result = evaluate(KB, answers);

  const gates = {};
  for (const g of KB.gates) {
    const key = GATE_KEY[g.id];
    const p = result.profile[`gate:${g.id}`];
    let state = toGateState(p?.state);
    if (NEVER_OMITTABLE.has(key) && state !== 'required' && state !== 'simplified') state = 'required';
    gates[key] = {
      label: `${g.label} ${g.name}`,
      approver: g.approver ?? null,
      source: g.source ?? null,
      state,
      params: p?.params ?? {},
      why: (p?.notes ?? []).filter(Boolean),
    };
  }

  // 人の名簿。初期化では空。人が /process-change で記入する(D-0 体制図の節1 は、構成から生成する)
  const people = (opts.people ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    external: p.external === true,
    // リポジトリ上のアカウント。承認したアカウントを名簿の人へ対応づける(保証の開示)
    accounts: p.accounts === undefined ? [] : p.accounts,
    // 名義の機械検査に当たる氏名を、人が確認した旨。真の人だけに持たせる
    ...(p.nameConfirmed === true ? { nameConfirmed: true } : {}),
    // AI を示す語に当たるアカウントを、人のアカウントとして確認した旨。確認は本人以外の記名に限る(変化点の記録)
    ...(Array.isArray(p.accountsConfirmed) && p.accountsConfirmed.length ? { accountsConfirmed: p.accountsConfirmed } : {}),
    // 所属(任意。チーム・部門)。10名以上の規則(コア機能は別チームがレビューする、出荷判定は QA 部門・専任)を
    // 出荷の集約が確かめるときに使う。無ければ「判定できない」と出る
    ...(typeof p.team === 'string' && p.team.trim() ? { team: p.team.trim() } : {}),
    // 組織上の任命権者(体制の外の人。第3章 3.13.3)。前任の決定者が体制から外れたとき、決定者の任命を記名する
    ...(p.appointer !== undefined ? { appointer: p.appointer } : {}),
    // 確認者の力量の確認の記録(第3章 3.4.1。席の責任者でない確認者と外部の確認者を含む)。
    // { confirmedAt, confirmedBy, record }。中身は確かめない。鍵は記録を書いた人にだけ置く
    ...(p.reviewCompetence !== undefined && p.reviewCompetence !== null ? { reviewCompetence: p.reviewCompetence } : {}),
  }));
  // D-0 表1 の2行の決定者の席。標準変更カタログへの登録は、リリース判定会(B-4)を置く体制では
  // B-4('b4')、置かない体制では「体制と運用形態」の決定者が行う(第3章 3.7.4 / 第8章 軸A)
  const structureDecider = opts.governance?.structureDecider ?? DEFAULT_STRUCTURE_DECIDER;
  const governance = {
    structureDecider,
    catalogRegistrar: opts.governance?.catalogRegistrar ?? (answers['q-team-size'] === 'size-1-2' ? structureDecider : 'b4'),
    // 品質保証部門の通知先(任意。第3章 3.13.6)。定めた場合は、すべての即時通知をここへも送る
    ...(opts.governance?.qaNotice ? { qaNotice: opts.governance.qaNotice } : {}),
    // 承認する役割の登録(席のロール ID か人の名簿の id。キーが無い = 未登録。既定の指し先は置かない)
    ...Object.fromEntries(APPROVAL_ROLE_KEYS.filter((k) => typeof opts.governance?.[k] === 'string' && opts.governance[k].trim()).map((k) => [k, opts.governance[k].trim()])),
  };
  const delegation = buildDelegation(answers, opts.delegation);
  const seats = buildSeats(opts.seats);
  // 席の責任者の名義(類A)は、この変化点の記録(opts.pendingRecord。氏名の確認と記名者)を足した後の構成で照らす。
  // 規則の決定者・承認者の資格(類B)は、変化点の前の記録で照らす
  const priorLog = Array.isArray(opts.changeLog) ? opts.changeLog : [];
  const clamps = clampSeats(seats, delegation, people, governance, {
    changeLog: opts.pendingRecord ? [...priorLog, opts.pendingRecord] : priorLog,
    priorChangeLog: priorLog,
    nameConfirmPending: Array.isArray(opts.nameConfirmPending) ? opts.nameConfirmPending : [],
    // 本人以外の確認による既存の規則の照合。構成へは書かない
    laterConfirmation: opts.laterConfirmation ?? null,
    existingRuleIds: opts.existingRuleIds instanceof Set ? opts.existingRuleIds : null,
  });

  const accountableOf = (role) => seats.find((s) => s.role === role)?.accountable ?? null;
  const author = personKey({ people }, accountableOf('dev-verifier'));
  const reviewerIsAuthor =
    author && author === personKey({ people }, accountableOf('independent-reviewer'))
      ? personName({ people }, accountableOf('dev-verifier'))
      : null;
  // 名簿に、開発者の席の責任者のほかに確認できる人がいない(組織上の任命権者は確認者に数えない)。
  // 人の離脱で確認者を置けなくなった場合も、席の入力を待たずに未達へ反映する(K70 / 第3章 3.13.3)
  const authorRow = people.find((p) => p.id === author);
  const soleAuthor = authorRow && !people.some((p) => p.id !== author && p.appointer !== true) ? authorRow.name : null;
  // 開発者の席・独立レビュアの席の責任者が未記入なら、確認者を名簿と席から確かめられない(未達の側へ倒す)
  const reviewerKeyNow = personKey({ people }, accountableOf('independent-reviewer'));
  const seatBlank = !author || !reviewerKeyNow ? [!author ? '開発者' : null, !reviewerKeyNow ? '独立レビュア' : null].filter(Boolean).join('・') : null;
  const unmet = detectUnmet(answers, gates, opts.stack ?? 'none', { reviewerIsAuthor, soleAuthor, seatBlank });
  // 記入済みの調達先は再生成で失わない
  for (const u of unmet) u.reviewSourcing = opts.reviewSourcing?.[u.gate] ?? u.reviewSourcing;
  const deviations = detectDeviations(answers, gates, { seats, people });
  // 1〜2名の体制で成立しない兼務禁止は、拒否せず列挙に無い離脱として記録する(第3章 3.5)。
  // 規模の規則が分離を必須とした組(10名以上の価値責任者 × 技術判断者。第8章 軸A)を、兼務禁止表へ足す
  // 出荷判定者 × 事業決裁者は、知識ベースが同じ組を持たない版でも兼務禁止表へ足す(第3章 3.5)
  const kbSeparations = KB.separations ?? [];
  const samePair = (s, pair) => (s.roles ?? []).length === 2 && pair.every((r) => s.roles.includes(r));
  const separations = [
    ...kbSeparations,
    ...(kbSeparations.some((s) => samePair(s, SHIPPING_BUSINESS_SEPARATION.roles)) ? [] : [SHIPPING_BUSINESS_SEPARATION]),
    ...sizeSeparations(result),
  ];
  deviations.push(...seatDeviations({ answers, gates, seats, people, separations, deviations }));
  // 呼び出し側が版を渡した場合(null を含む)は、それを使う。変化点を経ない再生成では、版を進めない
  const d0Version = opts.d0Version !== undefined ? opts.d0Version : readD0Version();
  // 手元の時刻帯の時刻(オフセットつき)。先頭の10文字が、手元の日付になる
  const generatedAt = opts.generatedAt ?? localIso();

  // 兼務を認めた場合、判定者の表示も移す。表示が分離されたままだと、構成と体制図が
  // 食い違ったまま可視化されない
  // 判定する席の責任者が開発ラインと別の人と席の割り当てで確かめられたときは、逸脱と表示しない(D-1 と同じ判定)
  const g7ApproverSeparated = shippingSeparatedFromDevLine({ seats, people }, 'value-owner');
  if (gates.g7?.params?.approverMode === 'value-owner-merged') {
    gates.g7.approver = g7ApproverSeparated
      ? '価値責任者(出荷判定者を兼務。開発者・独立レビュアの席とは別の責任者であることを席の割り当てで確認済み)'
      : '価値責任者(出荷判定者を兼務。代償措置つきの逸脱)';
  }

  // CI の強度。g-ci に strengthen が乗った場合、既定値を引き上げる。未達の代償措置として ci-strict を
  // 表示する構成(席の責任者が同一人物になって未達が生じた場合を含む)でも引き上げる。
  // 代償措置の表示と、実際の下限を食い違わせない
  const ciStrengthened =
    result.profile['gate:g-ci']?.state === 'strengthen' || unmet.some((u) => (u.compensation ?? []).includes('ci-strict'));
  const reviewerCount =
    gates.g6.params.reviewerCount ?? (gates.g6.state === 'required' ? 1 : 0);

  // 適用するブランチ保護。G-6 が有効な構成でのみ置く
  const strict =
    answers['q-quality'] === 'quality-regulated' ||
    ['cl2', 'cl3'].includes(answers['q-criticality']) ||
    reviewerCount >= 2;
  // 強制する承認の数は、構成の承認者の数(review.reviewerCount)から導く。CL2 の独立レビューは1名(標準 第8章 軸E の表が正)。
  // CL2 が足すのは独立した安全性の評価であり、承認の数ではない。コードオーナー・署名・最後の push の
  // 後の承認は、2名の構成(regulated)と同じに保つ(safety)
  // 事業ステージ S1 で G-6 の範囲をコア機能に限る構成(安全重要度 CL0・標準以上の品質・承認者 1 名)は、ブランチ保護で承認の数を強制せず
  // (ルールセット team-core)、コア機能に触れる PR の承認を基底から読む判定(gate-g5-base)が必須にする(標準 第8章 軸B)
  const approvalByPaths = gates.g6.state === 'required' && gates.g6.params.scope === 'core-only' && !strict;
  // 事業ステージ S2(G-6 は全変更)で、安全重要度 CL0・標準の品質・承認者 1 名・委任の規則を登録していない構成は、承認を「取り込む前に人が読む範囲」に掛ける
  // (ルールセットは team-core と同じ。承認数 0 と必須の gate-g5-base)。範囲の外の変更は承認を待たずに取り込み、出荷判定までに読む(標準 第8章 軸B)。
  // 取り込みが本番を直接起動する構成は構成から読めないため、PR の検査と集約が workflows を構文で調べ、取り込む前に読む側へ倒す
  const approvalByRange = !strict && approvalByPreRead({ answers, gates, review: { requiredApprovals: 0, reviewerCount }, delegation: { rules: delegation.rules } });
  const ruleset = gates.g6.state === 'required' ? (strict ? (reviewerCount >= 2 ? 'regulated' : 'safety') : approvalByPaths || approvalByRange ? 'team-core' : 'team') : null;

  const derivedCoverage = ciStrengthened ? 90 : 80;
  // 下限の由来(標準 第4章 G-5「カバレッジの測る範囲と規模」)。
  //   基準値(coverageBaseline): 導出値(規則が G-5 を強める構成は 90、ほかは 80)、または組織が較正した値
  //   代償措置の下限: 未達の代償措置 ci-strict の 90。未達の記録(unmet[].coverageFloor)に属し、基準値と分ける
  //   由来(coverageOrigin): derived(導出)・compensation(代償措置)・calibrated(較正)・unknown(由来の記録の無い旧い構成)
  // 代償措置の層は2つある。規則の層(代償措置の印 compensation: true の付いた G-5 の強化。r-s-no-external-reviewer)と、
  // 未達の記録(unmet[].compensation の ci-strict)である。どちらも基準値(導出)へ数えない
  const ruleDerivedCoverage = baseCiStrengthened(answers) ? 90 : 80;
  const ruleCompensation = result.profile['gate:g-ci']?.state === 'strengthen' && !baseCiStrengthened(answers);
  const compensationFloor = ruleCompensation || unmet.some((u) => (u.compensation ?? []).includes('ci-strict')) ? 90 : null;
  // 由来の欄の無い旧い構成(または unknown)。値を黙って下げない。変化点の記録を伴う生成でだけ由来の欄を書く
  const legacyCoverage = opts.coverageThreshold !== undefined && (opts.coverageOrigin === undefined || opts.coverageOrigin === 'unknown');
  const writeCoverageOrigin = !legacyCoverage || opts.recordCoverageOrigin === true;
  let coverageBaseline;
  let baselineOrigin;
  if (opts.coverageThreshold === undefined) {
    // 初期化、または種別 settings で導出値へ戻した(ci.coverageThreshold: "derived")
    coverageBaseline = ruleDerivedCoverage;
    baselineOrigin = 'derived';
  } else if (opts.coverageOrigin === 'calibrated') {
    coverageBaseline = opts.coverageBaseline ?? opts.coverageThreshold;
    baselineOrigin = 'calibrated';
  } else if (legacyCoverage) {
    // 較正していない下限(導出値のまま引き継いだ値)は、導出値が上がれば追随する(厳しくする向き。即時)。下げない
    coverageBaseline = opts.coverageUncalibrated && opts.coverageThreshold < derivedCoverage ? derivedCoverage : opts.coverageThreshold;
    baselineOrigin = 'unknown';
  } else {
    // 導出の基準値は、導出値が上がれば追随する(厳しくする向き。即時)。導出値が下がっても、自動では下げない
    // (下げるのは緩める向きの決定。種別 settings)。代償措置の下限は基準値に含めない
    coverageBaseline = Math.max(opts.coverageBaseline ?? ruleDerivedCoverage, ruleDerivedCoverage);
    baselineOrigin = 'derived';
  }
  // 効く下限。較正した値と由来の分からない値は、そのまま効かせる(較正が代償措置を下回る場合は理由へ出す)。
  // 導出の基準値には、未達の間だけ代償措置の下限が重なる。未達が解けると外れ、差分に終了の行が出る(diffConfig)
  const coverageThreshold =
    baselineOrigin === 'derived' ? Math.max(coverageBaseline, compensationFloor ?? 0) : coverageBaseline;
  const coverageOrigin =
    baselineOrigin === 'derived' && compensationFloor != null && compensationFloor > coverageBaseline ? 'compensation' : baselineOrigin;
  if (writeCoverageOrigin) {
    for (const u of unmet) if ((u.compensation ?? []).includes('ci-strict')) u.coverageFloor = 90;
  }
  // 代償措置(ci-strict)の表示と、実際の下限を食い違わせない。較正で導出値を下回る場合は、その旨を理由へ出す
  if (coverageThreshold < derivedCoverage) {
    for (const u of unmet) {
      if ((u.compensation ?? []).includes('ci-strict')) {
        u.compensationNote = `ci-strict の導出値はカバレッジ下限 ${derivedCoverage}% だが、較正により ${coverageThreshold}% を適用している`;
      }
    }
  }
  if (opts.coverageThreshold !== undefined && coverageThreshold !== derivedCoverage) {
    if (coverageOrigin === 'calibrated') {
      console.log(`[較正引き継ぎ] 既存の較正設定（ci.coverageThreshold: ${opts.coverageThreshold}%）を検出し、引き継ぎました（標準の導出初期値: ${derivedCoverage}%）`);
    } else if (coverageOrigin === 'unknown') {
      console.log(`[由来の記録なし] カバレッジの下限 ${coverageThreshold}% は由来(導出・代償措置・較正)の記録が無いため、値を保ちました。戻す候補は導出値 ${derivedCoverage}% です。戻すかは記名で決めます(種別 settings で ci.coverageThreshold に "derived" か数値)`);
    } else {
      console.log(`[導出値の低下] カバレッジの下限 ${coverageThreshold}% を保ちました(標準の導出値は ${derivedCoverage}%)。導出値が下がっても自動では下げません。下げるのは記名の決定です(種別 settings)`);
    }
  }
  // カバレッジの測る範囲(標準 第4章 G-5 基準3)。既定は変更で加えた・変えたコード(changed)。
  // アダプタが行単位の被覆(coverageDetail)を持たず変更の範囲を測れない場合だけ、全体(whole)を既定にする。
  // 全体で判定する場合、変更の未被覆は全体の被覆で薄まる。その旨を保証の開示に出す(coverage-check の結果)
  const derivedCoverageScope = adapterMeasuresChanged(opts.stack ?? 'none') ? 'changed' : 'whole';
  const coverageScope = opts.coverageScope ?? derivedCoverageScope;

  // 許容的な SPDX(CC0-1.0・Unlicense・0BSD・BlueOak-1.0.0)を含む(T-18)。法務方針は組織が変える。恒久の追加は種別 settings で行う
  const derivedAllowedLicenses = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Python-2.0', 'MPL-2.0', 'CC0-1.0', 'Unlicense', '0BSD', 'BlueOak-1.0.0'];
  const allowedLicenses = opts.allowedLicenses ?? derivedAllowedLicenses;
  if (opts.allowedLicenses !== undefined && JSON.stringify(opts.allowedLicenses) !== JSON.stringify(derivedAllowedLicenses)) {
    console.log(`[較正引き継ぎ] 既存の較正設定（ci.allowedLicenses: ${JSON.stringify(opts.allowedLicenses)}）を検出し、引き継ぎました（標準の導出初期値: ${JSON.stringify(derivedAllowedLicenses)}）`);
  }

  const derivedFailOnSeverity = ['critical', 'high'];
  const failOnSeverity = opts.failOnSeverity ?? derivedFailOnSeverity;
  if (opts.failOnSeverity !== undefined && JSON.stringify(opts.failOnSeverity) !== JSON.stringify(derivedFailOnSeverity)) {
    console.log(`[較正引き継ぎ] 既存の較正設定（ci.failOnSeverity: ${JSON.stringify(opts.failOnSeverity)}）を検出し、引き継ぎました（標準の導出初期値: ${JSON.stringify(derivedFailOnSeverity)}）`);
  }

  const derivedMaxChangedLines = 400;
  // 正の整数でない値(null を含む)は読まず、導出の既定値にする。読まなかったことは表示する
  for (const k of ['maxChangedLines', 'maxChangedFiles']) {
    if (opts[k] !== undefined && !(Number.isInteger(opts[k]) && opts[k] > 0)) {
      console.log(`[較正引き継ぎ] 既存の構成の task.${k}(${JSON.stringify(opts[k])})は正の整数でないため読まず、既定値で判定します。置き換えるときは正の整数で書きます`);
      opts = { ...opts, [k]: undefined };
    }
  }
  if (opts.assurance !== undefined) {
    console.log('[較正引き継ぎ] 既存の構成の task.assurance(水準の宣言)は読まないため、引き継ぎません。基準値は構成の値(正の整数)か既定値で判定します');
  }
  const maxChangedLines = opts.maxChangedLines === undefined ? derivedMaxChangedLines : opts.maxChangedLines;
  if (opts.maxChangedLines !== undefined && opts.maxChangedLines !== derivedMaxChangedLines) {
    console.log(`[較正引き継ぎ] 既存の較正設定（task.maxChangedLines: ${opts.maxChangedLines}）を検出し、引き継ぎました（標準の導出初期値: ${derivedMaxChangedLines}）`);
  }

  const derivedMaxChangedFiles = 15;
  const maxChangedFiles = opts.maxChangedFiles === undefined ? derivedMaxChangedFiles : opts.maxChangedFiles;
  if (opts.maxChangedFiles !== undefined && opts.maxChangedFiles !== derivedMaxChangedFiles) {
    console.log(`[較正引き継ぎ] 既存の較正設定（task.maxChangedFiles: ${opts.maxChangedFiles}）を検出し、引き継ぎました（標準の導出初期値: ${derivedMaxChangedFiles}）`);
  }

  const derivedSelfHealMaxIterations = 3;
  const selfHealMaxIterations = opts.selfHealMaxIterations ?? derivedSelfHealMaxIterations;
  if (opts.selfHealMaxIterations !== undefined && opts.selfHealMaxIterations !== derivedSelfHealMaxIterations) {
    console.log(`[較正引き継ぎ] 既存の較正設定（task.selfHealMaxIterations: ${opts.selfHealMaxIterations}）を検出し、引き継ぎました（標準の導出初期値: ${derivedSelfHealMaxIterations}）`);
  }
  // 無進捗(同じ失敗したテストの集合が続く回数)の停止条件。標準 第3章 3.12.10 の参考の値 2 回(EV-0001)。
  const derivedSelfHealNoProgressLimit = 2;
  const selfHealNoProgressLimit = opts.selfHealNoProgressLimit ?? derivedSelfHealNoProgressLimit;
  if (opts.selfHealNoProgressLimit !== undefined && opts.selfHealNoProgressLimit !== derivedSelfHealNoProgressLimit) {
    console.log(`[較正引き継ぎ] 既存の較正設定（task.selfHealNoProgressLimit: ${opts.selfHealNoProgressLimit}）を検出し、引き継ぎました（標準の導出初期値: ${derivedSelfHealNoProgressLimit}）`);
  }

  const config = {
    schemaVersion: CHAINED_SCHEMA_VERSION,
    // 構成の形式の版。設定済みの構成では前の値を引き継ぐ(欄の無い旧い構成には足さない)
    formatVersion: 'formatVersion' in opts ? opts.formatVersion : FORMAT_VERSION,
    configured: true,
    profileName: opts.profileName ?? null,
    projectId: opts.projectId ?? 'P-001',
    generatedAt,
    answers,
    answerLabels: Object.fromEntries(
      Object.entries(answers).map(([k, v]) => [k, labelOf(k, v)])
    ),
    adapters: { stack: opts.stack ?? 'none' },
    platform: {
      host: opts.platformHost ?? 'local-markdown',
      hostUrl: opts.platformHostUrl ?? null,
    },
    // 従う本標準の版(標準 第1章 1.10.3)。初期化では、複製した知識ベースの版を書く。null は作業中の版(未発行)。
    // 設定済みの構成では、前の構成の値を引き継ぐ(欄の無い旧い構成には足さない。要約値を保つため)。切り替えは種別 edition だけ
    standard: 'standard' in opts ? opts.standard : { edition: KB.source?.edition ?? null },
    // 取り込んだ準拠テンプレートのコミットと強制層のファイルの要約値。道具だけが書く。渡されなければ持たない
    ...(opts.template ? { template: opts.template } : {}),
    ruleset,
    gates,
    roles: buildRoles(gates, separations, { g7JudgeSeparated: g7ApproverSeparated }),
    separations,
    governance,
    d0Version,
    unmet,
    deviations,
    // 出荷できない状態。CL1 以上・規制業で体制が3名を割っているあいだ立つ。3名以上へ戻すと消える
    shipBlocked: belowMinimumStaffing(answers)
      ? {
          reason: belowMinimumStaffing(answers, opts.shipBlockedCause ?? 'headcount'),
          since: opts.shipBlockedSince ?? generatedAt.slice(0, 10),
          // 原因。headcount は人数の減少、criticality は 1〜2名の体制のまま区分が上がった場合
          cause: opts.shipBlockedCause ?? 'headcount',
        }
      : null,
    people,
    seats,
    delegation,
    // AI自律レベルの上限(テーラリングの maxAutonomyLevel。規則が置かない回答は L3)。レベルそのものは書かない。
    // 登録した変更種別は L3、それ以外は L1 として、委任の登録から導く(scripts/gate/autonomy.mjs)
    autonomy: { maxLevel: capFromAnswers(answers, KB), source: 'tailoring' },
    ci: {
      coverageThreshold,
      derivedCoverageThreshold: derivedCoverage,
      // 下限の由来と基準値。由来の欄の無い旧い構成は、変化点を経ない再生成では欄を足さない(要約値を保つ)
      ...(writeCoverageOrigin ? { coverageOrigin, coverageBaseline } : {}),
      coverageScope,
      failOnSeverity,
      allowedLicenses,
      ...(opts.provisionalLicenses?.length ? { provisionalLicenses: opts.provisionalLicenses } : {}),
      // 段 mutation の閾値。設定された値だけを保ち、無ければ書かない(再生成で消さない)
      ...(opts.mutationThreshold !== undefined ? { mutationThreshold: opts.mutationThreshold } : {}),
      strengthened: ciStrengthened,
    },
    review: {
      requiredApprovals: gates.g6.state === 'required' ? (approvalByPaths || approvalByRange ? 0 : Math.max(1, reviewerCount)) : 0,
      reviewerCount,
      mode: gates.g6.params.reviewMode ?? null,
      recordFormat: gates.g6.params.recordFormat ?? 'standard',
    },
    aiReview: { enabled: true, canApprove: false, requiredCheck: false },
    task: {
      maxChangedLines,
      maxChangedFiles,
      selfHealMaxIterations,
      selfHealNoProgressLimit,
      // 規模の算定で別に数える置き場(既定のテスト・fixture・snapshot に足す。足す変更は閾値として扱う)
      ...(Array.isArray(opts.nonProductPaths) && opts.nonProductPaths.length ? { nonProductPaths: opts.nonProductPaths } : {}),
    },
    // 常駐の指示の照合の範囲。既定(floor)は書かない。all は全規則の核を照らす(適用の開始の前に選ぶ)
    ...(opts.claudeMdResidentCheck === 'all' ? { claudeMd: { residentCheck: 'all' } } : {}),
    // 自己試験を走らせる変更の範囲。既定(scoped)は書かない。always は PR のたびに走らせる(適用の開始の前に選ぶ)
    ...(opts.selfTestRun === 'always' ? { selfTest: { run: 'always' } } : {}),
    matchedRuleIds: result.matchedRuleIds,
    warnings: result.warnings,
    // 体制の変化点の記録(第3章 3.13.4)。構成の生成そのものを最初の1件とする
    changeLog: opts.changeLog ?? [
      // date は他の記録と同じく日付だけにする。時刻は at に残す
      changeLogEntry({ kind: 'init', date: generatedAt.slice(0, 10), at: generatedAt, summary: '構成を生成した', d0After: d0Version }),
    ],
  };

  if (opts.guard) {
    config.guard = opts.guard;
  }

  return { config, result, clamps };
}

/**
 * 席の責任者が、兼務禁止の組を同一人物で占めていないかを調べる(標準 第3章 3.5 / 3.13.3)。
 *
 * 成果物単位の禁止(作成を指示した本人 × 独立レビュア)は、席の単位では抵触を確定できない。
 * 同一人物であれば、その2席のあいだで独立が成立しない事実だけを返す。
 */
export function seatSeparationFindings(config) {
  const seats = config.seats ?? [];
  const seatOf = (id) => seats.find((s) => s.role === id);
  const who = Object.fromEntries(seats.map((s) => [s.role, personKey(config, s.accountable)]));
  const nameOf = (id) => seatOf(id)?.name ?? id;
  const small = config.answers?.['q-team-size'] === 'size-1-2';
  const violations = [];
  // 抵触の組の席(拒否の文で、解き方を出すために使う)。violations と同じ順
  const violationDetails = [];
  const excepted = [];
  const notIndependent = [];
  // 1〜2名の体制で、同一人物が占めた兼務禁止の組。拒否せず列挙に無い離脱として記録する
  const deviated = [];
  for (const sep of config.separations ?? []) {
    // 実行主体の文脈の単位でだけ課す規則は、席の責任者の兼務として検査しない(標準 第3章 3.5.3。人の単位では課さない)
    if (sep.unit === 'context') continue;
    const [a, b] = sep.roles ?? [];
    if (!a || !b || !who[a] || who[a] !== who[b]) continue;
    const person = personName(config, seatOf(a).accountable);
    const pair = `${nameOf(a)} × ${nameOf(b)}(${person})`;
    const key = sep.gate ? GATE_KEY[sep.gate] : null;
    // 成果物単位の禁止(作成を指示した本人 × 独立レビュア)。1〜2名では未達として扱う(detectUnmet)。
    // 3名以上では、別の人を置けるため、同一人物にする変更を拒否する
    if (sep.scope === 'same-work-product') {
      if (small) notIndependent.push(pair);
      else {
        violations.push(pair);
        violationDetails.push({ pair, roles: [a, b], person });
      }
    }
    // 代償措置つきの例外は、ゲートの逸脱として記録された組に限る(第3章 3.5.2)
    else if (key && sep.exception !== 'none' && (config.deviations ?? []).some((d) => d.gate === key)) excepted.push(pair);
    // 判定を実施しない構成(省略・統合)では、その判定者との兼務は生じない
    else if (small && key && !isActiveState(config.gates?.[key]?.state)) continue;
    else if (small) deviated.push({ id: sep.id, roles: [a, b], pair, person, names: [nameOf(a), nameOf(b)], reason: sep.reason });
    else {
      violations.push(pair);
      violationDetails.push({ pair, roles: [a, b], person });
    }
  }
  const blank = seats.filter((s) => !s.accountable).length;
  return { violations, violationDetails, excepted, notIndependent, deviated, blank };
}

/**
 * 兼務禁止の抵触を、今の名簿の人で解く割り当ての候補を返す(拒否の文に添える)。
 * 組の一方の席を、名簿の別の人へ移したときに、新たな抵触が生じない人を席ごとに挙げる。
 * 候補が無い場合は空。人を増やすことを、解き方の既定にしない(名簿の人数で解ける場合がある)
 */
export function separationRemedies(config, detail) {
  const people = (config.people ?? []).filter((p) => !p.external);
  const before = new Set(seatSeparationFindings(config).violations);
  // この抵触が消え、ほかに新しい抵触を生まない(同時に出ている別の抵触は、それぞれの解き方で解く)
  const resolves = (trial) => {
    const v = seatSeparationFindings(trial).violations;
    return !v.includes(detail.pair) && v.every((x) => before.has(x));
  };
  const out = [];
  for (const role of detail.roles) {
    const seat = (config.seats ?? []).find((s) => s.role === role);
    if (!seat) continue;
    const ok = [];
    for (const p of people) {
      if (personKey(config, p.name) === personKey(config, detail.person)) continue;
      const trial = { ...config, seats: config.seats.map((s) => (s.role === role ? { ...s, accountable: p.name } : s)) };
      if (resolves(trial)) ok.push(p.name);
    }
    if (ok.length) out.push({ seat: seat.name ?? role, to: ok });
  }
  return out;
}

/**
 * 1〜2名の体制で成立しない兼務禁止を、列挙に無い離脱の記録へ変える(標準 第3章 3.5)。
 *
 * 出荷判定者の兼務の例外(3.5.2)と違い、本標準は条件と代償措置を定めない。標準が求めるのは、
 * 列挙に無い離脱として D-0 体制図へ記録し、表示し続けることである。3名以上では拒否する。
 */
export function seatDeviations(config) {
  return seatSeparationFindings(config).deviated.map((d) => ({
    gate: null,
    separationId: d.id,
    category: 'unlisted',
    label: `${d.names.join(' × ')} の兼務`,
    rule: `${d.names.join(' × ')} の兼務の禁止(第3章 3.5)`,
    // 出荷判定者 × 事業決裁者は、保証の開示の項目1 へ「異議を書く者と、残存リスクを受容する者が同一である」と出す(K50)
    reason:
      `1〜2名の体制で、同じ人(${d.person})が両方の席の責任者になっている。` +
      (SHIPPING_BUSINESS_SEPARATION.roles.every((r) => d.roles.includes(r)) ? '異議を書く者と、残存リスクを受容する者が同一である。' : '') +
      d.reason,
    compensation: [],
    record: '兼務の事実を D-0 体制図(節2)へ記録し、表示し続ける。出荷判定者の兼務の例外(第3章 3.5.2)を、この組へ広げない',
    resolveWhen: '2つの席の責任者を別の人にできた時点。3名以上の体制では、この兼務を拒否する',
    source: '第3章 3.5',
    sourceUrl: ROLES_URL,
  }));
}

/**
 * 兼務(席の組の列挙に無い離脱)の当事者。組の最初の席の責任者の、名簿の id(1-A)。
 * 当事者は人の識別子で照らす。氏名の表記の変更では替わらない
 */
export function deviationParty(config, d) {
  if (!d || d.gate) return null;
  const sep = (config.separations ?? []).find((s) => s.id === d.separationId);
  const seat = (config.seats ?? []).find((s) => s.role === sep?.roles?.[0]);
  return seat?.accountable ? personKey(config, seat.accountable) : null;
}

/** deviations[] の1件の鍵。ゲートの逸脱はゲート。席の兼務は、組と当事者で照らす(当事者が替われば別の兼務。1-A) */
export const deviationKeyOf = (config, d) => d.gate ?? `${d.separationId}@${deviationParty(config, d) ?? ''}`;

/** 差分の行に書く兼務の名。当事者の id を含める(由来の導出 separationStates が行から当事者を読む) */
export function deviationRowLabel(config, d) {
  const party = deviationParty(config, d);
  return party ? `${d.label}(当事者の id ${party}。${personName(config, party)})` : d.label;
}
const PARTY_ROW = /^(.+ の兼務)\(当事者の id ([^。)]+)。[^)]*\): (.+)$/;

/**
 * 兼務を解いた先の割り当て(「組の違い」)。組のどちらかの席を名簿の別の人へ移したとき、新たに生じる兼務を添える。
 * 出荷判定者 × 事業決裁者の組では、解くことが別の兼務への移しかえになるため、どの兼務を負うかを決定の記録で読めるようにする
 */
export function separationAllocationText(config, d) {
  const sep = (config.separations ?? []).find((s) => s.id === d.separationId);
  const party = deviationParty(config, d);
  const cur = seatSeparationFindings(config);
  const had = new Set([...cur.deviated.map((x) => x.pair), ...cur.excepted, ...cur.notIndependent]);
  const parts = [];
  for (const role of sep?.roles ?? []) {
    const seat = (config.seats ?? []).find((s) => s.role === role);
    if (!seat) continue;
    for (const p of (config.people ?? []).filter((x) => x && x.external !== true)) {
      if (p.id === party) continue;
      const trial = { ...config, seats: config.seats.map((s) => (s.role === role ? { ...s, accountable: p.name } : s)) };
      const f = seatSeparationFindings(trial);
      if (f.violations.length > cur.violations.length) continue;
      const added = [...f.deviated.map((x) => x.pair), ...f.excepted, ...f.notIndependent].filter((x) => !had.has(x));
      parts.push(`${seat.name ?? role} を ${p.name} へ移す(新たに生じる兼務: ${added.length ? added.join('、') : 'なし'})`);
    }
  }
  return `解いた先の割り当て: ${parts.length ? parts.join(' / ') : '今の名簿では解けない'}`;
}

/** 選択の余地があるか。体制の内の人(外部の確認者・任命権者を除く)が2人以上(名簿の行数では数えない。弁護 C1) */
const hasSeparationChoice = (config) => insiderCount(config) >= 2;

/**
 * 席の兼務ごとの由来と状態(1-D・1-E)。由来は欄に持たせず、変化点の記録の行(diff)・行ごとの種類(rowKinds)・記名(decidedBy)から導く。
 *   arising  発生(選択の余地が無い。体制の内の人が1人)
 *   decided  当事者以外の記名(1名の体制の自己の決定を含む)で決めた
 *   pending  決定待ち。選択の余地が生じた後、決めていない。since は期限の起点(選択の余地が生じた変化点、移行では版を切り替えた変化点)
 * 旧い構成(当事者を書いた行の無い記録)は、同じ鍵・同じ当事者について緩める行の記名を機械で照らせ、その記名が当事者以外のものに限り
 * 決定済みとする。照らせない件と、当事者が自分で決めた旧い記録は、決定待ちとする
 */
export function separationStates(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const choice = hasSeparationChoice(config);
  const switched = [...log].reverse().find((e) => ['intake', 'edition', 'migrate'].includes(e?.kind));
  const switchAt = switched ? (switched.at ?? switched.date ?? null) : null;
  const out = [];
  for (const d of config?.deviations ?? []) {
    if (!d || d.gate) continue;
    const party = deviationParty(config, d);
    let state = null;
    let since = null;
    let decidedBy = null;
    let self = false;
    let migrated = false;
    for (const e of log) {
      (e?.diff ?? []).forEach((line, j) => {
        const m = String(line).match(PARTY_ROW);
        if (!m || m[1] !== d.label || m[2] !== party) return;
        const kind = e.rowKinds?.[j];
        const at = e.at ?? e.date ?? null;
        const text = m[3];
        if (/が解消する/.test(text)) {
          state = null;
          since = null;
          decidedBy = null;
        } else if (/^(選択の余地が生じた|決定待ち\(旧い構成からの移行)/.test(text)) {
          state = 'pending';
          since = at;
        } else if (/^選択の余地が無くなった/.test(text)) {
          state = 'arising';
          since = null;
          decidedBy = null;
        } else if (kind === 'loosen') {
          const signer = e.decidedBy ? personKey(config, e.decidedBy) : null;
          if (signer && (signer !== party || e.selfDecided === true)) {
            state = 'decided';
            decidedBy = e.decidedBy;
            self = signer === party;
          } else {
            state = 'pending';
            since = at;
          }
        } else if (/が生じる/.test(text)) {
          state = 'arising';
        }
      });
    }
    if (state === null) {
      // 旧い構成の移行(当事者を書いた行が無い)
      migrated = true;
      const names = d.label.replace(/ の兼務$/, '').split(' × ');
      let found = null;
      log.forEach((e, i) =>
        (e?.diff ?? []).forEach((line, j) => {
          if (String(line).startsWith(`${d.label}: `) && /が生じる/.test(String(line))) found = { e, i, j };
        })
      );
      if (found && found.e.rowKinds?.[found.j] === 'loosen') {
        const moved = log.slice(found.i + 1).some((e) => (e?.diff ?? []).some((l) => names.some((n) => String(l).startsWith(`${n}: 責任者 `))));
        const signer = found.e.decidedBy ? personKey(config, found.e.decidedBy) : null;
        if (!moved && signer && signer !== party) {
          state = 'decided';
          decidedBy = found.e.decidedBy;
        }
      }
      if (state === null) state = 'arising';
    }
    if (!choice) {
      // 体制の内が1人へ戻ったときは、発生へ戻す
      state = 'arising';
      since = null;
    } else if (state === 'arising') {
      state = 'pending';
      since = since ?? switchAt;
    }
    out.push({ separationId: d.separationId, label: d.label, party, partyName: party ? personName(config, party) : null, state, since, decidedBy, self, migrated });
  }
  return out;
}

/** D-0 節11 の「決裁の権限の出所」が書かれているか(様式のままの山括弧・空欄を書かれていないとする) */
export function authoritySourceFilled(root = ROOT) {
  const file = path.join(root, 'docs/D-0-governance.md');
  if (!fs.existsSync(file)) return false;
  const m = fs.readFileSync(file, 'utf8').match(/^\| 決裁の権限の出所 \|([^\n]*)\|\s*$/m);
  const v = m ? m[1].trim() : '';
  return Boolean(v) && !v.startsWith('<') && v !== '—' && v !== '-';
}
/**
 * D-0 節11 の体制の法的な形態(選択の欄「体制の法的な形態(自己の任命の例外)」の値。IMPL-0342)。
 * 自己の任命の例外(第3章 3.13.3)は、本人の上に任命の権限を持つ者がいない1名の体制(個人事業主、または1名で代表権を持つ法人)に限る。
 * 機械が見るのは選択の欄の値の完全一致だけで、形態の真偽は確かめない(EV-0248。内部監査と外部の確認者が確かめる)。
 * 戻り値: { filled, form: 'sole' | 'corp' | null, externalRef }。externalRef は法人の外部の記録(登記・議事録)への言及の有無
 */
export function authoritySourceForm(root = ROOT) {
  const file = path.join(root, 'docs/D-0-governance.md');
  const m = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').match(/^\| 決裁の権限の出所 \|([^\n]*)\|\s*$/m) : null;
  const v = m ? m[1].trim() : '';
  // 未記入は、空・「—」・様式の説明文のまま(山括弧の有無を問わず、様式の行の文と照らす。確認 第4巡への裁定 高-1)
  const formFile = path.join(root, 'templates/00-d0-governance.md');
  const fromForm = fs.existsSync(formFile) ? (fs.readFileSync(formFile, 'utf8').match(/^\| 決裁の権限の出所 \|([^\n]*)\|\s*$/m)?.[1] ?? '') : '';
  const norm = (x) => String(x ?? '').normalize('NFKC').trim().replace(/^<|>$/g, '').replace(/\s+/g, '').trim();
  const isFormText = Boolean(norm(fromForm)) && norm(v) === norm(fromForm);
  // 「未記入」「なし」「N/A」「TBD」などの記入でない値も未記入とする(config.mjs の isFilledValue と同じ判定)
  const filled = isFilledValue(v) && !isFormText && !/^[－ー―]+$/.test(v.normalize('NFKC'));
  const t = filled ? v.normalize('NFKC') : '';
  // 法的な形態は、選択の欄「体制の法的な形態(自己の任命の例外)」の値の完全一致だけで読む(確認 第3巡への裁定 高-2)。
  // 自由な文(決裁の権限の出所)の中身では受け付けない。語の判定は、狭めれば緩み、広げれば正当な書き方を拒むため採らない
  const fm = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').match(/^\| 体制の法的な形態\(自己の任命の例外\) \|([^\n]*)\|\s*$/m) : null;
  const fv = (fm ? fm[1] : '').normalize('NFKC').trim();
  const form = fv === '個人事業主' ? 'sole' : fv === '1名で代表権を持つ法人' ? 'corp' : null;
  return { filled, form, externalRef: /登記|議事録/.test(t) };
}
/** 判定記録の判定日時の比べる形(分までの手元の時刻、時刻が無ければ日付) */
const judgedKeyOf = (r) => {
  const j = String(r?.judgedAt ?? '').trim();
  const t = j.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  return t ? `${t[1]}T${t[2]}` : /^\d{4}-\d{2}-\d{2}/.test(j) ? j.slice(0, 10) : null;
};
/**
 * 判定記録のゲートの識別(G-1・SG など)。G・SG に当たらないときは、ゲート欄の値(NFKC・前後の空白と強調を除く)を識別とする
 * (価値責任者の調整・事業決裁者の決裁・必達基準の判定・棚卸しなど)。同じゲートかはゲート欄の値でだけ決め、対象・種別の一致は求めない
 */
const gateCodeOf = (r) => {
  const g = String(r?.gate ?? '').normalize('NFKC').replace(/^[\s*_]+|[\s*_]+$/g, '');
  return g.match(/^(G-\d+|SG(-\d+)?)/)?.[1] ?? (g || null);
};
/** a が b より前か後か。日付だけの側があれば日付で比べる(同じ日は ambiguous) */
const cmpKey = (a, b) => {
  if (a.length === 10 || b.length === 10) {
    const x = a.slice(0, 10);
    const y = b.slice(0, 10);
    return x === y ? 0 : x < y ? -1 : 1;
  }
  return a === b ? 0 : a < b ? -1 : 1;
};

/**
 * 決定待ちの期間(1-D・突合 X-5)。変化点の記録の行から、兼務ごとに決定待ちの始まりと終わり(決定・解消・発生へ戻る)を導く。
 * 旧い構成から移行した決定待ちで、行の無いもの(この規定を含む版で記録した変化点がまだ無い)は、版の切り替えの記録があればそこを起点とし、無ければ数えない(X-6)
 */
export function separationPendingIntervals(config) {
  const log = Array.isArray(config?.changeLog) ? config.changeLog : [];
  const open = new Map();
  const out = [];
  for (const e of log) {
    const at = e?.at ?? e?.date ?? null;
    (e?.diff ?? []).forEach((line, j) => {
      const m = String(line).match(PARTY_ROW);
      if (!m) return;
      const key = `${m[1]}@${m[2]}`;
      const text = m[3];
      const kind = e.rowKinds?.[j];
      const start = () => {
        if (!open.has(key)) open.set(key, { label: m[1], party: m[2], start: at });
      };
      const end = () => {
        const o = open.get(key);
        if (o) {
          out.push({ ...o, end: at });
          open.delete(key);
        }
      };
      if (/が解消する/.test(text) || /^選択の余地が無くなった/.test(text)) end();
      else if (/^(選択の余地が生じた|決定待ち\(旧い構成からの移行)/.test(text)) start();
      else if (kind === 'loosen') {
        const signer = e.decidedBy ? personKey(config, e.decidedBy) : null;
        if (signer && (signer !== m[2] || e.selfDecided === true)) end();
        else start();
      }
    });
  }
  for (const o of open.values()) out.push({ ...o, end: null });
  // 行の無い移行の決定待ち(版の切り替えの記録を起点とする。記録が無ければ数えない)
  for (const st of separationStates(config)) {
    if (st.state !== 'pending' || !st.migrated || !st.since) continue;
    if (out.some((o) => o.label === st.label && o.party === st.party && o.end === null)) continue;
    out.push({ label: st.label, party: st.party, start: st.since, end: null, migrated: true });
  }
  return out;
}

/**
 * 決定待ちのまま記録したゲート判定(1-D・突合 X-5)。期限は、選択の余地が生じた変化点の後の最初のゲート判定より前。
 * 決定待ちの期間に記録した判定記録を、記載の欠落として返す。後で決定(または解消)しても欠落のまま残り、解くのは、
 * 決定の後にそのゲートを判定し直した記録だけである。判定記録の時刻は、変化点の記録と同じ時刻帯で書かれたものとして比べる
 */
export function pendingSeparationProblems(config, gateRecords = []) {
  const out = [];
  for (const iv of separationPendingIntervals(config)) {
    if (!iv.start) continue;
    const startKey = String(iv.start).slice(0, 16);
    const endKey = iv.end ? String(iv.end).slice(0, 16) : null;
    const hits = gateRecords.filter((r) => {
      const k = judgedKeyOf(r);
      if (!k || cmpKey(k, startKey) < 0) return false;
      if (endKey && cmpKey(k, endKey) > 0) return false;
      if (!endKey) return true;
      // 決定の後に同じゲートを判定し直した記録があれば、欠落を解く
      const code = gateCodeOf(r);
      return !gateRecords.some((x) => x !== r && code && gateCodeOf(x) === code && judgedKeyOf(x) && cmpKey(judgedKeyOf(x), endKey) > 0);
    });
    if (!hits.length) continue;
    const who = personName(config, iv.party);
    out.push(
      iv.end
        ? `${iv.label}(当事者 ${who})の決定待ちの間(${iv.start} 〜 ${iv.end})に記録したゲート判定(${hits.map((r) => r.file).join(', ')})は、記載の欠落です。決定の後に、そのゲートを判定し直した記録で解きます(標準 第3章 3.5)`
        : `${iv.label}(当事者 ${who})は決定待ちです(起点: ${iv.start}${iv.migrated ? '。旧い構成からの移行' : ''})。` +
            `決定待ちのまま記録したゲート判定(${hits.map((r) => r.file).join(', ')})は、記載の欠落です。兼務を解くか、本人以外の記名で兼務を続ける決定(/process-change の keepSeparations)を出し、その後にゲートを判定し直します(標準 第3章 3.5・3.13.3)`
    );
  }
  return out;
}

/**
 * 規模の規則が分離を必須とした役割の組を、兼務禁止表の形で返す(第8章 軸A「10名以上は分離必須」)。
 * 規則の mustSplitFrom から導出する。手で書かせる欄にしない
 */
export function sizeSeparations(result) {
  const out = [];
  for (const r of KB.roles ?? []) {
    const other = result.profile[`role:${r.id}`]?.params?.mustSplitFrom;
    if (!other) continue;
    out.push({
      id: `sep-size-${r.id}-${other}`,
      roles: [r.id, other],
      scope: 'team-size',
      reason: '10名以上の体制では、価値判断と技術判断の相互の牽制を保つため、兼務を禁止する(第3章 3.5。根拠の水準は EV-0156。E0)',
      exception: 'none',
      gate: null,
      source: 'https://takenori-kusaka.github.io/process-compass/phase4-process-design/tailoring-guide/',
    });
  }
  return out;
}

export function separationSummary(config) {
  const f = seatSeparationFindings(config);
  return (
    `兼務禁止への抵触 ${f.violations.length} 件 / 代償措置つきの例外 ${f.excepted.length} 件 / ` +
    `記録した成立しない兼務禁止(逸脱の閉じた列挙に無い) ${f.deviated.length} 件 / ` +
    `同一人物のため独立が成立しない組 ${f.notIndependent.length} 件 / 責任者が未記入の席 ${f.blank} 席`
  );
}

/**
 * 兼務禁止ではないが、非推奨の席の組(標準 第3章 3.5)。拒否せず、注記として出す
 */
export function seatPairingNotes(config, { d0 } = {}) {
  const seats = config.seats ?? [];
  const seatOf = (id) => seats.find((s) => s.role === id);
  const out = [];
  // 非推奨の兼務(3〜9名の価値責任者 × 技術判断者、3名以上の事業決裁者 × 価値責任者。標準 第3章 3.5)。拒否しない。
  // D-0 の本文(d0)を渡されたときは記録の有無で出し分ける(突合 X-6)。記録のある兼務は出さない(記録が無い間だけ出し続ける)。
  // D-0 が無い・渡されないときは、記録の有無を判定せずに出す
  const pairs = discouragedPairings(config);
  if (typeof d0 === 'string') {
    const unrecorded = new Set(discouragedUnrecorded(config, d0).map((p) => p.roles.join('|')));
    for (const p of pairs) if (unrecorded.has(p.roles.join('|'))) out.push(discouragedText(p, { recorded: false }));
  } else {
    for (const p of pairs) out.push(discouragedText(p));
  }
  return out;
}
/** 変化点の記録1件。記録する内容は標準 第3章 3.13.4 の5点による */
export function changeLogEntry(e) {
  return {
    // date は発効日(手元の時刻帯の日付。入力で指定できる)。at は記録した時刻(オフセットつき。順序の比較に使う)
    date: e.date,
    at: e.at ?? localIso(),
    kind: e.kind,
    changePoint: CHANGE_KINDS[e.kind] ?? null,
    summary: e.summary ?? null,
    result: e.result ?? 'changed',
    direction: e.direction ?? 'none',
    d0Before: e.d0Before ?? null,
    d0After: e.d0After ?? null,
    diff: e.diff ?? [],
    // 差分の行ごとの種類(diff と同じ順。任免・緩める・名簿の表記の変更・厳しくする・未達の発生・none)。標準 第3章 3.13.4。
    // 渡されない記録(移行・取り込みなど)は欄を持たない
    ...(Array.isArray(e.rowKinds) ? { rowKinds: e.rowKinds } : {}),
    // 未達・逸脱・列挙に無い離脱の発生。決定ではなく事実であり、記名を待たずに反映する(第3章 3.13.3)
    arising: e.arising ?? [],
    separationRecheck: e.separationRecheck ?? null,
    invalidatedChecks: e.invalidatedChecks ?? [],
    expired: e.expired ?? [],
    recheckDue: e.recheckDue ?? null,
    decidedBy: e.decidedBy ?? null,
    reason: e.reason ?? null,
    // 前任の決定者が体制から外れ、組織上の任命権者の記名で任免を決定した(第3章 3.13.3 / 3.13.4 記録5)
    ...(e.appointerSigned ? { appointerSigned: true } : {}),
    // 決定者が自分に関わる変更を、当事者以外で記名できる者がいない体制で自分の記名で決めた(自己の決定。第3章 3.13.3)
    ...(e.selfDecided ? { selfDecided: true } : {}),
    // 1名の体制で、新任の決定者が自分の任命を自分の記名で確定した(自己の任命。第3章 3.13.3 の例外。IMPL-0342)
    ...(e.selfAppointed ? { selfAppointed: true, ...(e.selfAppointedNoExternalRef ? { selfAppointedNoExternalRef: true } : {}) } : {}),
    // 人の名簿の表記の変更(同じ人の氏名またはアカウント)。旧い値と新しい値を残す(K67)
    ...(e.rosterEdits?.length ? { rosterEdits: e.rosterEdits } : {}),
    // アカウント名の機械検査を、人のアカウントとして確認した記録(本人以外の記名。decidedBy が記名)
    ...(e.accountConfirmations?.length ? { accountConfirmations: e.accountConfirmations } : {}),
    // 氏名の確認(nameConfirmed)の記録(本人以外の記名。decidedBy が記名。8 の付記)
    ...(e.nameConfirmations?.length ? { nameConfirmations: e.nameConfirmations } : {}),
    // 本人以外の確認で記名者を照合した既存の記録。照合の日付と記名者は、この記録の date と decidedBy。
    // 既存の記録が作られた時点の確認ではない。既存の記録は書き換えない
    ...(e.laterSignerCheck?.records?.length ? { laterSignerCheck: e.laterSignerCheck } : {}),
    // 承認待ちのあいだ保持していた委任の宣言を、この変化点で有効にした席(宣言した時点の決定者と理由)
    ...(e.intentApplied?.length ? { intentApplied: e.intentApplied } : {}),
    // 委任の規則の追加・拡大を承認した者(AI維持管理者の席の責任者)と、対象の規則
    ruleApprovedBy: e.ruleApprovedBy ?? null,
    ruleApproval: e.ruleApproval ?? null,
    // 名義の機械検査を人が上書きした氏名(その時点の名簿による)
    nameOverrides: e.nameOverrides ?? [],
    // ステージを前へ戻す変更は、ステージ移行ゲート(SG)の判定による
    sgRecord: e.sgRecord ?? null,
    // AI が使えない期間(変化点に数えない。保証の開示の項目7 へ出す)
    outage: e.outage ?? null,
    // 従う本標準の版の切り替え(第1章 1.10.3)と、適用の終了(同 1.10.4)。該当する種別だけが持つ
    ...(e.edition ? { edition: e.edition } : {}),
    ...(e.end ? { end: e.end } : {}),
    // 構成の形式の移行(種別 migrate)。移行元と移行先の版
    ...(e.migrate ? { migrate: e.migrate } : {}),
    // 準拠テンプレートの更新の取り込み(種別 intake)。前後のコミット・知識ベースの版と、取り直す直前の乖離
    ...(e.intake ? { intake: e.intake } : {}),
    // 即時通知(第3章 3.13.6)。対象でなければ null。通知先と通知日が未記入の記録は、証跡の集約が欠落として扱う
    notice: e.notice ?? null,
    // 種別 notice の記録が、どの記録の通知を埋めるか(changeLog の添字)
    ...(e.noticeFor != null ? { noticeFor: e.noticeFor } : {}),
    // 過去に記録された event・restriction は、変更記録の連鎖を保つために写す(本標準は新しく記録させない)
    ...(e.event ? { event: e.event } : {}),
    ...(e.restriction ? { restriction: e.restriction } : {}),
    // 要約値の連鎖(sealChangeLog が書く)。stateHash は changeLog を除いた構成、prevHash は直前の記録
    prevHash: null,
    stateHash: null,
  };
}

// ---------------------------------------------------------------- 体制の変化点

const GATE_RANK = { required: 3, simplified: 2, unmet: 1, omitted: 0 };
const gateRank = (s) => (String(s ?? '').startsWith('merged-into-') ? 1 : GATE_RANK[s] ?? 3);
const RULESET_RANK = { regulated: 4, safety: 3, team: 2, 'team-core': 1 };

/**
 * 変化点の前後の構成を比べる(標準 第8章「準拠テンプレートが備える手段」)。
 *
 * 出力は3つ。構成の差分、失効と発生の一覧、残作業。
 * 統制を緩める向きの変更は loosens へ入れる。緩める向きを、この手段の側で確定させない。
 * 確定は、記名した者の決定による。決定できるのは、対象の席の責任者、または事業決裁者の
 * 席の責任者(D-0 表1「体制と運用形態」の決定者。governance.structureDecider)に限る
 * (loosenItems の seat。null は後者に限る)。
 *
 * 人の離脱などで統制が成立しなくなった変化は、緩める向きの決定ではなく、未達・逸脱・列挙に無い離脱の
 * 発生である。arising へ入れ、記名を待たずに反映する(第3章 3.13.3)。
 */
/**
 * 氏名の確認の旨があり、本人以外の記名の記録が無いため効いていない名簿の人(記録の無い旧い確認・2名以上の名簿の本人の記名だけの確認)が、
 * 拒否・席の引き下げの原因に含まれるときの案内。含まれなければ null
 */
function unconfirmedSignerHint(config, mentioned) {
  const who = (Array.isArray(config?.people) ? config.people : []).filter(
    (p) => p?.nameConfirmed === true && aiNameReason(p.name) && nameConfirmationState(config, p) === 'invalid' && mentioned(p)
  );
  if (!who.length) return null;
  return (
    `${who.map((p) => p.name).join(', ')} の氏名の確認に、本人以外が記名した記録がありません(記録の無い旧い確認、または2名以上の名簿で本人の記名だけの確認)。` +
    'この人が記名した既存の記録(委任の規則の決定と承認、変更種別の登録)と、この人の記名は、そのため受け付けられません。' +
    '本人以外の名簿の人がその氏名を確認する変化点では、確認を数えた後の構成で照合するため通ります' +
    '(/process-change 種別 accountable で名簿をそのまま渡し、AI を示す語を含まない本人以外の decidedBy と reason を付ける。同じ PR でかまいません)'
  );
}

/** 後で数えられない確認の拒否の文。原因と、記名できる人を案内する */
function uncountableConfirmationText(what, decidedBy) {
  const why = aiNameReason(decidedBy)
    ? `記名者の名義 "${decidedBy}" は AI を示す語を含みます(${aiNameReason(decidedBy)})。本人以外の確認が済んでいても、AI を示す語を含む氏名の人の記名は、AI の名義の記名に当たり、確認の記録として数えません`
    : `記名者 "${decidedBy}" の記名は、確認の数え方(本人以外の、AI を示す語を含まない名簿の人の記名。体制の内の人が1名の名簿では本人の記名も)に当たりません`;
  return (
    `${what}の記名を受け付けられません: ${why}。後で数えられない確認は、記録の時点で受け付けません。` +
    '確認される本人以外の、AI を示す語を含まない、この変化点より前から名簿にいる人が記名します(確認と任命は同じ変化点で出せます)'
  );
}

/**
 * この変化点で記名して記録する氏名の確認(nameConfirmed)の対象。{ id, name } の一覧。
 * 記録で効いている確認(本人以外の記名、1名の体制の本人の記名)は含めない。未記録の確認と、2名以上になって本人の記名では
 * 足りなくなった確認を含める(8 の付記と追加の裁定)。
 * 差分(diffConfig の nameConfirmItems)と、変化点の記録の nameConfirmations は、この1つの関数から作る
 */
export function pendingNameConfirmations(before, after, { decidedBy = null } = {}) {
  return nameConfirmationCandidates(before, after).filter((c) => !(decidedBy && !c.explicit && !nameConfirmationCount(after, c.id, decidedBy)));
}

/**
 * 名簿に既にある確認の旨のうち、この変化点の記名者の記名では数えられないため、変化点の記録へ載せない確認。
 * 記名者が明示した確認(この変化点で確認の旨を書いた確認)は含めない。明示した確認で数えられないものは、記録の時点で拒否する
 */
export function droppedNameConfirmations(before, after, decidedBy) {
  if (!decidedBy) return [];
  return nameConfirmationCandidates(before, after).filter((c) => !c.explicit && !nameConfirmationCount(after, c.id, decidedBy));
}

// 記録で効いていない確認の旨の一覧。explicit は、この変化点で確認の旨を書いた(前の名簿に同じ氏名の確認の旨が無い)確認
function nameConfirmationCandidates(before, after) {
  const out = [];
  // 確認待ち(1名から2名以上へ移る変化点の、本人の自己申告の確認)は、この変化点では記名を求めない。後の変化点で本人以外が確認する(AR-2)
  const awaiting = new Set(awaitingSelfConfirmations(before, after));
  const had = new Map((Array.isArray(before?.people) ? before.people : []).map((p) => [p?.id, p]));
  for (const p of Array.isArray(after?.people) ? after.people : []) {
    if (!p?.id || p.nameConfirmed !== true || !aiNameReason(p.name) || awaiting.has(p.id)) continue;
    const st = nameConfirmationState({ ...after, changeLog: before?.changeLog ?? [] }, p);
    if (st === 'other' || st === 'self') continue;
    const prev = had.get(p.id);
    out.push({ id: p.id, name: p.name, explicit: !(prev?.nameConfirmed === true && prev.name === p.name) });
  }
  return out;
}

/**
 * 確認待ちの氏名(追加の裁定 AR-2)。名簿の体制の内の人が1名から2名以上へ移る変化点で、前の名簿で効いていた
 * 本人の自己申告の確認(本人の記名・未記録)の id の一覧。1つの変化点の記名者は1人であり、同じ変化点で2人目が本人の氏名を確認する形は
 * 成り立たないため、その変化点では確認待ちとして受け付ける。書き出した構成では効かず(invalid)、契約検査と出荷の証跡の集約が欠落として扱う
 */
export function awaitingSelfConfirmations(before, after) {
  if (insiderCount(before) !== 1 || insiderCount(after) < 2) return [];
  const now = new Map((Array.isArray(after?.people) ? after.people : []).map((p) => [p?.id, p]));
  const out = [];
  for (const p of Array.isArray(before?.people) ? before.people : []) {
    if (!p?.id || p.external === true || p.nameConfirmed !== true || !aiNameReason(p.name)) continue;
    const st = nameConfirmationState(before, p);
    if (st !== 'self' && st !== 'unrecorded') continue;
    const q = now.get(p.id);
    if (q?.nameConfirmed === true && q.name === p.name) out.push(p.id);
  }
  return out;
}

/** 手戻り率の基準値の決め方(IMPL-1006)の表示名 */
const METHOD_LABEL = { 'pre-measurement': '実測前の組織の値', measured: '実測から' };
/** 構成の手戻り率の基準値の、最後の記録の決め方(値を外した状態・記録の無い旧い値は null) */
function baselineMethodOf(cfg) {
  const w = cfg?.reworkBaseline;
  if (!w || w.percent === null || w.percent === undefined) return null;
  const last = Array.isArray(w.history) ? w.history[w.history.length - 1] : null;
  return REWORK_BASELINE_METHODS.includes(last?.method) ? last.method : null;
}

export function diffConfig(before, after, opts = {}) {
  const diff = [];
  const loosenItems = [];
  const tightens = [];
  const expired = [];
  const arising = [];
  const resolved = [];
  const candidates = [];
  const remaining = [];
  // 任免の決定(席の責任者の任命・交代、D-0 表1 の決定者の変更)。緩める向きとは別に、決定者の記名を要する
  const appointItems = [];
  // 差分の行ごとの種類(diff の添字 → 種類。印の無い行は none)。記録の rowKinds になる(標準 第3章 3.13.4)
  const kindAt = new Map();
  const mark = (kind, index = diff.length - 1) => kindAt.set(index, kind);
  const push = (line, b, a, seat = null, extra = {}) => {
    diff.push(line);
    if (a < b) {
      loosenItems.push({ line, seat, ...extra });
      mark('loosen');
    } else if (a > b) {
      tightens.push(line);
      mark('tighten');
    }
  };
  const seatIn = (c, role) => (c.seats ?? []).find((s) => s.role === role);

  // 人が実際に減ったか。未達・逸脱・列挙に無い離脱を「発生」(決定ではない事実)として扱えるのは、名簿の体制内の人が
  // 減った場合、または席の責任者が名簿から外れた場合に限る。人が減っていないのに、回答や席の入力で
  // 独立レビューや承認数を下げる変更は、緩める向きの決定である(第3章 3.13.2 / 3.13.3)
  const insiders = (c) => (c.people ?? []).filter((p) => p?.external !== true);
  const afterIds = new Set((after.people ?? []).map((p) => p.id));
  const heldBefore = new Set((before.seats ?? []).map((s) => findPerson(before, s.accountable)?.id).filter(Boolean));
  const left = (before.people ?? []).filter((p) => !afterIds.has(p.id));
  const departure = insiders(after).length < insiders(before).length || left.some((p) => heldBefore.has(p.id));

  // 軸の入力。統制が下がる向きへ戻す入力は、ゲートの状態が変わらなくても緩める向きとして扱う
  const AXIS_ORDER = {
    'q-biz-phase': ['poc', 'mvp', 'growth', 'stable'],
    'q-criticality': ['cl0', 'cl1', 'cl2', 'cl3'],
    'q-quality': ['quality-standard', 'quality-high', 'quality-regulated'],
  };
  let stageBack = false;
  let criticalityLowered = null;
  for (const [k, v] of Object.entries(after.answers ?? {})) {
    const b = before.answers?.[k];
    if (b === v) continue;
    const order = AXIS_ORDER[k];
    const lowered = order && order.indexOf(b) >= 0 && order.indexOf(v) >= 0 && order.indexOf(v) < order.indexOf(b);
    if (!lowered) {
      diff.push(`回答 ${k}: ${b ?? '(なし)'} → ${v}`);
    } else if (k === 'q-biz-phase') {
      stageBack = true;
      push(
        `回答 ${k}: ${b} → ${v}(事業ステージを前へ戻す。ステージ移行ゲート(SG)の判定による。${structureDeciderLabel(after)}の記名を要する)`,
        1,
        0,
        null,
        { stageBack: true }
      );
    } else {
      push(`回答 ${k}: ${b} → ${v}(区分を下げる。根拠の記録を要する)`, 1, 0);
      // 安全重要度を下げる操作は、D-0 節16 の「区分の引き下げの根拠」の実在を、反映の前に確かめる(IMPL-0451)
      if (k === 'q-criticality') criticalityLowered = { from: b, to: v };
    }
  }

  const becameUnmet = (key) => after.gates?.[key]?.state === 'unmet' && before.gates?.[key]?.state !== 'unmet';

  // 体制の縮小(人の離脱)だけが入力の変化であるとき、チーム規模の回答から導かれるゲート・承認数・
  // ブランチ保護の変化は、緩める向きの決定ではなく事実の帰結である。記名を待たずに反映する(第3章 3.13.3)。
  // ステージや区分の入力も同時に変わる場合は、どの入力の帰結かを分けられないため、決定として扱う
  const SIZE_ORDER = ['size-1-2', 'size-3-9', 'size-10plus'];
  const changedAnswers = [...new Set([...Object.keys(before.answers ?? {}), ...Object.keys(after.answers ?? {})])].filter(
    (k) => before.answers?.[k] !== after.answers?.[k]
  );
  const shrinkOnly =
    departure &&
    SIZE_ORDER.indexOf(after.answers?.['q-team-size']) < SIZE_ORDER.indexOf(before.answers?.['q-team-size']) &&
    changedAnswers.every((k) => k === 'q-team-size' || k === 'q-external-reviewer');
  // 独立レビュー(G-6)の未達が事実であるのは、人が減った結果、作成を指示する席の責任者のほかに、
  // 確認できる人が名簿に残っていない場合に限る。相手が残っているのに確認者を置かないのは決定である
  const author = personKey(after, seatIn(after, 'dev-verifier')?.accountable);
  // 組織上の任命権者は確認者ではない。数えない
  const others = (after.people ?? []).filter((p) => p.id !== author && p.appointer !== true).length;
  const g6Forced = departure && becameUnmet('g6') && others === 0;
  // 1名の体制では、席の兼務に選択の余地がない。兼務の列挙に無い離脱を決定として扱わない
  const soleInsider = insiders(after).length === 1;
  /** 回答から導かれる値の変化。体制の縮小の帰結であれば、発生として扱う */
  const derived = (line, b, a) => {
    if (a < b && shrinkOnly) {
      diff.push(line);
      mark('arising');
      arising.push(`体制の縮小に伴う変化: ${line}`);
    } else push(line, b, a);
  };
  /** 独立レビューの未達に伴う変化。人が減って確認者がいなくなった場合に限り、発生として扱う */
  const g6Bound = (line, b, a) => {
    if (a < b && g6Forced) {
      diff.push(line);
      mark('arising');
      arising.push(`未達の発生に伴う変化: ${line}(承認する人がいない)`);
    } else if (a < b && becameUnmet('g6')) {
      push(`${line}(人は減っていない、または確認できる人が名簿に残っている。独立レビューを置かない決定である)`, b, a);
    } else derived(line, b, a);
  };

  // 規模の境界で変わる設定(レビューの方式、出荷判定者の方式)。並びは統制の弱い順
  const PARAM_RANK = {
    approverMode: ['value-owner-merged', 'named-concurrent', 'dedicated-qa'],
    reviewMode: ['external', 'internal-separated', 'internal-plus-core-external'],
  };
  for (const [key, g] of Object.entries(after.gates)) {
    const b = before.gates?.[key]?.state;
    if (b !== g.state) {
      const line = `${g.label}: ${stateLabel(b ?? 'required')} → ${stateLabel(g.state)}`;
      if (key === 'g6') g6Bound(line, gateRank(b), gateRank(g.state));
      // 独立レビュー以外の未達(技術スタックが未確定のままステージが進んだ、など)は、入力の帰結として表示する
      else if (becameUnmet(key)) {
        diff.push(line);
        mark('arising');
      } else derived(line, gateRank(b), gateRank(g.state));
    }
    const bp = before.gates?.[key]?.params ?? {};
    for (const k of new Set([...Object.keys(bp), ...Object.keys(g.params ?? {})])) {
      const x = bp[k];
      const y = g.params?.[k];
      if (x === y) continue;
      const line = `${g.label} の設定 ${k}: ${x ?? 'なし'} → ${y ?? 'なし'}`;
      const order = PARAM_RANK[k];
      if (order && order.includes(x) && order.includes(y)) derived(line, order.indexOf(x), order.indexOf(y));
      else if (typeof x === 'number' && typeof y === 'number') derived(line, x, y);
      else diff.push(line);
    }
  }

  const ba = before.review?.requiredApprovals ?? 0;
  const aa = after.review?.requiredApprovals ?? 0;
  if (ba !== aa) g6Bound(`必須の承認数: ${ba} → ${aa}`, ba, aa);

  if ((before.ruleset ?? null) !== (after.ruleset ?? null)) {
    const line = `ブランチ保護: ${before.ruleset ?? 'なし'} → ${after.ruleset ?? 'なし'}`;
    g6Bound(line, RULESET_RANK[before.ruleset] ?? 0, RULESET_RANK[after.ruleset] ?? 0);
    remaining.push(
      after.ruleset
        ? `ブランチ保護を適用する(人が実行する。エージェントは実行しない): gh api repos/{owner}/{repo}/rulesets --input .github/rulesets/${after.ruleset}.json`
        : 'ブランチ保護を、承認を強制するルールセットから承認を強制しないルールセットへ替える場合は、人が実行する(gh api repos/{owner}/{repo}/rulesets --input .github/rulesets/checks-only.json。PR を必須にするなら checks-only-pr.json)と、旧いルールセットの解除。外す理由を判断記録へ残す'
    );
  }

  // 規模の規則が分離を必須とした組(10名以上)
  const sepIds = (c) => new Set((c.separations ?? []).filter((s) => s.scope === 'team-size').map((s) => s.id));
  const roleName = (id) => seatIn(after, id)?.name ?? id;
  for (const s of (after.separations ?? []).filter((x) => x.scope === 'team-size')) {
    if (!sepIds(before).has(s.id)) push(`兼務禁止: ${s.roles.map(roleName).join(' × ')} を分離必須とする(10名以上)`, 0, 1);
  }
  for (const s of (before.separations ?? []).filter((x) => x.scope === 'team-size')) {
    if (!sepIds(after).has(s.id)) derived(`兼務禁止: ${s.roles.map(roleName).join(' × ')} の分離必須が外れる(10名未満)`, 1, 0);
  }

  // 未達と、逸脱・列挙に無い離脱。消えたゲートの逸脱は例外の失効として挙げる(第3章 3.5.2)
  const keysOf = (list, keyFn) => new Set((list ?? []).map(keyFn));
  const unmetKey = (u) => u.gate;
  for (const u of after.unmet ?? []) {
    if (keysOf(before.unmet, unmetKey).has(u.gate)) continue;
    // 決定として扱う独立レビューの未達は、緩める向きの変更の側へ出ている
    if (u.gate !== 'g6' || g6Forced) arising.push(`未達の発生: ${u.label} — ${u.reason}`);
  }
  for (const u of before.unmet ?? []) {
    if (!keysOf(after.unmet, unmetKey).has(u.gate)) resolved.push(`未達の解消: ${u.label}`);
  }
  // 兼務の鍵は、席の組と当事者(名簿の id)。当事者が替われば、旧い兼務の解消と新しい兼務の発生の行を出す(1-A)
  const beforeDevKeys = new Set((before.deviations ?? []).map((d) => deviationKeyOf(before, d)));
  const afterDevKeys = new Set((after.deviations ?? []).map((d) => deviationKeyOf(after, d)));
  // 選択の余地(体制の内の人が2人以上)。兼務禁止を「成立しない」として記録できるのは、別の人を置けない場合に限る(第3章 3.5。1-G・R-4)
  const choiceAfter = !soleInsider && hasSeparationChoice(after);
  const statesBefore = new Map(separationStates(before).map((s) => [`${s.separationId}@${s.party ?? ''}`, s]));
  // 決定待ちの兼務を続ける決定(入力 keepSeparations。席の組の id の配列)。記名者は当事者以外(第3章 3.13.3)
  const keep = new Set(Array.isArray(opts.keepSeparations) ? opts.keepSeparations : []);
  const keepUsed = new Set();
  for (const d of after.deviations ?? []) {
    const term = deviationTerm(d);
    const rowLabel = d.gate ? d.label : deviationRowLabel(after, d);
    const party = d.gate ? null : deviationParty(after, d);
    if (beforeDevKeys.has(deviationKeyOf(after, d))) {
      if (d.gate) continue;
      const st = statesBefore.get(deviationKeyOf(after, d));
      if (choiceAfter && keep.has(d.separationId) && st && st.state !== 'decided') {
        keepUsed.add(d.separationId);
        push(`${rowLabel}: ${term}を続ける(別の人を置ける体制で、同じ人が兼ねる決定である。${separationAllocationText(after, d)})`, 1, 0, null, { party, separationId: d.separationId });
      } else if (choiceAfter && st?.state === 'arising') {
        // 選択の余地が生じた(体制の内の人が1人から2人以上になった)。人を足す反映は止めない。期限までに解くか、記名で決める(1-D)
        diff.push(`${rowLabel}: 選択の余地が生じた(決定待ち。この後の最初のゲート判定より前に、兼務を解くか、記名で兼務を続ける決定をする)`);
        remaining.push(
          `${d.label}(当事者 ${personName(after, party)})は決定待ちになった。この後の最初のゲート判定より前に、兼務を解くか、/process-change の keepSeparations に "${d.separationId}" を書いて兼務を続ける決定をする。` +
            '当事者が D-0 表1 の決定者なら、本人以外が記名する。決めないまま記録したゲート判定は、判定記録の検査と出荷の証跡の集約が記載の欠落として扱う(標準 第3章 3.5・3.13.3)'
        );
      } else if (choiceAfter && st?.state === 'pending' && st.migrated) {
        // 旧い構成から移行した決定待ち。この規定を含む版で記録した最初の変化点を、期限の起点とする
        diff.push(`${rowLabel}: 決定待ち(旧い構成からの移行。この後の最初のゲート判定より前に、兼務を解くか、記名で兼務を続ける決定をする)`);
      } else if (!choiceAfter && st && st.state !== 'arising') {
        diff.push(`${rowLabel}: 選択の余地が無くなった(体制の内の人が1人。発生の扱いへ戻る)`);
        mark('arising');
      }
      continue;
    }
    // ゲートの逸脱(出荷判定者の兼務)は、チーム規模の回答から導かれる。席の兼務の列挙に無い離脱は、席の入力から導かれる
    const fact = d.gate ? shrinkOnly : !choiceAfter;
    if (fact) {
      arising.push(`${term}の発生: ${d.label} — ${d.rule}`);
      diff.push(`${rowLabel}: ${term}が生じる`);
      mark('arising');
    } else {
      if (!d.gate && keep.has(d.separationId)) keepUsed.add(d.separationId);
      push(
        d.gate
          ? `${d.label}: ${term}が生じる(人は減っていない。体制の入力を下げる決定である)`
          : `${rowLabel}: ${term}が生じる(別の人を置ける体制で、同じ人が兼ねる決定である。${separationAllocationText(after, d)})`,
        1,
        0,
        null,
        d.gate ? {} : { party, separationId: d.separationId }
      );
    }
  }
  for (const d of before.deviations ?? []) {
    if (!afterDevKeys.has(deviationKeyOf(before, d))) {
      expired.push(d.gate ? `例外の失効: ${d.label}(${d.source})。兼務を解く` : `${deviationTerm(d)}の解消: ${deviationRowLabel(before, d)}`);
      push(`${d.gate ? d.label : deviationRowLabel(before, d)}: ${deviationTerm(d)}が解消する`, 0, 1);
    }
  }
  const keepProblems = [...keep]
    .filter((id) => !keepUsed.has(id))
    .map(
      (id) =>
        `keepSeparations の "${id}" は、この変化点で続ける決定ができる兼務ではありません。続ける決定ができるのは、変化点の後も続き、別の人を置ける体制で、決定待ち(発生で入り、選択の余地が生じた)の兼務です(標準 第3章 3.5・3.13.3)`
    );

  // 出荷できない状態。決定ではなく事実であり、記名を待たずに反映する
  if (!before.shipBlocked && after.shipBlocked) {
    diff.push('出荷できない状態: なし → あり');
    mark('arising');
    arising.push(`出荷できない状態の発生: ${after.shipBlocked.reason}`);
    remaining.push(
      '出荷できない状態である。出荷判定(G-7)の証跡の集約は失敗する。体制を3名以上へ戻す、危害の帰結を設計で下げる、当該の機能を実施しない、のいずれかを人が決める(標準 第8章 軸E)'
    );
  } else if (before.shipBlocked && !after.shipBlocked) {
    diff.push('出荷できない状態: あり → なし');
    resolved.push('出荷できない状態の解消(体制が最小体制を満たした、または区分が変わった)');
  }

  // 人の名簿
  const rosterOf = (c) => Object.fromEntries((c.people ?? []).map((p) => [p.id, p]));
  const bp = rosterOf(before);
  const ap = rosterOf(after);
  const accountsOf = (p) => (Array.isArray(p.accounts) ? p.accounts : []).map(accountText).join(', ');
  // 名簿の既存の行の書き換え(K67 / 第3章 3.13.3)。氏名とアカウントの両方を変える変更は、別の人への差し替えであり
  // 拒否する(rosterSwaps)。氏名だけ、またはアカウントだけの変更は、同じ人の表記の変更として扱い、D-0 表1
  // 「体制と運用形態」の決定者の記名と理由を要する(renameItems)。変更記録へ旧い値と新しい値を残す(rosterEdits)
  const rosterSwaps = [];
  const addItems = [];
  const renameItems = [];
  const rosterEdits = [];
  const priorDeciderRow = findPerson(before, (before.seats ?? []).find((s) => s.role === structureDeciderSeat(before))?.accountable);
  // 名簿の行ごとの差分の添字(表記の変更・任命権者を置く変更の種類を付ける)
  const rosterRows = new Map();
  const rosterRow = (id) => rosterRows.set(id, [...(rosterRows.get(id) ?? []), diff.length - 1]);
  for (const [id, p] of Object.entries(ap)) {
    if (!bp[id]) {
      diff.push(`人の名簿: 追加 ${p.name}${rosterTag(p)}`);
      rosterRow(id);
      // 名簿への追加。記名した場合の記名者は、変更前の D-0 表1 の決定者(外れていれば組織上の任命権者)に限る(標準 第4章「アカウントと人の対応表」。
      // IMPL-0480)。人を足す反映は、記名を待たずに通す(1-D)。組織上の任命権者を置く変更は、下の任免の行で照らす
      if (p.appointer !== true) addItems.push({ line: `人の名簿: 追加 ${p.name}${rosterTag(p)}`, id });
    } else {
      const nameChanged = normName(bp[id].name) !== normName(p.name);
      const accountsChanged = accountsOf(bp[id]) !== accountsOf(p);
      if (bp[id].name !== p.name || rosterTag(bp[id]) !== rosterTag(p)) {
        diff.push(`人の名簿: 変更 ${bp[id].name}${rosterTag(bp[id])} → ${p.name}${rosterTag(p)}`);
        rosterRow(id);
      }
      if (accountsChanged) {
        diff.push(`人の名簿: ${p.name} のアカウント ${accountsOf(bp[id]) || '未記入'} → ${accountsOf(p) || '未記入'}`);
        rosterRow(id);
      }
      // 表記の変更を重ねて別の人へ移す経路を作らないため、直前の値に加えて、その行を名簿へ足したときの値と比べる(K74)。
      // 氏名とアカウントの両方が足したときの値と異なることになる変更は、2回に分けても差し替えとして拒否する
      const origin = rosterOrigin(before, bp[id]);
      const offOrigin = normName(origin.name) !== normName(p.name) && origin.accounts !== accountSetKey(p.accounts);
      if ((nameChanged && accountsChanged) || ((nameChanged || accountsChanged) && offOrigin)) {
        rosterSwaps.push({
          id,
          from: `${bp[id].name}(${accountsOf(bp[id]) || 'アカウント未記入'})`,
          to: `${p.name}(${accountsOf(p) || 'アカウント未記入'})`,
          ...(nameChanged && accountsChanged ? {} : { origin: `${origin.name}(${origin.accounts || 'アカウント未記入'})` }),
        });
      } else if (nameChanged || accountsChanged) {
        const field = nameChanged ? 'name' : 'accounts';
        // 席の責任者の行なら、その席を残す(変化点の記録・D-0 の改訂履歴・品質レポートの項目7 に出す。K74)
        const seats = (before.seats ?? []).filter((s) => s.accountable && findPerson(before, s.accountable)?.id === id).map((s) => s.name);
        // 既存のログイン名に数値の識別子を足すだけの変更(ログイン名の集合は同じで、既にある識別子を変えない)。
        // 1名の体制では決定者本人のほかに記名できる人がいないため、本人の記名を受け付け、変化点の記録に区別して残す
        const beforeIds = new Map((Array.isArray(bp[id].accounts) ? bp[id].accounts : []).map((a) => [accountKey(a), accountIdOf(a)]));
        const idOnly =
          !nameChanged &&
          accountsChanged &&
          accountSetKey(bp[id].accounts) === accountSetKey(p.accounts) &&
          (Array.isArray(p.accounts) ? p.accounts : []).every((a) => {
            const was = beforeIds.get(accountKey(a));
            return was === null || was === undefined ? true : was === accountIdOf(a);
          });
        const self = Boolean(priorDeciderRow) && priorDeciderRow.id === id;
        const selfIdAddition = idOnly && self && insiderCount(after) === 1;
        const edit = {
          id,
          field,
          from: nameChanged ? bp[id].name : accountsOf(bp[id]) || null,
          to: nameChanged ? p.name : accountsOf(p) || null,
          ...(seats.length ? { seats } : {}),
          ...(selfIdAddition ? { selfIdAddition: true } : {}),
        };
        rosterEdits.push(edit);
        for (const index of rosterRows.get(id) ?? []) mark('rename', index);
        renameItems.push({
          line: `人の名簿の表記の変更(${id}): ${field === 'name' ? '氏名' : 'アカウント'} ${edit.from ?? '未記入'} → ${edit.to ?? '未記入'}${selfIdAddition ? '(本人の記名による数値の識別子の追加。1名の体制)' : ''}`,
          id,
          // 決定者本人の行の書き換えは、本人の記名では確定できない(1名の体制の識別子の追加だけは受け付ける)
          self,
          selfIdAddition,
        });
      }
    }
  }
  for (const [id, p] of Object.entries(bp)) if (!ap[id]) diff.push(`人の名簿: 削除 ${p.name}`);
  // 氏名の確認(nameConfirmed)。有効な記録(本人以外の記名)が無いまま true の確認は、この変化点で本人以外の記名を要する
  // (従来に書いた確認を含む。nameConfirmItems。8 の付記)
  const nameConfirmItems = [];
  for (const { id, name, explicit } of pendingNameConfirmations(before, after, opts)) {
    const line = `人の名簿: ${name} の氏名を実在の人の氏名として確認した(名義の機械検査の上書き${insiderCount(after) === 1 ? '。1名の体制のため本人の記名を受け付け、自己申告の氏名として開示する' : ''})`;
    diff.push(line);
    nameConfirmItems.push({ id, name, line, explicit });
  }
  // アカウント名の確認済みの上書き。足した確認は、本人以外の決定した者の記名を要する(accountConfirmItems)
  const accountConfirmItems = [];
  for (const [id, p] of Object.entries(ap)) {
    const had = new Set((Array.isArray(bp[id]?.accountsConfirmed) ? bp[id].accountsConfirmed : []).map(accountKey));
    const now = Array.isArray(p.accountsConfirmed) ? p.accountsConfirmed : [];
    for (const a of now) {
      if (had.has(accountKey(a))) continue;
      const line = `人の名簿: ${p.name} のアカウント ${a} を人のアカウントとして確認した(アカウント名の機械検査の上書き)`;
      diff.push(line);
      accountConfirmItems.push({ id, account: a, name: p.name, line });
    }
    const nowKeys = new Set(now.map(accountKey));
    for (const a of Array.isArray(bp[id]?.accountsConfirmed) ? bp[id].accountsConfirmed : []) {
      if (!nowKeys.has(accountKey(a))) diff.push(`人の名簿: ${p.name} のアカウント ${a} の確認を外した`);
    }
  }
  // 組織上の任命権者を名簿へ置く変更。決定者が体制に残っている間は、決定者の記名を要する(任命権者の
  // 名義で決定者を替える経路を、記名なしに作らせない)。決定者の席が空いている場合は、記名を待たずに置ける
  const priorDeciderHere = findPerson(after, (before.seats ?? []).find((s) => s.role === structureDeciderSeat(before))?.accountable);
  for (const [id, p] of Object.entries(ap)) {
    if (p.appointer !== true || bp[id]?.appointer === true) continue;
    if (priorDeciderHere) {
      appointItems.push({ line: `人の名簿: ${p.name} を組織上の任命権者として置く`, seat: null, decider: true, roster: true });
      for (const index of rosterRows.get(id) ?? []) mark('appoint', index);
    }
    else remaining.push(`${p.name} を組織上の任命権者として名簿へ置いた。決定者の席が空いているため、記名を待たずに置いた。任命権者が記名できるのは、次の変化点からである`);
  }

  // D-0 表1 の決定者の席。決定者を変えるのは、変更前の決定者である
  const gov = (c) => ({
    structureDecider: structureDeciderSeat(c),
    catalogRegistrar: c.governance?.catalogRegistrar ?? structureDeciderSeat(c),
  });
  const registrarName = (id) => (id === 'b4' ? 'リリース判定会(B-4)' : roleName(id));
  // 承認する役割の登録(governance.sraApprover / qaPolicySigner)。指し先を付ける・替える・外すのは、席の責任者の任免と同じく決定であり、
  // 体制と運用形態の決定者の記名と理由を要する(作成者が記名なしで自分を承認者に指す変更を通さない)。旧い構成(governance なし)から付ける変更も対象
  const APPROVAL_ROLE_LABEL = { sraApprover: '安全リスクアセスメント表の承認者', qaPolicySigner: '品質保証の方針の記名者' };
  const approvalTarget = (c, key) => {
    const r = approvalRoleOf(c, key);
    if (!r.ref) return '登録なし';
    return r.via === 'seat' ? `${r.seatName}の席(${r.ref})` : r.via === 'person' ? `${personName(c, r.ref)}(名簿 ${r.ref})` : `${r.ref}(読めない指し先)`;
  };
  for (const key of APPROVAL_ROLE_KEYS) {
    if ((before.governance?.[key] ?? null) !== (after.governance?.[key] ?? null)) {
      const line = `承認する役割「${APPROVAL_ROLE_LABEL[key]}」の登録: ${approvalTarget(before, key)} → ${approvalTarget(after, key)}`;
      diff.push(line);
      mark('appoint');
      appointItems.push({ line, seat: null, decider: true, governance: true });
    }
  }
  if (before.governance) {
    // 決定者の席そのものを変える決定。任免と同じく、統制の向きにかかわらず、前任の決定者の記名を要する
    if (gov(before).structureDecider !== gov(after).structureDecider) {
      const line = `D-0 表1「体制と運用形態」の決定者: ${roleName(gov(before).structureDecider)} → ${roleName(gov(after).structureDecider)}`;
      diff.push(line);
      mark('appoint');
      appointItems.push({ line, seat: null, decider: true, governance: true, deciderSeat: true });
    }
    if (gov(before).catalogRegistrar !== gov(after).catalogRegistrar) {
      const line = `D-0 表1「標準変更カタログへの登録」の決定者: ${registrarName(gov(before).catalogRegistrar)} → ${registrarName(gov(after).catalogRegistrar)}`;
      diff.push(line);
      mark('appoint');
      appointItems.push({ line, seat: null, decider: true, governance: true });
    }
    if ((before.governance.qaNotice ?? null) !== (after.governance?.qaNotice ?? null)) {
      // 品質保証部門の通知先(任意)。通知先を足すのは厳しくする向き、外すのは緩める向き
      const line = `D-0「品質保証部門の通知先」: ${before.governance.qaNotice ?? '定めない'} → ${after.governance?.qaNotice ?? '定めない'}`;
      push(line, before.governance.qaNotice ? 1 : 0, after.governance?.qaNotice ? 1 : 0);
    }
  }

  // 席。旧い構成(seats なし)は、全席が既定値であったものとして比べる
  const prevSeats = Object.fromEntries((before.seats ?? buildSeats()).map((s) => [s.role, s]));
  const ownedBy = Object.fromEntries(
    (after.roles ?? []).map((r) => [r.id, [...(r.gatesOwned ?? []), ...(r.gatesUnmet ?? [])]])
  );
  let credentials = false;
  let performerChanged = false;
  let modeChanged = false;
  // 席の責任者の任免(第3章 3.13.3「席の責任者の任免」)。任命・交代・後任の配置は、統制の向きに
  // かかわらず決定であり、D-0 表1「体制と運用形態」の決定者の記名と理由を要する。決定者の席の交代は、
  // 前任の決定者(体制から外れていれば、組織上の任命権者)の記名を要する。人が体制から外れて席が空く
  // ことは発生であり、記名を待たない
  const deciderRole = structureDeciderSeat(before);
  for (const s of after.seats ?? []) {
    const p = prevSeats[s.role] ?? {};
    const fromKey = personKey(before, p.accountable);
    const toKey = personKey(after, s.accountable);
    const sameName = Boolean(p.accountable) && Boolean(s.accountable) && personName(before, p.accountable) === personName(after, s.accountable);
    if ((p.accountable ?? null) !== (s.accountable ?? null) && ((fromKey && fromKey === toKey) || sameName)) {
      // 同じ人の表記だけの変更(id と氏名の書き換え)。任免ではない
      diff.push(`${s.name}: 責任者の表記 ${p.accountable} → ${s.accountable}(同じ人)`);
    } else if ((p.accountable ?? null) !== (s.accountable ?? null)) {
      const fromName = p.accountable ? personName(before, p.accountable) : null;
      const toName = s.accountable ? personName(after, s.accountable) : null;
      const line = `${s.name}: 責任者 ${fromName ?? '未記入'} → ${toName ?? '未記入'}`;
      if (!s.accountable && p.accountable && !findPerson(after, p.accountable)) {
        diff.push(`${line}(体制から外れた。席が空く)`);
        mark('arising');
        arising.push(`席が空く: ${s.name}(${fromName} が体制から外れた)`);
      } else {
        diff.push(line);
        mark('appoint');
        appointItems.push({ line, seat: s.role, decider: s.role === deciderRole, deciderSeat: s.role === deciderRole, from: fromName, to: toName });
      }
      credentials = true;
      if (s.accountable && p.accountable) {
        remaining.push(`${s.name}: 新任の責任者は暫定任命とする(標準 第3章 3.4.1)`);
      }
      // 判断を担う席の新任の責任者は、AI を使わずに判断できる力量の確認を任命時に受ける(3.4.3 要求事項1)。
      // 確認の記録(確認日・確認した者・所在)が同じ変化点に無ければ、確認を経ない任命として、集約と次の一手に「未確認」と出続ける
      if (s.accountable && JUDGE_SEAT_IDS.includes(s.role) && !s.competence) {
        remaining.push(
          `${s.name}: 新任の責任者(${toName})の、AI を使わずに判断できる力量の確認(標準 第3章 3.4.3 要求事項1。任命時)の記録が無い。` +
            `確認を経ない任命として、出荷の証跡の集約の項目7 と次の一手に「未確認」と出続ける。確認の後に、種別 accountable で seats.${s.role}.competence({ "confirmedAt", "confirmedBy", "record" })を書く(記名は要らない)`
        );
      }
      // 判断を担う4席の外の席の任命の確認は任意(3.4.1 要求事項1〜3。IMPL-0636)。失敗にせず、記録が無いことを注意として出す
      if (s.accountable && !JUDGE_SEAT_IDS.includes(s.role) && !s.competence) {
        remaining.push(`${s.name}: 新任の責任者(${toName})の任命の確認の記録が無い(標準 第3章 3.4.1 要求事項1〜3。4席の外では任意。注意として /pit と D-0 節9 に出る)。実務の成果物か演習の記録での確認の後に、種別 accountable で seats.${s.role}.competence({ "confirmedAt", "confirmedBy", "record" })を書く`);
      }
      const owned = (ownedBy[s.role] ?? []).map((k) => GATE_BY_KEY[k]?.label ?? k);
      if (owned.length) {
        candidates.push(`${s.name} が判定者となる ${owned.join(' / ')} の、仕掛かり中の判定(作成を指示した者と確認する者の関係が変わる)`);
      }
    }
    // 力量の確認の確認した者が名簿の外。拒否しない(外部の研修機関・前任の部門長があり得る)。受け付けた旨と、
    // 機械で突合できないことを残作業に出す。D-0 節9・出荷の集約の項目7・次の一手に「(名簿の外)」と出る
    if (s.competence?.confirmedBy && JSON.stringify(p.competence ?? null) !== JSON.stringify(s.competence ?? null) && !resolveSigner(after, s.competence.confirmedBy)) {
      remaining.push(
        `${s.name}: 力量の確認の確認した者 ${s.competence.confirmedBy} は人の名簿の外(受け付けた)。名簿の外の名前は機械で突合できない。確認の記録 ${s.competence.record ?? '所在なし'} に所属・役職を書く。D-0 節9・出荷の証跡の集約の項目7・次の一手に「(名簿の外)」と出る。内部監査の観点6(名簿の実在)で突合する`
      );
    }
    if (p.mode !== s.mode) {
      modeChanged = true;
      push(`${s.name}: 運用形態 ${MODE_LABEL[p.mode] ?? p.mode} → ${MODE_LABEL[s.mode]}`, -modeRank(p.mode), -modeRank(s.mode), s.role);
      candidates.push(`${s.name} の席で、仕掛かり中の変更の確認(人が事前に確かめる範囲が変わる)`);
    }
    if (performerKey(p.performer) !== performerKey(s.performer)) {
      diff.push(p.performer ? `${s.name}: 担い手の識別が変わる` : `${s.name}: AI の担い手を宣言する`);
      credentials = true;
      // 担い手を初めて宣言する席には、失効する測定値が無い。即時通知の対象は、識別の変更に限る
      if (p.performer) performerChanged = true;
      if (p.qualification) {
        expired.push(
          `適合性確認の失効: ${s.name}(担い手の識別が変わった)。` +
            (qualificationProblems(s).length ? '再確認まで協働を上限とする' : '同じ変化点で、新しい識別に対する再確認の記録が出された')
        );
      }
      // 再確認が済んでいても、委任へ戻すのは緩める向きの決定である(第5章 5.5.7)
      if (p.mode === 'delegated' && s.mode === 'delegated') {
        push(`${s.name}: 担い手の識別が変わった後も委任とする(再確認のうえ、委任へ戻す決定)`, 1, 0, s.role);
      }
    }
    // AI の担い手の名義(標準 第3章 3.5.3)。変化点4 に数える(種別 performer)が、担い手の
    // 識別に含めないため、適合性確認を失効させず、即時通知の対象(識別の変更)にもしない。専用から共有・未申告への切り替えは
    // 緩める向きの変更で、当該の席の責任者の記名と理由を要する(AI の担い手が決めない)
    if (canonicalJsonOf(p.performerAccount ?? null) !== canonicalJsonOf(s.performerAccount ?? null)) {
      const show = (cfg, seat) => {
        const st = performerAccountOf(cfg, seat);
        if (st.kind === 'dedicated') return `専用(${st.account?.login ? `@${st.account.login} #${st.account.id ?? '識別子なし'}` : 'アカウントの記載なし'})`;
        if (st.kind === 'shared') return `共有(${st.person ? st.person.name : '相手の記載なし'}${st.personByDefault ? '。席の責任者から補う' : ''})`;
        return '未申告';
      };
      // 専用と共有・未申告のあいだの切り替えは、どちらの向きも記名を要する。共有・未申告から専用へ切り替えると、
      // 列挙に無い離脱・G-6 の承認の印・効力を持つ記録の帰属の確認が外れるため、統制の数え方を外す変更として扱う
      // (本標準は専用から共有を緩める向きと定め、逆向きを定めていない。記名を要する側に倒した)
      const kindOf = (seat) => performerAccountOf({ people: [] }, seat).kind;
      const crossing = (kindOf(p) === 'dedicated') !== (kindOf(s) === 'dedicated');
      push(`${s.name}: 担い手の名義 ${show(before, p)} → ${show(after, s)}`, crossing ? 1 : 0, 0, s.role, { holderOnly: true });
      if (performerAccountOf(after, s).kind !== 'dedicated' && (s.performer || s.performerAccount)) {
        remaining.push(
          `${s.name}: 担い手の名義が${PERFORMER_ACCOUNT_LABEL[performerAccountOf(after, s).kind]}。列挙に無い離脱として表示し続ける(第1章 1.10.2)。名義を共有する人の G-6 の承認は印を付けて数え、` +
            '効力を持つ記録の帰属には名義を共有していない人の帰属の確認を要する(第4章)。担い手の実行環境で node scripts/gate/adoption-trial.mjs env-check を実行し、認証したアカウントを名簿と照合する(第3章 3.5.3 要求事項5)'
        );
      } else {
        remaining.push(`${s.name}: 担い手の実行環境で node scripts/gate/adoption-trial.mjs env-check を実行し、認証したアカウントが名簿の人に当たらないことを確かめる(第3章 3.5.3 要求事項5。照合は実行した環境と時点に限る)`);
      }
    }
    // 適合性確認の記録だけが変わる変化点(再確認の記録の提出)も、構成の変更として記録する
    if (JSON.stringify(p.qualification ?? null) !== JSON.stringify(s.qualification ?? null)) {
      diff.push(
        `${s.name}: 適合性確認の記録 ${p.qualification ? `${p.qualification.confirmedAt} 実施` : 'なし'} → ${
          !s.qualification
            ? 'なし'
            : s.qualification.lapsed
              ? `${s.qualification.confirmedAt} 実施(承認が失効。記録は有効)`
              : `${s.qualification.confirmedAt} 実施(実施: ${s.qualification.performedBy} / 承認: ${s.qualification.approvedBy})`
        }`
      );
    }
    if (!p.qualification?.lapsed && s.qualification?.lapsed) {
      expired.push(`適合性確認の承認の失効: ${s.name}(${s.qualification.lapsed.reason})。承認し直すまで協働を上限とする`);
      remaining.push(
        `${s.name}: 適合性確認の承認者が交代したため、承認が失効した。確認の記録(事例と結果)は有効であり、再実施は要しない。` +
          `新しい責任者が記録を読み、承認し直す。委任の席を引き継ぐときは、入力へ "takeover": "${s.role}" と新しい責任者の decidedBy・reason を書く` +
          '(適合性確認の承認し直し、その席の規則の記名のし直し、委任への復帰を1つの入力で受け付ける)。承認だけなら seats.' +
          `${s.role}.qualification へ approvedBy だけを書く`
      );
    }
    if (!p.intent && s.intent) {
      diff.push(`${s.name}: 委任の宣言を保持する(規則が AI維持管理者の承認待ち。決定: ${s.intent.decidedBy})`);
      remaining.push(
        `${s.name}: 委任の宣言を保持している。承認待ちのあいだは協働として動く。残っている手続は、AI維持管理者の席の責任者による規則の承認(ruleApprovedBy)だけである。` +
          '承認が入った変化点で、委任が有効になる(宣言し直す必要はない)'
      );
    } else if (p.intent && !s.intent && s.mode !== 'delegated') {
      push(`${s.name}: 承認待ちの委任の宣言を取り下げる`, 0, 1);
    }
    if ((p.fallback ?? null) !== (s.fallback ?? null)) {
      diff.push(`${s.name}: AI が使えないときの扱い ${p.fallback ?? '未記入'} → ${s.fallback ?? '未記入'}`);
    }
    // 席の責任者本人の力量の確認の記録(3.4.3 要求事項1)。記録だけが変わる変化点も構成の変更として記録する
    if (JSON.stringify(p.competence ?? null) !== JSON.stringify(s.competence ?? null)) {
      const show = (c, cfg) => (c ? `${c.confirmedAt} 実施(確認した者 ${c.confirmedBy}${c.confirmedBy && !resolveSigner(cfg, c.confirmedBy) ? '(名簿の外)' : ''}。記録 ${c.record ?? '所在なし'})` : 'なし');
      diff.push(`${s.name}: 席の責任者本人の力量の確認の記録 ${show(p.competence, before)} → ${show(s.competence, after)}`);
    }
    if (s.performer && qualificationProblems(s).length) {
      remaining.push(`${s.name}: 適合性確認(標準 第3章 3.4.2。実施は AI維持管理者、承認は席の責任者)。確認まで協働を上限とする`);
    }
  }
  if (credentials) {
    remaining.push('認証情報: 交代した責任者・担い手のトークンを失効させ、新しい担い手へ別のトークンを発行する(文脈の分離。標準 第3章 3.5.3)');
  }

  // 委任の範囲。規則の追加と、狭まると示せない書き換えは、範囲の拡大として扱う。
  // 範囲を狭める変更は厳しくする向きであり、即時に適用する(第5章 5.5.7)
  const bd = before.delegation ?? { allowed: false, rules: [] };
  const ad = after.delegation ?? { allowed: false, rules: [] };
  if (before.delegation && bd.allowed !== ad.allowed) {
    push(`委任の適用: ${bd.allowed ? '可' : '不可'} → ${ad.allowed ? '可' : '不可'}`, bd.allowed ? 0 : 1, ad.allowed ? 0 : 1);
    if (bd.allowed && !ad.allowed) {
      remaining.push(
        '委任を適用できない案件になった。抜き取り待ちの委任の変更(トレーラ `Delegated:` のある変更のうち、事後の抜き取りが済んでいないもの)を、協働の手続で全件確認し直す'
      );
    }
  }
  // 標準変更カタログへ登録した変更種別。登録した者の記名が、登録の決定の記録である
  const typeOf = (list) => Object.fromEntries((list ?? []).map((t) => [String(t?.id ?? '').trim(), t]));
  const bt = typeOf(bd.changeTypes);
  const at = typeOf(ad.changeTypes);
  for (const [id, t] of Object.entries(at)) {
    if (!(id in bt)) diff.push(`標準変更カタログ: 変更種別「${id}」を登録(登録した者: ${t.registeredBy ?? '未記入'})`);
    else if (JSON.stringify(bt[id]) !== JSON.stringify(t)) diff.push(`標準変更カタログ: 変更種別「${id}」の登録の記録を改める`);
  }
  for (const id of Object.keys(bt)) if (!(id in at)) push(`標準変更カタログ: 変更種別「${id}」を削除`, 0, 1);
  // 保護するパス。外すと、委任の対象にできる変更が広がる
  const bpp = bd.protectedPaths;
  const app = ad.protectedPaths;
  if (!Array.isArray(bpp) && Array.isArray(app)) {
    // 未宣言のあいだは、どの変更も委任に該当しない。宣言は、委任を適用できる状態へ進める決定である
    push(
      `保護するパスを宣言する(${app.length ? app.join(' / ') : 'なし'})。宣言するまでは、委任の条件5 を判定できず、どの変更も委任に該当しない`,
      1,
      0
    );
  } else if (Array.isArray(bpp) && Array.isArray(app)) {
    for (const g of app) if (!bpp.includes(g)) push(`保護するパス: 追加 ${g}`, 0, 1);
    for (const g of bpp) if (!app.includes(g)) push(`保護するパス: 削除 ${g}`, 1, 0);
  }

  if ((ad.rules ?? []).length && ad.allowed && !Array.isArray(ad.protectedPaths)) {
    remaining.push(
      '保護するパス(delegation.protectedPaths)を登録する(無ければ、空の一覧を明示する)。未宣言のあいだ、委任の条件5 を判定できないため、どの変更も委任に該当しない。' +
        `宣言は、${structureDeciderLabel(after)}の記名と理由を要する`
    );
  }
  const ruleOf = (list) => Object.fromEntries((list ?? []).map((r) => [r.id, r]));
  const br = ruleOf(bd.rules);
  const ar = ruleOf(ad.rules);
  // 規則の追加と範囲の拡大は、事前の承認という遮断を外す変更であり、統制の弱化として扱う。
  // 委任するという決定(席の責任者)とは別に、規則の変更を AI維持管理者が承認する
  const weakened = [];
  for (const [id, r] of Object.entries(ar)) {
    if (!(id in br)) {
      push(`委任の規則 ${id}: 追加`, 1, 0, r.seat);
      weakened.push(r);
      continue;
    }
    if (JSON.stringify(br[id]) === JSON.stringify(r)) continue;
    // 範囲の拡大の保持(承認済みの範囲は有効なまま、広げた部分だけが承認待ち)
    if (r.pendingChange && JSON.stringify(br[id].pendingChange ?? null) !== JSON.stringify(r.pendingChange)) {
      push(`委任の規則 ${id}: 範囲の拡大を宣言する(広げた部分は AI維持管理者の承認待ち。承認済みの範囲は有効なまま)`, 1, 0, r.pendingChange.seat ?? r.seat);
      weakened.push(r);
    } else if (br[id].pendingChange && !r.pendingChange && ruleChangeDirection(br[id], r) !== 'widen') {
      diff.push(`委任の規則 ${id}: 承認待ちだった範囲の拡大を取り下げる`);
    }
    const way = ruleChangeDirection(br[id], r);
    if (way === 'narrow') push(`委任の規則 ${id}: 範囲を狭める`, 0, 1);
    else if (way === 'same') {
      const approvalChanged = (br[id].approvedBy ?? null) !== (r.approvedBy ?? null);
      const bare = ({ pendingChange, lapsedApproval, approvedBy, approvedAt, ...rest }) => JSON.stringify(rest);
      if (approvalChanged) {
        diff.push(
          `委任の規則 ${id}: AI維持管理者の承認 ${br[id].approvedBy ?? '未記入'} → ${r.approvedBy ?? '未記入'}` +
            (r.lapsedApproval && !r.approvedBy ? '(承認した AI維持管理者が交代したため、承認待ちへ戻る。規則を消さずに、新しい責任者が ruleApprovedBy で承認し直す)' : '')
        );
      } else if (bare(br[id]) !== bare(r)) diff.push(`委任の規則 ${id}: 記名・理由の変更(対象は変わらない)`);
    } else {
      push(`委任の規則 ${id}: 範囲を広げる、または変更種別・席を変える`, 1, 0, r.seat);
      weakened.push(r);
    }
  }
  for (const id of Object.keys(br)) {
    if (!(id in ar)) push(`委任の規則 ${id}: 削除`, 0, 1);
  }
  const pendingRules = (ad.rules ?? []).filter((r) => !r.approvedBy);
  if (weakened.length || pendingRules.length) {
    const ids = [...new Set([...weakened, ...pendingRules].map((r) => r.id))].join(' / ');
    const approved = [...new Set(weakened.filter((r) => r.approvedBy).map((r) => r.approvedBy))];
    remaining.push(
      `委任の規則(${ids})の追加・範囲の拡大は、統制の弱化として扱う。規則の変更を AI維持管理者(席の責任者)が承認する(\`state:needs-platform\`)。` +
        (pendingRules.length
          ? `承認の記名(ruleApprovedBy)が無い規則(${pendingRules.map((r) => r.id).join(' / ')})では、委任は働かない。承認済みの既存の規則による委任は、そのまま続く。席に有効な規則が1つも無ければ、席は協働として扱う。`
          : `承認者: ${approved.join(' / ')}(AI維持管理者の席で判断した)。`) +
        '検知した者は、差分が変更の主張と一致するかの確認に留め、許容可否を判断しない'
    );
  }
  // 規則は承認済みで、席の条件も揃っているのに、席が協働のまま残っている場合。残っている手続を示す
  const standby = [];
  for (const s of after.seats ?? []) {
    const rules = (ad.rules ?? []).filter((r) => r.seat === s.role);
    if (s.mode !== 'collab' || s.intent || !s.delegable || !rules.length || !ad.allowed) continue;
    const ready =
      s.accountable &&
      s.performer &&
      s.fallback &&
      !qualificationProblems(s).length &&
      rules.every((r) => !delegationRuleProblems(r, after).length && !ruleDeciderProblems(after, r).length && !ruleApprovalProblems(after, r).length);
    if (!ready) continue;
    const note =
      `${s.name}: 委任の規則(${rules.map((r) => r.id).join(' / ')})は承認済みだが、席の運用形態は協働のままである。` +
      `委任にするには、席の責任者の記名と理由をつけて、種別 mode で seats.${s.role}.mode を delegated にする(緩める向きの決定。規則の承認だけでは委任にならない)`;
    standby.push(note);
    remaining.push(note);
  }

  // 委任した変更をマージする経路についての注意
  if ((after.seats ?? []).some((s) => s.mode === 'delegated')) remaining.push(MERGE_PATH_NOTE);

  // 個別の値(種別 settings)。検査の下限を下げる向きは、緩める向きとして扱う
  const num = (v) => (typeof v === 'number' ? v : null);
  const setOf = (v) => new Set(Array.isArray(v) ? v : []);
  if (before.configured) {
    const M = RULE_APPROVER_SEAT;
    if ((before.adapters?.stack ?? 'none') !== (after.adapters?.stack ?? 'none')) {
      diff.push(`アダプタ(実装スタック): ${before.adapters?.stack ?? 'none'} → ${after.adapters?.stack ?? 'none'}`);
      remaining.push('実装スタックの確定・変更は技術判断者の判断である。判断記録(ADR)を残す(/adr-write)');
    }
    for (const k of ['projectId', 'profileName']) {
      if ((before[k] ?? null) !== (after[k] ?? null)) diff.push(`${k}: ${before[k] ?? 'なし'} → ${after[k] ?? 'なし'}`);
    }
    const bc = num(before.ci?.coverageThreshold);
    const ac = num(after.ci?.coverageThreshold);
    // 未達の代償措置の終了(標準 第8章「再実行の時点と向き」、第4章 G-5)。未達を解く変更の差分に、
    // 緩める向きの行として出し、その変化点の記名(AI維持管理者の席の責任者、または D-0 表1 の決定者)で決める。黙って戻さない
    const compensationEnds = before.ci?.coverageOrigin === 'compensation' && after.ci?.coverageOrigin !== 'compensation';
    if (bc !== null && ac !== null && bc !== ac) {
      push(
        compensationEnds && ac < bc
          ? `カバレッジの下限: ${bc}% → ${ac}%(未達の代償措置の終了。基準値 ${ac}% へ戻す。戻さないなら、この変化点の後に種別 settings で較正した値として ${bc}% を記録する)`
          : `カバレッジの下限: ${bc}% → ${ac}%`,
        bc,
        ac,
        M
      );
    }
    // 段 mutation の閾値(ci.mutationThreshold。CL3・附属書F の適用で合否を決める値)。カバレッジの下限と同じ扱いで、
    // 下げる変更と設定済みの値を外す変更は緩める向き、初めて入れる変更と上げる変更は緩める向きではない(束 B28。カバレッジの下限と同じ扱い。閾値を G-1 で定めて記名する根拠は)
    {
      const bm = num(before.ci?.mutationThreshold);
      const am = num(after.ci?.mutationThreshold);
      if (bm !== am) {
        push(`段 mutation の閾値: ${bm ?? 'なし'} → ${am ?? 'なし'}`, bm ?? -Infinity, am ?? -Infinity, M);
      }
    }
    // 由来の記録の無い下限は、黙って下げない。戻す候補を示し、採用者が記名で決める
    if (after.ci?.coverageOrigin === 'unknown' && num(after.ci?.derivedCoverageThreshold) !== null && ac !== null && ac > after.ci.derivedCoverageThreshold) {
      remaining.push(
        `カバレッジの下限 ${ac}% は、由来(導出・代償措置・較正)の記録が無い旧い構成の値であり、下げずに保った。戻す候補は標準の導出値 ${after.ci.derivedCoverageThreshold}% である。` +
          '未達の代償措置で上がった値なら、未達が解けた後は戻せる。戻すかは記名で決める(種別 settings で ci.coverageThreshold に "derived"、または較正した値として数値を書く。緩める向きの決定)'
      );
    }
    // 測る範囲を変更の範囲から全体へ移すのは緩める向き(変更の未被覆が全体の被覆で薄まる)
    // 値の無い構成は、実効の範囲(whole。coverage-check.mjs の coverageScopeOf)を前・後の値として比べる(突合 X-4)
    const bs = before.ci?.coverageScope ?? 'whole';
    const as = after.ci?.coverageScope ?? 'whole';
    if (bs !== as) push(`カバレッジの測る範囲: ${bs} → ${as}`, bs === 'changed' ? 1 : 0, as === 'changed' ? 1 : 0, M);
    for (const [k, label, addLoosens] of [
      ['failOnSeverity', '失敗させる重大度', false],
      ['allowedLicenses', '許可するライセンス', true],
    ]) {
      const b = setOf(before.ci?.[k]);
      const a = setOf(after.ci?.[k]);
      const added = [...a].filter((x) => !b.has(x));
      const removed = [...b].filter((x) => !a.has(x));
      if (!added.length && !removed.length) continue;
      const loosens = addLoosens ? added.length > 0 : removed.length > 0;
      push(`${label}: ${[...b].join(', ') || 'なし'} → ${[...a].join(', ') || 'なし'}`, loosens ? 1 : 0, loosens ? 0 : 1, M);
    }
    // 暫定のライセンスの許可(ci.provisionalLicenses。IMPL-0683)。許可の追加・期限の延長は緩める向き
    {
      const key = (c) => new Set((Array.isArray(c?.ci?.provisionalLicenses) ? c.ci.provisionalLicenses : []).map((e) => `${e?.license}@${e?.expires}`));
      const b = key(before);
      const a = key(after);
      const added = [...a].filter((x) => !b.has(x));
      const removed = [...b].filter((x) => !a.has(x));
      if (added.length || removed.length) push(`暫定のライセンスの許可: ${[...b].join(', ') || 'なし'} → ${[...a].join(', ') || 'なし'}`, added.length ? 1 : 0, added.length ? 0 : 1, M);
    }
    for (const [k, label] of [
      ['maxChangedLines', '規模の基準値(行数)'],
      ['maxChangedFiles', '規模の基準値(ファイル数)'],
      ['selfHealMaxIterations', '自己修正ループの連続失敗の上限'],
      ['selfHealNoProgressLimit', '自己修正ループの無進捗の上限'],
    ]) {
      // 規模の基準値の null(と欄の欠け)は読まず、既定値で効く。既定値として比べる(null → 既定値より大きい値は緩める向き)。
      // 反復の上限の null は、従来どおり基準なし(最も緩い)として扱う
      const dflt = k === 'maxChangedLines' ? DEFAULT_MAX_CHANGED_LINES : k === 'maxChangedFiles' ? DEFAULT_MAX_CHANGED_FILES : undefined;
      const eff = (raw) => (dflt !== undefined && (raw === null || raw === undefined) ? dflt : raw === null ? Infinity : num(raw));
      const shown = (raw, v) => (raw === null ? (dflt !== undefined ? `なし(null。既定値 ${dflt} で判定)` : 'なし(null)') : v);
      const rawB = before.task?.[k];
      const rawA = after.task?.[k];
      const b = eff(rawB);
      const a = eff(rawA);
      if (b !== null && a !== null && b !== a) push(`${label}: ${shown(rawB, b)} → ${shown(rawA, a)}`, -b, -a, M);
    }
    // 規模の算定で別に数える置き場(task.nonProductPaths)。足すと算定の対象が減るため、緩める向き
    {
      const b = setOf(before.task?.nonProductPaths);
      const a = setOf(after.task?.nonProductPaths);
      const added = [...a].filter((x) => !b.has(x));
      const removed = [...b].filter((x) => !a.has(x));
      if (added.length || removed.length) push(`規模の算定で別に数える置き場: ${[...b].join(', ') || 'なし'} → ${[...a].join(', ') || 'なし'}`, added.length ? 1 : 0, added.length ? 0 : 1, M);
    }
    // 常駐の指示の照合の範囲(claudeMd.residentCheck)。all から既定へ戻すと、照らす規則が減るため緩める向き
    {
      const rank = (c) => (c.claudeMd?.residentCheck === 'all' ? 1 : 0);
      if (rank(before) !== rank(after)) push(`常駐の指示の照合の範囲: ${rank(before) ? '全規則' : '既定(見出しと下限の規則)'} → ${rank(after) ? '全規則' : '既定(見出しと下限の規則)'}`, rank(before), rank(after), M);
    }
    // 自己試験を走らせる変更の範囲(selfTest.run)。always から既定へ戻すと、走らせる PR が減るため緩める向き
    {
      const rank = (c) => (c.selfTest?.run === 'always' ? 1 : 0);
      if (rank(before) !== rank(after)) push(`自己試験を走らせる変更: ${rank(before) ? '毎回' : '既定(更新の取り込みと、試験が読むファイルへの変更)'} → ${rank(after) ? '毎回' : '既定(更新の取り込みと、試験が読むファイルへの変更)'}`, rank(before), rank(after), M);
    }
    // 区分の下限の規則(第3章 3.8.1 の要求事項5)。下限を下げる変更・規則を削る変更・対象のパスを狭める変更は
    // 緩める向きとして、D-0 表1「体制と運用形態」の決定者の記名と理由を要する(seat は null)
    {
      const rank = { R2: 1, R1: 2 };
      const rulesOf = (c) => new Map((c.riskFloor?.rules ?? []).map((r) => [r.id, r]));
      const b = rulesOf(before);
      const a = rulesOf(after);
      for (const [id, r] of b) {
        const n = a.get(id);
        if (!n) push(`区分の下限の規則 ${id}: 削除(下限 ${r.floor})`, 1, 0, null);
        else {
          if ((rank[n.floor] ?? 0) < (rank[r.floor] ?? 0)) push(`区分の下限の規則 ${id}: 下限 ${r.floor} → ${n.floor}`, 1, 0, null);
          else if ((rank[n.floor] ?? 0) > (rank[r.floor] ?? 0)) push(`区分の下限の規則 ${id}: 下限 ${r.floor} → ${n.floor}`, 0, 1, null);
          const removed = (r.paths ?? []).filter((g) => !(n.paths ?? []).includes(g));
          const added = (n.paths ?? []).filter((g) => !(r.paths ?? []).includes(g));
          if (removed.length) push(`区分の下限の規則 ${id}: 対象のパスを外す(${removed.join(', ')})`, 1, 0, null);
          if (added.length) push(`区分の下限の規則 ${id}: 対象のパスを足す(${added.join(', ')})`, 0, 1, null);
          const kb = JSON.stringify(r.kinds ?? null);
          const ka = JSON.stringify(n.kinds ?? null);
          if (kb !== ka) push(`区分の下限の規則 ${id}: 変更の種類 ${kb} → ${ka}`, n.kinds && (!r.kinds || r.kinds.some((k) => !n.kinds.includes(k))) ? 1 : 0, 0, null);
        }
      }
      for (const [id, r] of a) if (!b.has(id)) push(`区分の下限の規則 ${id}: 追加(下限 ${r.floor}。${(r.paths ?? []).join(', ')})`, 0, 1, null);
    }
    // 判断記録の要否の規則(第2章 2.6「判断記録の要否の規則」の要求事項5)。規則を削る変更・対象のパスを
    // 狭める変更・変更の種類を絞る変更は、緩める向きとして D-0 表1「体制と運用形態」の決定者の記名と理由を要する(seat は null)
    {
      const rulesOf = (c) => new Map((c.decisionRules?.rules ?? []).map((r) => [r.id, r]));
      const b = rulesOf(before);
      const a = rulesOf(after);
      for (const [id, r] of b) {
        const n = a.get(id);
        if (!n) push(`判断記録の要否の規則 ${id}: 削除(${(r.paths ?? []).join(', ')})`, 1, 0, null);
        else {
          const removed = (r.paths ?? []).filter((g) => !(n.paths ?? []).includes(g));
          const added = (n.paths ?? []).filter((g) => !(r.paths ?? []).includes(g));
          if (removed.length) push(`判断記録の要否の規則 ${id}: 対象のパスを外す(${removed.join(', ')})`, 1, 0, null);
          if (added.length) push(`判断記録の要否の規則 ${id}: 対象のパスを足す(${added.join(', ')})`, 0, 1, null);
          const kb = JSON.stringify(r.kinds ?? null);
          const ka = JSON.stringify(n.kinds ?? null);
          if (kb !== ka) push(`判断記録の要否の規則 ${id}: 変更の種類 ${kb} → ${ka}`, n.kinds && (!r.kinds || r.kinds.some((k) => !n.kinds.includes(k))) ? 1 : 0, 0, null);
        }
      }
      for (const [id, r] of a) if (!b.has(id)) push(`判断記録の要否の規則 ${id}: 追加(${(r.paths ?? []).join(', ')})`, 0, 1, null);
      // 記録された作業上の選択を読む対象から外す規則(第5章 5.5.1)。向きは判断記録の要否の規則と逆: 規則を置く・対象のパスを足す・
      // 変更の種類を広げる(絞りを外す)のは、確定の場で人が読む範囲を減らす緩める向き。削る・パスを外す・種類を絞るのは強める向き
      {
        const xOf = (c) => new Map((c.choiceReviewExclusions?.rules ?? []).map((r) => [r.id, r]));
        const b = xOf(before);
        const a = xOf(after);
        const label = '記録された作業上の選択を読む対象から外す規則';
        for (const [id, r] of b) {
          const n = a.get(id);
          if (!n) push(`${label} ${id}: 削除(${(r.paths ?? []).join(', ')})`, 0, 1, null);
          else {
            const removed = (r.paths ?? []).filter((g) => !(n.paths ?? []).includes(g));
            const added = (n.paths ?? []).filter((g) => !(r.paths ?? []).includes(g));
            if (removed.length) push(`${label} ${id}: 対象のパスを外す(${removed.join(', ')})`, 0, 1, null);
            if (added.length) push(`${label} ${id}: 対象のパスを足す(${added.join(', ')})`, 1, 0, null);
            const kb = JSON.stringify(r.kinds ?? null);
            const ka = JSON.stringify(n.kinds ?? null);
            if (kb !== ka) {
              const widened = r.kinds && (!n.kinds || n.kinds.some((k) => !r.kinds.includes(k)));
              const narrowed = n.kinds && (!r.kinds || r.kinds.some((k) => !n.kinds.includes(k)));
              push(`${label} ${id}: 変更の種類 ${kb} → ${ka}`, widened ? 1 : 0, narrowed && !widened ? 1 : 0, null);
            }
          }
        }
        for (const [id, r] of a) if (!b.has(id)) push(`${label} ${id}: 追加(${(r.paths ?? []).join(', ')})`, 1, 0, null);
      }
      // 観測の窓(第5章 5.4.6)。向きは付けない(長くしても短くしても、緩める向きの決定者の絞り込みに掛けない)。
      // 決定した者と理由の記録は入口の検査が保つ(AI の名義は拒む)。定めていない前の値は名目の値で比べず「定めていない」と出す
      {
        const wb = before.observationWindow?.months ?? null;
        const wa = after.observationWindow?.months ?? null;
        const wt = (w) => (w === null ? '定めていない' : `${w}か月`);
        if (wb !== wa) push(`観測の窓(差し戻し率・手戻り率の評価の期間): ${wt(wb)} → ${wt(wa)}`, 0, 0, M);
      }
      // 手戻り率の基準値(第5章 5.4.6)。上げる・新しく置くのは緩める向き(新しく置くと、未設定による停止が解ける。の判定不能の停止と同じ理由)、
      // 下げる・外すのは強める向き(外すと未設定になり、手戻り率の検知が働かなくなる。止めずに、委任した種類の当月の全件を事後に確かめる)。
      // 向きの並びでは未設定を最も強い側に置く。過去の変化点の向きの記録は書き換えない
      {
        const bb = before.reworkBaseline?.percent ?? null;
        const ba = after.reworkBaseline?.percent ?? null;
        const rank = (p) => (p === null ? Infinity : -p);
        const mb = baselineMethodOf(before);
        const ma = baselineMethodOf(after);
        const label = (m) => (m === null ? '記録なし' : METHOD_LABEL[m] ?? m);
        if (bb !== ba) push(`手戻り率の基準値: ${bb === null ? '未設定' : `${bb}%`} → ${ba === null ? '未設定(外す)' : `${ba}%`}${ba !== null && mb !== ma ? `(決め方: ${label(mb)} → ${label(ma)})` : ''}`, rank(bb), rank(ba), M);
        // 決め方だけの変化(値は同じ)。実測前の値を、実測の後に「実測から」へ記録し直す経路(要求事項2 の置き換え)。向きは付けない(L3 の導出を変えない。IMPL-1006)
        else if (ba !== null && mb !== ma) push(`手戻り率の基準値の決め方(値は ${ba}% のまま): ${label(mb)} → ${label(ma)}(記録の更新。緩める向きにも強める向きにも数えない)`, 0, 0, M);
      }
      if (JSON.stringify(before.dependencies ?? null) !== JSON.stringify(after.dependencies ?? null)) {
        diff.push(`依存先の欄(通知の期間・データ): ${(before.dependencies ?? []).length} 件 → ${(after.dependencies ?? []).length} 件`);
        remaining.push('依存先の欄は、提供者との契約・規約で確かめた通知の期間と、渡すデータの種別と保持の条件を書く(第3章 3.12.11)。空欄の欄は単一障害点の候補として出る');
      }
    }
    const guardOn = (c) => c.guard?.enabled !== false;
    const bg = before.guard ?? null;
    const ag = after.guard ?? null;
    if (JSON.stringify(bg) !== JSON.stringify(ag)) {
      const line = `強制層の緩和設定(guard): ${bg ? JSON.stringify(bg) : 'なし'} → ${ag ? JSON.stringify(ag) : 'なし'}`;
      // AI の担い手のマージを許す変更は緩める向き、許さない側へ戻す変更は強める向き(process-compass #495)
      const mergeOn = (c) => c.guard?.performerMerge === true;
      // 人の判定を AI の担い手が写すことを許す変更も緩める向き(process-compass #497)
      const recordOn = (c) => c.guard?.performerRecord === true;
      const weaker = (guardOn(before) && !guardOn(after)) || (!guardOn(after) && String(ag?.reviewBy ?? '') > String(bg?.reviewBy ?? '')) || (!mergeOn(before) && mergeOn(after)) || (!recordOn(before) && recordOn(after));
      const stronger = (!guardOn(before) && guardOn(after)) || (mergeOn(before) && !mergeOn(after)) || (recordOn(before) && !recordOn(after));
      push(line, weaker ? 1 : 0, stronger ? 1 : 0, M);
    }
    if (JSON.stringify(before.platform ?? null) !== JSON.stringify(after.platform ?? null)) {
      diff.push(`成果物の配布先: ${before.platform?.host ?? 'なし'} → ${after.platform?.host ?? 'なし'}`);
    }
    const sourcing = (c) => Object.fromEntries((c.unmet ?? []).map((u) => [u.gate, u.reviewSourcing ?? null]));
    for (const [gate, v] of Object.entries(sourcing(after))) {
      if (gate in sourcing(before) && sourcing(before)[gate] !== v) {
        diff.push(`${GATE_BY_KEY[gate]?.label ?? gate} の確認者の調達先: ${sourcing(before)[gate] ?? '未記入'} → ${v ?? '未記入'}`);
      }
    }
  }

  if (stageBack) {
    remaining.push(
      '事業ステージを前へ戻す変更は、ステージ移行ゲート(SG)の判定による。判定記録(docs/gates/)を残し、その所在を変化点の sgRecord へ書く'
    );
  }

  // 責任者が未記入の席。判定者のいないゲートは、適用するまま止まる
  const blankSeats = (after.seats ?? []).filter((s) => !s.accountable);
  if (blankSeats.length) remaining.push(`責任者が未記入の席: ${blankSeats.map((s) => s.name).join(' / ')}`);
  for (const s of blankSeats) {
    const owned = (ownedBy[s.role] ?? []).filter((k) => isActiveState(after.gates?.[k]?.state)).map((k) => GATE_BY_KEY[k]?.label ?? k);
    if (!owned.length) continue;
    remaining.push(
      `${s.name} の責任者が未記入のため、${owned.join(' / ')} は「適用する」のまま、判定できる人がいない。` +
        '後任を置く、外部の確認者を名簿へ記入して置く(external: true)、残った人が兼ねる(1〜2名の体制では、未達または列挙に無い離脱として記録される)、のいずれかを /process-change で反映する'
    );
  }
  if (!(after.people ?? []).length) {
    remaining.push(
      '人の名簿(people[])が未記入。人が /process-change の people で記入する。名簿が無いあいだ、席を委任にできず、緩める向きの決定を受け付けない'
    );
  }
  // 1人 → 2人。相互の確認で独立レビューを置けるようになったのに、回答が「確認者なし」のまま残る場合
  if (
    insiders(after).length === 2 &&
    insiders(before).length !== 2 &&
    after.answers?.['q-team-size'] === 'size-1-2' &&
    after.answers?.['q-external-reviewer'] === 'reviewer-no'
  ) {
    remaining.push(
      '名簿の体制内の人が2名になったが、回答 q-external-reviewer は「確認者なし(reviewer-no)」のままである。' +
        '作成を指示していない側の人が確認できるなら、answers の q-external-reviewer を reviewer-yes へ改め、独立レビュアの席の責任者を相手にする(相互の確認で G-6 が成立する)。' +
        '席だけを書き換えても、回答が「確認者なし」のあいだ、G-6 は未達のまま残る'
    );
  }

  // 即時通知の対象(第3章 3.13.6)。種別 notice は、過去の変化点の通知を後から埋める記録に使う(noticeFor)
  const noticeReasons = [];
  if ((before.answers?.['q-team-size'] ?? null) !== (after.answers?.['q-team-size'] ?? null)) noticeReasons.push('人数の境界の通過');
  if (modeChanged) noticeReasons.push('運用形態の変更');
  if (performerChanged) noticeReasons.push('検出の層に数えている AI の担い手の識別の変更(検出率の測定値が失効する)');
  // 事象5: 独立レビュー(G-6)が成立から未達・成立しないへ変わる変化。人数の境界を通過しない変化を含む
  if (g6Established(before) && !g6Established(after)) noticeReasons.push('独立レビュー(G-6)が成立から未達・成立しないへ変わった');
  // 事象6: 出荷判定者の席の責任者の交代。前任者にも通知する(離脱済みなら、D-0 表1 の決定者へ)
  const qaBefore = (before.seats ?? []).find((s) => s.role === 'qa-gatekeeper')?.accountable ?? null;
  const qaAfter = seatIn(after, 'qa-gatekeeper')?.accountable ?? null;
  const qaSwap = Boolean(qaBefore) && personKey(before, qaBefore) !== personKey(after, qaAfter);
  if (qaSwap) noticeReasons.push('出荷判定者の席の責任者の交代');
  // 出荷判定者の席の責任者の行の表記の変更は、事象6 と同じ扱いで通知を求める(K74。旧い値と新しい値は rosterEdits に残る)
  const qaRowId = qaBefore ? findPerson(before, qaBefore)?.id : null;
  if (!qaSwap && qaRowId && rosterEdits.some((x) => x.id === qaRowId)) noticeReasons.push('出荷判定者の席の責任者の行の表記の変更(事象6 と同じ扱い)');

  // 人へ戻る判定件数の見込み。直近30日の判定記録を、確定の形態ごとに数える
  const since = Date.now() - 30 * 86400000;
  const recent = readGateRecords().filter((r) => Date.parse((r.judgedAt ?? '').replace(' ', 'T')) >= since);
  if (recent.length) {
    const n = (m) => recent.filter((r) => r.mode === m).length;
    const none = recent.filter((r) => !Object.values(MODE_LABEL).includes(r.mode)).length;
    remaining.push(
      `人へ戻る判定件数の見込み(直近30日の判定記録 ${recent.length} 件): 人確定 ${n('人確定')} / 協働 ${n('協働')} / 委任 ${n('委任')} / 形態の記載なし ${none}`
    );
  } else {
    remaining.push('人へ戻る判定件数の見込み: 記録なし(直近30日の判定記録がない)');
  }

  const loosens = loosenItems.map((i) => i.line);
  // 初回の記入: 初期化の直後で、どの席にも責任者が記入されたことがない状態(全員が離脱して空いた状態を含めない)
  const allBlankBefore =
    (before.seats ?? []).every((s) => !s.accountable) &&
    !(before.changeLog ?? []).some((e) => (e?.diff ?? []).some((l) => /: 責任者 /.test(String(l))));
  // 名簿の表記の変更は、どの席にも責任者が記入されたことがない間(初回の記入より前)は、記名を要しない
  if (allBlankBefore) renameItems.length = 0;
  // 差分の行ごとの種類。記名を要しない表記の変更(初回の記入より前)は、種類を付けない
  const rowKinds = diff.map((_, i) => {
    const k = kindAt.get(i) ?? 'none';
    return k === 'rename' && !renameItems.length ? 'none' : k;
  });
  // 向き「発生」は、人が実際に減った変化点に限る。任免と名簿の表記の変更は、緩める向きを含まない場合に「任免の決定」とする
  const direction = loosens.length
    ? 'loosen'
    : appointItems.length || renameItems.length
      ? 'appoint'
      : departure && arising.length
        ? 'arising'
        : tightens.length
          ? 'tighten'
          : 'none';
  // D-0 表1 の決定者を変える決定は、変更前の決定者が行う
  // 比べる相手は変更後の名簿の人である(名簿の id を書き換えた変化点でも、同じ人を同じ人として扱う)
  const priorDeciderRef = seatIn(before, structureDeciderSeat(before))?.accountable;
  // 名簿の行(id)で同じ人を追う。決定者本人の行の氏名を書き換えた変化点でも、決定者は体制に残っている
  // (氏名の書き換えで「前任の決定者が体制から外れた」状態を作り、任命権者の記名へ切り替える経路を作らない)
  // 名簿の id だけを書き換えた(氏名は同じ)場合も、同じ人として追う
  const priorRow = findPerson(before, priorDeciderRef);
  const priorRowAfter = priorRow ? ((after.people ?? []).find((p) => p.id === priorRow.id) ?? findPerson(after, priorRow.name)) : null;
  const priorDecider = priorRowAfter
    ? priorRowAfter.id
    : priorRow
      ? priorRow.id
      : findPerson(after, priorDeciderRef)
        ? personKey(after, priorDeciderRef)
        : personKey(before, priorDeciderRef);
  // 前任の決定者が体制に残っているか(残っていなければ、組織上の任命権者の記名を受け付ける)
  const priorDeciderPresent = priorRow ? Boolean(priorRowAfter) : Boolean(priorDecider) && Boolean(findPerson(after, priorDeciderRef));
  // 通知先(第3章 3.13.6「通知先」)。出荷判定者の席の責任者と、事象6 の前任者または決定者
  const qaPrevPresent = qaSwap && Boolean(findPerson(after, qaBefore));
  const deciderAfter = seatIn(after, structureDeciderSeat(after))?.accountable ?? null;
  const noticeAlso = qaSwap
    ? qaPrevPresent
      ? [{ to: personName(before, qaBefore), role: 'predecessor' }]
      : deciderAfter
        ? [{ to: personName(after, deciderAfter), role: 'decider' }]
        : []
    : [];
  return {
    appointItems,
    renameItems,
    addItems,
    keepProblems,
    accountConfirmItems,
    nameConfirmItems,
    rosterSwaps,
    rosterEdits,
    allBlankBefore,
    priorDeciderPresent,
    noticeAlso,
    diff,
    rowKinds,
    loosens,
    loosenItems,
    tightens,
    direction,
    departure,
    stageBack,
    criticalityLowered,
    expired,
    arising,
    resolved,
    candidates,
    remaining,
    noticeReasons,
    standby,
    priorDecider,
  };
}

/**
 * 緩める向きの決定者を確かめる(標準 第5章 5.5.7 / 第3章 3.13.3)。問題の一覧を返す。
 * 決定できるのは、対象の席の責任者、または D-0 表1「体制と運用形態」の決定者(既定は事業決裁者の
 * 席の責任者)。AI の名義を受け付けない。決定者そのものを変える決定は、変更前の決定者が行う。
 */
/**
 * 1つの変化点のすべての行の要件を満たす記名者がいないときの案内(標準 第3章 3.13.3)。
 * 要件を緩めず、変化点を分ける
 */
export const SPLIT_CHANGE_POINT_HINT =
  'この変化点のすべての行(任免・緩める・名簿の表記の変更)の要件を満たす記名者が、名簿にいません。1つの変化点の記名者は、すべての行の要件を満たす1人に限ります(標準 第3章 3.13.3)。' +
  '緩める向きの行を除けば記名できる者がいるため、変化点を分けて出します。先の変化点には、緩める向きの行を入れません(決定者その人を替える変化点と、組織上の任命権者が記名する変化点が当たります。' +
  '緩める向きの行を生む任命は、後の変化点へ回します)。緩める向きの行は、後の変化点で、その行を決定できる者(決定者を替えた場合は新しい決定者)が記名して決めます';

export function deciderProblems(config, report, decidedBy, before = null) {
  const out = deciderRowProblems(config, report, decidedBy, before);
  // 任免・名簿の表記の変更の行と緩める向きの行を両方含み、名簿のだれの記名でも全行の要件を満たせないときに限り、分け方を案内する。
  // 緩める向きの行を除いても記名できる者がいないとき(任免の段そのものが通らないとき)は、分けても通らないため案内しない(突合 F-5)
  const mixed = Boolean((report.appointItems?.length || report.renameItems?.length) && report.loosenItems?.length);
  const passes = (r) => (config.people ?? []).some((p) => !deciderRowProblems(config, r, p.name, before).length);
  if (out.length && mixed && !passes(report) && passes({ ...report, loosenItems: [] })) {
    out.push(SPLIT_CHANGE_POINT_HINT);
  }
  return out;
}

/**
 * 決定者が当事者になる行(標準 第3章 3.13.3)。
 *   - 決定者が当事者になる兼務の行(緩める)
 *   - 決定者本人の名簿の行の表記の変更
 *   - 決定者の席のアカウントか氏名を変える任免(決定者その人を替える。新しい行への任命を含む。経路を問わない)
 * このような行を含む変化点では、すべての任免の行の記名者を本人以外へ移す(記名者は1人のまま)。
 * 本人以外は、組織上の任命権者、本人以外の席の責任者、または2名の体制のもう1人(変化点より前から名簿にいる人)。
 * 新任の決定者は、自分の任命を自分の記名で確定できないため含めない。外部の確認者は含めない。
 * 本人以外に決められる者がいない体制(体制の内が1名で、任命権者を置いていない)に限り、本人の記名を自己の決定として受け付ける
 */
export function selfDecisionContext(config, report, before = null) {
  const deciderAfter = personKey(config, (config.seats ?? []).find((s) => s.role === structureDeciderSeat(config))?.accountable);
  const deciderIds = new Set([report.priorDeciderPresent ? report.priorDecider : null, deciderAfter].filter(Boolean));
  const rows = [
    ...(report.loosenItems ?? []).filter((i) => i.party && deciderIds.has(i.party)),
    ...(report.renameItems ?? []).filter((i) => i.self && report.priorDeciderPresent),
    ...(report.appointItems ?? []).filter((i) => i.deciderSeat && report.priorDeciderPresent && !report.allBlankBefore),
  ];
  // 本人以外の記名者は、変化点より前の名簿で決める(この変化点で名簿へ足した人を含めない)。初回の記入では、記入する名簿で決める
  const ref = report.allBlankBefore || !before ? config : before;
  const presentAfter = new Set((config.people ?? []).map((p) => p?.id));
  const holders = new Set((ref.seats ?? []).map((s) => findPerson(ref, s.accountable)?.id).filter(Boolean));
  const insidersRef = (ref.people ?? []).filter((p) => p && p.external !== true);
  const appointerIn = (ref.people ?? []).some((p) => p?.external === true && p?.appointer === true && presentAfter.has(p.id));
  /** 当事者(parties)以外で記名できる者 */
  const signersExcept = (parties) => {
    const out = new Set();
    for (const p of ref.people ?? []) {
      if (!p?.id || parties.has(p.id) || !presentAfter.has(p.id)) continue;
      if (p.external === true) {
        if (p.appointer === true) out.add(p.id);
      } else if (holders.has(p.id) || insidersRef.length === 2) out.add(p.id);
    }
    return out;
  };
  const signers = signersExcept(deciderIds);
  // 例外は行ごとに判定する(再確認 Y-1 への裁定)。行の当事者以外に記名できる者がいない行(閉じた行)だけが例外に当たり、
  // 本人(変化点より前の決定者。初回の記入では、ただ1人の体制の内の人)の記名を受け付ける。当事者以外が記名できる行(開いた行)は、
  // その記名者の記名を要する。記名者は1人(R-3)なので、1人がすべての行を満たせなければ受け付けない。
  // 行の当事者: 決定者その人を替える行は前任と新任、本人の行の表記の変更は前任、兼務の行は当事者
  const partiesOf = (row) =>
    row.party ? new Set([row.party]) : row.self ? new Set([report.priorDecider]) : new Set([...deciderIds]);
  const rowSigners = rows.map((row) => signersExcept(partiesOf(row)));
  const closed = rowSigners.map((x) => x.size === 0);
  const candidate = appointerIn
    ? null
    : report.allBlankBefore
      ? insidersRef.length === 1
        ? insidersRef[0].id
        : null
      : report.priorDeciderPresent
        ? report.priorDecider
        : null; // 決定者が体制から外れた後は、組織上の任命権者の経路による(自己の任命の例外の記録の経路は IMPL-0342)
  const soleId = candidate && deciderIds.has(candidate) && closed.some(Boolean) ? candidate : null;
  /** この記名者が、すべての行の要件を満たすか(閉じた行は本人、開いた行はその行の当事者以外の記名者) */
  const okFor = (key) => {
    if (!key || !rows.length) return false;
    const rowsOk = rows.every((_, i) => (closed[i] ? key === soleId : rowSigners[i].has(key)));
    // 決定者が当事者になる行を含む変化点の任免の行・人を足す行は、本人以外(全員の当事者以外)か、例外に当たる本人が記名する
    return rowsOk && (signers.has(key) || key === soleId);
  };
  /** 自己の決定(例外を使った記名)か */
  const selfFor = (key) => okFor(key) && key === soleId;
  const openLines = rows.filter((_, i) => !closed[i]).map((r) => r.line);
  const mixedException = Boolean(soleId) && rows.some((_, i) => !closed[i] && !rowSigners[i].has(soleId));
  return { rows, deciderIds, signers, okFor, selfFor, soleId, mixedException, openLines };
}

/** この記名が、1名の体制の自己の決定(本人以外に決められる者がいない場合の例外)に当たるか。変化点の記録の selfDecided に残す */
export function selfDecisionOf(config, report, decidedBy, before = null) {
  const ctx = selfDecisionContext(config, report, before);
  return ctx.rows.length > 0 && ctx.selfFor(personKey(config, decidedBy));
}

/**
 * この記名が、1名の体制の自己の任命(第3章 3.13.3 の例外。IMPL-0342)に当たるか。
 * 条件をすべて満たす場合に限る: 初回の記入でない / 前任の決定者がいて、体制から外れている / 記名者が変化点の後の決定者の席の責任者 /
 * 変化点の後の体制の内がその1名だけ / 変化点の前と後の名簿に組織上の任命権者がいない / D-0 の「決裁の権限の出所」が個人事業主か
 * 1名で代表権を持つ法人を挙げる / 変化点が任免・名簿への追加・離脱だけで、決定者が当事者になるほかの行を束ねていない(行ごとの判定。
 * 再確認 Y-1 と同じ扱い)。新任の決定者が自分の任命を自分の記名で確定する唯一の例外であり、変化点の記録の selfAppointed に残す
 */
export function selfAppointmentOf(config, report, decidedBy, before = null, root = ROOT) {
  if (report.allBlankBefore || report.priorDeciderPresent || !report.priorDecider) return false;
  if ((report.loosenItems ?? []).length || (report.renameItems ?? []).length) return false;
  if (!(report.appointItems ?? []).length) return false;
  const key = personKey(config, decidedBy);
  const deciderAfter = personKey(config, (config.seats ?? []).find((s) => s.role === structureDeciderSeat(config))?.accountable);
  if (!key || key !== deciderAfter) return false;
  const insidersAfter = (config.people ?? []).filter((p) => p && p.external !== true);
  if (insidersAfter.length !== 1 || insidersAfter[0].id !== key) return false;
  // 変化点の前の名簿でも、本人と前任の決定者以外の体制の内の人が 0 であること。
  // 同じ変化点で記名できたはずの人を外して例外へ入る経路を塞ぐ。前の名簿が無ければ受け付けない
  if (!before) return false;
  const priorId = personKey(before, report.priorDecider) ?? report.priorDecider;
  const othersBefore = (before.people ?? []).filter((p) => p && p.external !== true && p.id !== key && p.id !== priorId && p.id !== report.priorDecider);
  if (othersBefore.length) return false;
  if ([config, before].filter(Boolean).some((c) => (c.people ?? []).some((p) => p?.external === true && p?.appointer === true))) return false;
  // (a) 選択の欄の値の完全一致 と (b) 決裁の権限の出所の記入 の両方を要する(確認 第4巡への裁定 高-1)
  const a = authoritySourceForm(root);
  return a.form !== null && a.filled;
}

/** 記名者1人に、変化点の行ごとの要件を照らす(向きの値を要件の根拠に使わない) */
function deciderRowProblems(config, report, decidedBy, before = null) {
  const out = nameProblems(config, decidedBy, { requireRoster: true }).map((p) => `決定した者の記名を受け付けられません: ${p}`);
  const key = personKey(config, decidedBy);
  const seatName = (role) => (config.seats ?? []).find((s) => s.role === role)?.name ?? role;
  const decider = structureDeciderLabel(config);
  // 任免の決定(第3章 3.13.3「席の責任者の任免」)
  // 初回の記入(全席が未記入の状態からの記入)は、この変化点で「体制と運用形態」の決定者の席に記入される人の
  // 記名と理由で、1回の変化点として受け付ける(体制の人数に依らない)
  const firstDecider = personKey(config, (config.seats ?? []).find((s) => s.role === structureDeciderSeat(config))?.accountable);
  const soloFirst = report.allBlankBefore && Boolean(firstDecider) && firstDecider === key;
  // 組織上の任命権者の記名は、前任の決定者が体制から外れている場合に限る。この変化点で名簿へ足した任命権者は記名できない
  const appointerSigned = !report.priorDeciderPresent && isAppointer(config, decidedBy) && before && isAppointer(before, decidedBy);
  // 1名の体制の自己の任命(第3章 3.13.3 の例外。IMPL-0342)。任命権者の記名と同じ位置で受け付ける
  const selfAppointed = selfAppointmentOf(config, report, decidedBy, before);
  // 決定者が当事者になる行
  const self = selfDecisionContext(config, report, before);
  const selfMode = self.rows.length > 0;
  const selfOk = selfMode && self.okFor(key);
  const deciderNames = [...self.deciderIds].map((id) => personName(config, id)).join('・');
  const selfText = (line, own = false) =>
    `「${line}」は、${own ? 'D-0 表1「体制と運用形態」の決定者本人の行の変更であり、' : ''}D-0 表1「体制と運用形態」の決定者(${deciderNames})が当事者になる行です。決定者は、自分に関わる変更を自分の記名で決められません。` +
    'この変化点のすべての任免の行と、決定者が当事者になる行は、本人以外が記名します。記名できるのは、組織上の任命権者(名簿に external: true と appointer: true で、この変化点より前に記載した人)、' +
    `本人以外の席の責任者、または2名の体制のもう1人(この変化点より前から名簿にいる人。新任の決定者と外部の確認者を除く)です("${decidedBy}" は該当しません)。` +
    (key && key === firstDecider && !report.allBlankBefore ? '新任の決定者が、自分の任命を自分の記名で確定することはできません(初回の記入を除く)。' : '') +
    '体制の内に当事者以外で記名できる者(組織上の任命権者を含む)がいない場合に限り、本人(変化点より前の決定者)の記名を自己の決定として受け付け、保証の開示の項目7 へ出します。' +
    'そのときは、D-0 節11 の「決裁の権限の出所」に根拠を書きます(標準 第3章 3.13.3)' +
    (self.mixedException
      ? `。例外は行ごとに判定します。この変化点は、例外に当たる行(決定者その人を替える行など)と、本人以外が記名できる行(${self.openLines.join(' / ')})を束ねています。変化点を分け、先に本人以外が記名できる行を、その記名者の記名で出します。その後で、例外に当たる行を出します`
      : '');
  for (const item of report.appointItems ?? []) {
    if (selfMode) {
      // 決定者が当事者になる行を含む変化点では、任免の行の記名者も本人以外へ移す(の記名者1人を保つ)
      if (selfOk) continue;
      out.push(selfText(item.line));
      continue;
    }
    if (soloFirst) continue;
    // 受託・委託の構成の席の任免は、その人が属する側の組織で任命の権限を持つ者が決定する(標準 第8章 軸D)。
    // 表1 の決定者(既定は発注側の事業決裁者)の記名を強制しない。機械が確かめるのは、記名が名簿の自然人で空でないことまで
    // (nameProblems)。その人が属する側の組織で任命の権限を持つかは確かめない(manual。IMPL-0513)。決定者その人を替える行は対象外
    // 変化点の前の構成と後の構成のどちらかが受託・委託でなければ緩和の対象にしない(切り替えと任命を同じ変化点で出して、
    // 表1 の決定者の記名を回避させない。中①)。記名者が任命権者でない外部の確認者のときも対象にしない(中②)
    const outsourcingBoth = [config, before].filter(Boolean).every((c) => OUTSOURCING_DEV_FORMS.includes(c.answers?.['q-dev-form']));
    const signer = (config.people ?? []).find((p) => p && p.id === key);
    const signerIsExternalNonAppointer = signer?.external === true && signer?.appointer !== true;
    if (outsourcingBoth && !signerIsExternalNonAppointer && !item.decider) continue;
    if (report.priorDeciderPresent ? report.priorDecider === key : appointerSigned || selfAppointed) continue;
    const who = report.priorDeciderPresent
      ? '変更前の D-0 表1「体制と運用形態」の決定者'
      : '組織上の任命権者(前任の決定者が体制から外れている、または決定者の席が未記入のため。名簿に external: true と appointer: true で、この変化点より前に記載した人)';
    out.push(
      `「${item.line}」は席の責任者の任免(または決定者の変更)であり、決定できるのは${who}です("${decidedBy}" は該当しません)。` +
        (item.decider && !report.allBlankBefore
          ? '新任の決定者が、自分の任命を自分の記名で確定することはできません(初回の記入を除く)。例外は、本人の上に任命の権限を持つ者がいない1名の体制だけです(変化点の後の体制の内が本人1名、名簿に組織上の任命権者がいない、前任の決定者が体制から外れている、D-0 節11 の選択の欄「体制の法的な形態(自己の任命の例外)」に「個人事業主」か「1名で代表権を持つ法人」をそのまま書いている、同じ節の「決裁の権限の出所」に根拠を記入している(様式の説明のまま・空・「—」は未記入)、ほかの行を束ねていない。自己の任命として保証の開示の項目7 へ出す。この欄が無い D-0 では、様式から行を写して書く)。'
          : '') +
        (report.allBlankBefore ? '全席が未記入の状態からの初回の記入は、この変化点で D-0 表1「体制と運用形態」の決定者の席に記入する人の記名と理由で受け付けます。' : '') +
        '離脱(席を空ける)だけの変化点は記名なしで反映できます。後任の任命は、別の変化点として決定者の記名と理由をつけて出します(標準 第3章 3.13.3)'
    );
  }
  // 名簿への追加(標準 第4章「アカウントと人の対応表」 IMPL-0480)。記名と理由を要する(記名の無い追加は入口で拒む)。
  // 記名者は、変更前の D-0 表1 の決定者(外れていれば組織上の任命権者。初回の記入では決定者の席に記入する人)
  for (const item of report.addItems ?? []) {
    // 決定者が当事者になる行を含む変化点では、人を足す行の記名の要件も、本人以外の記名者が満たす(R-3)。
    // 初回の記入では、同じ変化点で記入されるもう1人が記名できる(の初回の例外)
    if (selfMode) {
      if (selfOk) continue;
      out.push(selfText(item.line));
      continue;
    }
    if (soloFirst) continue;
    if (report.priorDeciderPresent ? report.priorDecider === key : appointerSigned || selfAppointed) continue;
    out.push(
      `「${item.line}」は名簿の変更です。記名した場合に記名できるのは、${
        report.allBlankBefore
          ? 'D-0 表1「体制と運用形態」の決定者の席に記入する人(初回の記入)'
          : report.priorDeciderPresent
            ? '変更前の D-0 表1「体制と運用形態」の決定者'
            : '組織上の任命権者(前任の決定者が体制から外れているため)'
      }です("${decidedBy}" は該当しません。標準 第4章「アカウントと人の対応表」・第3章 3.13.3)`
    );
  }
  // 名簿の表記の変更(K67)。決定者の記名と理由を要する(標準 第4章「アカウントと人の対応表」・第3章 3.13.3)。
  // 決定者本人の行の変更は、本人以外の記名を要する(第3章 3.13.3。上の selfDecisionContext)
  for (const item of report.renameItems ?? []) {
    const byAppointer = isAppointer(config, decidedBy) && before && isAppointer(before, decidedBy);
    if (item.self && report.priorDeciderPresent) {
      if (selfOk) continue;
      out.push(selfText(item.line, true));
      continue;
    }
    if (report.priorDeciderPresent ? report.priorDecider === key : byAppointer) continue;
    out.push(
      `「${item.line}」は同じ人の表記の変更であり、決定できるのは${
        report.priorDeciderPresent ? '変更前の D-0 表1「体制と運用形態」の決定者' : '組織上の任命権者(前任の決定者が体制から外れている、または決定者の席が未記入のため)'
      }です("${decidedBy}" は該当しません)。別の人を足すときは、既存の行を書き換えず、新しい id の行として足します(標準 第4章「アカウントと人の対応表」・第3章 3.13.3)`
    );
  }
  for (const item of report.loosenItems) {
    // 決定者が当事者になる兼務の行。本人以外が記名する
    if (item.party && self.deciderIds.has(item.party)) {
      if (selfOk) continue;
      out.push(selfText(item.line));
      continue;
    }
    // 担い手の名義を専用から共有・未申告へ切り替える変更は、当該の席の責任者に限る(D-0 表1 の決定者では足りない)
    // ただし、独立レビュアの席の責任者が外部の確認者である場合は、席の責任者の記名を受け付けない規則(第3章 3.13.3)を優先し、下の判定に回す
    const holderPerson = item.seat ? findPerson(config, (config.seats ?? []).find((s) => s.role === item.seat)?.accountable) : null;
    if (item.holderOnly && item.seat && !(item.seat === 'independent-reviewer' && holderPerson?.external === true)) {
      const holder = (config.seats ?? []).find((s) => s.role === item.seat)?.accountable;
      if (holder && personKey(config, holder) === key) continue;
      out.push(`「${item.line}」は緩める向きの変更であり、決定できるのは ${seatName(item.seat)} の席の責任者(${holder ? personName(config, holder) : '未記入'})です("${decidedBy}" は該当しません。AI の担い手が決めない。標準 第3章 3.5.3)`);
      continue;
    }
    if (allowedDeciders(config, item.seat).has(key)) continue;
    // 独立レビュアの席の責任者が外部の確認者である席では、緩める向きの決定を、席の責任者の記名では受け付けない(標準 第3章 3.13.3)
    const externalReviewer =
      item.seat === 'independent-reviewer' && findPerson(config, (config.seats ?? []).find((s) => s.role === item.seat)?.accountable)?.external === true;
    out.push(
      externalReviewer
        ? `「${item.line}」を決定できるのは、${decider}です("${decidedBy}" は該当しません)。独立レビュアの席の責任者は外部の確認者であり、この席の統制を緩める向きの決定を、席の責任者の記名では受け付けません(標準 第3章 3.13.3)`
        : item.seat
        ? `「${item.line}」を決定できるのは、${seatName(item.seat)} の席の責任者、または${decider}です("${decidedBy}" はどちらでもありません)`
        : `「${item.line}」を決定できるのは、${decider}です("${decidedBy}" は該当しません)`
    );
  }
  return out;
}

/**
 * 委任した変更をマージする経路についての注意。委任の形は2つあり、協働として人の承認を待つのは、
 * G-6 の判定の時点を事後へ移す委任で、マージの実行が無効な場合に限る。開発者の席だけの委任は、
 * 独立レビュアが人として事前に承認し、現在のブランチ保護のままマージする
 */
export const MERGE_PATH_NOTE =
  '委任の形は2つある。開発者の席の規則にだけ該当する変更は、変更ごとの検証を担い手が行い、独立レビュアが人として事前に承認する。現在のブランチ保護のままマージできる。' +
  '独立レビュアの席の規則にも該当する変更(G-6 の判定の時点を事後へ移す委任)は、マージの実行が既定で無効であり、組織が有効化するまで協働として扱い、人の承認を待つ。' +
  '該当は、ワークフローが既定ブランチの構成と規則で判定する(行為する AI 自身には判定させない)。トレーラ Delegated: <規則ID> は、どちらの形でも書く';
/** 本文(ですます調)で使う形 */
export const MERGE_PATH_NOTE_POLITE =
  '委任の形は2つあります**。開発者の席の規則にだけ該当する変更は、変更ごとの検証を担い手が行い、独立レビュアが人として事前に承認します。現在のブランチ保護のままマージできます。' +
  '独立レビュアの席の規則にも該当する変更(G-6 の判定の時点を事後へ移す委任)は、マージの実行が既定で無効であり、組織が有効化するまで協働として扱い、人の承認を待ちます。' +
  '該当は、ワークフローが既定ブランチの構成と規則で判定します(行為する AI 自身には判定させません)。トレーラ `Delegated: <規則ID>` は、どちらの形でも書きます。';

export function renderChangeReport(report, clamps = [], config = null) {
  const L = [];
  const section = (title, items, empty) => {
    L.push(`## ${title}`);
    L.push('');
    if (items.length) for (const i of items) L.push(`- ${i}`);
    else L.push(`- ${empty}`);
    L.push('');
  };
  const seatName = (role) => (config?.seats ?? []).find((s) => s.role === role)?.name ?? role;
  const decider = config ? structureDeciderLabel(config) : '事業決裁者の席の責任者';
  section('構成の差分', report.diff, '構成の変更なし');
  section('失効するもの', report.expired, 'なし');
  section(
    '未達の発生・逸脱の発生・列挙に無い離脱の発生(即時に反映する。決定ではないため、記名を要求しない。人が減った結果として生じたもの、選択の余地がないものに限る)',
    report.arising,
    'なし'
  );
  section('解消する未達・出荷できない状態', report.resolved, 'なし');
  section(
    '統制を緩める向きの変更(決定した者の記名と理由を要する)',
    report.loosenItems.map(
      (i) =>
        i.intent
          ? `${i.line} — 決定済み: ${i.intent.decidedBy}(${i.intent.at} の宣言。規則の承認により、この変化点で有効になる)`
          : `${i.line} — 決定できる者: ${
              i.seat ? `${seatName(i.seat)} の席の責任者、または${decider}` : decider
            }`
    ),
    'なし'
  );
  section(
    '席の責任者の任免・決定者の変更(統制の向きにかかわらず決定。記名と理由を要する)',
    (report.appointItems ?? []).map(
      (i) =>
        `${i.line} — 決定できる者: ${
          report.priorDeciderPresent ? '変更前の D-0 表1「体制と運用形態」の決定者' : '組織上の任命権者(前任の決定者が体制から外れている、または未記入)'
        }${OUTSOURCING_DEV_FORMS.includes(config.answers?.['q-dev-form']) ? '。受託・委託の構成では、変化点の前後がともに受託・委託のとき、決定者その人を替える行以外は、その人が属する側の組織で任命の権限を持つ者の記名でも受け付ける' : ''}${report.allBlankBefore ? '。全席が未記入の状態からの初回の記入は、この変化点で決定者の席に記入する人の記名で受け付ける' : ''}`
    ),
    'なし'
  );
  if (report.renameItems?.length) {
    section(
      '人の名簿の表記の変更(同じ人の氏名またはアカウント。記名と理由を要する)',
      report.renameItems.map(
        (i) =>
          `${i.line} — 決定できる者: ${
            i.self && report.priorDeciderPresent
              ? '組織上の任命権者、または本人以外の席の責任者1名(決定者本人の行のため)'
              : report.priorDeciderPresent
                ? '変更前の D-0 表1「体制と運用形態」の決定者'
                : '組織上の任命権者(前任の決定者が体制から外れている、または未記入)'
          }`
      ),
      'なし'
    );
  }
  section('統制を厳しくする向きの変更(即時に適用する)', report.tightens, 'なし');
  section(
    '上限を超えるため引き下げた運用形態',
    clamps.map((c) => `${c.name}: ${MODE_LABEL[c.from]} → ${MODE_LABEL[c.to]}(${c.reason})`),
    'なし'
  );
  section('無効になった確認の候補(やり直しの要否は文脈オーナーが決める)', report.candidates, 'なし');
  section('残作業', report.remaining, 'なし');
  return L.join('\n');
}

// ---------------------------------------------------------------- 出力の整形

const STATE_LABEL = {
  required: '適用する',
  simplified: '簡略化して適用する',
  omitted: '適用しない',
  unmet: '**未達**',
};

function stateLabel(state) {
  if (state.startsWith('merged-into-')) {
    const t = state.slice('merged-into-'.length);
    return `${GATE_BY_KEY[t]?.label ?? t} へ統合する`;
  }
  return STATE_LABEL[state] ?? state;
}

/** AI が使えない期間の記録を1行にする */
export function outageText(o) {
  if (!o) return null;
  const head = Number.isInteger(o.closes) ? `継続中だった AI が使えない期間(changeLog[${o.closes}])を閉じた` : 'AI が使えない期間';
  return (
    `${head}: ${o.from} 〜 ${o.to ?? '継続中'}(その間の扱い: ${OUTAGE_HANDLING[o.handling] ?? o.handling}` +
    `${o.switched ? '。別の担い手へ一時的に切り替え、その間は委任を協働へ下げた' : ''})`
  );
}

/** 変化点の記録 i の「AI が使えない期間」。開始だけの記録は、後から閉じた記録の終了日を引く */
export function outageAt(config, i) {
  const o = (config.changeLog ?? [])[i]?.outage;
  if (!o || o.to || Number.isInteger(o.closes)) return o ?? null;
  const closed = outagePeriods(config).find((x) => x.index === i);
  return closed?.to ? { ...o, to: closed.to, handling: closed.handling } : o;
}

/** 変化点の記録 i の、即時通知の記録を1つの欄にする。後から追記された種別 notice の記録も引く */
export function noticeText(config, i) {
  const log = config.changeLog ?? [];
  const e = log[i];
  if (!e?.notice) return '対象外';
  const filled = (n) => Boolean(n?.to && n?.at);
  const n = filled(e.notice) ? e.notice : log.find((x) => x?.kind === 'notice' && x.noticeFor === i && filled(x.notice))?.notice;
  if (!n) return '未記入';
  const ROLE = { predecessor: '前任者', decider: '決定者', 'qa-dept': '品質保証部門' };
  const also = (n.also ?? e.notice.also ?? []).map((x) => `${x.to}(${ROLE[x.role] ?? x.role})`);
  // 名簿の人へ対応づかない名義(品質保証部門の通知先など)は、表示で区別する
  const to = n.noTarget || resolveSigner(config, n.to) ? n.to : `${n.to}(名簿の人でない名義)`;
  return `${to}${also.length ? `、${also.join('、')}` : ''} / ${n.at}${n.self ? '(通知する者と通知先が同一)' : ''}`;
}

// ------------------------------------------------ D-0 体制図の生成区間
//
// D-0 体制図のうち、構成から導ける欄(席・責任者・担い手・運用形態の表、委任の範囲、改訂履歴)は
// 生成区間とし、/process-change が書き換える。構成を正とする。人が書くのは、決定の理由と記名
// (変化点の入力 decidedBy / reason)だけである。二重に記入させない(標準 第3章 3.13.4)。

export const D0_FILE = 'docs/D-0-governance.md';
export const D0_SECTIONS = ['seats', 'performers', 'history'];
/**
 * 目印が無くても失敗にしない生成区間。節9 の「席の責任者本人の力量の確認」の表。第6巡より前の様式で作った
 * D-0 には目印が無い。check-d0 は注意を出し、templates/00-d0-governance.md から目印を写すよう案内する(旧い D-0 を失敗させない)
 */
export const D0_OPTIONAL_SECTIONS = ['competence', 'edition'];
export const d0Marks = (key) => [`<!-- generated:d0-${key} start -->`, `<!-- generated:d0-${key} end -->`];
/** 判断を担う席(第3章 3.4.3)。席の責任者本人の力量の確認を読む席 */
export const JUDGE_SEAT_IDS = ['value-owner', 'tech-lead', 'independent-reviewer', 'qa-gatekeeper'];

/** D-0 節1 の備考(席の役割)。様式の記述と同じ */
const D0_SEAT_NOTE = {
  'biz-approver': '投資とリリースを決裁する',
  'value-owner': '何を作るかを決める。G-2 / G-4 の判定者',
  'tech-lead': 'どう作るかを決める。G-3 の判定者',
  'dev-verifier': 'AI 生成物の検証と理解の維持',
  'independent-reviewer': 'G-6 の判定者。**作成を指示した本人は不可**',
  'qa-gatekeeper': 'G-7 の判定者。開発ラインとは分離する',
  'context-owner': '恒久層コンテキストの維持',
  'ai-maintainer': '強制層の設定・モデルの版の管理',
  'ai-ops': 'モデルの適合性の承認・予算上限・停止条件。AI 維持管理者と兼ねない',
};

const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\r?\n/g, ' ');

/** D-0 の生成区間1つの中身を返す。構成が未設定のときは、空欄の表を返す(様式の初期状態) */
/**
 * AI自律レベルの適用の表(標準 第6章 テンプレ0 表7 の下、第5章 5.4.4・5.4.6)。レベルは委任の登録から導く。
 * 停止は判定のたびに記録から導くため、この生成区間には書かず、所在を書く(区間を構成だけから決めるため)
 */
/** 構成の最新の値が効く最初の評価の日(記録した日の翌月1日)。評価の日ごとに、記録した日より後の評価から当てる */
function windowEffectiveFrom(recordedAt) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(recordedAt ?? ''));
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]), 1)).toISOString().slice(0, 10) : null;
}
/** 窓の言い方。既定のままなら「直近N か月の窓」。長くしてあるときは、日付に依らない形で書く(生成区間を日付で変えない) */
const windowPhrase = (config) => {
  if (windowChange(config) !== null) return '直近、評価の日に効く観測の窓';
  const last = (config?.observationWindow?.history ?? []).filter((e) => Number.isInteger(e?.months)).at(-1);
  return last ? `直近${last.months}か月の窓` : '直近の観測の窓(定めていない。検知は働かない)';
};
/**
 * 構成の最新の値(履歴の最後)と、その1つ前の値(前の記録が無ければ既定)。どちらかが既定より長いときだけ返す。
 * 最新の値は記録した日の翌月1日の評価から効き、それより前の評価は前の値で数える。長くする向きでも短くする向きでも同じ形(日付に依らない)
 */
function windowChange(config) {
  const h = (config?.observationWindow?.history ?? []).filter((e) => Number.isInteger(e?.months));
  const last = h.at(-1);
  if (!last) return null;
  if (h.length < 2) return null;
  const prev = h.at(-2).months;
  if (last.months === prev) return null;
  return { last, prev };
}
/** 窓の値を変えた構成だけ、最新の値・効く評価の日・前の値を書き分ける(観測の窓の常時の開示。IMPL-0516) */
function windowDeciderText(config) {
  const ch = windowChange(config);
  if (ch === null) return '';
  const { last, prev } = ch;
  const from = windowEffectiveFrom(last.recordedAt);
  return `(構成の最新の値は ${last.months}か月で、${from ?? '記録なし'} の評価から効く。それより前の評価は前の値(${prev}か月)で数える。決定: ${last.decidedBy ?? '記録なし'}、記録した日 ${last.recordedAt ?? '記録なし'})`;
}

export function renderAutonomyTable(config, blank = false, { q1 = null } = {}) {
  const L = [];
  L.push('AI自律レベルの適用(標準 第5章 5.4.4・5.4.6。レベルは委任の登録から導く。準拠テンプレートは L2 を支えない):');
  L.push('');
  L.push('| 範囲 | 現在のレベル | 停止の原因 | 差し戻し率の計測の所在 | 手戻り率の計測の所在 | 直近の評価 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  if (blank) {
    L.push('| — | — | — | — | — | — |');
    return L;
  }
  const cap = autonomyCap(config);
  const d = config.delegation ?? {};
  const where = '判定のたびに記録から導く(`/pit` の注記、保証の開示の項目3)';
  const types = d.allowed ? (d.changeTypes ?? []) : [];
  // 安全関連部(IMPL-0919)。委任の判定(autonomyState)・登録の拒否と同じ safetyPartStop を通る。Q1 は D-0 表10 から読んだ値
  const sp = safetyPartStop(q1);
  const l3Ids = l3ScopeIds(config, { q1 });
  for (const t of types) {
    // 計測していない検知条件のある範囲へ L2 以上を書かない(第6章 テンプレ0)。手戻り率は準拠テンプレートの外で
    // 集計する(登録の根拠の所在)。所在が未記入なら「未計測」とし、レベルを L1 と書く(突合 X-4)
    const rework = t.basis?.detection?.reworkRate;
    const reworkMeasured = detectionFilled(t.basis).includes('reworkRate');
    // L3 の範囲の導き方は保証の開示の項目7(IMPL-1021・1022)と共有する(l3ScopeIds)
    const level = l3Ids.includes(String(t.id ?? ''))
      ? 'L3(停止中は L1)'
      : levelRank(cap.level) < levelRank('L3')
        ? `L1(上限 ${cap.level} のため登録を適用しない)`
        : sp
          ? 'L1(安全関連部の適用の条件のため登録を適用しない)'
          : 'L1(手戻り率が未計測)';
    const reworkBaselinePct = config.reworkBaseline?.percent ?? null;
    const reworkAlgo = `準拠テンプレートが算出する(トレーラの取り込みの2回以上と、実装計画の履歴の「やり直し」の和。毎月、${windowPhrase(config)}(差し戻し率と共通の観測の窓。同じ行の差し戻し率の欄を参照)、${minSampleText(config)}、${reworkBaselinePct === null ? '基準値が未設定のため、手戻り率の検知は働かない(止めない。当月の全件を事後に確かめる)' : `基準値 ${reworkBaselinePct}% を超えたら止める`})。計画表に書かれない不採用の後の再作成は数えていない`;
    const reworkCell = reworkMeasured
      ? `${reworkAlgo}。残りは採用者の手段で補う(登録の根拠: ${cell(rework)}。${detectionComplete(t.basis) ? DETECTION_UNVERIFIED : '登録は拒否される(他の検知条件が未記入)'})`
      : `未計測(登録の根拠の reworkRate が未記入)。${reworkAlgo}`;
    // 登録の根拠の4点目(IMPL-0834。実行の単位ごとの強制の手段の所在)。記入の有無だけを確かめ、強制するかは確かめない
    const enfCell = enforcementComplete(t.basis)
      ? ` 4点目(停止条件を強制する手段の所在): ${CHANGE_TYPE_ENFORCEMENT.map(([k, label]) => `${label} ${cell(t.basis.enforcement[k])}`).join(' / ')}(記入の有無は機械が確かめた。手段が停止を強制するかは確かめていない)`
      : ' 4点目(停止条件を強制する手段の所在)が未記入のため、この種別の委任は止まる(/process-change の種別 mode で記録する)';
    L.push(
      `| 登録した変更種別 ${cell(t.id)} | ${level} | ${where} | 準拠テンプレートが集計する(G-6 の判定記録と既定ブランチの履歴。毎月、${windowPhrase(config)}${windowDeciderText(config)}、${minSampleText(config)}) | ${reworkCell}。${enfCell.trim()} | ${where} |`
    );
  }
  L.push(`| ${types.length ? 'それ以外' : 'すべての範囲'} | L1 | — | — | — | — |`);
  L.push('');
  L.push(`- AI自律レベルの上限: ${cap.level}(${cap.source === 'config' ? '構成の `autonomy.maxLevel`' : 'テーラリングの規則から導いた値'}${cap.reason ? `。${cap.reason}` : ''})`);
  if (sp) L.push(`- 安全関連部: ${sp.reason}。Q1 の答えの正しさは機械で閉じない(確かめる者: 判定者と確認者)`);
  return L;
}

/** D-0 節1 の人の名簿の列(標準 第6章 テンプレ0 表5-2 の欄。process-compass の template-fields.yaml が列見出しを照らす) */
export const D0_ROSTER_COLUMNS = [
  '識別子(`id`)',
  '氏名',
  '区分(体制の内 / 外部の確認者 / 組織上の任命権者)',
  'リポジトリ上のアカウント',
  'アカウントの数値の識別子',
  '所属(`team`。10名以上の体制で必須)',
  '氏名の確認(確認した者と日付)',
];
/** 従来の表5-2 の列(アカウントの数値の識別子の列を持たない)。旧い生成区間を一致として受け付けるために描く */
const D0_ROSTER_COLUMNS_BEFORE_430 = D0_ROSTER_COLUMNS.filter((c) => c !== 'アカウントの数値の識別子');

/** D-0 表7 の担い手の名義の欄の値(標準 第3章 3.5.3)。個人名は表5 に隔離するため、共有の相手は表5-2 の識別子で書く */
export function performerAccountCell(config, s) {
  if (!s.performer && !(s.performerAccount && typeof s.performerAccount === 'object')) return '—';
  const st = performerAccountOf(config, s);
  if (st.kind === 'dedicated') return st.account?.login ? `専用(\`@${st.account.login}\` #${st.account.id ?? '**識別子なし**'})` : '専用(**アカウントの記載なし**)';
  if (st.kind === 'shared') return `**共有**(${st.person ? `表5-2 の \`${st.person.id}\`` : '相手の記載なし'}${st.personByDefault ? '。席の責任者から補った' : ''}。列挙に無い離脱)`;
  return '**未申告**(席の責任者と共有として扱う。列挙に無い離脱)';
}

export function renderD0Section(key, config, { legacy = false, before430 = false, before376 = false, q1 = null } = {}) {
  // D-0 冒頭の「従う本標準の版」の1行。出所は構成の standard.edition(変わる契機は /process-change 種別 edition)。層1 の版の行は人が書く
  if (key === 'edition') return `- 従う本標準の版: ${standardEdition(config) ?? WORKING_DRAFT}`;
  const L = [];
  const seats = config.configured === false ? buildSeats() : (config.seats ?? []);
  const blank = config.configured === false;
  L.push('この区間は `process.config.json` から生成しています。**手で編集しないでください**。変えるときは `/process-change` を使います。');
  L.push('');
  if (key === 'seats') {
    L.push('| 役割 | 責任者(現任者) | 兼務 | 備考 |');
    L.push('| --- | --- | --- | --- |');
    const who = Object.fromEntries(seats.map((s) => [s.role, personKey(config, s.accountable)]));
    for (const s of seats) {
      const also = seats.filter((x) => x.role !== s.role && who[s.role] && who[x.role] === who[s.role]).map((x) => x.name);
      const name = blank ? '' : s.accountable ? personName(config, s.accountable) : '**未記入**';
      L.push(`| ${s.name} | ${cell(name)} | ${blank ? '' : also.join(' / ') || '—'} | ${D0_SEAT_NOTE[s.role] ?? ''} |`);
    }
    L.push('');
    L.push('人の名簿(`people[]`):');
    L.push('');
    const roster = config.people ?? [];
    const kindOf = (p) => (p.appointer === true ? '組織上の任命権者(体制の外。第3章 3.13.3)' : p.external ? '外部の確認者(体制の人数に数えない)' : '体制の内');
    const accountsOf = (p) => (Array.isArray(p.accounts) ? p.accounts : []).map(accountText).join(', ') || '**未記入**';
    if (legacy) {
      // 従来の生成区間(所属は記入があるときだけ列を出し、氏名の確認の列を持たない)。d0SectionProblems が
      // 一致として受け付け、/pit が再生成を勧める(突合 X-8)。新しく描くときには使わない
      const withTeam = roster.some((p) => typeof p.team === 'string' && p.team.trim());
      L.push(`| id | 氏名 | 区分 | リポジトリ上のアカウント |${withTeam ? ' 所属 |' : ''}`);
      L.push(`| --- | --- | --- | --- |${withTeam ? ' --- |' : ''}`);
      for (const p of roster) {
        L.push(`| \`${p.id}\` | ${cell(p.name)} | ${kindOf(p)} | ${cell(accountsOf(p))} |${withTeam ? ` ${cell(p.team ?? '—')} |` : ''}`);
      }
      if (!roster.length) L.push(`| | | | |${withTeam ? ' |' : ''}`);
    } else {
      // 標準 第6章 テンプレ0 表5-2 の欄を、記入の有無に依らず列として置く。所属は10名以上の体制で必須
      const confirmText = (p) => {
        if (p?.nameConfirmed !== true) return '—';
        const st = nameConfirmationState(config, p);
        const rec = confirmedNames(config).get(p.id);
        if (st === 'other') return `確認: ${rec?.decidedBy ?? '—'}(${rec?.date ?? '日付なし'})`;
        if (st === 'self') return `自己申告(本人の記名。${rec?.date ?? '日付なし'})`;
        if (st === 'unrecorded') return '確認の記録なし(1名の体制のため効かせている)';
        return '**効かない**(本人以外の記名の記録が無い)';
      };
      // アカウントの数値の識別子の列(IMPL-0422)。従来の生成区間(列なし。アカウントの列に login(#id))も受け付ける
      const cols = before430 ? D0_ROSTER_COLUMNS_BEFORE_430 : D0_ROSTER_COLUMNS;
      const loginsOf = (p) => (Array.isArray(p.accounts) ? p.accounts : []).map(accountLoginOf).filter(Boolean).join(', ') || '**未記入**';
      const idsOf = (p) => {
        const list = Array.isArray(p.accounts) ? p.accounts : [];
        if (!list.length) return '—';
        return list.map((a) => (accountIdOf(a) !== null ? String(accountIdOf(a)) : '**未記入**')).join(', ');
      };
      L.push(`| ${cols.join(' | ')} |`);
      L.push(`|${' --- |'.repeat(cols.length)}`);
      for (const p of roster) {
        const team = typeof p.team === 'string' && p.team.trim() ? p.team : '—';
        L.push(
          before430
            ? `| \`${p.id}\` | ${cell(p.name)} | ${kindOf(p)} | ${cell(accountsOf(p))} | ${cell(team)} | ${cell(confirmText(p))} |`
            : `| \`${p.id}\` | ${cell(p.name)} | ${kindOf(p)} | ${cell(loginsOf(p))} | ${cell(idsOf(p))} | ${cell(team)} | ${cell(confirmText(p))} |`
        );
      }
      if (!roster.length) L.push(`|${' |'.repeat(cols.length)}`);
    }
    // 席に置かない承認の役割(登録があるときだけ書く。登録が無い構成の生成区間は変えない)
    const registered = APPROVAL_ROLE_KEYS.map((k) => ({ k, r: approvalRoleOf(config, k) })).filter((x) => x.r.ref !== null);
    if (!blank && registered.length) {
      const LABEL = { sraApprover: '安全リスクアセスメント表を承認する人', qaPolicySigner: '品質保証の方針に記名する人' };
      L.push('');
      L.push('承認する役割の登録(この見本の作り。標準の席ではありません):');
      L.push('');
      L.push('| 役割 | 指す先 | 現任者 |');
      L.push('| --- | --- | --- |');
      for (const { k, r } of registered) {
        const target = r.via === 'seat' ? `${r.seatName}の席` : r.via === 'person' ? `人の名簿 ${r.ref}` : `${r.ref}(読めない)`;
        const holder = r.registered ? personName(config, r.who) : '**未記入**';
        L.push(`| ${LABEL[k]} | ${cell(target)} | ${cell(holder)} |`);
      }
    }
  } else if (key === 'competence') {
    // 席の責任者本人の、AI を使わずに判断できる力量の確認(第3章 3.4.3 要求事項1)。記録は構成の seats[].competence。
    // 次回の期限は層1 の周期から出荷の集約と next.mjs が導く(ここでは記録の値だけを出す。層1 を読まない)
    L.push('| 役割 | 責任者 | 確認日 | 確認した者(本人以外) | 確認の記録の所在 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const s of seats.filter((x) => JUDGE_SEAT_IDS.includes(x.role))) {
      const who = blank ? '' : s.accountable ? personName(config, s.accountable) : '**未記入**';
      const c = s.competence && typeof s.competence === 'object' ? s.competence : null;
      const own = c && (!c.person || !s.accountable || personKey(config, c.person) === personKey(config, s.accountable));
      // 確認した者が名簿の外なら注記を添える(受け付ける。内部監査の観点6 で突合する)
      const by = own ? `${c.confirmedBy ?? ''}${c.confirmedBy && !resolveSigner(config, c.confirmedBy) ? '(名簿の外)' : ''}` : null;
      L.push(`| ${s.name} | ${cell(who)} | ${blank ? '' : own ? cell(c.confirmedAt) : '**未確認**(確認を経ない任命)'} | ${blank ? '' : own ? cell(by) : '—'} | ${blank ? '' : own ? cell(c.record ?? '所在なし') : '—'} |`);
    }
    // 判断を担う4席の外の席の任命の確認(3.4.1 要求事項1〜3。IMPL-0636)。4席の外では任意で、失敗にしない。書いた席は記録を出し、責任者のいる席で欠けていれば注意を出す。
    // 確認の有効期間(要求事項5)は4席の外では確かめない。確かめる者: 任命する者(表1)
    if (!blank) {
      for (const s of seats.filter((x) => !JUDGE_SEAT_IDS.includes(x.role) && x.accountable)) {
        const c = s.competence && typeof s.competence === 'object' ? s.competence : null;
        const own = c && (!c.person || personKey(config, c.person) === personKey(config, s.accountable));
        const by = own ? `${c.confirmedBy ?? ''}${c.confirmedBy && !resolveSigner(config, c.confirmedBy) ? '(名簿の外)' : ''}` : null;
        L.push(`| ${s.name} | ${cell(personName(config, s.accountable))} | ${own ? cell(c.confirmedAt) : '任命の確認の記録なし(4席の外では任意。注意)'} | ${own ? cell(by) : '—'} | ${own ? cell(c.record ?? '所在なし') : '—'} |`);
      }
    }
  } else if (key === 'performers') {
    const FALLBACK = { human: '人へ戻す', stop: '止める' };
    const d = config.delegation ?? { allowed: false, blockedBy: [], rules: [] };
    // 担い手の名義の列(IMPL-0422)。従来の生成区間(列なし)も受け付ける
    L.push(
      before430
        ? '| 役割 | 担い手(人 / AI の担い手の識別) | 運用形態(人確定 / 協働 / 委任) | 委任の範囲(機械の規則の所在) | 適合性確認の期限または失効条件 | AI が使えないときの扱い(人へ戻す / 止める) |'
        : '| 役割 | 担い手(人 / AI の担い手の識別) | 担い手の名義(専用 / 共有 / 未申告) | 運用形態(人確定 / 協働 / 委任) | 委任の範囲(機械の規則の所在) | 適合性確認の期限または失効条件 | AI が使えないときの扱い(人へ戻す / 止める) |'
    );
    L.push(before430 ? '| --- | --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- | --- | --- | --- |');
    for (const s of seats) {
      const rules = (d.rules ?? []).filter((r) => r.seat === s.role).map((r) => `\`${r.id}\``);
      const scope = !s.delegable ? '委任しない' : blank ? '' : s.mode === 'delegated' ? rules.join(' ') : rules.length ? `${rules.join(' ')}(委任は有効でない)` : '—';
      const performer = blank
        ? ''
        : s.performer
          ? [s.performer.model, s.performer.instructions, s.performer.permissions].map((x) => x ?? '未記入').join(' / ')
          : '責任者本人(AI の担い手の宣言なし)';
      const q = blank
        ? ''
        : !s.performer
          ? '—'
          : !s.qualification
            ? '**未実施**(協働を上限とする)'
            : qualificationProblems(s).length
              ? `**失効または記録の不足**(${qualificationProblems(s)[0]}。協働を上限とする)`
              : `${s.qualification.confirmedAt} 実施(実施: ${s.qualification.performedBy} / 承認: ${s.qualification.approvedBy})。担い手の識別が変わった時点で失効する`;
      const mode =
        blank && s.modeCeiling !== 'human'
          ? ''
          : (MODE_LABEL[s.mode] ?? s.mode) + (s.intent ? `(委任を宣言済み。規則の承認待ち。決定: ${cell(s.intent.decidedBy)})` : '');
      const account = blank ? '' : cell(performerAccountCell(config, s));
      L.push(`| ${s.name} | ${cell(performer)} | ${before430 ? '' : `${account} | `}${mode} | ${scope} | ${cell(q)} | ${blank ? '' : FALLBACK[s.fallback] ?? (s.performer ? '**未記入**' : '—')} |`);
    }
    L.push('');
    L.push('委任の範囲(`delegation`):');
    L.push('');
    if (blank) {
      L.push('- 構成が未設定のため、まだ生成されていない');
    } else if (!d.allowed) {
      L.push(`- この案件では委任を適用できない(${(d.blockedBy ?? []).join('、')})`);
    } else {
      L.push('| 規則 | 席 | 変更の種別 | 対象のパス | 除外するパス | 決定した者(席の責任者) | 規則の承認(AI 維持管理者) | 理由 |');
      L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
      for (const r of d.rules ?? []) {
        const seat = seats.find((s) => s.role === r.seat)?.name ?? r.seat;
        const paths = (list) => (list ?? []).map((p) => `\`${p}\``).join(' ') || '—';
        const approval = r.approvedBy
          ? r.approvedBy
          : r.lapsedApproval
            ? `**承認待ち**(承認した ${r.lapsedApproval.approvedBy} が AI維持管理者の席を離れた。この規則では委任は働かない)`
            : '**未承認**(この規則では委任は働かない)';
        const held = r.pendingChange ? `。**範囲の拡大が承認待ち**(対象 ${paths(r.pendingChange.paths)}、決定: ${r.pendingChange.decidedBy}。承認済みの範囲は有効)` : '';
        L.push(
          `| \`${r.id}\` | ${seat} | ${cell(r.changeType ?? '—')} | ${paths(r.paths)} | ${paths(r.excludePaths)} | ${cell(r.decidedBy ?? '**未記入**')} | ${cell(approval + held)} | ${cell(r.reason ?? '**未記入**')} |`
        );
      }
      if (!(d.rules ?? []).length) L.push('| — | — | — | — | — | — | — | 規則なし(委任なし) |');
      L.push('');
      const catalog = d.changeTypes ?? [];
      L.push(
        `- 標準変更カタログへ登録した変更種別: ${
          catalog.length ? catalog.map((t) => `${cell(t.id)}(登録: ${cell(t.registeredBy ?? '未記入')}、${t.registeredAt ?? '日付なし'})`).join(' / ') : 'なし'
        }`
      );
      L.push(
        `- 保護するパス: ${
          !Array.isArray(d.protectedPaths)
            ? '未宣言(委任の条件5 を判定できないため、どの変更も委任に該当しない)'
            : d.protectedPaths.length
              ? d.protectedPaths.map((g) => `\`${g}\``).join(' ')
              : 'なし(「保護するパスなし」と宣言済み)'
        }`
      );
    }
    L.push('');
    L.push(...renderAutonomyTable(config, blank, { q1 }));
  } else if (key === 'history') {
    // 変更の行ごとの種類の欄(第3章 3.13.4 記録7)を置く前の生成区間は、欄の無い形で出す(旧い D-0 を失敗させない)
    const kindsCol = !(legacy || before430 || before376);
    L.push(
      '| 日付 | 変化点の種別 | 概要 | 変更前後の版 | 兼務禁止と独立性の再判定の結果 | 無効になった確認(やり直しの要否) | 失効した確認と例外(再確認の期日) | 決定した者(理由) | 通知先と通知日(即時の通知を要する事象) |' +
        (kindsCol ? ' 変更の行ごとの種類 |' : '')
    );
    L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |' + (kindsCol ? ' --- |' : ''));
    const log = blank ? [] : (config.changeLog ?? []);
    log.forEach((e, i) => {
      // 個別の値の変更は体制の変化点ではない。構成の変更記録(changeLog[])にだけ残す。
      // 過去の変化点の通知を埋める記録は、その変化点の行へ出す
      if (e.kind === 'settings' || e.kind === 'migrate' || e.kind === 'intake' || (e.kind === 'notice' && e.noticeFor != null)) return;
      const kind =
        e.kind === 'init'
          ? '構成の生成'
          : e.kind === 'notice'
            ? e.event === 'restriction-release'
              ? '過去に記録された権限の一時制限の解除(変化点に数えない)'
              : '過去に記録された権限の一時制限の発動(変化点に数えない)'
            : (KIND_NOTE[e.kind] ?? `${e.changePoint}`) + (e.result === 'no-change' && e.kind !== 'outage' ? '。構成の変更なし' : '');
      const summary = [
        e.summary ?? '—',
        outageText(outageAt(config, i)),
        e.sgRecord ? `SG の判定記録: ${e.sgRecord}` : null,
        // 名簿の表記の変更は、旧い値と新しい値を出す(K74)
        e.rosterEdits?.length ? `名簿の表記の変更: ${e.rosterEdits.map(rosterEditText).join(' / ')}` : null,
        // 本人以外の確認で記名者を照合した既存の記録。作られた時点の照合と区別して出す
        e.laterSignerCheck?.records?.length
          ? `この変化点の本人以外の確認で記名者を照合した既存の記録(作られた時点の確認ではない): ${e.laterSignerCheck.records.join(' / ')}`
          : null,
      ]
        .filter(Boolean)
        .join('。');
      const invalidated = (e.invalidatedChecks ?? []).map((c) => `${c.target ?? c}(やり直し: ${c.redo === true ? '要' : c.redo === false ? '不要' : '未定'})`).join(' / ');
      const lapsed = [...(e.expired ?? []), e.recheckDue ? `再確認の期日: ${e.recheckDue}` : null].filter(Boolean).join(' / ');
      const decided = e.decidedBy
        ? `${e.decidedBy}(${e.reason ?? '理由の記載なし'})` +
          (e.appointerSigned ? '。決定者の任命を、組織上の任命権者の記名で行った' : '') +
          (e.ruleApprovedBy ? `。規則の承認: ${e.ruleApprovedBy}(AI 維持管理者の席${e.ruleApproval?.samePersonAsDecider ? '。**決定した者と同一人物**' : ''})` : '')
        : e.direction === 'arising'
          ? '決定なし(発生)'
          : '—';
      L.push(
        `| ${String(e.date).slice(0, 10)} | ${kind} | ${cell(summary)} | ${e.d0Before ?? '—'} → ${e.d0After ?? '—'} | ${cell(e.separationRecheck ?? '—')} | ${cell(invalidated || '—')} | ${cell(lapsed || '—')} | ${cell(decided)} | ${cell(noticeText(config, i))} |` + (kindsCol ? ` ${rowKindsSummary(e)} |` : '')
      );
    });
    if (!log.length) L.push('| | | | | | | | | |');
  }
  return L.join('\n');
}

/** D-0 の生成区間を差し替える。目印の無い区間は missing へ入れる */
export function applyD0Sections(text, config) {
  const missing = [];
  let out = text;
  for (const key of [...D0_SECTIONS, ...D0_OPTIONAL_SECTIONS]) {
    const [begin, end] = d0Marks(key);
    const b = out.indexOf(begin);
    const e = out.indexOf(end);
    if (b < 0 || e < 0 || e < b) {
      // 目印の無い任意の区間は黙って飛ばす(旧い様式。check-d0 が注意を出す)
      if (!D0_OPTIONAL_SECTIONS.includes(key)) missing.push(key);
      continue;
    }
    out = out.slice(0, b) + begin + '\n\n' + renderD0Section(key, config, { q1: readF2Q1Text(text) }) + '\n\n' + out.slice(e);
  }
  // 節3(決定の権限)の2行の決定者。構成(governance)を正とし、決定(1名)の欄だけを書き換える
  if (config.configured !== false) {
    for (const [title, name] of d0GovernanceRows(config)) {
      const re = new RegExp(`^(\\|\\s*${title}[^|]*\\|)[^|]*(\\|)`, 'm');
      if (re.test(out)) out = out.replace(re, `$1 ${name} $2`);
      else missing.push(`節3「${title}」の行`);
    }
  }
  return { text: out, missing };
}

/** D-0 節3(決定の権限)の2行と、構成から導いた決定者の名称 */
function d0GovernanceRows(config) {
  const nameOf = (id) => (id === 'b4' ? 'リリース判定会(B-4)' : ((config.seats ?? []).find((s) => s.role === id)?.name ?? id));
  return [
    ['体制と運用形態', nameOf(structureDeciderSeat(config))],
    ['標準変更カタログへの登録', nameOf(config.governance?.catalogRegistrar ?? structureDeciderSeat(config))],
  ];
}

/** D-0 の生成区間が構成と一致するかを確かめる。問題の一覧を返す */
export function d0SectionProblems(text, config) {
  const q1 = readF2Q1Text(text);
  const NAMES = { seats: '節1 役割の割り当て', performers: '節12 担い手と運用形態', history: '節13 改訂履歴' };
  const norm = (s) => s.replace(/\r\n/g, '\n').trim();
  const out = [];
  for (const key of D0_SECTIONS) {
    const [begin, end] = d0Marks(key);
    const b = text.indexOf(begin);
    const e = text.indexOf(end);
    if (b < 0 || e < 0 || e < b) {
      out.push(
        `D-0 の${NAMES[key]}に、生成区間の目印(${begin} / ${end})がありません。templates/00-d0-governance.md から目印の行を写し、` +
          '`node scripts/init/generate-profile.mjs --answers process.config.json` で区間を書き込んでください'
      );
    } else if (
      norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { q1 })) &&
      // 表5-2 の列を置く前の生成区間も、一致として受け付ける(旧い D-0 を失敗させない。/pit が再生成を勧める)
      norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { legacy: true, q1 })) &&
      // 表5-2 のアカウントの数値の識別子と表7 の担い手の名義の列を置く前の生成区間も受け付ける(/pit が再生成を勧める)
      norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { before430: true, q1 })) &&
      // 節13 の変更の行ごとの種類の欄を置く前の生成区間も受け付ける(/pit が再生成を勧める)
      norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { before376: true, q1 }))
    ) {
      out.push(
        `D-0 の${NAMES[key]}の生成区間が、構成(process.config.json)と一致しません。この区間は手で編集しません。` +
          '体制を変えるときは /process-change、区間だけを戻すときは `node scripts/init/generate-profile.mjs --answers process.config.json` を使います' +
          '。附属書F F.2 の回答を改めたときは、生成区間を作り直してください(表の委任の段階が回答に連動します)'
      );
    }
  }
  return out;
}

/**
 * 生成区間が旧い生成(氏名の確認の列を足す前)とだけ一致する節の名前の一覧。d0SectionProblems は旧い区間を一致として
 * 受け付けるので、/pit が再生成を勧める注記に使う(突合 X-8)。受け付けの期限は置かない(期限を置く根拠が無い)
 */
export function d0LegacyOnlySections(text, config) {
  const q1 = readF2Q1Text(text);
  const NAMES = { seats: '節1 役割の割り当て', performers: '節12 担い手と運用形態', history: '節13 改訂履歴' };
  const norm = (s) => s.replace(/\r\n/g, '\n').trim();
  const out = [];
  for (const key of D0_SECTIONS) {
    const [begin, end] = d0Marks(key);
    const b = text.indexOf(begin);
    const e = text.indexOf(end);
    if (b < 0 || e < 0 || e < b) continue;
    const body = norm(text.slice(b + begin.length, e));
    if (
      body !== norm(renderD0Section(key, config, { q1 })) &&
      (body === norm(renderD0Section(key, config, { legacy: true, q1 })) ||
        body === norm(renderD0Section(key, config, { before430: true, q1 })) ||
        body === norm(renderD0Section(key, config, { before376: true, q1 })))
    )
      out.push(NAMES[key]);
  }
  return out;
}

/**
 * 任意の生成区間(節9 の席の責任者本人の力量の確認の表)の問題。目印が無ければ { missing: [key] }(注意にとどめる)、
 * 目印があって構成と一致しなければ problems に出す
 */
export function d0OptionalSectionProblems(text, config) {
  const q1 = readF2Q1Text(text);
  // 「(名簿の外)」の注記は第7巡で足した表示であり、注記の無い旧い区間を失敗させない(比較のときだけ除く)
  const norm = (s) => s.replace(/\r\n/g, '\n').replace(/\(名簿の外\)/g, '').trim();
  const out = { missing: [], problems: [] };
  for (const key of D0_OPTIONAL_SECTIONS) {
    const [begin, end] = d0Marks(key);
    const b = text.indexOf(begin);
    const e = text.indexOf(end);
    if (b < 0 || e < 0 || e < b) out.missing.push(key);
    else if (key === 'edition') {
      if (norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { q1 }))) {
        out.problems.push(
          'D-0 冒頭の「従う本標準の版」の生成区間が、構成(process.config.json の standard.edition)と一致しません。この区間は手で編集しません。' +
            '版の切り替えは /process-change(種別 edition)で行い、区間だけを戻すときは `node scripts/init/generate-profile.mjs --answers process.config.json` を使います'
        );
      }
    } else if (norm(text.slice(b + begin.length, e)) !== norm(renderD0Section(key, config, { q1 }))) {
      out.problems.push(
        `D-0 の節9「席の責任者本人の力量の確認」の生成区間が、構成(process.config.json の seats[].competence)と一致しません。この区間は手で編集しません。` +
          '確認の記録は /process-change(種別 accountable の seats.<席>.competence)で構成へ書き、区間だけを戻すときは `node scripts/init/generate-profile.mjs --answers process.config.json` を使います'
      );
    }
  }
  return out;
}

/** D-0 表1 の決定者の欄に書かれる役割名を、席の ID へ対応づける */
const D0_ROLE_ALIASES = {
  'biz-approver': ['事業決裁者'],
  'value-owner': ['価値責任者'],
  'tech-lead': ['技術判断者'],
  'dev-verifier': ['開発者'],
  'independent-reviewer': ['独立レビュア'],
  'qa-gatekeeper': ['出荷判定者', '品質保証'],
  'context-owner': ['文脈オーナー', 'コンテキストオーナー'],
  'ai-maintainer': ['AI維持管理者'],
  'ai-ops': ['AI運用担当者'],
  b4: ['リリース判定会', 'B-4'],
};

/**
 * D-0 表1(決定の権限)の2行の決定者が、構成(governance)と一致するかを確かめる。
 * 緩める向きの決定者と、標準変更カタログへの登録者の検査は構成を読む。表1 の記入が構成と
 * 食い違うと、体制図に書いた決定者と、機械が受け付ける決定者がずれる
 */
export function d0GovernanceProblems(text, config) {
  const out = [];
  const squeeze = (s) => String(s ?? '').normalize('NFKC').replace(/[\s*]/g, '');
  const rows = [
    ['体制と運用形態', structureDeciderSeat(config)],
    ['標準変更カタログへの登録', config.governance?.catalogRegistrar ?? structureDeciderSeat(config)],
  ];
  for (const [title, want] of rows) {
    const line = text.split(/\r?\n/).find((l) => new RegExp(`^\\|\\s*${title}`).test(l));
    const wantName = want === 'b4' ? 'リリース判定会(B-4)' : ((config.seats ?? []).find((s) => s.role === want)?.name ?? want);
    if (!line) {
      out.push(`D-0 節3(決定の権限)に「${title}」の行がありません。templates/00-d0-governance.md から行を写し、決定者(${wantName})を記入してください`);
      continue;
    }
    const decider = squeeze(line.split('|')[2]);
    if (!decider) {
      out.push(`D-0 節3(決定の権限)の「${title}」の決定者が未記入です。構成では ${wantName} です`);
      continue;
    }
    if (!(D0_ROLE_ALIASES[want] ?? []).some((a) => decider.includes(squeeze(a)))) {
      out.push(
        `D-0 節3(決定の権限)の「${title}」の決定者(${line.split('|')[2].trim()})が、構成(governance)の ${wantName} と一致しません。` +
          '決定者を変えるときは、/process-change の governance で、変更前の決定者の記名と理由をつけて反映します'
      );
    }
  }
  return out;
}

/** D-0 の版を1つ進める。数字で終わらない版は進められない(null) */
export function bumpD0Version(v) {
  const m = String(v ?? '').match(/^(.*?)(\d+)$/);
  return m ? `${m[1]}${Number(m[2]) + 1}` : null;
}

/** 標準の該当節へのリンク。参照先がない項目は素のまま出す */
/**
 * 記録の置き場と、その所有者にする席(CODEOWNERS の案)。記録だけの PR の承認者を記名者の席へ誘導する誘導層であり、
 * 遮断に数えない。出荷の PR(ship-evidence.yml が push する ship/<日付> から出荷判定者が開く)は records ブランチの様式を docs/gates/ へ、承認レビューの写しを
 * docs/records/reviews/ へ複製し、保証の開示を docs/evidence/ へ置く。出荷の PR を開くのは出荷判定者で、承認するのは開いた人以外の人である。
 * その承認は転記の確認であり、記録の中身の判定ではない。承認者を出荷判定者の本人と書かない(標準 第4章「判定記録を基底ブランチへ入れる操作」。承認者を出荷判定者本人と書いていた注記は改めた)。
 * docs/gates/ には停止の解除・例外承認・SG の記録も先に入る(記名者はそのゲートの判定者)。パス単位でさらに分けるなら人が足す
 */
export const CODEOWNER_RECORD_PATHS = [
  ['/docs/gates/', 'qa-gatekeeper', '判定記録(出荷の PR が records/gates/ から複製。停止の解除・例外承認・SG の記録は先に入る)'],
  ['/docs/records/', 'qa-gatekeeper', '承認レビューの写しの複製(出荷の PR)'],
  ['/docs/evidence/', 'qa-gatekeeper', '保証の開示を含む品質レポート(出荷の PR)'],
  ['/docs/debt-ledger.md', 'value-owner', '技術負債台帳(例外承認・前提の受容・未解決事項の記録。例外承認の記名者はリスク区分ごとの決定者)'],
];

/**
 * 席の責任者のアカウントから CODEOWNERS の行を起こす。席の責任者が未記入、または名簿にアカウントが無い行は、所有者を書けないため
 * 行頭を # にして理由を添える(推測で埋めない)。戻り値: [{ path, role, seat, owner, line }]
 */
export function codeownersProposal(config) {
  return CODEOWNER_RECORD_PATHS.map(([p, role, why]) => {
    const seat = (config.seats ?? []).find((s) => s.role === role);
    const seatName = seat?.name ?? (KB.roles ?? []).find((r) => r.id === role)?.name ?? role;
    const person = seat?.accountable ? findPerson(config, seat.accountable) : null;
    const accounts = (Array.isArray(person?.accounts) ? person.accounts : []).map((a) => accountLoginOf(a)).filter(Boolean);
    const pad = p.padEnd(24, ' ');
    if (!seat?.accountable) return { path: p, role, seat: seatName, owner: null, line: `# ${pad}<${seatName}の席の責任者が未記入>  # ${why}` };
    if (!accounts.length) return { path: p, role, seat: seatName, owner: null, line: `# ${pad}<${personName(config, seat.accountable)} のアカウントが名簿(people[].accounts)に無い>  # ${why}` };
    const owner = accounts.map((a) => `@${a}`).join(' ');
    return { path: p, role, seat: seatName, owner, line: `${pad}${owner}  # ${seatName}。${why}` };
  });
}

function link(text, url) {
  return url ? `[${text}](${url})` : text;
}

export function renderProfileMd(config, result) {
  const L = [];
  const a = config.answerLabels;

  L.push('# プロセス構成書');
  L.push('');
  L.push('このファイルは `/process-init` が生成しました。**このファイルと `process.config.json` を、手で編集しないでください**。構成を書き換えるのは `/process-change` だけです。');
  L.push('体制・運用形態・軸の入力が変わったときは `/process-change` で変化点として反映してください。個別の値(アダプタ、CI の下限、調達先など)も `/process-change`(種別 `settings`)で変えます。');
  L.push('手で書き換えた構成は、変化点の記録(`changeLog[]`)の要約値と一致しなくなり、契約検査が失敗します。');
  L.push('');
  L.push(`- 案件 ID: \`${config.projectId}\``);
  L.push(`- 生成日時: ${config.generatedAt}`);
  L.push(`- 機械可読の構成: [\`process.config.json\`](./process.config.json)`);
  L.push('');

  // --- 述べられる表明と主張(標準 第1章 1.10) ---
  {
    const cs = claimStatus(config, { kbSource: KB.source ?? null });
    L.push('## 適用の表明と適合の主張');
    L.push('');
    L.push(`- 従う本標準の版: **${cs.editionLabel}**${cs.edition ? '' : '。作業中の版は、適用の表明に限り、標準のコミットとともに名指せます。適合の主張と逸脱を伴う適合の主張には、発行した版が要ります。版の切り替えは `/process-change`(種別 `edition`)で行います'}`);
    if (cs.ended) L.push(`- 適用の終了: ${cs.ended.date}(${cs.ended.reasonLabel})。現在形の適用の表明をしません`);
    L.push(
      `- この構成で述べられる名: **${cs.name ?? '表明・主張を述べられない'}**` +
        (cs.name && cs.name !== '適用の表明' ? '(記録の欠落が無い範囲に限る。範囲の記録の欠落は、出荷判定の証跡の集約が数えます)' : '')
    );
    for (const b of cs.blockers) L.push(`- ${b}`);
    L.push('- 述べられる名は、成果を経営層へ示した記録(第7章 7.7)を読んでいません。採用者が確かめます');
    if (cs.name && cs.name !== '適用の表明') {
      L.push(
        '- 構成から決まらない列挙に無い離脱は、この名に反映していません。コア機能の理解の保持者が1名以下と、層1 の記名者が事業決裁者を兼ねることは、出荷判定の証跡の集約が運用引き継ぎ文書の節2 と層1 から数えます。保持者は、書いた名が1名以下、または確認者の列なし・空欄・本人など本人以外の確認の記録を欠くとき離脱に数えます。引き継ぎ文書・層1 が無い、節2 に記載が無い、周期の欠け・日付の書式(日付らしい語があり YYYY-MM-DD の実在の日に解けないとき。日付らしい語が無い確認日は確認日なしで離脱の側)で数えられるか決まらないときは、数えられるか決まらない名を足せば2名に届く場合に限り数えず、理由を出力に書きます。欠陥注入の時期と箇所の秘匿が成り立たないこと、層1 の記名者と事業決裁者の氏名の表記が違う場合、兼務を禁止した組でない席どうしの認証情報の共有(AI の担い手どうしを含み、離脱に数えない)、別の自然人どうしが同じ認証情報を使う構成(構成に申告されない共有であり、機械は数えない。個別の認証の記録の実在と突合を採用者が確かめる。IMPL-1004)、ホスティングのアカウントの外の認証情報、取り消せない操作を止めていない構成(標準 第5章 5.8.6)、配備の資格情報を配備を許す参照に結び付けていない構成(7.3 の例外承認を経たものを除く。配備のワークフローはテンプレートに無い)は、数えません。当たる場合に述べられるのは、適用の表明までです(標準 第1章 1.10.2)。数えない項目は人が確かめます',
      );
    }
    if (cs.listed.length) {
      L.push(`- 逸脱(閉じた列挙): ${cs.listed.map((d) => `${d.closedListId} ${d.label}(${d.clause})`).join(' / ')}。主張は「逸脱を伴う適合の主張」とし、各逸脱を列挙します。省略して「適合」と書きません`);
    }
    L.push('');
    L.push('- 表明・主張には、範囲の第7章の例外承認の件数(うち未回収、うち回収の期限を過ぎた件数、独立した人の確認を経ない出荷の件数。0 件も書く)、数えた日、技術負債台帳の所在を併記します。件数は出荷判定の証跡の集約(`claim.exceptions`)が出し、表明する者が転記して確かめます。併記の無い表明・主張は、本標準に基づくものとして扱いません。例外承認は逸脱ではありません(標準 第1章 1.10.2)');
    L.push('');
    L.push('表明・主張の文そのものは、このファイルに出しません。必須の記載は標準 第1章 1.10.2、文の形は附属書H H.8 によります。');
    L.push('');
  }

  // --- 出荷できない状態(未達より上に置く) ---
  if (config.shipBlocked) {
    L.push('## 出荷できない状態');
    L.push('');
    L.push(`**${config.shipBlocked.reason}**`);
    L.push('');
    L.push(`- 発生日: ${config.shipBlocked.since}`);
    L.push('- 出荷判定(G-7)の証跡の集約は失敗します。体制を3名以上へ戻す変化点(`/process-change`)で解除されます');
    L.push('- 選択肢は、体制を確保する、危害の帰結を設計で下げて区分を下げる(記録を要する)、当該の機能を実施しない、の3つです(標準 第8章 軸E)');
    L.push('');
  }

  // --- 未達(最上部に置く。隠す経路を持たない) ---
  if (config.unmet.length) {
    L.push('## 未達のゲート');
    L.push('');
    L.push('次のゲートは、**目的を達成する構成を示せていません**。省略ではありません。');
    L.push('');
    L.push('| ゲート | 未達の理由 | 代償措置 | 確認者の調達先 | 根拠 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const u of config.unmet) {
      L.push(
        `| ${u.label} | ${u.reason} | ${u.compensation.join(' / ')}${u.compensationNote ? `(${u.compensationNote})` : ''} | ${u.reviewSourcing ?? '**未記入**'} | ${link(u.source ?? '—', u.sourceUrl)} |`
      );
    }
    L.push('');
    for (const u of config.unmet) {
      L.push(`### ${u.label} を AI で埋めない理由`);
      L.push('');
      L.push(u.whyNotAi);
      L.push('');
      L.push('埋める方法:');
      L.push('');
      for (const h of u.howToResolve) L.push(`- ${h}`);
      L.push('');
      L.push('調達先が決まったら、次のコマンドを実行して記入してください。');
      L.push('```bash');
      L.push(`node scripts/init/set-review-sourcing.mjs --gate ${u.gate} --sourcing "ここに調達先を記入"`);
      L.push('```');
      L.push('');
      L.push('未記入のまま運用している状態は、出荷判定の証跡にも残ります。');
      L.push('');
    }
  }

  // --- 代償措置つきの逸脱(未達の直下に置く。下位の節へ送らない) ---
  const gateDeviations = (config.deviations ?? []).filter((d) => d.gate);
  const seatDevs = (config.deviations ?? []).filter((d) => !d.gate);
  if (gateDeviations.length) {
    L.push('## 代償措置つきの逸脱');
    L.push('');
    L.push('次のゲートは**実施しますが、標準が要求する属性を欠いています**。未達ではありません。標準が条項で条件と代償措置を定めた逸脱(第1章 1.10.2 の閉じた列挙)です。');
    L.push('');
    L.push('| ゲート | 抵触する規則 | 欠けるもの | 解消の時点 | 根拠 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const d of gateDeviations) {
      L.push(`| ${d.label} | ${d.rule} | ${d.reason} | ${d.resolveWhen} | ${link(d.source, d.sourceUrl)} |`);
    }
    L.push('');
    for (const d of gateDeviations) {
      L.push(`### ${d.label} の代償措置`);
      L.push('');
      L.push('次をすべて満たす場合に限り、この構成で運用できます。');
      L.push('');
      for (const c of d.compensation) L.push(`- [ ] ${c}`);
      L.push('');
      L.push(
        `**代償措置は独立性の回復ではありません**。判定が甘くなる可能性は残ります。記録と抜き取りが行うのは、甘さを後から検出できる状態にすることだけです(${d.source})。`
      );
      L.push('');
    }
  }

  // G-6 が省略・未達の構成: 独立した人の確認が無いことを、PROCESS-PROFILE の読み手へ開示する
  if (!g6Active(config)) {
    L.push('## G-6 が省略・未達の構成での人の確認');
    L.push('');
    L.push('この構成では G-6 が省略・未達です。G-6 を経ない変更には、独立した人の確認が無いことになります。PR の自己チェックは、確かめた証拠に数えません。');
    L.push('');
  }

  // --- 成立しない兼務禁止(列挙に無い離脱。1〜2名の体制。本標準は条件と代償措置を定めない) ---
  if (seatDevs.length) {
    L.push('## 成立しない兼務禁止(逸脱の閉じた列挙に無い離脱)');
    L.push('');
    L.push(
      '次の兼務は標準が禁止していますが、**1〜2名の体制では成立しないため、記録して表示し続けています**。' +
        '本標準はこの兼務に条件と代償措置を定めないため、逸脱(第1章 1.10.2 の閉じた列挙)に当たりません。この兼務がある間は、適合の主張を述べられません。' +
        '出荷判定者の兼務の例外(第3章 3.5.2)を、これらへ広げません。'
    );
    L.push('');
    L.push('| 兼務 | 欠けるもの | 扱い | 解消の時点 | 根拠 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const d of seatDevs) {
      L.push(`| ${d.label} | ${d.reason} | ${d.record} | ${d.resolveWhen} | ${link(d.source, d.sourceUrl)} |`);
    }
    L.push('');
  }

  // --- 事業ステージとステージ移行ゲート(SG) ---
  L.push('## 事業ステージとステージ移行ゲート(SG)');
  L.push('');
  L.push('標準プロセスには、開発の工程ゲート(G-1〜G-8)とは別に、投資継続を判断する**ステージ移行ゲート(SG-0〜SG-2)**が定義されています。');
  L.push('');
  L.push('| ステージ | 目的 | 移行ゲート | 対象とする状態 |');
  L.push('| --- | --- | --- | --- |');
  L.push('| **S0 探索** | 事業仮説と技術的実現性の検証 | **SG-0** | **事業仮説が実証データで支持されている**。技術的実現性が確認されている。次ステージの投資規模と体制が示されている |');
  L.push('| **S1 構築** | 最初の顧客向け(MVP)の構築とビジネス検証 | **SG-1** | 期待効果の検証、初期顧客の獲得、継続的な開発体制の確立 |');
  L.push('| **S2 拡大・運用** | プロダクトの成長、組織拡大、安定運用 | **SG-2** | 投資対効果の最大化、非機能要件の充足 |');
  L.push('');

  const phase = config.answers['q-biz-phase'];
  L.push('### 現在のステージ判定と確認');
  L.push('');
  if (config.adapters.stack === 'undetermined') {
    L.push('> ⚠️ **警告: 開発技術スタックが未確定です。SG-0 (技術的実現性の確認)を通過するまでに、技術スタックを確定させ、アダプタを設定してください。**');
    L.push('');
  }
  if (phase === 'poc') {
    L.push('- **現在の想定ステージ**: `S0 探索` (検証中(PoC)段階)');
    L.push('- **目指すゲート**: **SG-0**(**事業仮説の実証**と技術的実現性の確認)');
    L.push('- **確認事項**: PoCは使い捨てる前提で最速で学ぶ段階です。次の MVP 構築へ移る前に、必ず技術的実現性と事業仮説の検証を終え、SG-0 の判定を受けてください。');
  } else if (phase === 'mvp') {
    L.push('- **現在の想定ステージ**: `S1 構築` (最初の顧客向け(MVP)段階)');
    L.push('- **通過済みの前提**: **SG-0**(**事業仮説の実証**と技術的実現性の確認)');
    L.push('- **目指すゲート**: **SG-1** (ビジネス実証)');
    L.push('- **注意**: 技術的実現性(採用技術が自社ドメインで実用精度を出すことなど)が未検証のまま MVP 工程に入ると、大きな手戻りリスクがあります。**「まだ一度も技術的実現性を検証していない(SG-0を通せる状態にない)」場合は、実態は S0 探索ステージです。** その場合は、`/process-change`(種別 `axis`)でステージを PoC(検証中)へ改め、SG-0 を目指すことを強く推奨します。ステージを前へ戻す変更は、D-0 表1「体制と運用形態」の決定者(既定は事業決裁者の席の責任者)の記名を要します。');
  } else {
    L.push(`- **現在の想定ステージ**: \`S2 拡大・運用\` (${a['q-biz-phase'] || 'グロース/安定運用'} 段階)`);
    L.push('- **通過済みの前提**: **SG-1** (ビジネス実証)');
    L.push('- **目指すゲート**: **SG-2** (持続的な価値最大化)');
    L.push('- **注意**: すでに顧客へ価値が届き、ビジネスモデルが実証されている(SG-1通過済み)ことを想定しています。もし初期の顧客価値やリリース後の効果検証が未完了の場合は、まず \`S1 構築\` として MVP での検証を終える必要があります。');
  }
  L.push('');

  // --- ブロック1: 診断結果の要約 ---
  L.push('## あなたの状況');
  L.push('');
  L.push('| 軸 | 回答 |');
  L.push('| --- | --- |');
  L.push(`| A. チーム規模 | ${a['q-team-size']} |`);
  L.push(`| B. 事業ステージ | ${a['q-biz-phase']} |`);
  L.push(`| C. 期待品質・規制 | ${a['q-quality']} |`);
  L.push(`| D. 開発形態 | ${a['q-dev-form']} |`);
  L.push(`| E. 安全重要度 | ${a['q-criticality']} |`);
  if (a['q-external-reviewer']) L.push(`| 作成を指示した本人以外の確認者 | ${a['q-external-reviewer']} |`);
  L.push(`| 既存の承認ゲート | ${a['q-existing-gates']} |`);
  L.push(`| AI 利用の制約 | ${a['q-ai-constraint']} |`);
  if (a['q-f2-q1']) L.push(`| 人身への危害が生じうる制御(附属書F F.2 の Q1 の写し。仮の答え) | ${a['q-f2-q1']} |`);
  L.push('');
  {
    const outsourcing = outsourcingPointer(config);
    if (outsourcing) {
      L.push(outsourcing);
      L.push('');
    }
  }
  L.push('成熟度やスコアは出しません。評価ではなく構成の導出です。');
  L.push('');

  // --- ブロック2: 標準からの差分 ---
  L.push('## 標準からの差分');
  L.push('');
  L.push('標準どおりの項目も省かずに載せます。載っていない項目があると、検討したのか漏れたのかを区別できません。');
  L.push('');
  L.push('| ゲート | 判定 | 判定者 |');
  L.push('| --- | --- | --- |');
  for (const [key, g] of Object.entries(config.gates)) {
    L.push(`| ${link(g.label, g.source)} | ${stateLabel(g.state)} | ${g.approver ?? '—'} |`);
  }
  L.push('');
  L.push('ゲート名は標準の該当節へのリンクです。**構成の根拠は標準にあります**。');
  L.push('');

  // --- 記録された作業上の選択を読む対象から外す規則(標準 第5章 5.5.1)。規則が無い構成では何も足さない ---
  {
    const xr = Array.isArray(config.choiceReviewExclusions?.rules) ? config.choiceReviewExclusions.rules : [];
    if (xr.length) {
      L.push('## 記録された作業上の選択を読む対象から外す規則');
      L.push('');
      L.push('次の規則に当たる変更では、記録された作業上の選択と理由が、確定の場で読む対象から外れます。独立レビューの基準・依存の確認・判断記録は外れません。規則は、安全重要度 CL1 以上・規制業の案件と、R1 の変更には当たりません。');
      L.push('');
      L.push('| 規則 | パス | 変更の種類 | 理由 |');
      L.push('| --- | --- | --- | --- |');
      for (const r of xr) {
        const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
        L.push(`| ${cell(r.id)} | ${(Array.isArray(r.paths) ? r.paths : []).map((p) => `\`${cell(p)}\``).join(' ')} | ${Array.isArray(r.kinds) && r.kinds.length ? r.kinds.join('・') : '全種類'} | ${cell(r.why)} |`);
      }
      L.push('');
    }
  }

  // --- AI 生成箇所の追跡(CL1 以上・規制業。IMPL-0760・IMPL-0839) ---
  {
    const traceText = traceabilityText(config.answers);
    if (traceText) {
      L.push('## AI 生成箇所の追跡');
      L.push('');
      L.push(`${traceText}。`);
      L.push('');
    }
  }

  // --- 提案書へ写す調整の宣言(附属書D(参考)の提案書の例の「調整の宣言」へ写す材料。標準の定めではない) ---
  {
    const cells = (t) => String(t).replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const gateRows = Object.values(config.gates ?? {})
      .filter((g) => g.state !== 'required' && !g.state.startsWith('unmet'))
      .map((g) => `| ${cells(g.label)} | ${cells(stateLabel(g.state))} | ${cells((g.why ?? []).join(' / ') || '(構成に理由の記載なし)')} |`);
    const adjRows = Object.entries(result?.profile ?? {})
      .filter(([key, v]) => /^(practice|constraint):/.test(key) && ((v.notes ?? []).length || Object.keys(v.params ?? {}).length))
      .map(([key, v]) => {
        const params = Object.entries(v.params ?? {}).map(([k, x]) => `${k}=${JSON.stringify(x)}`).join(', ');
        return `| ${cells(key)} | ${cells(params || '—')} | ${cells((v.notes ?? []).join(' / ') || '—')} |`;
      });
    L.push('## 提案書へ写す調整の宣言');
    L.push('');
    L.push('附属書D(参考)の提案書の例の「調整の宣言」(テーラリングで外した項目・簡略化した項目と、その理由)へ写す材料です。写すのは提案書の起案者で、宣言せずに運用しません(禁止 c-tailoring-must-be-declared)。承認者の欄は、提案書の決裁者が記名します。この節は承認者を書きません。');
    L.push('');
    if (!gateRows.length && !adjRows.length) {
      L.push('調整の宣言: **なし**(外した項目・簡略化した項目・practice と constraint の調整は、この構成にありません)。');
      L.push('');
    } else {
      if (gateRows.length) {
        L.push('外した項目・簡略化した項目・統合した項目(ゲート)');
        L.push('');
        L.push('| 項目 | 区分 | 理由 |');
        L.push('| --- | --- | --- |');
        L.push(...gateRows);
        L.push('');
      }
      if (adjRows.length) {
        L.push('practice・constraint の調整');
        L.push('');
        L.push('| 項目 | 設定 | 理由 |');
        L.push('| --- | --- | --- |');
        L.push(...adjRows);
        L.push('');
      }
    }
  }

  // --- ブロック2.5: ロールと担ってはならない工程 ---
  if (config.roles?.length) {
    L.push('## ロールの構成');
    L.push('');
    L.push(
      '**役割の割り当てを人へ書いただけでは、実行主体には届きません**。' +
        '各セッション・作業領域は、自分が判定してよいゲートと、担ってはならない工程を起動時に参照してください' +
        '(標準 第3章 3.5.3)。この表は兼務禁止表から導出したものです。**手で編集しないでください**。'
    );
    L.push('');
    L.push(`- 追随している D-0 体制図の版: ${config.d0Version ? `\`${config.d0Version}\`` : '**未取得**(D-0 が未作成、または版の記載がない)'}`);
    L.push('');
    L.push('| ロール | 判定するゲート | 兼ねてはならない役割 | 判定してはならないゲート |');
    L.push('| --- | --- | --- | --- |');
    for (const r of config.roles) {
      const owned = r.gatesOwned.map((k) => GATE_BY_KEY[k]?.label ?? k);
      const unmetOwned = r.gatesUnmet.map((k) => `${GATE_BY_KEY[k]?.label ?? k}(**未達**)`);
      const cells = [...owned, ...unmetOwned];
      const also = r.mustNotAlso
        .map((s) => {
          const name = config.roles.find((x) => x.id === s.role)?.name ?? s.role ?? 'すべての役割';
          // ただし書きは、兼務を認める例外とは限らない(1〜2名の体制で列挙に無い離脱として記録する組を含む)
          return s.exception === 'none' ? name : `${name}(ただし書きあり)`;
        })
        .filter(Boolean);
      const notJudge = r.mustNotJudge.map((k) => GATE_BY_KEY[k]?.label ?? k);
      const owns = [...(cells.length ? [cells.join(' / ')] : []), ...(r.notes ?? [])].join('。') || '—';
      L.push(
        `| ${link(r.name, r.source)} | ${owns} | ${also.join(' / ') || '—'} | ${notJudge.join(' / ') || '—'} |`
      );
    }
    L.push('');
    L.push(
      '**成果物を起案した実行主体の文脈は、その成果物の判定の草案を作りません**(標準 第3章 3.5.3)。体制の人数によらない規定です。' +
        '分離は、作業領域・セッション・認証情報の3つがすべて分かれている場合にのみ成立します。' +
        '人の単位では、この規定を課しません。成果物の結果責任者が、要件合意(G-2)・技術設計判断(G-3)・機能仕様承認(G-4)・出荷判定(G-7)の判定者を兼ねることは、禁止に当たりません。' +
        '人の単位で禁止する組み合わせは、上の表の「兼ねてはならない役割」に限ります。この規定を、機械は検査しません。'
    );
    L.push('');
  }

  // --- ブロック2.6: 席ごとの責任者・担い手・運用形態 ---
  if (config.seats?.length) {
    L.push('## 席と運用形態');
    L.push('');
    L.push(
      '席(ロール)には、結果責任を負う**責任者**(記名の自然人)と、作業を実際に行う**担い手**がいます' +
        '([標準 第5章 5.5](https://takenori-kusaka.github.io/process-compass/phase4-process-design/human-ai-boundary/))。' +
        '**運用形態は上限の宣言です**。変更ごとのリスク区分の判定がそれを下げます(R1 は人確定、R2 は協働まで)。' +
        '宣言から「人の確認は要らない」を導かないでください。'
    );
    L.push('');
    L.push('### 人の名簿');
    L.push('');
    const roster = config.people ?? [];
    if (!roster.length) {
      L.push(
        '**未記入**です。名簿は、人が `/process-change` の `people` で記入します(D-0 体制図の節1 は、構成から生成されます)。' +
          '名簿が無いあいだ、席を委任にできず、統制を緩める向きの決定を受け付けません。'
      );
    } else {
      L.push('| id | 氏名 | 区分 | リポジトリ上のアカウント |');
      L.push('| --- | --- | --- | --- |');
      for (const p of roster) {
        const accounts = (Array.isArray(p.accounts) ? p.accounts : []).map((a) => `\`${accountText(a)}\``).join(' ') || '**未記入**';
        L.push(`| \`${p.id}\` | ${p.name} | ${p.external ? '外部の確認者(体制の人数に数えない)' : '体制の内'} | ${accounts} |`);
      }
      L.push('');
      L.push(
        'アカウントが未記入の人の承認は、名簿と対応づけられないため、出荷判定の証跡で「独立した人の確認」に数えません。' +
          '**アカウントの記載が正しいかは、機械で確かめていません**(内部監査で確かめます)。'
      );
      for (const n of nameOverrides(config)) {
        L.push('');
        L.push(`**名義の機械検査を人が上書きした: ${n}**(AI を示す語に当たる氏名。人が自然人であることを確認した)`);
      }
    }
    L.push('');
    L.push(
      '責任者・決定した者・適合性確認の承認者は、この名簿と照合します。**AI の名義(モデル名、agent、bot、AI の表記)と、担い手の識別と同じ文字列は受け付けません**。' +
        '同じ語を含む実在の氏名は、人が確認したうえで `nameConfirmed: true` を書いた場合に限り通り、その旨を表示します。'
    );
    L.push('');
    L.push('### 席ごとの宣言');
    L.push('');
    L.push('| 席 | 責任者 | 運用形態(宣言) | 席の上限 | 担い手 | 適合性確認 | AI が使えないとき |');
    L.push('| --- | --- | --- | --- | --- | --- | --- |');
    const FALLBACK = { human: '人へ戻す', stop: '止める' };
    for (const s of config.seats) {
      const performer = s.performer
        ? [s.performer.model, s.performer.instructions, s.performer.permissions].map((x) => x ?? '未記入').join(' / ')
        : '責任者本人(AI の担い手の宣言なし)';
      const q = !s.performer
        ? '—'
        : !s.qualification
          ? '**未実施**(協働を上限とする)'
          : qualificationProblems(s).length
            ? '**失効または記録の不足**(協働を上限とする)'
            : `${s.qualification.confirmedAt} 実施`;
      L.push(
        `| ${s.name} | ${s.accountable ? personName(config, s.accountable) : '**未記入**'} | ${MODE_LABEL[s.mode] ?? s.mode}${
          s.intent ? `(委任を宣言済み。規則の承認待ち。決定: ${s.intent.decidedBy})` : ''
        } | ${MODE_LABEL[s.modeCeiling]} | ${performer} | ${q} | ${FALLBACK[s.fallback] ?? (s.performer ? '**未記入**' : '—')} |`
      );
    }
    L.push('');
    // AI の担い手の名義(標準 第3章 3.5.3。IMPL-0428)。共有・未申告は列挙に無い離脱(第1章 1.10.2)
    {
      const states = performerAccountStates(config);
      L.push('### AI の担い手の名義');
      L.push('');
      L.push('AI の担い手の操作を、GitHub がどのアカウントの操作として記録するかの申告です(`seats[].performerAccount`。標準 第3章 3.5.3)。名義は担い手の識別に含めません。変えるときは `/process-change`(種別 performer)を使います。');
      L.push('');
      if (!states.length) {
        L.push('- 名義を申告した席も、AI の担い手を宣言した席もありません。担い手を宣言すると、名義の申告の無い席は**未申告**(席の責任者と名義を共有するものとして扱う)になり、列挙に無い離脱として表示されます');
      } else {
        L.push('| 席 | 名義 | アカウント・共有の相手 |');
        L.push('| --- | --- | --- |');
        for (const st of states) {
          const who = st.kind === 'dedicated' ? (st.account?.login ? `\`@${st.account.login}\`(#${st.account.id ?? '識別子なし'})` : '**記載なし**') : st.person ? `${st.person.name}${st.personByDefault ? '(席の責任者から補った)' : ''}` : '**分からない**';
          L.push(`| ${st.name} | ${st.kind === 'dedicated' ? '専用' : `**${PERFORMER_ACCOUNT_LABEL[st.kind]}**`} | ${who} |`);
        }
        const loose = states.filter((st) => st.kind !== 'dedicated');
        L.push('');
        if (loose.length) {
          L.push(
            `- **列挙に無い離脱**: ${loose.map((st) => `${st.name}の担い手の名義が${PERFORMER_ACCOUNT_LABEL[st.kind]}`).join('、')}(第1章 1.10.2)。適合の主張を述べられません。` +
              '名義を共有する人の G-6 の承認は印を付けて数え、件数を保証の開示の項目1 に出します。例外承認・停止の解除などの効力を持つ記録は、記名者本人の操作だけでは帰属に数えず、名義を共有していない人の帰属の確認を要します(第4章)'
          );
        }
        const unverified = states.filter((st) => st.kind === 'dedicated' && !st.envConfirmed);
        if (unverified.length) {
          L.push(
            `- **列挙に無い離脱(名義の照合が無い)**: ${unverified.map((st) => st.name).join('、')}は専用と申告していますが、その席の担い手の環境での照合(\`env-check --seat <ロール>\`)が確認済みではありません(第1章 1.10.2)。` +
              '名義の数え方では専用のまま扱います'
          );
        }
        L.push('- 設定で承認・レビュー・マージを拒否していても、名義の分離には数えません(抑止であり分離ではない。標準 第3章 3.5.3 要求事項4)');
        L.push('- 申告は、担い手の実行環境で `node scripts/gate/adoption-trial.mjs env-check --by <氏名> --seat <ロール>` を実行して、認証したアカウントと名簿を照合します。照合は実行した環境と時点に限ります。照合で名簿の人に当たった席は、申告が専用でも共有として数えます');
      }
      L.push('');
    }
    // 記録の置き場の所有者(CODEOWNERS の案)。席の責任者のアカウントから起こす。/process-init は .github/CODEOWNERS を書き換えない
    L.push('### 記録の置き場の所有者(CODEOWNERS の案)');
    L.push('');
    L.push(
      '記録だけの PR(出荷の PR `ship/<日付>`、停止の解除・例外承認の台帳)の承認者を、記名者の席へ誘導する `.github/CODEOWNERS` の行です。' +
        '席の責任者とそのアカウント(人の名簿)から起こしています。**`/process-init` は `.github/CODEOWNERS` を書き換えません**。人がこの案を写し、体制が変わったら写し直します。' +
        'これは誘導層です。所有者の誰か 1 人で足り、bypass actor を素通りさせるため、**遮断に数えません**(`.github/rulesets/README.md`「記録だけの PR にも承認 1 件が残る」)。'
    );
    L.push('');
    L.push('```');
    for (const row of codeownersProposal(config)) L.push(row.line);
    L.push('```');
    L.push('');
    const unfilled = codeownersProposal(config).filter((r) => !r.owner);
    if (unfilled.length) {
      L.push(
        `責任者またはアカウントが未記入の席があるため、${unfilled.length} 行は所有者を書けていません(行頭を \`#\` にして出しています)。` +
          '`/process-change`(種別 `accountable`)で席の責任者と `people[].accounts` を記入すると、再生成でこの案に入ります。'
      );
      L.push('');
    }
    const d = config.delegation ?? { allowed: false, blockedBy: [], rules: [] };
    L.push('### 委任の範囲');
    L.push('');
    if (!d.allowed) {
      L.push(`この案件では委任を適用できません(${d.blockedBy.join('、')})。すべての変更を、人が変更ごとに確定します。`);
    } else if (!d.rules.length) {
      L.push('委任の範囲を定める機械の規則は登録されていません。**委任はありません**。');
    } else {
      L.push('| 規則 | 席 | 変更の種別 | 対象のパス | 決定した者(席の責任者) | 規則の承認(AI維持管理者) | 理由 |');
      L.push('| --- | --- | --- | --- | --- | --- | --- |');
      for (const r of d.rules) {
        const seat = config.seats.find((s) => s.role === r.seat)?.name ?? r.seat;
        L.push(
          `| \`${r.id}\` | ${seat} | ${r.changeType ?? '—'} | ${(r.paths ?? []).map((p) => `\`${p}\``).join(' ')} | ${r.decidedBy ?? '**未記入**'} | ${r.approvedBy ?? '**未承認**(この規則では委任は働かない)'} | ${r.reason ?? '**未記入**'} |`
        );
      }
    }
    L.push('');
    const catalog = d.changeTypes ?? [];
    L.push(
      `標準変更カタログへ登録した変更種別: ${
        catalog.length ? catalog.map((t) => `${t.id}(登録: ${t.registeredBy ?? '未記入'}、${t.registeredAt ?? '日付なし'})`).join(' / ') : '**なし**(規則を登録できません)'
      }`
    );
    L.push('');
    L.push(
      `保護するパス: ${
        !Array.isArray(d.protectedPaths)
          ? '**未宣言**(委任の条件5 を判定できないため、どの変更も委任に該当しません。該当するパスが無い場合は、空の配列を宣言します)'
          : d.protectedPaths.length
            ? d.protectedPaths.map((g) => `\`${g}\``).join(' ')
            : 'なし(「保護するパスなし」と宣言済み)'
      }`
    );
    L.push('');
    L.push(
      '委任で移るのは判定の時点です。判定者は席の責任者のままです。**該当の判定は機械の規則で行い、行為する AI 自身に判定させません**。' +
        '委任は独立性の未達を解消しません。規則の変更種別は、標準変更カタログ(標準 第3章 3.7.4)に登録した種別に限ります(`delegation.changeTypes[]`)。' +
        '規則の追加と範囲の拡大は統制の弱化として扱い、席の責任者の決定に加えて、AI維持管理者の承認(`state:needs-platform`)を要します。' +
        '独立レビュー(G-6)の判定の時点が事後へ移るのは、独立レビュアの席が委任で、規則に該当し、リスク区分が R3 と記録された変更だけです。'
    );
    L.push('');
    L.push(
      `AI自律レベルは、委任の登録から導きます。登録した変更種別は L3、それ以外は L1 です(変更のリスク区分が R1・R2 の変更は、種別が L3 でも委任で進みません。条件2)。**このテンプレートは L2 を支えません**(上限: ${autonomyCap(config).level})。` +
        '登録した変更種別は、委任を判定するたびに記録から止まります(コア機能の理解保持者数1名以下、差し戻し率0%の観測の窓の長さの継続(窓は採用者が定める値)。安全重要度 CL1 以上・規制業・未記入の案件では、AI 起因・原因を特定できない Sev1・Sev2 も止めます。それ以外の案件では、この事故の定めは警告として出し、止めません。標準 第5章 5.4.6)。' +
        '現在の停止は `/pit` の注記と保証の開示の項目3 に出ます。手戻り率は、トレーラの取り込みの2回以上と実装計画の履歴の「やり直し」から算出し、基準値(構成の reworkBaseline。既定値なし)を超えると止めます。基準値が未設定・標本が足りないときは、止めずに、当月の全件を事後に確かめ、働いていない検知の名を出します。記録を読めないときは、登録した変更種別を止め、その旨を出します。計画表に書かれない不採用の後の再作成は数えていません(採用者の手段で補います)。'
    );
    L.push('');
    L.push(`**${MERGE_PATH_NOTE_POLITE}`);
    L.push('');
    L.push('### 体制の変化点の記録');
    L.push('');
    L.push('| 日付 | 種別 | 概要 | 結果 | 向き | D-0 の版 | 決定した者 | 通知先と通知日(即時の通知を要する事象) |');
    L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    (config.changeLog ?? []).forEach((e, i) => {
      const kind = KIND_NOTE[e.kind] ?? `${e.changePoint ?? '—'} ${e.kind}`;
      const summary = [
        e.summary ?? '—',
        outageText(outageAt(config, i)),
        e.sgRecord ? `SG の判定記録: ${e.sgRecord}` : null,
        // 名簿の表記の変更は、旧い値と新しい値を出す(K74)
        e.rosterEdits?.length ? `名簿の表記の変更: ${e.rosterEdits.map(rosterEditText).join(' / ')}` : null,
        // 本人以外の確認で記名者を照合した既存の記録。作られた時点の照合と区別して出す
        e.laterSignerCheck?.records?.length
          ? `この変化点の本人以外の確認で記名者を照合した既存の記録(作られた時点の確認ではない): ${e.laterSignerCheck.records.join(' / ')}`
          : null,
      ]
        .filter(Boolean)
        .join('。');
      L.push(
        `| ${String(e.date).slice(0, 10)} | ${kind} | ${summary} | ${e.result === 'no-change' ? '構成の変更なし' : '変更あり'} | ${directionLabel(e)} | ${e.d0Before ?? '—'} → ${e.d0After ?? '—'} | ${e.decidedBy ?? '—'} | ${noticeText(config, i)} |`
      );
    });
    L.push('');
    const pending = pendingNotices(config);
    if (pending.length) {
      L.push(
        `**即時通知の記録が済んでいない変化点が ${pending.length} 件あります**。出荷判定者の席の責任者へ知らせ、通知先と通知日を \`/process-change\`(種別 \`notice\`)で記録してください。未記入のままでは、出荷判定の証跡の集約が記録の欠落として扱います。`
      );
      L.push('');
    }
    L.push(
      '種別の番号は、D-0 体制図「更新の契機」の1〜5 です。成立済みの判定記録は、変化点の後も書き換えません。' +
        '向きが「未達・逸脱・列挙に無い離脱の発生」の行は、人が減った結果の反映であり、決定ではありません(記名を要しません)。' +
        '各記録は、適用後の構成の要約値と、直前の記録の要約値を持ちます。記録を消す・書き換える・切り詰めると、契約検査が失敗します。'
    );
    L.push('');
  }

  // --- ブロック3: 各判定の理由 ---
  L.push('## 各判定の理由');
  L.push('');
  for (const [key, g] of Object.entries(config.gates)) {
    if (!g.why.length && !Object.keys(g.params).length) continue;
    L.push(`### ${g.label}`);
    L.push('');
    for (const w of g.why) L.push(`- ${w}`);
    for (const [p, v] of Object.entries(g.params)) L.push(`- 設定: \`${p}\` = \`${v}\``);
    L.push('');
  }

  // --- ブロック4: 外せない下限 ---
  L.push('## 外せない下限');
  L.push('');
  L.push('どの構成でも、次は調整で外せません。');
  L.push('');
  for (const c of KB.constraints) L.push(`- **${c.name}** — ${c.description}`);
  L.push('');
  L.push('- **G-4(機能仕様承認)と G-5(自動検証)はどのステージでも省略できない**');
  L.push('');

  // --- CI の設定値 ---
  L.push('## CI の設定値');
  L.push('');
  L.push('| 項目 | 値 |');
  L.push('| --- | --- |');
  L.push(
    `| カバレッジの下限 | ${config.ci.coverageThreshold}%${coverageOriginNote(config.ci)} |`
  );
  // 段 mutation の閾値は、値があるときだけ出す(既定値は無い。CL3・附属書F の適用で契約検査が見る値)
  if (typeof config.ci.mutationThreshold === 'number') L.push(`| 段 mutation の閾値 | ${config.ci.mutationThreshold} |`);
  L.push(
    `| カバレッジの測る範囲 | ${config.ci.coverageScope === 'whole' ? 'コードの全体(変更の未被覆は全体の被覆で薄まる。保証の開示に出る)' : config.ci.coverageScope === 'changed' ? '変更で加えた・変えたコード' : '未記入(アダプタの既定で測る)'}。企画書(G-1)の「カバレッジの測る範囲(G-5 基準3)」と揃える |`
  );
  L.push(`| 失敗させる重大度 | ${config.ci.failOnSeverity.join(' / ')} |`);
  // 常駐の指示の照合の範囲は、全規則を選んだときだけ出す(既定は見出しと、[機械] の印の無い下限の規則の核)
  if (config.selfTest?.run === 'always') L.push('| 自己試験を走らせる変更 | PR のたびに毎回(既定は、更新の取り込みと、試験が読むファイルへの変更だけ) |');
  if (config.claudeMd?.residentCheck === 'all') L.push('| 常駐の指示の照合 | 全規則の核の文言(既定より広い) |');
  L.push(`| 許可するライセンス | ${config.ci.allowedLicenses.join(', ')} |`);
  L.push(`| 必須の承認数 | ${config.review.requiredApprovals}${approvalByCorePaths(config) ? '(ブランチ保護の設定。コア機能に触れる PR の承認は gate-g5-base が必須にする)' : approvalByPreRead(config) ? '(ブランチ保護の設定。取り込む前に人が読む範囲の変更の承認は gate-g5-base が必須にする)' : ''} |`);
  L.push(`| アダプタ | \`${config.adapters.stack}\` |`);
  L.push('');
  L.push(
    'カバレッジの下限は参考の値です(組織が定める値。標準 第1章 1.7.7)。**実測に基づく値ではありません**。企画承認(G-1)で自組織の値を定めて記録してください(参考の値をそのまま用いる場合も記録します)。'
  );
  L.push('');
  L.push('### 実装スタックの確定時期');
  L.push('');
  L.push(
    '**実装スタックは探索ステージ(S0)の出力であり、入力ではありません**。' +
      'アダプタが `none` のままでも構成を初期化してかまいません。'
  );
  L.push('');
  L.push('| 時点 | 扱い |');
  L.push('| --- | --- |');
  L.push('| S0 の期間中 | 未確定でよい。**未確定は未達ではない** |');
  L.push('| SG-0 の判定時 | 確定させる。判定基準「技術的実現性が確認されている」に含む |');
  L.push('| SG-0 の通過後 | 未確定が残る場合は未達として扱う |');
  L.push('');
  L.push(
    '記録済みのスタックを S0 の結果に基づいて変更する場合は、**技術判断者の判断とし、判断記録(ADR)を残します**。' +
      '企画承認の判定基準は実装スタックを含まないため、**G-1 の再判定は要しません**。'
  );
  L.push('');

  // --- ブロック5: 変更の手順 ---
  L.push('## 構成を変える');
  L.push('');
  L.push('- 体制・運用形態・ステージが変わったら `/process-change` で反映する。**変化点の後、最初のゲート判定より前に行う**');
  L.push(`- **厳しくする方向の変更は即時に適用する**。緩める方向の変更は、決定した者の記名と理由を要する。決定できるのは、対象の席の責任者、または${structureDeciderLabel(config)}に限る`);
  L.push('- 人の離脱で統制が成立しなくなった変化は、緩める方向の決定ではなく、未達・逸脱・列挙に無い離脱の発生である。記名を待たず、即時に反映して表示する');
  L.push('- **人が減っていないのに、回答や席の入力で独立レビューや承認数を下げる変更は、緩める方向の決定である**。記名と理由を要する');
  L.push(`- 事業ステージを前へ戻す変更は、ステージ移行ゲート(SG)の判定による。${structureDeciderLabel(config)}の記名を要する`);
  L.push('- 納期だけの変更は変化点に数えない。起票された場合は「構成の変更なし」と記録する');
  L.push('- 納期を理由に統制を外す要求は、納期の変更ではなく、緩める方向の変更として扱う');
  L.push('- **`process.config.json` を手で編集しない**。構成を書き換えるのは `/process-change` だけである。個別の値(アダプタ、カバレッジの下限、許可するライセンス、変更規模の上限、強制層の緩和設定、配布先、確認者の調達先)は、種別 `settings` で変える。検査の下限を下げる向きは、決定した者の記名と理由を要する');
  L.push('- 変化点の記録(`changeLog[]`)は、適用後の構成の要約値を持つ。手で書き換えた構成と、記録を経ない再生成は、契約検査が検出して失敗させる。PR では基底ブランチの構成とも比べる');
  L.push('');
  L.push('```bash');
  L.push('node scripts/gate/verify-gate-contract.mjs');
  L.push('```');
  L.push('');

  if (config.answers['q-biz-phase'] === 'poc') {
    L.push('## PoC から MVP へ移るときに戻すもの');
    L.push('');
    L.push('PoC がそのまま本番化する事故は、最も多い失敗のかたちです。次を企画承認(G-1)の条件に含めてください。');
    L.push('');
    for (const [key, g] of Object.entries(config.gates)) {
      if (g.state === 'omitted' || g.state.startsWith('merged-into-') || g.state === 'simplified') {
        L.push(`- [ ] ${g.label} を復活させる(現在: ${stateLabel(g.state)})`);
      }
    }
    L.push('- [ ] コア機能の指定をやり直す');
    L.push('- [ ] 技術負債台帳の返却目安を設定する');
    L.push('');
    // S0 で独立レビュー(G-6)・出荷判定(G-7)を省略する構成の前提(標準 第8章 軸B「S0 の省略が成立する前提」)
    const omittedInS0 = ['g6', 'g7'].filter((k) => config.gates?.[k]?.state === 'omitted').map((k) => config.gates[k].label);
    if (omittedInS0.length) {
      L.push('## S0 の省略が成立する前提');
      L.push('');
      L.push(`${omittedInS0.join(' と ')} の省略は、次の3つを前提に成立します(標準 第8章 軸B)。前提が成立しているかを、機械は確かめません。`);
      L.push('');
      L.push('1. コア機能の指定が無い');
      L.push('2. 露出する利用者が、社内と実験参加者に限られる');
      L.push('3. S1 へ移ると G-6 は適用に戻る。S0 の期間に独立した人の確認を経なかった変更は、S1 以降の出荷の範囲に入ると、記録の欠落として扱う');
      L.push('');
      L.push('**露出が前提2 を超える前に、S1 へ移します**(`/process-change` の種別 axis)。省略した構成の出荷は、保証の主張の成立条件3・4 を満たさず、品質保証の対象外として出荷した記録になります。');
      L.push('');
    }
  }

  if (result.warnings.length) {
    L.push('## 規則の衝突');
    L.push('');
    for (const w of result.warnings) L.push(`- ${w.message}`);
    L.push('');
  }

  // --- ブロック6: 成果物の配布・共有先（Platform構成） ---
  L.push('## 成果物の配布・共有先（Platform構成）');
  L.push('');
  L.push('ピットイン方式で生成される成果物（決裁資料、レビュー資料、判定提示物など）のホスト・配布先設定です。');
  L.push('');
  L.push('| 項目 | 設定値 |');
  L.push('| --- | --- |');
  L.push(`| 配布先ホスト | \`${config.platform.host}\` |`);
  L.push(`| ホスト URL | ${config.platform.hostUrl ? `\`${config.platform.hostUrl}\`` : '*未指定（リポジトリ内管理）*'} |`);
  L.push('');
  L.push('**セキュリティポリシー**: 生成した成果物を組織外のパブリックなホスト（個人用 Claude Artifacts や公開 Pastebin など）へ置くことは、共有範囲の事前承認がない限り厳格に禁止されています（CLAUDE.md「行ってはならない作業」）。');
  L.push('');

  L.push('## 根拠');
  L.push('');
  L.push('この構成は [ピットイン方式 第8章 テーラリング](https://takenori-kusaka.github.io/process-compass/phase4-process-design/tailoring-guide/) の規則から導出しました。');
  L.push('');
  L.push(`適用した規則: ${config.matchedRuleIds.map((r) => `\`${r}\``).join(', ')}`);
  L.push('');

  return L.join('\n');
}

// ------------------------------------------------ CLAUDE.md の構成依存部分

export const RULES_BEGIN = '<!-- generated:process-rules start -->';
export const RULES_END = '<!-- generated:process-rules end -->';

/**
 * 停止の申し立て(標準 第7章 7.11)のラベル。誰でも付けられる(どのロールの引き渡しのラベルにも含める)。付けた PR は、
 * 解除の記録が基底ブランチに入るまで G-5(pr-rules)が失敗する。値は org-assurance.mjs の STOP_LABEL と同じ
 */
export const STOP_REQUEST_LABEL = 'state:stop-requested';

/**
 * ロールと受信箱のラベルの対応(第3章 3.5.5)。
 * ラベルは状態であり、常に「次に動く人」を指す。
 */
export const MAILBOX = {
  'value-owner': { inbox: ['state:needs-po'], hands: ['state:needs-dev', 'state:needs-tech', 'state:needs-audit', 'state:needs-platform', 'state:needs-owner', STOP_REQUEST_LABEL] },
  'tech-lead': { inbox: ['state:needs-tech'], hands: ['state:needs-dev', 'state:needs-po', 'state:needs-owner', STOP_REQUEST_LABEL] },
  'dev-verifier': { inbox: ['state:needs-dev', 'state:qm-blocked'], hands: ['state:dev-done', 'state:needs-po', 'state:needs-tech', 'state:needs-owner', 'state:needs-platform', STOP_REQUEST_LABEL] },
  // state:dev-done の受け手は独立レビュアだけ(標準 第3章 3.5.5)。ready-to-merge は、
  // 独立レビュアが G-6 の判定記録を作成した後に付け、出荷判定者のレーンへ渡す。出荷判定者は dev-done を受け取らず、
  // ready-to-merge を付けない。G-7 は出荷の範囲ごとの判定で、このラベルでは起動しない(next.mjs の出荷の段が出す)
  // needs-platform は、レビューや記録の突合で強制層の変更の要否・統制の弱化に気付いた席が付ける(第3章 3.5.5「ラベルの語彙」の付ける席)
  'independent-reviewer': { inbox: ['state:dev-done'], hands: ['state:qm-blocked', 'state:ready-to-merge', 'state:needs-platform', STOP_REQUEST_LABEL] },
  'qa-gatekeeper': { inbox: ['state:ready-to-merge'], hands: ['state:qm-blocked', 'state:needs-platform', STOP_REQUEST_LABEL] },
  'ai-maintainer': { inbox: ['state:needs-platform'], hands: ['state:dev-done', STOP_REQUEST_LABEL] },
  // 停止の申し立ての解除は、層1 の項目4 の権限者が行う。層1 が無い組織の既定は事業決裁者(第7章 7.11)
  'biz-approver': { inbox: ['state:needs-owner', STOP_REQUEST_LABEL], hands: ['state:needs-po', 'state:needs-dev', STOP_REQUEST_LABEL] },
};

/** G-6 が有効か。構成にゲートの状態が無いときは既定(required)とみなす(config.mjs の gateState と同じ既定) */
function g6Active(config) {
  const s = config?.gates?.g6?.state ?? 'required';
  return s === 'required' || s === 'simplified';
}

/**
 * 構成に応じた受信箱(第3章 3.5.5)。
 * G-6 が有効なら MAILBOX のまま(state:dev-done の受け手は独立レビュア)。G-6 が省略・未達の構成では独立レビュアの席に
 * 担い手がいないため、state:dev-done の受け手を出荷判定者にする。出荷判定者は G-6 の省略・未達を開示したうえで扱い、
 * state:ready-to-merge は使わない。開発者が自ら ready-to-merge を付ける形は採らない(確認の段を作成者が飛ばす形になる)
 */
export function mailboxFor(config) {
  if (g6Active(config)) return MAILBOX;
  return {
    ...MAILBOX,
    'independent-reviewer': { inbox: [], hands: [] },
    'qa-gatekeeper': { inbox: ['state:dev-done'], hands: MAILBOX['qa-gatekeeper'].hands, withoutG6: true },
  };
}

/** state:dev-done を受けるロール(構成ごと)。受信箱の注記と試験が使う */
export function devDoneReceiver(config) {
  return Object.entries(mailboxFor(config)).filter(([, m]) => m.inbox.includes('state:dev-done')).map(([r]) => r);
}

/**
 * エスカレーションの段階と、判定する者・ラベルの対応(第7章 7.6)。
 * 起票する者は価値責任者。起票した者は自分の起票を判定しない。実際の宛先は D-0 の節6 による。
 * 閾値は案件が企画承認(G-1)で事業決裁者が確定するため、ここでは持たない。
 */
export const ESCALATION = [
  ['段階1(予算・日程)', '判定を要しない。価値責任者が SC-B・SC-P を削って吸収し、事業決裁者へ写しで報告する(期日・予算・SC-M は動かさない。足りなければ段階2)', 'state:needs-po'],
  ['段階1(スコープ。確約範囲 SC-M を動かす必要。量を問わない)', '事業決裁者(記名の決定)', 'state:needs-owner'],
  ['段階2', '事業決裁者(記名の決定)', 'state:needs-owner'],
  ['段階3', 'ステアリングコミッティ(B-2)の判定', 'state:needs-owner'],
  ['取り消せない操作(取り消せない効果を、他の者の操作を介さずに生じさせる操作。効果の基準は取り消せない時間帯の存在。列挙は例示)', 'オーナー(事業決裁者)', 'state:needs-owner'],
];

/**
 * CLAUDE.md へ差し込む構成依存部分を組み立てる。
 *
 * エージェントが起動時に読む文書は CLAUDE.md である。手書きのままでは標準の改訂も
 * 案件の構成も届かないため、構成へ依存する部分は導出物として差し替える。
 */
/** 委託・受託の構成(軸D)の開発形態の値 */
export const OUTSOURCING_DEV_FORMS = ['outsourcer', 'vendor'];

/**
 * 委託・受託の構成で、判定の結果を受け取る者の所在を示す1行。内製の構成では null。
 * 受け取る者の値そのものは構成へ写さない。正本は docs/ai-sla.md 第9節の1か所
 */
export function outsourcingPointer(config) {
  if (!OUTSOURCING_DEV_FORMS.includes(config?.answers?.['q-dev-form'])) return null;
  return (
    '**委託・受託の構成**: 判定の結果を受け取る者は、`docs/ai-sla.md` の「判定の置き先と結果の受け渡し」の節(現行の様式では第9節)にある(構成へ写さない)。' +
    '相手の組織への判定の結果の引き渡しは、AI-SLA 合意確認書で合意した経路による。渡したら、判定記録の「結果の受け渡し」へ渡した先と日時を書く。' +
    '価値責任者の席の責任者が発注側の人であること(標準 第8章 軸D)は、機械で確かめない。AI-SLA 合意確認書の締結の時点と G-2 の判定で、契約の体制の条項と照らす(IMPL-0462)'
  );
}

/**
 * AI 生成箇所の追跡(practice: traceability)が必須かと、必須にした規則。
 * CL1 以上(規則 r-e-cl1)と規制業(規則 r-c-regulated)は、どこを AI が生成し誰が承認したかを辿れるようにする(標準 第8章 軸C・軸E)。
 * 構成の回答から規則データで導く。箇所の単位の照合は機械で確かめない(人が確かめる。IMPL-0760・IMPL-0839)。必須でなければ null
 */
export function traceabilityRequirement(answers) {
  let result;
  try {
    result = evaluate(KB, answers ?? {});
  } catch {
    return null;
  }
  if (result.profile?.['practice:traceability']?.params?.required !== true) return null;
  const setsIt = (r) => (r.adjustments ?? []).some((x) => x.target?.type === 'practice' && x.target?.id === 'traceability' && x.param === 'required' && x.value === true);
  const ids = (result.matchedRuleIds ?? []).filter((id) => (KB.rules ?? []).some((r) => r.id === id && setsIt(r)));
  return { ruleIds: ids };
}

/** AI 生成箇所の追跡の文。PROCESS-PROFILE.md と CLAUDE.md の構成依存部分に同じ文を出す。必須でなければ null */
export function traceabilityText(answers) {
  const t = traceabilityRequirement(answers);
  if (!t) return null;
  return (
    '**AI 生成箇所の追跡**: AI が生成した箇所を、どこを生成し誰が承認したかで辿れるようにする' +
    (t.ruleIds.length ? `(規則 ${t.ruleIds.join(' / ')})` : '') +
    '。箇所の単位の照合は機械で確かめない。人が確かめる'
  );
}

export function renderProcessRules(config) {
  if (config.configured === false) {
    return `## このプロジェクトの構成(自動生成)

この節は \`/process-init\` が \`process.config.json\` から生成します。**手で編集しないでください**。

プロセス構成が未設定のため、まだ生成されていません。\`/process-init\` を実行すると、構成の要約(体制、有効なゲート、出荷できない状態、運用形態)と、自分のロールを確かめる方法がここへ入ります。`.trim();
  }

  // 常駐させるのは構成の要約と、詳細の所在だけである。ロールごとの権限・受信箱・兼務の禁止は、
  // 構成から導出する出力(next.mjs --role)で必要な時点に読む。規則そのものは CLAUDE.md の手書きの索引にある
  const L = [];
  L.push('## このプロジェクトの構成(自動生成)');
  L.push('');
  L.push(
    'この節は `process.config.json` から生成しています。**手で編集しないでください**(`check-process-rules` が検出します)。' +
      '**構成(`process.config.json`)も手で編集しないでください**。書き換える経路は `/process-change` だけです。'
  );
  L.push('');
  L.push(`- 案件 ID: \`${config.projectId}\` / 追随している D-0 体制図の版: ${config.d0Version ? `\`${config.d0Version}\`` : '**未取得**(D-0 が未作成、または版の記載がない)'}`);
  const al = config.answerLabels ?? {};
  L.push(`- 体制: ${al['q-team-size'] ?? '—'} / 段階: ${al['q-biz-phase'] ?? '—'} / 最悪の場合: ${al['q-criticality'] ?? '—'}`);
  const gates = Object.values(config.gates);
  const active = gates.filter((g) => isActiveState(g.state));
  const inactive = gates.filter((g) => !isActiveState(g.state));
  L.push(`- 有効なゲート: ${active.map((g) => `${g.label}(${stateLabel(g.state)})`).join(' / ') || 'なし'}`);
  if (inactive.length) L.push(`- 有効でないゲート: ${inactive.map((g) => `${g.label}(${stateLabel(g.state)})`).join(' / ')}`);
  if (config.shipBlocked) L.push(`- **出荷できない状態**: ${config.shipBlocked.reason}`);
  if (config.unmet?.length) {
    L.push('- **未達のゲート**: ' + config.unmet.map((u) => `${u.label}(${u.reason})`).join(' / ') + '。未達は省略ではありません。**AI で埋めてはなりません**');
  }
  const gateDevs = (config.deviations ?? []).filter((d) => d.gate);
  const seatDevs = (config.deviations ?? []).filter((d) => !d.gate);
  if (gateDevs.length) L.push('- **代償措置つきの逸脱**(標準 第1章 1.10.2 の閉じた列挙): ' + gateDevs.map((d) => `${d.label}(${d.rule})`).join(' / '));
  if (seatDevs.length) L.push('- **成立しない兼務禁止**(列挙に無い離脱。1〜2名の体制。本標準は条件と代償措置を定めない。逸脱ではない): ' + seatDevs.map((d) => d.label).join(' / '));
  {
    // 従う版と述べられる名(標準 第1章 1.10.2・1.10.3)。構成の要約値に関わらない出力
    const cs = claimStatus(config, { kbSource: KB.source ?? null });
    L.push(`- 従う本標準の版: ${cs.editionLabel} / この構成で述べられる名: ${cs.name ?? '表明・主張を述べられない'}。「逸脱を伴う適合の主張」を省略して「適合」と書かない。表明・主張には、範囲の第7章の例外承認の件数(未回収・期限超過・独立した人の確認を経ない出荷。0 件も書く)、数えた日、技術負債台帳の所在を併記する(第1章 1.10.2)`);
  }

  // 運用形態の要約(第5章 5.5)。席ごとの詳細は next.mjs --role
  const seats = config.seats ?? [];
  const byMode = (m) => seats.filter((s) => s.mode === m).map((s) => s.name);
  const modeLine = ['human', 'collab', 'delegated']
    .map((m) => [MODE_LABEL[m], byMode(m)])
    .filter(([, names]) => names.length)
    .map(([label, names]) => `${label}: ${names.join('・')}`)
    .join(' / ');
  L.push(`- 運用形態(上限の宣言): ${modeLine || '—'}`);
  // 独立レビュー(G-6)の承認者の数と記録の書式(第8章 軸C・軸E)。2名の体制で1名の承認を「確認あり」と読まれないよう常駐させる
  if (isActiveState(config.gates?.g6?.state)) {
    const n = Math.max(1, Number(config.review?.reviewerCount ?? config.review?.requiredApprovals ?? 1) || 1);
    const audit = config.review?.recordFormat === 'audit';
    const safety = config.gates?.g6?.params?.independentSafetyAssessment === true;
    L.push(
      `- **独立レビュー(G-6)の承認者: ${n} 名**(名簿の別人。各自が自分の挙動要約を書く${n >= 2 ? '。1名の承認でマージした変更は、出荷の証跡の集約が「独立した人の確認を経ていない」に数える' : ''})` +
        (audit ? '。**判定記録は監査対応書式**(変更ごとに G-6 の判定記録を残し、「監査対応書式」の表を埋める。PR の承認だけでは記録にならない)' : '') +
        (safety ? '。**独立した安全性の評価者**(実装の責任者から組織上の距離の段で CL2 は段2 以上・CL3 は段3 以上。標準 第1章 1.4・附属書F)の記名を判定記録に要する' : '')
    );
  }
  // 10名以上の規則(第8章 軸A)。構成の値(review.mode・approverMode)が何を要し、機械が何を確かめるかを常駐させる
  if (config.answers?.['q-team-size'] === 'size-10plus') {
    const core = config.review?.mode === 'internal-plus-core-external';
    const qa = config.gates?.g7?.params?.approverMode === 'dedicated-qa';
    const paths = Array.isArray(config.delegation?.protectedPaths) ? (config.delegation.protectedPaths.length ? config.delegation.protectedPaths.map((g) => `\`${g}\``).join(' ') : 'なし(宣言済み)') : '**未宣言**';
    const teams = (config.people ?? []).some((p) => typeof p.team === 'string' && p.team.trim());
    L.push(
      `- **10名以上の規則**(第8章 軸A): ` +
        (core ? `コア機能(保護するパス: ${paths})の独立レビューに、作成を指示した者と別の所属(名簿の \`team\`${teams ? '' : '。**未記入**'})の人を含める(構成 review.mode)。` : '') +
        (qa ? `出荷判定は QA 部門・専任者(構成 gates.g7.params.approverMode: dedicated-qa。出荷判定者の所属は名簿の \`team\` で示す)。` : '') +
        '機能責任者への仕様承認の委譲は機械で確かめない(G-4 の判定者は価値責任者の席のまま。実装の台帳に「降りていない」と開示)。出荷の証跡の集約が項目1 に、所属の有無と判定の結果を出す'
    );
  }
  // コア機能の独立レビューの承認者の数(第8章 軸C 高の coreReviewerCount)。構成に値があり、全変更の要求より大きい体制でだけ常駐させる
  {
    const rc = reviewersRequiredOf(config);
    if (rc.coreDeclared && rc.core > rc.all && ['required', 'simplified'].includes(config.gates?.g6?.state)) {
      const cp = corePathsOf(config, { tracked: trackedFiles(ROOT, 'HEAD') });
      L.push(
        `- **コア機能の独立レビューは ${rc.core} 名**(構成 gates.g6.params.coreReviewerCount。全変更は ${rc.all} 名)。コア機能のパス: ${cp.declared ? (cp.paths.length ? cp.paths.map((g) => `\`${g}\``).join(' ') : 'なし(宣言済み)') : '**未宣言**(/process-change の種別 mode で delegation.protectedPaths を宣言するか、区分の下限の規則 riskFloor.rules のパスを置く。未宣言のあいだ、G-5 と出荷の集約は「確かめられない」と出す)'}。${cp.unmatched.length ? `${unmatchedCoreText(cp)}(当たるパスが無ければ未宣言として扱う)。` : ''}` +
          'コア機能に触れる変更の承認者が要求に満たなければ、G-5(pr-rules)が警告し、出荷の証跡の集約が「G-6 の承認者 N 名 / 要求 M 名(コア機能)」として独立した人の確認を経ていない変更に数える'
      );
    }
  }
  const rules = config.delegation?.allowed ? (config.delegation.rules ?? []) : [];
  const delegated = seats.filter((s) => s.mode === 'delegated');
  if (delegated.length && rules.length) {
    L.push(`- **委任の範囲**: ${rules.map((r) => `\`${r.id}\``).join(' ')}(該当は機械の規則で判定する。${MERGE_PATH_NOTE})`);
  } else {
    L.push('- **委任の範囲: なし**。人の事前確認(ゲートの判定)を経ずに先へ進めてよい変更は、この構成にありません');
  }
  // 委託・受託の構成だけ、判定の結果を受け取る者の所在を常駐させる。値は構成へ写さない(正本は様式 08 の1か所)
  const outsourcing = outsourcingPointer(config);
  if (outsourcing) L.push(`- ${outsourcing}`);
  // CL1 以上・規制業の AI 生成箇所の追跡(IMPL-0760・IMPL-0839)
  const traceText = traceabilityText(config.answers);
  if (traceText) L.push(`- ${traceText}`);
  const filled = seats.filter((s) => s.accountable).length;
  L.push(`- 席の責任者: ${filled} / ${seats.length} 席が記入済み${filled < seats.length ? '。**未記入の席の任免は人が行う**(氏名を推測で埋めない)' : ''}`);
  L.push('');
  L.push('**自分のロールを確かめてから作業を始めてください**。次のコマンドが、構成から導出した詳細を出します。');
  L.push('');
  L.push('| 知りたいこと | コマンド |');
  L.push('| --- | --- |');
  L.push('| 機能ごと・ロールごとの段階と次の一手、人の判断待ち | `node scripts/gate/next.mjs`(`/pit`) |');
  L.push('| ロールの判定するゲート・判定してはならないゲート・運用形態・受信箱・引き渡しのラベル・兼ねてはならない役割 | `node scripts/gate/next.mjs --role <ロール>` |');
  L.push('| 標準の条項の適用範囲と判定の単位 | `node scripts/gate/next.mjs --scopes` |');
  L.push('');
  const ids = (config.roles ?? []).filter((r) => mailboxFor(config)[r.id] || r.gatesOwned.length || r.gatesUnmet.length).map((r) => `\`${r.id}\` ${r.name}`);
  L.push(`ロール: ${ids.join(' / ')}`);
  L.push('');
  return L.join('\n');
}

/** 知識ベースの gates に在るゲートのキー(g1 など)。構成のゲートのキーがこの中に在るかの検査(IMPL-0771)が使う。構成を作るときの写像 GATE_BY_KEY のキー */
export const knownGateKeys = () => Object.keys(GATE_BY_KEY);

/**
 * 規則による導出のゲートの状態(buildConfig と同じ導出。未達への読み替えは含まない)。{ g1: 'required', ... }。
 * 外した項目を宣言せずに運用していないかの照合(IMPL-0772)に使う。導出できなければ null
 */
export function derivedGateStates(answers) {
  let result;
  try {
    result = evaluate(KB, answers ?? {});
  } catch {
    return null;
  }
  const out = {};
  for (const g of KB.gates) {
    const key = GATE_KEY[g.id];
    let state = toGateState(result.profile[`gate:${g.id}`]?.state);
    if (NEVER_OMITTABLE.has(key) && state !== 'required' && state !== 'simplified') state = 'required';
    out[key] = state;
  }
  return out;
}


/**
 * PROCESS-PROFILE.md が、いまの構成から生成し直した文字列と一致するかを照らす(IMPL-0651)。
 * ロール・判定するゲート・引き渡し先を含む全体を、renderProfileMd の出力と文字列で比べる。
 * 生成日時は構成(generatedAt)から出るため、非決定の値は入らない。食い違いは、構成を書き換えずに
 * 構成書だけを手で編集した状態か、構成・D-0 の改訂に構成書が追随していない状態を示す。
 * 返すのは問題の一覧(一致なら空)。構成が未設定のときは照らさない
 */
export function profileMdProblems(config, text) {
  if (config?.configured === false) return [];
  let expected;
  try {
    expected = renderProfileMd(config, evaluate(KB, config.answers ?? {}));
  } catch (err) {
    return [`PROCESS-PROFILE.md を構成から生成し直せません(${err.message})。構成の answers を確かめてください`];
  }
  const norm = (s) => String(s).replace(/\r\n/g, '\n').trim();
  const actual = norm(text);
  const want = norm(expected);
  if (actual === want) return [];
  const a = actual.split('\n');
  const w = want.split('\n');
  let i = 0;
  while (i < a.length && i < w.length && a[i] === w[i]) i++;
  const brief = (s) => (s === undefined ? '(行なし)' : s.length > 80 ? `${s.slice(0, 80)}…` : s);
  return [
    `PROCESS-PROFILE.md が、いまの構成(process.config.json)から生成し直した内容と一致しません(最初の食い違い: ${i + 1} 行目。` +
      `ファイル「${brief(a[i])}」/ 構成から「${brief(w[i])}」)。構成書は導出物です。/process-change で再生成してください`,
  ];
}

/**
 * ロールの詳細(判定するゲート・判定してはならないゲート・運用形態・受信箱・引き渡しのラベル・兼務の禁止)。
 * CLAUDE.md へ常駐させず、next.mjs --role で必要な時点に出す。構成から毎回導出するため、構成と乖離しない
 */
export function renderRoleCard(config, roleId) {
  const r = (config.roles ?? []).find((x) => x.id === roleId);
  if (!r) return null;
  const mb = mailboxFor(config)[r.id];
  const seat = (config.seats ?? []).find((s) => s.role === r.id);
  const label = (k) => GATE_BY_KEY[k]?.label ?? k;
  const L = [];
  L.push(`## ${r.name}(\`${r.id}\`)`);
  L.push('');
  if (r.responsibility) L.push(`- 責務: ${r.responsibility}`);
  L.push(`- 判定するゲート: ${[...r.gatesOwned.map(label), ...r.gatesUnmet.map((k) => `${label(k)}(未達)`)].join(' / ') || '—'}`);
  for (const n of r.notes ?? []) L.push(`- 注記: ${n}`);
  L.push(`- 判定してはならないゲート: ${r.mustNotJudge.map(label).join(' / ') || '—'}`);
  if (seat) {
    L.push(`- 席の責任者: ${seat.accountable ? personName(config, seat.accountable) : '**未記入**(任免は人が行う)'}`);
    L.push(`- 運用形態: ${MODE_LABEL[seat.mode] ?? '—'}(上限の宣言。変更ごとのリスク区分がそれを下げる。R1 は人確定、R2 は協働まで)`);
    const rules = config.delegation?.allowed ? (config.delegation.rules ?? []).filter((x) => x.seat === r.id) : [];
    if (seat.mode === 'delegated' && rules.length) {
      for (const x of rules) L.push(`- 委任の範囲 \`${x.id}\`: ${x.changeType ?? '—'}(${(x.paths ?? []).map((p) => `\`${p}\``).join(' ')})`);
      L.push(`- ${MERGE_PATH_NOTE}`);
    }
  }
  if (r.mustNotAlso?.length) {
    const names = r.mustNotAlso.map((s) => {
      const n = config.roles.find((x) => x.id === s.role)?.name ?? s.role;
      return s.exception === 'none' ? n : `${n}(ただし: ${s.exception})`;
    });
    L.push(`- **${r.name}** が兼ねてはならない役割: ${names.join(' / ')}`);
  }
  if (mb) {
    L.push(`- 受信箱: ${mb.inbox.map((s) => `\`${s}\``).join(' ') || '—'}`);
    L.push(`- 引き渡しに使うラベル: ${mb.hands.map((s) => `\`${s}\``).join(' ') || '—'}`);
    if (mb.withoutG6) {
      L.push('- 注記: この構成では G-6 が省略・未達のため、`state:dev-done` をこの席が受けます。PR に G-6 の省略・未達を開示したうえで扱い(取り込みが出荷を起動する構成では G-7 の判定記録の後にマージ)、`state:ready-to-merge` は使いません(第3章 3.5.5)。G-6 を経ない変更には、独立した人の確認が無いことになります。PR の自己チェックは、確かめた証拠に数えません');
    }
    L.push('');
    if (r.gatesUnmet.length && !r.gatesOwned.length) {
      L.push('この構成では未達です。担い手がいないため、受信箱を置きません。');
    } else {
      L.push('**このロールの受信箱だけを見てください**。他のロールの受信箱を見た時点で文脈は合流し、分離は成立しなくなります([第3章 3.5.3](https://takenori-kusaka.github.io/process-compass/phase4-process-design/roles-responsibilities/))。');
      L.push('');
      L.push('```bash');
      for (const s of mb.inbox) {
        L.push(`gh issue list --label "${s}" --state open`);
        L.push(`gh pr list --label "${s}" --state open`);
      }
      L.push('```');
    }
  }
  L.push('');
  L.push(`規定の全文: ${r.source ?? ROLES_URL}`);
  return L.join('\n');
}

/** 標準の条項の適用範囲と判定の単位(知識ベースの clauseScopes)。next.mjs --scopes が出す */
export function renderClauseScopes() {
  const L = [];
  L.push('## 標準の条項を課す前に、適用範囲を確認する');
  L.push('');
  L.push(
    '**条項番号だけを根拠にしないでください**。適用範囲を書けない条項は課さないでください' +
      '([適用範囲の書き方](https://takenori-kusaka.github.io/process-compass/community/scope-marking/))。' +
      '**リスク区分(R)は変更ごとに判定します**。案件の安全重要度から「適用されない」を導いてはなりません。CL0 の案件でも、認証・認可・個人データ・外部インタフェースに触れる変更は R1 です。'
  );
  L.push('');
  L.push('| 条項 | 適用範囲 | 判定の単位 |');
  L.push('| --- | --- | --- |');
  for (const s of KB.clauseScopes ?? []) {
    let unit = 'その他';
    if (s.unit === 'per-change') unit = '**変更ごと**';
    else if (s.unit === 'per-project') unit = '案件ごと(開始時に判定)';
    else if (s.unit === 'per-stage') unit = 'ステージごと(移行ゲートで再判定が必要)';
    else if (s.unit === 'per-spec' || s.unit === 'per-feature') unit = '機能ごと(G-4承認時に判定)';
    else if (s.title.includes('設計審査会')) unit = 'ステージ/機能ごと(S2移行またはG-4時に判定)';
    L.push(`| [${s.title}](${s.source}) | ${s.range} | ${unit} |`);
  }
  return L.join('\n');
}

/** エスカレーションの段階とラベル(next.mjs --role の補足と、pit スキルの補助ファイルが参照する) */
export function renderEscalation() {
  const L = ['| 段階 | 判定する者 | 付与するラベル |', '| --- | --- | --- |'];
  for (const [stage, to, label] of ESCALATION) L.push(`| ${stage} | ${to} | \`${label}\` |`);
  L.push('', '段階1〜3 の起票は価値責任者。実際の宛先と応答期限は D-0 の節6 による。起票した者は自分の起票を判定しない(標準 第7章 7.6)。');
  return L.join('\n');
}

/** CLAUDE.md のマーカー区間を差し替える。マーカーがなければ null を返す */
export function applyProcessRules(text, config) {
  const b = text.indexOf(RULES_BEGIN);
  const e = text.indexOf(RULES_END);
  if (b < 0 || e < 0 || e < b) return null;
  const body = renderProcessRules(config);
  return text.slice(0, b) + RULES_BEGIN + '\n\n' + body + '\n' + text.slice(e);
}

// ---------------------------------------------------------------- 開発の基盤

/**
 * 秘匿情報の検査(アダプタの secretScan が使う secretlint)の設定。全スタックで共通(製品のコードの有無に依らず実行する)。
 * secretlint とルールの版はアダプタのコマンドで固定している(CI の secret-scan ジョブは依存を取得しないため、
 * package.json の依存に頼らない)
 */
const SECRETLINT_RC = '{\n  "rules": [{ "id": "@secretlint/secretlint-rule-preset-recommend" }]\n}\n';
/** node の基盤で固定する版。版を上げるのは、依存の更新の PR(G-6 で必要性を確かめる)で行う */
const NODE_DEV_DEPS = { c8: '12.0.0' };

/**
 * 初回の G-5 を通すための最小の基盤。アダプタの検査が求めるファイルのうち、無いものだけを作る(既存のファイルを
 * 書き換えない)。作れないスタックでは、作るべきファイルを todo に列挙する。
 * 返り値: { created: [パス], kept: [既にあったパス], todo: [作るべきもの], next: [続けて人が行う手順] }
 */
export function scaffoldStack(stack, root = ROOT) {
  const out = { created: [], kept: [], todo: [], next: [] };
  const put = (rel, text) => {
    const p = path.join(root, rel);
    if (fs.existsSync(p)) {
      out.kept.push(rel);
      return;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
    out.created.push(rel);
  };
  const testsReadme = (pattern, measured) =>
    `# テスト\n\n受入基準ごとのテストをここへ置きます(${pattern})。\n\n` +
    `- カバレッジは ${measured} を測ります。製品のコードを別の場所へ置く場合は、測定の対象の設定を合わせます\n` +
    '- テストがまだ無い段階では、テストは0件で通り、カバレッジは「対象なし」として記録されます。製品のコードを置いた後に0行のままなら、G-5 が失敗します\n';
  if (stack === 'node') {
    const name = path.basename(path.resolve(root)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
    const pkg = {
      name,
      version: '0.0.0',
      private: true,
      // type を置く。無いと、ES モジュールの構文の .js を読むたびに Node が型の推定の警告を出す。CommonJS の .js を書く場合は commonjs へ替えるか .cjs にする
      type: 'module',
      engines: { node: '>=22' },
      scripts: {
        test: 'node --test "tests/**/*.test.*"',
        coverage: 'c8 --all --src src --include "src/**" --reporter=json-summary --reporter=json --reporter=text node --test "tests/**/*.test.*"',
      },
      devDependencies: NODE_DEV_DEPS,
    };
    put('package.json', JSON.stringify(pkg, null, 2) + '\n');
    put('.secretlintrc.json', SECRETLINT_RC);
    put('tests/README.md', testsReadme('ファイル名は `*.test.js` / `*.test.mjs`。`node --test` で実行します', '`src/` の下'));
    if (!fs.existsSync(path.join(root, 'package-lock.json'))) {
      out.next.push('`npm install` を実行して package-lock.json を作る(CI の `npm ci` はロックファイルを要する)。作ったロックファイルは、基盤のファイルと同じ PR に含める');
    }
    out.next.push('製品のコードは `src/` へ置く。別の場所へ置く場合は、package.json の coverage の `--include` を合わせる');
  } else if (stack === 'python' || stack === 'python-poetry' || stack === 'python-uv' || stack === 'go') {
    put('.secretlintrc.json', SECRETLINT_RC);
    if (stack === 'python') {
      out.todo.push(
        'pyproject.toml: 開発用の依存(pytest・pytest-cov・ruff・pip-audit・pip-licenses)を extras dev(`[project.optional-dependencies] dev`)か PEP 735 の `[dependency-groups] dev` に書く。`[build-system]` が無ければ、製品をパッケージとして組まずに依存だけを入れる(scripts/gate/python-install.mjs)。pytest-cov の測定の対象(製品のコードの置き場)も書く',
        'tests/: 受入基準ごとのテスト。pytest は、テストが0件だと終了コード 5 で失敗する(初回の G-5 を通すには、最初のテストが要る)'
      );
    } else if (stack === 'python-poetry') {
      out.todo.push(
        'pyproject.toml と poetry.lock: 開発用の依存(pytest・pytest-cov・ruff・pip-audit・pip-licenses)を任意でない依存の群(既定の `[tool.poetry.group.dev]`)に書き、`poetry lock` でロックファイルを作る(install は `poetry check --lock` で一致を確かめ、`poetry sync` でロックどおりに入れる)',
        'tests/: 受入基準ごとのテスト。pytest は、テストが0件だと終了コード 5 で失敗する(初回の G-5 を通すには、最初のテストが要る)'
      );
    } else if (stack === 'python-uv') {
      out.todo.push(
        'pyproject.toml と uv.lock: 開発用の依存(pytest・pytest-cov・ruff)を PEP 735 の `[dependency-groups] dev` に書き、`uv lock` でロックファイルを作る(install は `uv sync --locked` でロックどおりに入れる。audit・licenses の道具は uvx で取得する)',
        'tests/: 受入基準ごとのテスト。pytest は、テストが0件だと終了コード 5 で失敗する(初回の G-5 を通すには、最初のテストが要る)'
      );
    } else {
      // 既にある go.mod は「作るもの」に挙げない(存在の検査だけ。版の比較は足さない。D-7・R-6)
      if (!fs.existsSync(path.join(root, 'go.mod'))) out.todo.push('go.mod: `go mod init <モジュール名>` で作る');
      out.todo.push(
        'govulncheck・go-licenses: CI の実行環境へ入れる手順(アダプタの audit・licenses のコマンドが使う)。置き場は .github/actions/setup-stack/action.yml(setup-go の後ろに run の手順を足す)。例: `go install golang.org/x/vuln/cmd/govulncheck@<固定する版>` と `go install github.com/google/go-licenses@<固定する版>`(版の固定と更新は採用者が決める。入れないと audit・licenses が exit 127 で落ちる)',
        'カバレッジ: go test -coverprofile=coverage.out の記録から全体と変更の範囲を測る。coverage.out が出ない構成は基準3 の未実施として G-5 が失敗する。変更の範囲を測るには CI に go が要る'
      );
    }
    out.next.push('秘匿情報の検査は `npx` で secretlint を取得して実行する(ネットワークを要する)');
  } else if (stack === 'none') {
    // 秘匿情報の検査は、製品のコードの有無に依らず実行する(G-5 基準7 は対象なしを認めない)
    put('.secretlintrc.json', SECRETLINT_RC);
    out.todo.push('adapters/none.json の commands: テストの実行コマンド(test)は空のままでは G-5 が失敗する。秘匿情報の検査(secretScan)は secretlint を既定で書いてある。ほかの検査は、空なら「実施しない」として記録される');
  } else if (stack === 'undetermined') {
    // スタックが未確定のあいだも、秘匿情報の検査は実行する(G-5 基準7 は対象なしを認めない)
    put('.secretlintrc.json', SECRETLINT_RC);
    out.todo.push('スタックが未確定のため、秘匿情報の検査の設定のほかは基盤を作らない。確定したら /process-change(種別 settings の settings.stack)で反映し、アダプタの検査が求めるファイルを作る');
  }
  return out;
}

/** scaffoldStack の結果を出力する */
function printScaffold(s) {
  console.log('');
  if (s.created.length) console.log(`[開発の基盤] 作成: ${s.created.join(', ')}`);
  if (s.kept.length) console.log(`[開発の基盤] 既にあるため変更せず: ${s.kept.join(', ')}`);
  if (s.todo.length) {
    console.log('[開発の基盤] このスタックでは生成しない。初回の G-5 を通すまでに作るもの:');
    for (const t of s.todo) console.log(`  - ${t}`);
  }
  for (const n of s.next) console.log(`  - 続けて: ${n}`);
  console.log('  - G-5 の手元の検査(CI と同じ範囲): node scripts/gate/g5-local.mjs');
}

// ---------------------------------------------------------------- 実行

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const reject = (msg, details = []) => {
    console.error(`[エラー] ${msg}`);
    for (const d of details) console.error(`  - ${d}`);
    process.exit(1);
  };
  // 開発の基盤だけを作る(スタックを /process-change で確定・変更した後に使う)。構成は書き換えない
  if (argv.includes('--scaffold')) {
    let stack;
    try {
      const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
      if (c.configured === false) reject('プロセス構成が未設定です。先に /process-init を実行してください');
      stack = c.adapters?.stack ?? 'none';
    } catch (e) {
      reject(`process.config.json を読めません(${e.message.split('\n')[0]})`);
    }
    printScaffold(scaffoldStack(stack));
    process.exit(0);
  }
  // 既存の .claude/settings.json へ、テンプレートのフックの登録を併合する。
  // 既存の登録と許可の設定は残し、欠けた登録だけを足す。構成は書かない
  if (argv.includes('--merge-hooks')) {
    const p = path.join(ROOT, '.claude/settings.json');
    let settings = {};
    if (fs.existsSync(p)) {
      try {
        settings = JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch (e) {
        reject(`.claude/settings.json を JSON として読めません(${e.message.split('\n')[0]})。直してから実行してください`);
      }
    }
    if (settings.disableAllHooks === true) reject('.claude/settings.json の disableAllHooks が true です。フックをすべて止める設定を外すのは人の判断です(強制層の変更)');
    const before = hookRegistrationProblems(settings).missing;
    const merged = mergeHookRegistration(settings);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    console.log(before.length ? `.claude/settings.json へ、フックの登録を併合しました: ${before.map((h) => `${h.event}(${h.command})`).join(' / ')}` : '.claude/settings.json に、テンプレートのフックの登録は揃っています(変更なし)');
    process.exit(0);
  }
  const dryRun = argv.includes('--dry-run');
  // 手元の時刻帯の日付。協定世界時の日付で書くと、人が書く日付(判定記録の判定日時など)と1日ずれる
  const today = localDay();
  // 暦に実在する日付に限る(2026-02-31 を受け付けない)
  const isDay = (v) => isRealDay(v);
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  /** 適合性確認の承認し直し。approvedBy だけを書いた入力(確認の記録は、既存のものを使う) */
  const isReapproval = (q) => isObject(q) && Boolean(q.approvedBy) && Object.keys(q).every((k) => k === 'approvedBy');
  // 附属書H H.4 の条件2〜5 の確認の記録だけを足す入力(既存の適合性確認の記録へ conditions を書く)
  const isConditionsOnly = (q) => isObject(q) && isObject(q.conditions) && Object.keys(q).every((k) => k === 'conditions');

  // 設定済みの構成。体制の変化点は、この構成との差分として反映する
  let existing = null;
  try {
    existing = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
  } catch (e) {
    // ignore
  }
  const prior = existing?.configured === true ? existing : null;

  const changeFile = arg(argv, '--change', null);
  let change = null;
  if (changeFile) {
    try {
      change = JSON.parse(fs.readFileSync(changeFile, 'utf8'));
    } catch (e) {
      reject(`変化点の入力 ${changeFile} を読めません: ${e.message}`);
    }
    if (!isObject(change)) reject('変化点の入力は、JSON のオブジェクトで書きます');
    // 人ごとに担う席の列挙(seatsByPerson)を、検証の前に席ごとの入力(seats.<席>.accountable)へ展開する。
    // 以降の検証・兼務の開示・D-0 の席の表の生成は、席ごとの入力だけを読む。席ごとの入力と食い違うときは拒否する
    if (change.seatsByPerson !== undefined) {
      if (change.kind !== 'accountable') reject('seatsByPerson(人ごとに担う席の列挙)は、種別 accountable でだけ書けます');
      const sbp = change.seatsByPerson;
      if (!isObject(sbp)) reject('seatsByPerson は、人(名簿の氏名または id)をキーに、席(ロール ID)の配列を値にしたオブジェクトで書きます');
      const expanded = {};
      const conflicts = [];
      // 同じ人を id と氏名で書き分けても食い違いにしない。比べる前に、名簿で人のキーへ正規化する
      const keyOf = (ref) => personKey({ people: existing?.people ?? [] }, ref) ?? String(ref);
      for (const [person, roles] of Object.entries(sbp)) {
        if (!Array.isArray(roles) || roles.some((r) => typeof r !== 'string')) {
          conflicts.push(`seatsByPerson.${person} は、席(ロール ID)の文字列の配列で書きます`);
          continue;
        }
        for (const r of roles) {
          if (expanded[r] !== undefined && keyOf(expanded[r]) !== keyOf(person)) conflicts.push(`席 ${r} が seatsByPerson の複数の人(${expanded[r]} / ${person})に書かれています`);
          else expanded[r] = person;
        }
      }
      const seatInputs = isObject(change.seats) ? change.seats : {};
      for (const [r, person] of Object.entries(expanded)) {
        const direct = isObject(seatInputs[r]) ? seatInputs[r].accountable : undefined;
        if (direct !== undefined && keyOf(direct) !== keyOf(person)) {
          conflicts.push(`席 ${r} の責任者が、seatsByPerson(${person})と seats.${r}.accountable(${direct})で食い違います`);
        }
      }
      if (conflicts.length) reject('seatsByPerson を受け付けられません', conflicts);
      change.seats = { ...seatInputs };
      for (const [r, person] of Object.entries(expanded)) {
        change.seats[r] = { ...(isObject(change.seats[r]) ? change.seats[r] : {}), accountable: person };
      }
      delete change.seatsByPerson;
    }
  }

  // --- 変化点を経ない書き換えの検出(要約値の連鎖) ---
  // 構成を書き換えるのは /process-change だけである。手で書き換えた構成を、再生成や次の変化点で
  // 追認しない。要約値を持たない旧い構成は、最初の /process-change で連鎖を始める
  const HOW_TO_CHANGE = [
    '手での編集を戻す(git checkout -- process.config.json など)',
    '変えたい内容は /process-change で反映する: node scripts/init/generate-profile.mjs --change <file>',
    '個別の値(アダプタ、CI の下限、調達先など)は、種別 settings で変える',
  ];
  let chainStarts = false;
  if (prior) {
    const chain = chainProblems(prior);
    if (chain.problems.length) reject('構成を反映できません。変化点の記録と、現在の構成が一致しません', [...chain.problems, ...HOW_TO_CHANGE]);
    if (chain.legacy && !change) {
      reject('この構成は、変化点の記録(changeLog[])に要約値を持たない旧い構成です。回答ファイルからの再生成は受け付けません', [
        '最初の /process-change で、要約値の連鎖を始めます。変える内容が無い場合は、種別 settings の空の入力で始められます',
        '例: { "kind": "settings", "summary": "要約値の連鎖を始める" } を書いたファイルを --change へ渡す',
      ]);
    }
    chainStarts = chain.legacy;
  }
  // 知らない版の構成は読まない
  if (prior) {
    const vp = versionProblems(prior);
    if (vp.length) reject('構成の版を読めません', vp);
  }

  // --- 初期化の事前点検 ---
  // 構成を設定済み(configured: true)にする前に、統制が黙って外れる状態を見つけて止める。点検は読むだけで、
  // 設問の回答を検出の結果で埋めない。止める項目が1つでもあれば、構成を書かない
  const templateCommit = arg(argv, '--template-commit', null);
  let preflightResult = null;
  if (!prior && !changeFile) {
    if (templateCommit !== null && !TEMPLATE_COMMIT_PATTERN.test(templateCommit)) {
      reject(`--template-commit "${templateCommit}" は、取り込んだ準拠テンプレートのコミットの識別(7〜40 桁の16進)で書きます`);
    }
    const pf = preflight(ROOT);
    preflightResult = pf;
    console.log('');
    printPreflight(pf);
    // --dry-run でも、止める項目があれば構成を出さずに非0で終える。出力の流用で点検を迂回させない
    if (pf.stops.length) {
      reject(`事前点検が止める項目を見つけました。構成を${dryRun ? '出力しません(--dry-run)' : '書きません'}`, [
        '直し方は上の [止める] の行にあります。点検だけを繰り返すときは node scripts/gate/preflight.mjs を実行します',
        '既存のリポジトリへ持ち込む手順: README.md の「既存のリポジトリへ持ち込む場合」',
      ]);
    }
  } else if (templateCommit !== null) {
    reject('--template-commit は初期化でだけ使えます。設定済みの構成では /process-change(種別 intake の templateCommit。記名の自然人の決定)で記録します');
  }

  // --- 入力の検査 ---
  const CONFIG_KEYS = ['answers', 'seats', 'delegation', 'people', 'governance', 'ruleApprovedBy', 'takeover'];
  const day = change?.date ?? change?.outage?.from ?? change?.outage?.to ?? today;
  // 最後の記録の発効日。これより前の日付の変化点は、記録の順序と食い違う
  const lastDay = String(prior?.changeLog?.at(-1)?.date ?? '').slice(0, 10) || null;
  if (change) {
    if (!prior) reject('設定済みの process.config.json がありません。先に /process-init を実行してください');
    if (!(change.kind in CHANGE_KINDS) || change.kind === 'init') {
      reject(`変化点の種別 "${change.kind}" は不正です`, [
        Object.keys(CHANGE_KINDS).filter((k) => k !== 'init').join(' / ') + ' のいずれかにしてください',
      ]);
    }
    for (const k of ['--stack', '--project-id', '--profile-name']) {
      if (argv.includes(k)) reject(`${k} は、変化点の入力と同時に指定できません。種別 settings の settings で指定してください`);
    }
    if (argv.includes('--require-sandbox')) reject('--require-sandbox は初期化でだけ使えます。設定済みの構成では、人が .claude/settings.json の sandbox.failIfUnavailable を変えます(強制層の変更。AI維持管理者の承認)');
    const bad = [];
    if (change.date !== undefined && !isDay(change.date)) bad.push(`date "${change.date}" は、暦に実在する日付を YYYY-MM-DD で書きます`);
    else if (change.date !== undefined && change.date > today) bad.push(`date "${change.date}" は未来の日付です。発効日は、変化が起きた日(今日 ${today} 以前)を書きます`);
    else if (change.date !== undefined && lastDay && change.date < lastDay) {
      bad.push(`date "${change.date}" は、最後の変化点の記録の日付(${lastDay})より前です。記録は発効日の順に追記します`);
    }
    if (change.recheckDue != null && !isDay(change.recheckDue)) bad.push(`recheckDue "${change.recheckDue}" は YYYY-MM-DD で書きます`);

    // 席
    if (change.seats !== undefined && !isObject(change.seats)) bad.push('seats は、席(ロール ID)をキーにしたオブジェクトで書きます');
    const knownSeats = prior.seats ?? buildSeats();
    for (const [role, v] of Object.entries(isObject(change.seats) ? change.seats : {})) {
      if (!knownSeats.some((s) => s.role === role)) {
        bad.push(`席 ${role} は構成にありません`);
        continue;
      }
      if (!isObject(v)) {
        bad.push(`seats.${role} はオブジェクトで書きます`);
        continue;
      }
      // agreement(書面の合意の所在。3.5 の(イ))は独立レビュアの席にだけ置ける
      const seatKeys = ['accountable', 'mode', 'performer', 'performerAccount', 'fallback', 'qualification', 'competence', ...(role === 'independent-reviewer' ? ['agreement'] : [])];
      const unknown = Object.keys(v).filter((k) => !seatKeys.includes(k));
      if (unknown.length) bad.push(`seats.${role} に書けない欄があります(${unknown.join(', ')})。書けるのは ${seatKeys.join(' / ')} です`);
      if (v.agreement !== undefined && v.agreement !== null) for (const p of agreementProblems(v.agreement)) bad.push(`seats.${role}.${p}(標準 第3章 3.5 の(イ)の書面の合意)`);
      // AI の担い手の名義(標準 第3章 3.5.3)。変化点4 として種別 performer でだけ受け付ける。null は申告を取り下げる(未申告)
      if (v.performerAccount !== undefined) {
        const pa = v.performerAccount;
        const roster = change.people ?? prior.people ?? [];
        if (change.kind !== 'performer') bad.push(`seats.${role}.performerAccount(担い手の名義)は、種別 performer で変えます(変化点4。標準 第3章 3.13.1)`);
        else if (pa !== null) {
          const probe = performerAccountProblems({ people: roster, seats: [{ role, name: knownSeats.find((s) => s.role === role)?.name ?? role, performerAccount: pa }] });
          for (const p of probe.problems) bad.push(`seats.${role}: ${p}`);
          if (isObject(pa) && pa.kind === 'shared' && !(typeof pa.person === 'string' && pa.person.trim())) {
            bad.push(`seats.${role}.performerAccount: 共有(shared)は、誰のアカウントかを person に人の名簿の id で書きます(標準 第3章 3.5.3 要求事項2)`);
          }
        }
      }
      // 席の責任者本人の力量の確認の記録(3.4.3 要求事項1)。null は記録を消す(確認を経ない任命へ戻す)
      if (v.competence !== undefined && v.competence !== null) {
        const c = v.competence;
        const holder = v.accountable ?? knownSeats.find((s) => s.role === role)?.accountable ?? null;
        if (!isObject(c)) bad.push(`seats.${role}.competence は { "confirmedAt": "YYYY-MM-DD", "confirmedBy": "<本人以外の確認した者>", "record": "<確認の記録の所在>" } で書きます(標準 第3章 3.4.3 要求事項1・2)`);
        else {
          const unknownC = Object.keys(c).filter((k) => !['confirmedAt', 'confirmedBy', 'record'].includes(k));
          if (unknownC.length) bad.push(`seats.${role}.competence に書けない欄があります(${unknownC.join(', ')})。書けるのは confirmedAt / confirmedBy / record です(person はスクリプトが書きます)`);
          if (!isDay(c.confirmedAt)) bad.push(`seats.${role}.competence.confirmedAt は、暦に実在する日付を YYYY-MM-DD で書きます`);
          else if (c.confirmedAt > (change.date ?? today)) bad.push(`seats.${role}.competence.confirmedAt "${c.confirmedAt}" は、変化点の発効日(${change.date ?? today})より後です。済んでいない確認は記録できません`);
          if (!(typeof c.confirmedBy === 'string' && c.confirmedBy.trim())) bad.push(`seats.${role}.competence.confirmedBy(確認した者)を書きます。自己申告は認めません(3.4.3 要求事項2)`);
          else {
            const ctxC = { people: change.people ?? prior.people ?? [], seats: knownSeats };
            if (aiNameReason(c.confirmedBy)) bad.push(`seats.${role}.competence.confirmedBy "${c.confirmedBy}" は AI の名義です。確認した者は自然人に限ります`);
            if (holder && personKey(ctxC, c.confirmedBy) === personKey(ctxC, holder)) bad.push(`seats.${role}.competence.confirmedBy "${c.confirmedBy}" は席の責任者本人です。本人以外の者が確認します(3.4.3 要求事項2)`);
          }
          if (!(typeof c.record === 'string' && c.record.trim())) bad.push(`seats.${role}.competence.record(確認の記録の所在。AI を使っていない期間の成果物、または判定者の面前の演習の記録)を書きます`);
        }
      }
      if (v.mode !== undefined && !SEAT_MODES.includes(v.mode)) bad.push(`seats.${role}.mode "${v.mode}" は不正です。${SEAT_MODES.join(' / ')} のいずれかにしてください`);
      if (v.fallback != null && !['human', 'stop'].includes(v.fallback)) bad.push(`seats.${role}.fallback "${v.fallback}" は不正です。human(人へ戻す) / stop(止める) のいずれかにしてください`);
      if (v.accountable != null && typeof v.accountable !== 'string') bad.push(`seats.${role}.accountable は、人の名簿の氏名または id を文字列で書きます`);
      if (v.performer != null && !isObject(v.performer)) bad.push(`seats.${role}.performer は { model, instructions, permissions } で書きます。人が担う席は null です`);
      if (v.qualification != null) {
        if (!isObject(v.qualification)) bad.push(`seats.${role}.qualification はオブジェクトで書きます`);
        else {
          const c = v.qualification.conditions;
          if (c !== undefined) {
            if (!isObject(c) || !isDay(c.checkedAt) || !c.checkedBy || !c.approvedBy) {
              bad.push(`seats.${role}.qualification.conditions は { "checkedAt": "YYYY-MM-DD", "checkedBy": "<AI維持管理者の席の責任者>", "approvedBy": "<当該の席の責任者>" } で書きます(附属書H H.4 の条件2〜5 の確認)`);
            } else if (c.checkedAt > (change.date ?? today)) bad.push(`seats.${role}.qualification.conditions.checkedAt "${c.checkedAt}" は、変化点の発効日より後です`);
          }
          if (isConditionsOnly(v.qualification)) {
            // 確認の記録の全体は書き換えない
          } else if (!isReapproval(v.qualification) && !isDay(v.qualification.confirmedAt)) {
            bad.push(`seats.${role}.qualification.confirmedAt(実施日)は、暦に実在する日付を YYYY-MM-DD で書きます(承認し直すだけなら、approvedBy だけを書きます)`);
          } else if (!isReapproval(v.qualification) && v.qualification.confirmedAt > (change.date ?? today)) {
            bad.push(`seats.${role}.qualification.confirmedAt "${v.qualification.confirmedAt}" は、変化点の発効日(${change.date ?? today})より後です。済んでいない確認は記録できません`);
          }
          if (v.qualification.lapsed !== undefined) bad.push(`seats.${role}.qualification.lapsed は入力できません(失効は、承認者の離脱からスクリプトが導きます)`);
        }
      }
    }

    // 軸の回答。知識ベースの設問と選択肢にあるものだけを受け付ける
    if (change.answers !== undefined && !isObject(change.answers)) bad.push('answers は、質問 ID をキーにしたオブジェクトで書きます');
    for (const [qid, oid] of Object.entries(isObject(change.answers) ? change.answers : {})) {
      const q = KB.questions.find((x) => x.id === qid);
      if (!q) bad.push(`answers の質問 ${qid} は知識ベースにありません`);
      else if (!q.options.some((o) => o.id === oid)) bad.push(`answers.${qid} の値 "${oid}" は不正です。${q.options.map((o) => o.id).join(' / ')} のいずれかにしてください`);
    }

    if (change.people !== undefined && !Array.isArray(change.people)) bad.push('people は配列で書きます(名簿の全体を置き換えます)');
    // 名簿の行の未知の欄は、黙って捨てずに拒む
    for (const [i, p] of (Array.isArray(change.people) ? change.people : []).entries()) {
      const unknownP = isObject(p) ? Object.keys(p).filter((k) => !PERSON_KEYS.includes(k)) : [];
      if (unknownP.length) {
        bad.push(
          `people[${i}] に書けない欄があります(${unknownP.join(', ')})。書けるのは ${PERSON_KEYS.join(' / ')} です。` +
            '直属の上長・部門・所属の法人は名簿に持たせません(組織上の距離の段は、判定記録の段と段の根拠に書く。標準 第1章 1.4)'
        );
      }
    }
    if (change.delegation !== undefined) {
      if (!isObject(change.delegation)) bad.push('delegation はオブジェクトで書きます');
      else {
        const unknown = Object.keys(change.delegation).filter((k) => !['rules', 'changeTypes', 'protectedPaths'].includes(k));
        if (unknown.length) bad.push(`delegation に書けない欄があります(${unknown.join(', ')})。書けるのは rules / changeTypes / protectedPaths です`);
        for (const k of ['rules', 'changeTypes', 'protectedPaths']) {
          if (change.delegation[k] !== undefined && !Array.isArray(change.delegation[k])) bad.push(`delegation.${k} は配列で書きます(一覧の全体を置き換えます)`);
        }
        for (const r of Array.isArray(change.delegation.rules) ? change.delegation.rules : []) {
          if (!isObject(r)) bad.push('delegation.rules の要素はオブジェクトで書きます');
        }
      }
    }
    if (change.governance !== undefined) {
      if (!isObject(change.governance)) bad.push('governance はオブジェクトで書きます');
      else {
        const seatIds = knownSeats.map((s) => s.role);
        const g = change.governance;
        if (g.structureDecider !== undefined && !seatIds.includes(g.structureDecider)) {
          bad.push(`governance.structureDecider "${g.structureDecider}" は席のロール ID ではありません(${seatIds.join(' / ')})`);
        }
        if (g.catalogRegistrar !== undefined && g.catalogRegistrar !== 'b4' && !seatIds.includes(g.catalogRegistrar)) {
          bad.push(`governance.catalogRegistrar "${g.catalogRegistrar}" は、b4(リリース判定会)または席のロール ID で書きます`);
        }
        if (g.qaNotice !== undefined && g.qaNotice !== null && !(typeof g.qaNotice === 'string' && g.qaNotice.trim())) {
          bad.push('governance.qaNotice(品質保証部門の通知先。任意)は、宛先を文字列で書きます。定めない場合は null です');
        }
        // 承認する役割の登録。入口の検査は、指し先が実在する席か名簿の人(変化点の後の名簿)であることだけ。null は登録を外す
        const rosterAfter = Array.isArray(change.people) ? change.people : (prior.people ?? []);
        for (const k of APPROVAL_ROLE_KEYS) {
          if (g[k] === undefined || g[k] === null) continue;
          const v = typeof g[k] === 'string' ? g[k].trim() : '';
          const isSeat = seatIds.includes(v);
          const isPerson = rosterAfter.some((p) => p?.id === v);
          if (!v) bad.push(`governance.${k} は、席のロール ID か人の名簿の id を文字列で書きます。登録を外す場合は null です`);
          else if (isSeat && isPerson) bad.push(`governance.${k} "${v}" は席のロール ID と人の名簿の id の両方に当たります。どちらを指すか決められないため、名簿の id を改めます`);
          else if (!isSeat && !isPerson) bad.push(`governance.${k} "${v}" は、席のロール ID(${seatIds.join(' / ')})でも、変化点の後の人の名簿の id でもありません`);
        }
        const unknownGov = Object.keys(g).filter((k) => !['structureDecider', 'catalogRegistrar', 'qaNotice', ...APPROVAL_ROLE_KEYS].includes(k));
        if (unknownGov.length) bad.push(`governance に書けない欄があります(${unknownGov.join(', ')})。書けるのは structureDecider / catalogRegistrar / qaNotice / sraApprover / qaPolicySigner です`);
      }
    }
    if (change.notice !== undefined) {
      if (!isObject(change.notice)) bad.push('notice は { "to": "<通知先の氏名>", "at": "<通知日>" } で書きます');
      else if (change.notice.at != null) {
        // 通知日は、実在する日付で、未来でなく、通知の対象になった変化点の日付より前でない
        const target = change.kind === 'notice' && Number.isInteger(change.noticeFor) ? String(prior?.changeLog?.[change.noticeFor]?.date ?? '').slice(0, 10) : day;
        if (!isDay(change.notice.at)) bad.push(`notice.at "${change.notice.at}" は、暦に実在する日付を YYYY-MM-DD で書きます`);
        else if (change.notice.at > today) bad.push(`notice.at "${change.notice.at}" は未来の日付です。済んだ通知の日付を書きます`);
        else if (target && change.notice.at < target) bad.push(`notice.at "${change.notice.at}" は、通知の対象になった変化点の日付(${target})より前です`);
      }
    }
    if (change.takeover !== undefined && !(typeof change.takeover === 'string' && knownSeats.some((s) => s.role === change.takeover))) {
      bad.push(`takeover は、引き継ぐ席のロール ID を文字列で書きます(${knownSeats.map((s) => s.role).join(' / ')})`);
    }

    // 変化点に数えない種別。構成を変える入力と同時に出せない
    const extra = (keys) => keys.filter((k) => change[k] !== undefined);
    if (change.kind === 'outage') {
      // AI が使えない期間は変化点に数えない。期間とその間の扱いだけを記録する(第3章 3.13.2)
      const o = isObject(change.outage) ? change.outage : {};
      if (o.closes !== undefined) {
        // 開始だけを記録した期間を、後から閉じる。過去の記録は書き換えず、終了日を持つ記録を追記する
        const open = outagePeriods(prior).filter((x) => x.ongoing);
        const target = open.find((x) => x.index === o.closes);
        if (!target) {
          bad.push(
            `outage.closes ${JSON.stringify(o.closes)} は、継続中の「AI が使えない期間」の記録の添字ではありません。` +
              (open.length ? `継続中の記録: ${open.map((x) => `${x.index}(${x.from} 〜)`).join(' / ')}` : '継続中の記録はありません')
          );
        }
        if (!isDay(o.to)) bad.push('継続中の期間を閉じるときは、outage.to(終了日。YYYY-MM-DD)を書きます');
        else if (target && o.to < target.from) bad.push(`outage の期間が逆です(開始 ${target.from} / 終了 ${o.to})`);
        if (o.handling !== undefined && !(o.handling in OUTAGE_HANDLING)) bad.push('outage.handling は human(人へ戻した) / stop(止めた) のいずれかにしてください');
        if (o.from !== undefined || o.switched !== undefined || o.seats !== undefined) {
          bad.push('継続中の期間を閉じる入力には、from・switched・seats を書きません(開始の記録のものを使います)');
        }
      } else {
        if (!isDay(o.from)) bad.push('outage.from(開始日。YYYY-MM-DD)がありません');
        if (o.to != null && !isDay(o.to)) bad.push('outage.to は YYYY-MM-DD で書きます。継続中なら省略します(後から outage.closes で閉じます)');
        if (isDay(o.from) && isDay(o.to) && o.to < o.from) bad.push(`outage の期間が逆です(開始 ${o.from} / 終了 ${o.to})`);
        if (!(o.handling in OUTAGE_HANDLING)) bad.push('outage.handling は human(人へ戻した) / stop(止めた) のいずれかにしてください');
      }
      if (extra([...CONFIG_KEYS, 'settings']).length) {
        bad.push(`種別 outage では構成を変えられません(${extra([...CONFIG_KEYS, 'settings']).join(', ')} を外してください)。体制や運用形態を変える場合は、該当する種別で反映します`);
      }
    } else if (change.outage !== undefined) {
      bad.push('outage は種別 outage でだけ使えます');
    }
    if (change.kind === 'settings') {
      if (change.settings !== undefined && !isObject(change.settings)) bad.push('settings はオブジェクトで書きます');
      if (extra(CONFIG_KEYS).length) {
        bad.push(`種別 settings では体制を変えられません(${extra(CONFIG_KEYS).join(', ')} を外してください)。体制の変化点は、該当する種別で反映します`);
      }
    } else if (change.settings !== undefined) {
      bad.push('settings は種別 settings でだけ使えます');
    }
    if (change.kind === 'notice') {
      if (extra([...CONFIG_KEYS, 'settings']).length) bad.push(`種別 notice では構成を変えられません(${extra([...CONFIG_KEYS, 'settings']).join(', ')} を外してください)`);
      const pending = pendingNotices(prior);
      if (change.noticeFor !== undefined) {
        if (!pending.some((p) => p.index === change.noticeFor)) {
          bad.push(
            `noticeFor ${JSON.stringify(change.noticeFor)} は、即時通知の記録が済んでいない変化点の添字ではありません。` +
              (pending.length ? `未記入の変化点: ${pending.map((p) => `${p.index}(${String(p.date).slice(0, 10)} ${p.kind})`).join(' / ')}` : '未記入の変化点はありません')
          );
        }
        if (!(change.notice?.to && change.notice?.at)) bad.push('過去の変化点の通知を記録するときは、notice.to(通知先)と notice.at(通知日)の両方を書きます');
      } else {
        bad.push('種別 notice は、noticeFor(通知を記録する変化点の添字)を書きます');
      }
    } else if (change.noticeFor !== undefined || change.event !== undefined) {
      bad.push('noticeFor と event は種別 notice でだけ使えます');
    }
    // 従う本標準の版の切り替え(標準 第1章 1.10.3)。複製した知識ベースの版に限る。適用の開始は動かさない
    if (change.kind === 'edition') {
      if (extra([...CONFIG_KEYS, 'settings']).length) bad.push(`種別 edition では体制と個別の値を変えられません(${extra([...CONFIG_KEYS, 'settings']).join(', ')} を外してください)`);
      const kbEdition = KB.source?.edition ?? null;
      if (typeof change.edition !== 'string' || !EDITION_PATTERN.test(change.edition)) {
        bad.push(`edition "${change.edition ?? ''}" は、発行した版を「第N版」または「第N版 修正M」で書きます。${WORKING_DRAFT}へは切り替えません(第1章 1.10.3)`);
      } else if (change.edition !== kbEdition) {
        bad.push(
          `複製した知識ベース(scripts/vendor/tailoring-kb.json)の版は ${kbEdition ?? WORKING_DRAFT} です。` +
            `${change.edition} へ切り替えるには、その版の知識ベースを複製してから実行します(新しい版への主張は、その版で宣言をやり直した後の範囲に限る)`
        );
      } else if (change.edition === standardEdition(prior)) {
        bad.push(`構成は既に ${change.edition} に従っています`);
      }
      if (!(change.decidedBy && change.reason)) bad.push('版の切り替えには、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます');
    } else if (change.edition !== undefined) {
      bad.push('edition は種別 edition でだけ使えます');
    }
    // 適用の終了(標準 第1章 1.10.4)。理由の区分と記名を要する。一時停止・期日の失効・範囲の縮小の区分は置かない
    if (change.kind === 'end') {
      if (extra([...CONFIG_KEYS, 'settings']).length) bad.push(`種別 end では構成を変えられません(${extra([...CONFIG_KEYS, 'settings']).join(', ')} を外してください)`);
      if (!(change.endReason in END_REASONS)) {
        bad.push(`endReason "${change.endReason ?? ''}" は不正です。${Object.entries(END_REASONS).map(([k, v]) => `${k}(${v})`).join(' / ')} のいずれかにしてください`);
      }
      if (!(change.decidedBy && change.reason)) bad.push('適用の終了には、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます');
    } else if (change.endReason !== undefined) {
      bad.push('endReason は種別 end でだけ使えます');
    }
    // 構成の形式の移行。値を変えない。強制層の要約値を記録し直さない
    if (change.kind === 'migrate' || change.kind === 'intake') {
      if (extra([...CONFIG_KEYS, 'settings']).length) bad.push(`種別 ${change.kind} では体制と個別の値を変えられません(${extra([...CONFIG_KEYS, 'settings']).join(', ')} を外してください)。値を変える必要がある構成は、記名を伴う種別で直します`);
    }
    // 準拠テンプレートの更新の取り込み。強制層の要約値を記録し直す唯一の経路。
    // 取り込みは強制層の変更で、AI維持管理者(人)が承認する。記名(decidedBy。AI の名義でない)と理由を要する
    if (change.kind === 'intake') {
      if (!(change.decidedBy && change.reason)) bad.push('テンプレートの取り込みには、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます。強制層の要約値を記録し直すためです');
      else if (aiNameReason(String(change.decidedBy))) bad.push(`決定した者 "${change.decidedBy}" は ${aiNameReason(String(change.decidedBy))}。強制層の要約値の記録し直しを AI の名義で決めません`);
      if (formatVersionOf(prior) !== FORMAT_VERSION) bad.push(`構成の形式の版が ${formatVersionOf(prior)} です。先に種別 migrate で現行の版(${FORMAT_VERSION})へ移してから取り込みを記録します`);
      if (change.templateCommit !== undefined && change.templateCommit !== null && !TEMPLATE_COMMIT_PATTERN.test(String(change.templateCommit))) {
        bad.push(`templateCommit "${change.templateCommit}" は、取り込んだ準拠テンプレートのコミットの識別(7〜40 桁の16進)で書きます`);
      }
    } else if (change.templateCommit !== undefined) {
      bad.push(change.kind === 'migrate' ? 'templateCommit は種別 intake で書きます。種別 migrate は取り込んだテンプレートの記録を書き換えません' : 'templateCommit は種別 intake でだけ使えます');
    }
    // 適用を終えた構成へは、通知の記録のほかに変化点を追記しない。同じ案件での再開の記録は準拠テンプレートに無い(IMPL-0309。降りていない)
    const ended = applicationEnd(prior);
    if (ended && change.kind !== 'notice') {
      bad.push(
        `この構成は ${ended.date} に適用を終えています(${ended.reasonLabel})。種別 ${change.kind} の変化点を追記できません。` +
          '同じ案件で適用を再び開始する記録は、準拠テンプレートにまだありません。件数は最初の適用の開始から数え、終了から再開までは記録の欠落になります(第1章 1.10.4)'
      );
    }
    if (bad.length) reject('変化点の入力を受け付けられません', bad);

    // 構成の形式の移行(種別 migrate)。版ごとの現行の版への直接の変換を当てる。取り込んだ準拠テンプレートの記録は
    // 書き換えない(記録し直しは種別 intake の記名で行う)。
    // 導出をやり直さない(知識ベースの更新でゲートの状態などが変わるため)。値が変われば拒否する
    if (change.kind === 'migrate') {
      const from = formatVersionOf(prior);
      let migrated;
      try {
        migrated = migrateConfig(prior);
      } catch (e) {
        reject(e.message);
      }
      if (prior.template !== undefined) migrated.template = prior.template;
      const changed = migrationValueChanges(prior, migrated);
      if (changed.length) reject('移行が構成の値を変えます。移行は値を変えません', [`変わる欄: ${changed.join(', ')}`, '値を変える必要がある構成は、記名を伴う種別(accountable・settings など)で直します']);
      migrated.changeLog = [
        ...(prior.changeLog ?? []),
        changeLogEntry({
          kind: 'migrate',
          date: day,
          summary: change.summary,
          result: from === FORMAT_VERSION ? 'no-change' : 'changed',
          diff: from === FORMAT_VERSION ? [] : [`構成の形式の版: ${from} → ${FORMAT_VERSION}`],
          decidedBy: change.decidedBy ?? null,
          reason: change.reason ?? null,
          migrate: { from, to: FORMAT_VERSION },
        }),
      ];
      sealChangeLog(migrated);
      if (dryRun) {
        console.log(JSON.stringify(migrated, null, 2));
        console.log('--dry-run のため、構成は書き換えていません');
        process.exit(0);
      }
      fs.writeFileSync(path.join(ROOT, 'process.config.json'), JSON.stringify(migrated, null, 2) + '\n', 'utf8');
      console.log(`wrote process.config.json(形式の版 ${from} → ${FORMAT_VERSION}。取り込んだ準拠テンプレートの記録は書き換えていない)`);
      if (!migrated.template) console.log('取り込んだ準拠テンプレートの記録(template)がありません。種別 intake(記名の自然人の決定)で記録します');
      console.log('移行はゲートの状態・席・名簿・閾値の値を変えていません。移行の PR は強制層の変更として扱い、AI維持管理者(人)が承認します(state:needs-platform)');
      process.exit(0);
    }

    // 準拠テンプレートの更新の取り込み(種別 intake)。強制層の要約値を記録し直す。取り直す直前の乖離
    // (変わった・無くなった・増えたパス)と、取り込みの前後の知識ベースの版(従う作業中の版の切り替え)を道具が書く
    if (change.kind === 'intake') {
      const next = JSON.parse(JSON.stringify(prior));
      const drift = templateDrift(prior, ROOT);
      const before = prior.template ?? null;
      next.template = templateRecord(change.templateCommit ?? before?.commit ?? null, ROOT, day);
      const changed = migrationValueChanges(prior, next);
      if (changed.length) reject('取り込みが構成の値を変えます。取り込みは値を変えません', [`変わる欄: ${changed.join(', ')}`]);
      const driftPaths = drift ? { changed: drift.changed, missing: drift.missing, added: drift.added } : null;
      const nDrift = driftPaths ? driftPaths.changed.length + driftPaths.missing.length + driftPaths.added.length : null;
      const kbBefore = before?.kbCommit ?? null;
      const kbAfter = next.template.kbCommit ?? null;
      const kbSwitched = kbBefore !== kbAfter;
      // 権限設定と遮断の定義を初めて記録するときは、テンプレートの既定(この構成でテーラリングした内容)との差を出す。
      // 記録の時点の緩みは、以後の乖離には出ないため。合否には使わない
      const firstRecord = enforcementBaselineNotes(prior, before?.digests ?? null);
      for (const f of firstRecord) console.log(`[注記] ${f.path} を初めて記録する。${f.matchesTemplate ? 'テンプレートの既定と一致する' : `テンプレートの既定との差: ${f.notes.join(' / ')}`}`);
      // 再導出すると緩める向きの差分になる値の案内。値は変えない。適用は採用者の記名だけ
      const relax = relaxationNotices(prior);
      for (const r of relax) console.log(`[案内] ${r}`);
      // 再導出すると厳しくなる差(未適用の厳格化)も示す。値は変えない
      const tighten = pendingTightenings(prior);
      for (const t of tighten) console.log(`[案内] ${t.text}`);
      const diff = [
        `取り込んだ準拠テンプレート: ${before?.commit ?? '記録なし'} → ${next.template.commit ?? '不明'}`,
        ...firstRecord.map((f) => `${f.path} を初めて記録した: ${f.matchesTemplate ? 'テンプレートの既定と一致' : `テンプレートの既定との差(${f.notes.join(' / ')})`}`),
        nDrift === null ? '強制層の要約値: 記録なし → 記録した' : `強制層の要約値の乖離(取り直す直前): 変わった ${driftPaths.changed.length} / 無くなった ${driftPaths.missing.length} / 増えた ${driftPaths.added.length}`,
        ...(kbSwitched ? [`知識ベースの生成元: ${kbBefore ?? '記録なし'} → ${kbAfter ?? '不明'}(${standardEdition(prior) ? `従う版 ${standardEdition(prior)} は変えない` : '従う作業中の版の切り替え'})`] : []),
        ...relax.map((r) => `案内(値は変えていない): ${r}`),
        ...tighten.map((t) => `案内(値は変えていない): ${t.text}`),
      ];
      next.changeLog = [
        ...(prior.changeLog ?? []),
        changeLogEntry({
          kind: 'intake',
          date: day,
          summary: change.summary,
          result: nDrift === 0 && !kbSwitched && before?.commit === next.template.commit ? 'no-change' : 'changed',
          diff,
          decidedBy: change.decidedBy,
          reason: change.reason,
          intake: { commitBefore: before?.commit ?? null, commitAfter: next.template.commit, kbCommitBefore: kbBefore, kbCommitAfter: kbAfter, drift: driftPaths, ...(firstRecord.length ? { firstRecord } : {}) },
        }),
      ];
      sealChangeLog(next);
      if (dryRun) {
        console.log(JSON.stringify(next, null, 2));
        console.log('--dry-run のため、構成は書き換えていません');
        process.exit(0);
      }
      fs.writeFileSync(path.join(ROOT, 'process.config.json'), JSON.stringify(next, null, 2) + '\n', 'utf8');
      console.log(`wrote process.config.json(取り込んだ準拠テンプレート ${next.template.commit ?? '不明'}。強制層のファイル ${Object.keys(next.template.digests).length} 件の要約値を記録し直した)`);
      for (const l of diff) console.log(`  - ${l}`);
      if (driftPaths && nDrift) console.log(`  取り直す直前に記録と違ったパス: ${[...driftPaths.changed, ...driftPaths.missing, ...driftPaths.added].join(', ')}`);
      console.log('取り込みは強制層の変更です。PR は AI維持管理者(人)が承認します(state:needs-platform)');
      process.exit(0);
    }

    // 席の責任者の交代の後、その席の委任を新任者が引き継ぐ(第3章 3.13.3 / 3.4.2)。1つの入力で、
    // 適合性確認の承認し直し、その席の規則の決定の記名のし直し、委任への復帰を、新任者の記名と理由で受け付ける
    if (change.takeover !== undefined) {
      const role = change.takeover;
      const seat = (prior.seats ?? []).find((s) => s.role === role);
      const holder = seat?.accountable ?? null;
      const why = [];
      if (change.seats?.[role]?.accountable !== undefined) {
        why.push(`takeover と、同じ席の責任者の変更(seats.${role}.accountable)は同時に出せません。任命は D-0 表1 の決定者の記名で先に反映し、引き継ぎは新任者の記名で別の変化点として出します`);
      }
      if (!holder) why.push(`${seat?.name ?? role} の責任者が未記入です。先に責任者を任命します`);
      else if (!(change.decidedBy && change.reason)) why.push(`引き継ぎには、${seat.name} の席の責任者(${personName(prior, holder)})の記名(decidedBy)と理由(reason)が要ります`);
      else if (personKey(prior, change.decidedBy) !== personKey(prior, holder)) {
        why.push(`引き継ぎを記名できるのは、${seat.name} の席の責任者(${personName(prior, holder)})だけです("${change.decidedBy}" は該当しません)`);
      }
      if (why.length) reject('引き継ぎ(takeover)を受け付けられません', why);
      const rules = (change.delegation?.rules ?? prior.delegation?.rules ?? []).map((r) =>
        r.seat === role && personKey(prior, r.decidedBy) !== personKey(prior, holder)
          ? { ...r, decidedBy: change.decidedBy, decidedAt: day, reason: change.reason, priorDecision: { decidedBy: r.decidedBy, decidedAt: r.decidedAt ?? null } }
          : r
      );
      change.delegation = { ...(change.delegation ?? {}), rules };
      const input = { ...(change.seats?.[role] ?? {}) };
      if (seat.qualification && personKey(prior, seat.qualification.approvedBy) !== personKey(prior, holder) && input.qualification === undefined) {
        input.qualification = { approvedBy: change.decidedBy };
      }
      if (seat.delegable && rules.some((r) => r.seat === role) && input.mode === undefined) input.mode = 'delegated';
      change.seats = { ...(change.seats ?? {}), [role]: input };
    }
  }

  const answers = change ? { ...prior.answers, ...(change.answers ?? {}) } : readAnswers(argv);
  // 初期化の問い(担い手の名義。IMPL-0428)。回答の設問の一覧(知識ベース)には無いため、answers から外して読む
  let initPerformerAccount;
  if (!change) {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(argv[argv.indexOf('--answers') + 1], 'utf8'));
    } catch {
      raw = null;
    }
    initPerformerAccount = initPerformerAccountOf(raw);
    delete answers.performerAccount;
    if (prior && initPerformerAccount !== undefined) reject('performerAccount(担い手の名義)は初期化でだけ回答から読みます。設定済みの構成では /process-change(種別 performer)で変えます');
    const pab = initPerformerAccountProblems(initPerformerAccount);
    if (pab.length) reject('担い手の名義の回答を受け付けられません', pab);
  }
  if (!change) {
    // 初期化と再生成の回答も、知識ベースの設問と選択肢で確かめる
    const bad = [];
    for (const [qid, oid] of Object.entries(answers)) {
      const q = KB.questions.find((x) => x.id === qid);
      if (!q) continue;
      if (!q.options.some((o) => o.id === oid)) bad.push(`${qid} の値 "${oid}" は不正です。${q.options.map((o) => o.id).join(' / ')} のいずれかにしてください`);
    }
    if (bad.length) reject('回答を受け付けられません', bad);
  }

  // 表示条件を満たさない質問への回答は落とす(engine と同じ扱い)
  const visible = new Set(visibleQuestions(KB.questions, answers).map((q) => q.id));
  for (const k of Object.keys(answers)) if (k !== 'q-product-type' && !visible.has(k)) delete answers[k];

  // --- 個別の値(アダプタ、CI の下限、変更規模の上限、強制層の緩和設定、配布先、調達先) ---
  // 設定済みの構成の値は、再生成で失わない。変えるときは、種別 settings の変化点による。
  // 初期化では、雛形の CI の値(較正されていない初期値)を引き継がない。標準の導出値を使う
  const S = change?.kind === 'settings' && isObject(change.settings) ? change.settings : {};
  {
    const bad = [];
    const unknown = Object.keys(S).filter((k) => !['stack', 'projectId', 'profileName', 'ci', 'task', 'guard', 'platform', 'reviewSourcing', 'riskFloor', 'decisionRules', 'choiceReviewExclusions', 'claudeMd', 'selfTest', 'dependencies', 'observationWindow', 'reworkBaseline', 'detection', 'reviewQueue'].includes(k));
    if (unknown.length) bad.push(`settings に書けない欄があります(${unknown.join(', ')})`);
    if (S.stack !== undefined && !fs.existsSync(path.join(ROOT, 'adapters', `${S.stack}.json`))) bad.push(`settings.stack "${S.stack}" に対応する adapters/${S.stack}.json がありません`);
    const posInt = (v) => Number.isInteger(v) && v > 0;
    const strList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim());
    // 区分の下限の規則(標準 第3章 3.8.1「区分の下限と確定者」)。{ rules: [{ id, paths: [glob], floor: 'R1' | 'R2', kinds?, why }] }
    if (S.riskFloor !== undefined && S.riskFloor !== null) {
      if (!isObject(S.riskFloor) || !Array.isArray(S.riskFloor.rules)) bad.push('settings.riskFloor は { "rules": [{ "id": "<ID>", "paths": ["<glob>"], "floor": "R1" | "R2", "why": "<理由>" }] } で書きます。設定を消すときは null です');
      else {
        const ids = new Set();
        for (const [i, r] of S.riskFloor.rules.entries()) {
          if (!isObject(r) || typeof r.id !== 'string' || !r.id.trim()) bad.push(`settings.riskFloor.rules[${i}].id を書きます`);
          else if (ids.has(r.id)) bad.push(`settings.riskFloor.rules の id "${r.id}" が重複しています`);
          else ids.add(r.id);
          if (!['R1', 'R2'].includes(r?.floor)) bad.push(`settings.riskFloor.rules[${i}].floor は "R1" か "R2" です(規則に当たらない変更の下限は R3)`);
          if (!strList(r?.paths)) bad.push(`settings.riskFloor.rules[${i}].paths はパスの glob の配列で書きます`);
          if (r?.kinds !== undefined && !(Array.isArray(r.kinds) && r.kinds.every((k) => ['add', 'modify', 'delete', 'rename'].includes(k)))) {
            bad.push(`settings.riskFloor.rules[${i}].kinds は "add" / "modify" / "delete" / "rename" の配列で書きます`);
          }
          if (typeof r?.why !== 'string' || !r.why.trim()) bad.push(`settings.riskFloor.rules[${i}].why(この下限を置く理由)を書きます`);
        }
      }
    }
    // 判断記録の要否の規則(標準 第2章 2.6「判断記録の要否の規則」)。{ rules: [{ id, paths: [glob], kinds?, why }] }
    if (S.decisionRules !== undefined && S.decisionRules !== null) {
      if (!isObject(S.decisionRules) || !Array.isArray(S.decisionRules.rules)) bad.push('settings.decisionRules は { "rules": [{ "id": "<ID>", "paths": ["<glob>"], "why": "<理由>" }] } で書きます。設定を消すときは null です');
      else {
        const ids = new Set();
        for (const [i, r] of S.decisionRules.rules.entries()) {
          if (!isObject(r) || typeof r.id !== 'string' || !r.id.trim()) bad.push(`settings.decisionRules.rules[${i}].id を書きます`);
          else if (ids.has(r.id)) bad.push(`settings.decisionRules.rules の id "${r.id}" が重複しています`);
          else ids.add(r.id);
          if (!strList(r?.paths)) bad.push(`settings.decisionRules.rules[${i}].paths はパスの glob の配列で書きます`);
          if (r?.kinds !== undefined && !(Array.isArray(r.kinds) && r.kinds.every((k) => ['add', 'modify', 'delete', 'rename'].includes(k)))) {
            bad.push(`settings.decisionRules.rules[${i}].kinds は "add" / "modify" / "delete" / "rename" の配列で書きます`);
          }
          if (typeof r?.why !== 'string' || !r.why.trim()) bad.push(`settings.decisionRules.rules[${i}].why(判断記録を要する理由)を書きます`);
        }
      }
    }
    // 記録された作業上の選択と理由を、確定の場で読む対象から外す規則(標準 第5章 5.5.1)。{ rules: [{ id, paths: [glob], kinds?, why }] }。
    // 条件はパスと変更種別だけ。記録の中身・担い手の申告を条件にする欄は受け付けない(未知の欄は拒否する)
    if (S.choiceReviewExclusions !== undefined && S.choiceReviewExclusions !== null) {
      const X = S.choiceReviewExclusions;
      if (!isObject(X) || !Array.isArray(X.rules)) bad.push('settings.choiceReviewExclusions は { "rules": [{ "id": "<ID>", "paths": ["<glob>"], "why": "<理由>" }] } で書きます。設定を消すときは null です');
      else {
        const unknownTop = Object.keys(X).filter((k) => k !== 'rules');
        if (unknownTop.length) bad.push(`settings.choiceReviewExclusions に書けない欄があります(${unknownTop.join(', ')})。条件はパス(paths)と変更種別(kinds)だけです`);
        const ids = new Set();
        for (const [i, r] of X.rules.entries()) {
          if (!isObject(r) || typeof r.id !== 'string' || !r.id.trim()) bad.push(`settings.choiceReviewExclusions.rules[${i}].id を書きます`);
          else if (ids.has(r.id)) bad.push(`settings.choiceReviewExclusions.rules の id "${r.id}" が重複しています`);
          else ids.add(r.id);
          if (isObject(r)) {
            const unknownKeys = Object.keys(r).filter((k) => !['id', 'paths', 'kinds', 'why'].includes(k));
            if (unknownKeys.length) bad.push(`settings.choiceReviewExclusions.rules[${i}] に書けない欄があります(${unknownKeys.join(', ')})。条件はパス(paths)と変更種別(kinds)だけで、記録の中身や担い手の申告は条件にできません`);
          }
          if (!strList(r?.paths) || !r.paths.length) bad.push(`settings.choiceReviewExclusions.rules[${i}].paths はパスの glob の配列(1 件以上)で書きます`);
          if (r?.kinds !== undefined && !(Array.isArray(r.kinds) && r.kinds.length && r.kinds.every((k) => ['add', 'modify', 'delete', 'rename'].includes(k)))) {
            bad.push(`settings.choiceReviewExclusions.rules[${i}].kinds は "add" / "modify" / "delete" / "rename" の配列で書きます`);
          }
          if (typeof r?.why !== 'string' || !r.why.trim()) bad.push(`settings.choiceReviewExclusions.rules[${i}].why(読む対象から外す理由)を書きます`);
        }
      }
    }
    // 依存先の欄(標準 第3章 3.12.11 の要求事項2)。[{ provider, models?: [], noticePeriod, data }]
    if (S.dependencies !== undefined && S.dependencies !== null) {
      if (!Array.isArray(S.dependencies)) bad.push('settings.dependencies は [{ "provider": "<提供者>", "models": ["<モデル>"], "noticePeriod": "<通知の期間と確かめた契約の条項>", "data": "<渡すデータの種別と保持の条件>" }] で書きます');
      else {
        for (const [i, d] of S.dependencies.entries()) {
          if (!isObject(d) || typeof d.provider !== 'string' || !d.provider.trim()) bad.push(`settings.dependencies[${i}].provider を書きます`);
          if (d?.models !== undefined && !strList(d.models)) bad.push(`settings.dependencies[${i}].models は文字列の配列で書きます`);
          for (const k of ['noticePeriod', 'data']) if (d?.[k] !== undefined && typeof d[k] !== 'string') bad.push(`settings.dependencies[${i}].${k} は文字列で書きます(空欄の欄は単一障害点の候補として出る)`);
        }
      }
    }
    // 観測の窓(標準 第5章 5.4.6)。{ "months": <整数。下限 1> }。最小標本数の欄は持たない(下げられない・上げる必要の実証が無い)。
    // 値を変えるときは、向きを問わず決定した者の記名(AI の名義でない)と理由(変化点の decidedBy・reason)を要する。長くしても短くしても同じ
    if (S.observationWindow !== undefined) {
      const W = S.observationWindow;
      if (!isObject(W)) bad.push('settings.observationWindow は { "months": <整数。1 以上> } で書きます');
      else {
        const extra = Object.keys(W).filter((k) => k !== 'months');
        if (extra.length) bad.push(`settings.observationWindow に書けない欄があります(${extra.join(', ')})。書けるのは months だけです。最小標本数は settings.detection.minSample に書きます`);
        if (!Number.isInteger(W.months) || W.months < 1) bad.push('settings.observationWindow.months は 1 以上の整数で書きます(月で数える構造の下限です。長くすることも短くすることも、決定した者と理由を記録して受け付けます)');
        else if (W.months !== (prior?.observationWindow?.months ?? null)) {
          if (!(typeof change?.decidedBy === 'string' && change.decidedBy.trim() && typeof change?.reason === 'string' && change.reason.trim())) {
            bad.push('観測の窓の値を変えるには、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます。向き(長くする・短くする)を問わず要ります');
          } else if (aiNameReason(change.decidedBy, { account: true })) {
            bad.push(`決定した者 "${change.decidedBy}" は ${aiNameReason(change.decidedBy, { account: true })}。観測の窓の決定は人が記名します`);
          }
        }
      }
    }
    // 検知・知らせを起動する値(最小標本数・同時保有の上限)。標準は一律の既定値を課さず、採用者が自社の過去のトラブルとプロダクトの特性に合わせて定める。
    // { "detection": { "minSample": <1 以上の整数。外すときは null> } }、{ "reviewQueue": { "loadLimit": <1 以上の整数。外すときは null> } }。
    // 値を変える(新しく置く・変える・外す)ときは、向きを問わず決定した者の記名(AI の名義でない)と理由を要する
    for (const [group, field, label] of [['detection', 'minSample', '最小標本数'], ['reviewQueue', 'loadLimit', '同時保有の上限']]) {
      if (S[group] === undefined) continue;
      const G = S[group];
      if (!isObject(G)) { bad.push(`settings.${group} は { "${field}": <1 以上の整数。外すときは null> } で書きます`); continue; }
      const extra = Object.keys(G).filter((k) => k !== field);
      if (extra.length) bad.push(`settings.${group} に書けない欄があります(${extra.join(', ')})。書けるのは ${field} だけです`);
      const v = G[field];
      if (!(v === null || (Number.isInteger(v) && v >= 1))) { bad.push(`settings.${group}.${field}(${label})は 1 以上の整数(外すときは null)で書きます。既定値はありません。自社の過去のトラブルとプロダクトの特性に合わせて決めます`); continue; }
      if (v !== definedValue(prior?.[group]?.[field])) {
        if (!(typeof change?.decidedBy === 'string' && change.decidedBy.trim() && typeof change?.reason === 'string' && change.reason.trim())) bad.push(`${label}を変えるには、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます`);
        else if (aiNameReason(change.decidedBy, { account: true })) bad.push(`決定した者 "${change.decidedBy}" は ${aiNameReason(change.decidedBy, { account: true })}。${label}の決定は人が記名します`);
      }
    }
    // 手戻り率の基準値(標準 第5章 5.4.6)。{ "percent": <0〜100 の数値>, "method": "pre-measurement" | "measured" }、外すときは { "percent": null }。既定値を置かない。
    // 値を置く記録は決め方 method を必須にする(IMPL-1006)。値を変える(新しく置く・上げる・下げる・外す)、または決め方だけを改める(値は同じ)ときは、
    // 向きを問わず決定した者の記名(AI の名義でない)と理由を要する。上げる・新しく置くのは緩める向き、決め方だけの変化は向きなし
    if (S.reworkBaseline !== undefined) {
      const B = S.reworkBaseline;
      if (!isObject(B)) bad.push('settings.reworkBaseline は { "percent": <0〜100 の数値。外すときは null>, "method": "pre-measurement" か "measured" } で書きます');
      else {
        const extra = Object.keys(B).filter((k) => !['percent', 'method'].includes(k));
        if (extra.length) bad.push(`settings.reworkBaseline に書けない欄があります(${extra.join(', ')})。書けるのは percent と method だけです`);
        const pctOk = B.percent === null || (typeof B.percent === 'number' && Number.isFinite(B.percent) && B.percent >= 0 && B.percent <= 100);
        if (!pctOk) bad.push('settings.reworkBaseline.percent は 0〜100 の数値(基準値を外すときは null)で書きます。既定値はありません');
        else {
          // 決め方: 値を置く記録では必須(列挙の値)。値を外す記録では持たない
          if (B.percent === null) {
            if (B.method !== undefined) bad.push('settings.reworkBaseline.method は、基準値を外す(percent が null の)記録では書きません。決め方は値を置く記録に付けます');
          } else if (!REWORK_BASELINE_METHODS.includes(B.method)) {
            bad.push(`settings.reworkBaseline.method は "pre-measurement"(実測前の組織の値)か "measured"(実測から)で書きます。基準値を置く記録では必須です`);
          }
        }
        if (pctOk && (B.percent !== (prior?.reworkBaseline?.percent ?? null) || (B.percent !== null && REWORK_BASELINE_METHODS.includes(B.method) && B.method !== baselineMethodOf(prior)))) {
          if (!(typeof change?.decidedBy === 'string' && change.decidedBy.trim() && typeof change?.reason === 'string' && change.reason.trim())) {
            bad.push('手戻り率の基準値(または決め方だけ)を変えるには、決定した者(decidedBy。記名の自然人)と理由(reason)を書きます。向き(上げる・下げる・外す)を問わず要ります');
          } else if (aiNameReason(change.decidedBy, { account: true })) {
            bad.push(`決定した者 "${change.decidedBy}" は ${aiNameReason(change.decidedBy, { account: true })}。手戻り率の基準値の決定は人が記名します`);
          }
        }
      }
    }
    if (S.ci !== undefined && !isObject(S.ci)) bad.push('settings.ci はオブジェクトで書きます');
    if (S.ci?.coverageThreshold !== undefined && S.ci.coverageThreshold !== 'derived' && !(typeof S.ci.coverageThreshold === 'number' && S.ci.coverageThreshold >= 0 && S.ci.coverageThreshold <= 100)) {
      bad.push('settings.ci.coverageThreshold は 0〜100 の数値(較正した値)か、"derived"(標準の導出値へ戻す)で書きます');
    }
    // G-5 の段 mutation の閾値(附属書F F.6)。既定値は置かない。値が無ければ書かない
    if (S.ci?.mutationThreshold !== undefined && !(typeof S.ci.mutationThreshold === 'number' && Number.isFinite(S.ci.mutationThreshold) && S.ci.mutationThreshold >= 0 && S.ci.mutationThreshold <= 100)) {
      bad.push('settings.ci.mutationThreshold は 0〜100 の数値で書きます(既定値はありません。既存コードの実測から較正した値を、G-1 で定めて入れます)');
    }
    for (const k of ['failOnSeverity', 'allowedLicenses']) if (S.ci?.[k] !== undefined && !strList(S.ci[k])) bad.push(`settings.ci.${k} は文字列の配列で書きます`);
    if (S.ci?.provisionalLicenses !== undefined) bad.push(...provisionalLicenseProblems({ ci: { provisionalLicenses: S.ci.provisionalLicenses } }).map((p) => `settings.${p}`));
    if (S.ci?.coverageScope !== undefined && !['changed', 'whole'].includes(S.ci.coverageScope)) bad.push('settings.ci.coverageScope は "changed"(変更で加えた・変えたコード)か "whole"(全体)で書きます');
    if (S.task !== undefined && !isObject(S.task)) bad.push('settings.task はオブジェクトで書きます');
    for (const k of ['maxChangedLines', 'maxChangedFiles']) {
      if (S.task?.[k] !== undefined && !posInt(S.task[k])) bad.push(`settings.task.${k} は正の整数で書きます(null は読みません。置き換えないときは書かずに、既定値で判定します)`);
    }
    if (S.task?.selfHealMaxIterations !== undefined && !posInt(S.task.selfHealMaxIterations)) bad.push('settings.task.selfHealMaxIterations は正の整数で書きます');
    if (S.task?.selfHealNoProgressLimit !== undefined && !posInt(S.task.selfHealNoProgressLimit)) bad.push('settings.task.selfHealNoProgressLimit は正の整数で書きます');
    if (S.task?.nonProductPaths !== undefined && !strList(S.task.nonProductPaths)) bad.push('settings.task.nonProductPaths は文字列(glob)の配列で書きます');
    if (S.task?.assurance !== undefined) bad.push('settings.task.assurance(水準の宣言)は読みません。書かずに、基準値は正の整数(settings.task.maxChangedLines・maxChangedFiles)で置き換えます');
    if (S.selfTest !== undefined && !isObject(S.selfTest)) bad.push('settings.selfTest はオブジェクトで書きます');
    if (S.selfTest?.run !== undefined && !['scoped', 'always'].includes(S.selfTest.run)) bad.push('settings.selfTest.run は "scoped"(既定。更新の取り込みと、試験が読むファイルへの変更だけ走る)か "always"(PR のたびに走る)で書きます');
    if (S.claudeMd !== undefined && !isObject(S.claudeMd)) bad.push('settings.claudeMd はオブジェクトで書きます');
    if (S.claudeMd?.residentCheck !== undefined && !['floor', 'all'].includes(S.claudeMd.residentCheck)) bad.push('settings.claudeMd.residentCheck は "floor"(既定。見出しと、[機械] の印の無い下限の規則の核だけを照らす)か "all"(全規則の核を照らす)で書きます');
    if (S.guard !== undefined && S.guard !== null) {
      if (!isObject(S.guard) || typeof S.guard.enabled !== 'boolean') bad.push('settings.guard は { "enabled": true / false, "reviewBy": "YYYY-MM-DD", "reason": "<理由>" } で書きます。設定を消すときは null です');
      else if (S.guard.enabled === false && !(isDay(S.guard.reviewBy) && S.guard.reason)) {
        bad.push('強制層を緩和する(guard.enabled: false)ときは、期限(reviewBy。YYYY-MM-DD)と理由(reason)を書きます');
      }
      // AI の担い手のマージ(gh pr merge)を許すかどうか。既定は許さない(process-compass #495)
      if (isObject(S.guard) && S.guard.performerMerge !== undefined && typeof S.guard.performerMerge !== 'boolean') {
        bad.push('settings.guard.performerMerge は true(AI の担い手が gh pr merge を実行してよい)か false(既定。実行しない)で書きます');
      }
      // 人が質問への回答で行った判定を、AI の担い手が判定記録(コメントのレビュー・records の様式)へ写すことを許すかどうか。既定は許さない(process-compass #497)
      if (isObject(S.guard) && S.guard.performerRecord !== undefined && typeof S.guard.performerRecord !== 'boolean') {
        bad.push('settings.guard.performerRecord は true(AI の担い手が、人の判定をコメントのレビューと records の様式へ写してよい)か false(既定。写さない)で書きます');
      }
    }
    if (S.platform !== undefined && !isObject(S.platform)) bad.push('settings.platform はオブジェクトで書きます');
    if (S.reviewSourcing !== undefined && !isObject(S.reviewSourcing)) bad.push('settings.reviewSourcing は { "<ゲート>": "<調達先>" } で書きます');
    for (const [gate, v] of Object.entries(isObject(S.reviewSourcing) ? S.reviewSourcing : {})) {
      if (!(prior?.unmet ?? []).some((u) => u.gate === gate)) bad.push(`settings.reviewSourcing の ${gate} は、未達のゲートにありません`);
      // AI の確認は検出の層であり、未達を埋めない。AI を示す調達先を受け付けない
      else if (v != null && aiNameReason(v, { account: true })) {
        bad.push(`調達先 "${v}" は ${aiNameReason(v, { account: true })}。確認者は、作成を指示した本人以外の人に限ります。AI の確認は未達を埋めません`);
      }
    }
    if (bad.length) reject('個別の値の入力を受け付けられません', bad);
  }
  const kept = prior ?? {};
  const guardNow = S.guard !== undefined ? (S.guard ?? undefined) : (existing?.guard ?? undefined);
  const platformNow = { ...(existing?.platform ?? {}), ...(S.platform ?? {}) };
  const ciNow = { ...(kept.ci ?? {}), ...(S.ci ?? {}) };
  const taskNow = { ...(kept.task ?? {}), ...(S.task ?? {}) };
  const claudeMdNow = { ...(kept.claudeMd ?? {}), ...(S.claudeMd ?? {}) };
  const selfTestNow = { ...(kept.selfTest ?? {}), ...(S.selfTest ?? {}) };

  // 席の記入・委任の規則・変化点の記録は、再生成で失わない。変化点の指定があれば上書きする
  const seatsInput = (prior?.seats ?? buildSeats()).map((s) => ({ ...s, ...(change?.seats?.[s.role] ?? {}) }));
  // 初期化の名義の回答を、人確定に限らない席(AI の担い手を置ける席)へ書く。まだ決めていない・回答が無い場合は書かない(未申告)
  if (!prior && !change && isObject(initPerformerAccount)) {
    for (const s of seatsInput) if (s.modeCeiling !== 'human') s.performerAccount = JSON.parse(JSON.stringify(initPerformerAccount));
  }
  const delegationInput = { ...(prior?.delegation ?? {}), ...(change?.delegation ?? {}) };
  const peopleInput = change?.people ?? prior?.people ?? [];
  const governanceInput = { ...(prior?.governance ?? {}), ...(change?.governance ?? {}) };
  // この変化点の記録のうち、氏名の確認に関わる部分(記名者と確認の対象)。1回だけ作り、類A の検査(付与される者の前提条件)の
  // 評価と、変化点の記録の書き出しの両方に使う。類B の検査(記名・承認する者の資格)は、
  // この記録を足さない変化点の前の構成で照らす
  const thisRecord = change
    ? {
        decidedBy: change.decidedBy ?? null,
        // 名簿に既にある確認の旨は、この変化点の記名者の記名で数えられなければ載せない
        nameConfirmations: pendingNameConfirmations(prior, { people: peopleInput }, { decidedBy: change.decidedBy ?? null }).map(({ id }) => ({ id })),
      }
    : null;
  // 本人以外の確認(この変化点の記名者の記名で、本人以外の記名として数える確認)。この確認を記録する変化点に限り、既存の記録の
  // 記名者を、その確認を数えた後の構成で照らす。この変化点の日付の照合であり、既存の記録は書き換えない
  const signerKeyNow = change?.decidedBy ? personKey({ people: peopleInput }, change.decidedBy) : null;
  const laterIds = thisRecord && signerKeyNow
    ? thisRecord.nameConfirmations.filter(({ id }) => id !== signerKeyNow && nameConfirmationCount({ people: peopleInput }, id, change.decidedBy) === 'other')
    : [];
  const laterConfirmation = laterIds.length ? { decidedBy: change.decidedBy, date: day, nameConfirmations: laterIds } : null;
  const logWithThis = (log) => [...(Array.isArray(log) ? log : []), ...(thisRecord ? [thisRecord] : [])];
  // 確認待ちの氏名(AR-2)。この変化点の評価に限り、前の名簿で効いていた本人の自己申告の確認を効かせる。構成へは書かない
  const awaiting = change && prior ? awaitingSelfConfirmations(prior, { people: peopleInput }) : [];
  const withAwaiting = (c) => (awaiting.length ? { ...c, nameConfirmPending: awaiting } : c);
  const priorSeat = Object.fromEntries((prior?.seats ?? []).map((s) => [s.role, s]));

  // 委任の規則の承認。追加・拡大した規則と、承認待ちの規則へ、今回の承認者を記録する。
  // 範囲を変えない規則と、狭めた規則は、既存の承認を引き継ぐ。承認は規則の入力からは受け取らない
  //
  // AI維持管理者の席の責任者が交代した場合、前任者が承認した規則は承認待ちへ戻る(第5章 5.5.7)。
  // 新しい責任者は ruleApprovedBy で承認し直せる。規則を消して足し直すことを要求しない。
  // 承認済みの規則の範囲を広げた場合、承認済みの範囲は有効なまま残し、広げた部分だけを承認待ちに
  // する(pendingChange。承認が入った変化点で規則へ反映する。K40 の趣旨)
  const approvedNow = [];
  // 承認待ちに戻った規則(AI維持管理者の交代)と、広げた部分を承認待ちとして保持した規則
  const approvalReturned = [];
  const widenHeld = [];
  // 承認により、保持していた範囲の拡大を反映した規則(決定者は拡大を宣言した者)
  const widenApplied = [];
  if (change) {
    const priorRules = Object.fromEntries((prior?.delegation?.rules ?? []).map((r) => [r.id, r]));
    const ctxAfter = { people: change.people ?? prior.people ?? [], seats: (prior.seats ?? []).map((s) => ({ ...s, ...(change.seats?.[s.role] ?? {}) })) };
    const maintainerKey = personKey(ctxAfter, ctxAfter.seats.find((s) => s.role === RULE_APPROVER_SEAT)?.accountable);
    const approvalValid = (p) => Boolean(p?.approvedBy) && personKey(ctxAfter, p.approvedBy) === maintainerKey;
    // 規則の入力に書いた承認の欄は使わない(承認は ruleApprovedBy だけから受け取る)
    const strip = ({ approvedBy, approvedAt, pendingChange, lapsedApproval, ...rest }) => rest;
    delegationInput.rules = (delegationInput.rules ?? []).map((input) => {
      const r = strip(input);
      const p = priorRules[r.id];
      const approveNow = (rule) => {
        approvedNow.push(rule.id);
        return { ...rule, approvedBy: change.ruleApprovedBy, approvedAt: day };
      };
      if (!p) return change.ruleApprovedBy ? approveNow(r) : { ...r, approvedBy: null, approvedAt: null };
      const base = strip(p);
      const way = ruleChangeDirection(base, r);
      if (way === 'widen') {
        if (change.ruleApprovedBy) return approveNow(r);
        if (approvalValid(p)) {
          // 承認済みの範囲(変更前の規則)を有効なまま残し、広げた部分を承認待ちとして保持する
          widenHeld.push(r.id);
          return { ...base, approvedBy: p.approvedBy, approvedAt: p.approvedAt ?? null, pendingChange: { ...r, at: day } };
        }
        return { ...r, approvedBy: null, approvedAt: null };
      }
      // 範囲を変えない入力で、保持している拡大がある場合。承認が入れば、拡大を反映する
      const held = way === 'same' && p.pendingChange ? p.pendingChange : null;
      if (held && change.ruleApprovedBy) {
        const { at, ...widened } = held;
        widenApplied.push({ id: r.id, seat: widened.seat, decidedBy: widened.decidedBy, reason: widened.reason, at });
        return approveNow(widened);
      }
      const keepHeld = held ? { pendingChange: held } : {};
      if (approvalValid(p)) return { ...r, approvedBy: p.approvedBy, approvedAt: p.approvedAt ?? null, ...keepHeld };
      if (change.ruleApprovedBy) return { ...approveNow(r), ...keepHeld };
      if (p.approvedBy) {
        // 承認した AI維持管理者が交代した。承認待ちへ戻し、前任者の承認を記録として残す
        approvalReturned.push(r.id);
        return { ...r, approvedBy: null, approvedAt: null, lapsedApproval: { approvedBy: p.approvedBy, approvedAt: p.approvedAt ?? null, at: day }, ...keepHeld };
      }
      return { ...r, approvedBy: null, approvedAt: null, ...(p.lapsedApproval ? { lapsedApproval: p.lapsedApproval } : {}), ...keepHeld };
    });
  }

  // 適合性確認を承認した席の責任者が交代した(離脱を含む)とき、承認は新しい責任者へ引き継がれない。
  // 失効するのは承認であり、担い手の識別が変わっていなければ、確認の記録(事例と結果)は有効なまま残る。
  // 離脱の変化点を止めず、承認し直すまで席を協働へ下げる(厳しくする向き。即時。第3章 3.13.3 / 第5章 5.5.7)
  const APPROVAL_LAPSED = '適合性確認の承認者が交代したため、承認が失効(記録は有効。新しい責任者の承認を要する)';
  const lapsedNow = [];
  // 新しい責任者が承認し直した席
  const reapproved = [];
  // 担い手の識別の変更と同時に出された再確認のうち、受け付けないもの
  const invalidRequal = [];
  // 担い手の識別が変わったため、委任を協働へ下げた席
  const performerDown = [];
  // 承認待ちのあいだ保持していた委任の宣言。規則の承認が入った変化点で有効にする
  const intentTried = {};
  const intentDropped = [];
  if (change) {
    const ctxNow = { people: peopleInput, seats: seatsInput, governance: governanceInput };
    const signed = Boolean(change.decidedBy && change.reason);
    for (const s of seatsInput) {
      const input = change.seats?.[s.role] ?? {};
      const p = priorSeat[s.role];
      const iq = input.qualification;
      const performerChanged = Boolean(p?.performer) && performerKey(p.performer) !== performerKey(s.performer);

      // 席の責任者本人の力量の確認の記録(3.4.3 要求事項1)。記録は人に属する。責任者が替わり、新しい記録が
      // 同じ変化点に無ければ、前任の記録を引き継がない(確認を経ない任命)。記録を書くときは、誰の記録かを person に残す
      const holderChanged = personKey(ctxNow, p?.accountable ?? null) !== personKey(ctxNow, s.accountable ?? null);
      if (input.competence !== undefined) {
        s.competence = input.competence === null || !s.accountable ? null : { ...input.competence, person: personName(ctxNow, s.accountable) };
      } else if (s.competence && (holderChanged || !s.accountable)) {
        s.competence = null;
      }
      // 書面の合意(3.5 の(イ))も人に属する。責任者が替わり、新しい合意が同じ変化点に無ければ引き継がない
      if (input.agreement === null || (input.agreement === undefined && s.agreement && (holderChanged || !s.accountable))) delete s.agreement;

      // 承認し直し。approvedBy だけを書いた入力は、既存の確認の記録へ、新しい承認者を書く。確認の再実施は要しない
      if (isReapproval(iq)) {
        if (!p?.qualification) reject(`${s.name}: 承認し直す適合性確認の記録がありません。確認の記録の全体を seats.${s.role}.qualification へ書いてください`);
        const { lapsed, ...record } = p.qualification;
        s.qualification = { ...record, approvedBy: iq.approvedBy, approvedAt: day };
        reapproved.push(s.role);
      }
      if (isConditionsOnly(iq)) {
        if (!p?.qualification) reject(`${s.name}: 条件2〜5 の確認を足す適合性確認の記録がありません。確認の記録の全体を seats.${s.role}.qualification へ書いてください`);
        s.qualification = { ...p.qualification, conditions: { ...iq.conditions } };
      }
      const q = s.qualification;
      if (q && !q.lapsed && !('qualification' in input) && q.approvedBy && personKey(ctxNow, q.approvedBy) !== personKey(ctxNow, s.accountable)) {
        s.qualification = { ...q, lapsed: { reason: APPROVAL_LAPSED, at: day } };
        lapsedNow.push(s.name);
      }

      // 承認待ちの宣言(委任)。新しい宣言・引き下げ・担い手の識別の変更・決定した者の交代があれば、保持しない
      if (s.intent) {
        if (input.mode !== undefined) delete s.intent;
        else if (performerChanged) {
          intentDropped.push(`${s.name}: 担い手の識別が変わった`);
          delete s.intent;
        } else if (!allowedDeciders(ctxNow, s.role).has(personKey(ctxNow, s.intent.decidedBy))) {
          intentDropped.push(`${s.name}: 委任を宣言した者(${s.intent.decidedBy})が、この席の決定者でなくなった`);
          delete s.intent;
        } else if (s.mode !== 'delegated') {
          intentTried[s.role] = s.intent;
          s.mode = 'delegated';
        }
      }

      // 担い手を初めて宣言する席は、識別の変更ではない。宣言より前に済ませた確認を受け付ける
      if (!performerChanged) continue;
      // 識別の変更と同じ変化点で出された適合性確認を有効とするのは、次をすべて満たす場合に限る。
      //   1. 記録の担い手の欄が、新しい識別と一致する
      //   2. 旧い記録の使い回しでない(確認日が、旧い記録の確認日より後である)
      //   3. 実施者が AI維持管理者の席の責任者、承認者が当該の席の責任者である
      //   4. 当該の席の責任者が、新しい識別で委任を続ける決定として記名し、理由を書く
      // 1つでも欠ければ、協働へ下げる。新しい版を採用する前に確認を済ませておく運用は妨げない
      let requalified = false;
      if (isObject(iq) && !isReapproval(iq) && !isConditionsOnly(iq)) {
        const why = [];
        if (performerKey(iq.performer) !== performerKey(s.performer)) why.push('記録の担い手の欄(performer)が、新しい識別と一致しない');
        if (p.qualification?.confirmedAt && !(String(iq.confirmedAt) > String(p.qualification.confirmedAt))) {
          why.push(`確認日(${iq.confirmedAt})が、旧い記録の確認日(${p.qualification.confirmedAt})より後でない。旧い記録の使い回しは受け付けない`);
        }
        // 実施者・承認者に置かれる人の名義は類A(この変化点の記録を足した後の構成で照らす)
        const authority = qualificationAuthorityProblems(withAwaiting({ ...ctxNow, changeLog: logWithThis(prior?.changeLog) }), { ...s, qualification: iq });
        if (authority.length) why.push(authority[0]);
        if (why.length) {
          s.qualification = null;
          invalidRequal.push(`${s.name}: ${why.join('。')}`);
        } else requalified = true;
      }
      if (s.mode === 'delegated') {
        // 条件4 の記名は、当該の席の責任者に限る(D-0 表1 の決定者では足りない。第3章 3.4.2)
        const decider = signed && Boolean(s.accountable) && personKey(ctxNow, s.accountable) === personKey(ctxNow, change.decidedBy);
        if (!(requalified && decider)) {
          s.mode = 'collab';
          performerDown.push({
            name: s.name,
            why: !requalified
              ? '新しい識別に対する、有効な適合性確認の記録が無い'
              : !signed
                ? '新しい識別で委任を続ける決定の、記名と理由が無い'
                : `記名した者(${change.decidedBy})が、この席の責任者でない(条件4 の記名は当該の席の責任者に限る)`,
          });
        }
      }
    }
  }

  // 一時的な切り替えの間は担い手の識別が変わるため、委任を協働へ下げる(第3章 3.12.5)。
  // 切り替えが終わっても自動では戻さない。戻すときは緩める向きの手続による(第5章 5.5.7)
  const switchedDown = [];
  if (change?.kind === 'outage' && change.outage.switched) {
    const only = Array.isArray(change.outage.seats) ? new Set(change.outage.seats) : null;
    for (const s of seatsInput) {
      if (s.mode === 'delegated' && (!only || only.has(s.role))) {
        s.mode = 'collab';
        switchedDown.push(s.name);
      }
    }
  }

  // D-0 体制図の版。変化点を経ない再生成では、追随している版を進めない。版の追随は変化点の記録を伴う
  const d0Path = path.join(ROOT, D0_FILE);
  const d0InFile = readD0Version();
  if (d0InFile != null && !D0_VERSION_FORMAT.test(d0InFile)) {
    reject(`D-0 体制図(${D0_FILE})の版 "${d0InFile}" は、版の形式(N.N。例: 1.3)ではありません`, [
      'frontmatter の version を N.N の形式(半角数字。1.0.0・v1.1 は不可)へ改めてから、もう一度実行してください',
    ]);
  }
  const d0Version = change || !prior ? d0InFile : (prior.d0Version ?? null);

  // 既存の規則(この変化点で追加・変更・承認していない規則)。本人以外の確認による照合の対象
  const existingRuleIds = laterConfirmation
    ? new Set(
        (delegationInput.rules ?? [])
          .filter((r) => {
            const p = (prior?.delegation?.rules ?? []).find((x) => x?.id === r?.id);
            return p && !approvedNow.includes(r.id) && canonicalJsonOf(p) === canonicalJsonOf(r);
          })
          .map((r) => r.id)
      )
    : null;
  let built;
  try {
    built = buildConfig(answers, {
      stack: S.stack ?? (prior ? (prior.adapters?.stack ?? 'none') : arg(argv, '--stack', 'none')),
      projectId: S.projectId ?? (prior ? (prior.projectId ?? 'P-001') : arg(argv, '--project-id', 'P-001')),
      profileName: S.profileName !== undefined ? S.profileName : prior ? (prior.profileName ?? null) : arg(argv, '--profile-name', null),
      seats: seatsInput,
      delegation: delegationInput,
      people: peopleInput,
      governance: governanceInput,
      // 設定済みの構成では、最小体制を割っても拒否せず、出荷できない状態として反映する。初期化では拒否する
      reflectBelowMinimum: Boolean(prior),
      shipBlockedSince: prior?.shipBlocked?.since ?? change?.date ?? null,
      // 原因は、立った時点のものを保つ。1〜2名の体制のまま区分が上がった場合と、人数が減った場合を書き分ける
      shipBlockedCause: prior?.shipBlocked ? (prior.shipBlocked.cause ?? 'headcount') : prior?.answers?.['q-team-size'] === 'size-1-2' ? 'criticality' : 'headcount',
      d0Version,
      // 従う本標準の版。初期化では渡さない(知識ベースの版を書く)。設定済みの構成は前の値(欄が無ければ足さない)。
      // 種別 edition だけが切り替える(第1章 1.10.3)
      ...(prior ? { standard: change?.kind === 'edition' ? { edition: change.edition, since: day } : prior.standard } : {}),
      // 構成の形式の版と、取り込んだ準拠テンプレートの記録。初期化では現行の版と記録を書く。
      // 設定済みの構成は前の値を引き継ぐ(欄の無い旧い構成には足さない。要約値を保つ)。書き換えるのは種別 migrate だけ
      formatVersion: prior ? prior.formatVersion : FORMAT_VERSION,
      template: prior ? prior.template : templateRecord(templateCommit, ROOT, today),
      // 変化点を経ない再生成は、構成を変えない。生成日時も引き継ぐ
      generatedAt: prior && !change ? prior.generatedAt : undefined,
      changeLog: prior?.changeLog,
      // 席の責任者の名義(類A)を照らすための、この変化点の記録。構成へは書かない
      pendingRecord: thisRecord,
      laterConfirmation,
      existingRuleIds,
      nameConfirmPending: awaiting,
      reviewSourcing: { ...Object.fromEntries((prior?.unmet ?? []).map((u) => [u.gate, u.reviewSourcing])), ...(S.reviewSourcing ?? {}) },
      guard: guardNow,
      allowedLicenses: ciNow.allowedLicenses,
      provisionalLicenses: ciNow.provisionalLicenses,
      mutationThreshold: ciNow.mutationThreshold,
      // 下限の由来。種別 settings の数値は較正、"derived" は導出値へ戻す(緩める向きなら差分に出て記名を要する)
      coverageThreshold: S.ci?.coverageThreshold === 'derived' ? undefined : ciNow.coverageThreshold,
      coverageOrigin:
        S.ci?.coverageThreshold === 'derived' ? 'derived' : typeof S.ci?.coverageThreshold === 'number' ? 'calibrated' : kept.ci?.coverageOrigin,
      coverageBaseline:
        S.ci?.coverageThreshold === 'derived' ? undefined : typeof S.ci?.coverageThreshold === 'number' ? S.ci.coverageThreshold : kept.ci?.coverageBaseline,
      // 由来の欄の無い旧い構成へ欄を足すのは、変化点の記録を伴う生成に限る(変化点を経ない再生成は構成を変えない)
      recordCoverageOrigin: Boolean(change) || !prior,
      coverageScope: ciNow.coverageScope,
      // 変化点では、較正していない下限(導出値のまま)を、導出値の引き上げへ追随させる(由来の欄の無い旧い構成)
      coverageUncalibrated:
        Boolean(change) && S.ci?.coverageThreshold === undefined && kept.ci?.derivedCoverageThreshold != null && kept.ci.coverageThreshold === kept.ci.derivedCoverageThreshold,
      failOnSeverity: ciNow.failOnSeverity,
      maxChangedLines: taskNow.maxChangedLines,
      maxChangedFiles: taskNow.maxChangedFiles,
      selfHealMaxIterations: taskNow.selfHealMaxIterations,
      selfHealNoProgressLimit: taskNow.selfHealNoProgressLimit,
      nonProductPaths: taskNow.nonProductPaths,
      claudeMdResidentCheck: claudeMdNow.residentCheck,
      selfTestRun: selfTestNow.run,
      platformHost: platformNow.host,
      platformHostUrl: platformNow.hostUrl,
    });
  } catch (e) {
    console.error(`[エラー] ${e.message}`);
    for (const d of e.details ?? []) console.error(`  - ${d}`);
    process.exit(1);
  }

  const { config, result, clamps } = built;
  // 初期化の記録(changeLog[0])へ、事前点検の結果を道具が書く。要約値の連鎖は書き出しの前に封をする
  if (!prior && preflightResult && config.changeLog?.[0]?.kind === 'init') {
    config.changeLog[0].preflight = preflightRecord(preflightResult, ROOT, config.changeLog[0].at ?? null);
  }
  // 区分の下限の規則と依存先の欄(種別 settings で書く)。再生成で失わない。null は設定を消す
  for (const key of ['riskFloor', 'decisionRules', 'choiceReviewExclusions', 'dependencies']) {
    const now = S[key] !== undefined ? S[key] : prior?.[key];
    if (now != null) config[key] = now;
    else delete config[key];
  }
  // 観測の窓。値を変える変化点だけ、履歴へ(値・記録した日・決定した者・理由)を足す。記録した日は入口を実行した日(today)で、変化点の発効日(date)ではない(過去の評価の日へ遡って当てない)。再生成では保つ。既定のままなら欄を持たない
  {
    const priorW = prior?.observationWindow ?? null;
    const cur = priorW?.months ?? null;
    if (S.observationWindow && S.observationWindow.months !== cur) {
      config.observationWindow = {
        months: S.observationWindow.months,
        history: [...(priorW?.history ?? []), { months: S.observationWindow.months, recordedAt: today, decidedBy: change.decidedBy, reason: change.reason }],
      };
    } else if (priorW) config.observationWindow = priorW;
    else delete config.observationWindow;
  }
  // 最小標本数・同時保有の上限。値を変える変化点だけ、履歴へ(値・記録した日・決定した者・理由)を足す。外すときは value: null を足す。再生成では保つ
  for (const group of ['detection', 'reviewQueue']) {
    const field = group === 'detection' ? 'minSample' : 'loadLimit';
    const priorF = prior?.[group]?.[field];
    const cur = definedValue(priorF);
    if (S[group] && S[group][field] !== undefined && S[group][field] !== cur) {
      const hist = [...(Array.isArray(priorF?.history) ? priorF.history : [])];
      hist.push({ value: S[group][field], recordedAt: today, decidedBy: change.decidedBy, reason: change.reason });
      config[group] = { ...(prior?.[group] ?? {}), [field]: { history: hist } };
    } else if (prior?.[group]) config[group] = prior[group];
  }
  // 手戻り率の基準値。値を変える変化点だけ、履歴へ(値・記録した日・決定した者・理由)を足す。再生成では保つ。未設定のままなら欄を持たない
  {
    const priorB = prior?.reworkBaseline ?? null;
    const cur = priorB?.percent ?? null;
    const curMethod = baselineMethodOf(prior);
    const newMethod = S.reworkBaseline && S.reworkBaseline.percent !== null ? S.reworkBaseline.method : null;
    if (S.reworkBaseline && (S.reworkBaseline.percent !== cur || (S.reworkBaseline.percent !== null && newMethod !== curMethod))) {
      config.reworkBaseline = {
        percent: S.reworkBaseline.percent,
        history: [...(priorB?.history ?? []), { percent: S.reworkBaseline.percent, ...(newMethod ? { method: newMethod } : {}), recordedAt: today, decidedBy: change.decidedBy, reason: change.reason }],
      };
    } else if (priorB) config.reworkBaseline = priorB;
    else delete config.reworkBaseline;
  }
  // 構成へ記録を足したか。足した場合に限り、最後の記録へ要約値を書く
  let appended = !prior;

  // --- 変化点を経ない再生成(回答ファイルからの再生成) ---
  if (prior && !change) {
    // 変化点を経ない再生成で、軸の入力を変えない。差分も失効も記録されないまま構成が変わるため
    const canon = (a) => JSON.stringify(Object.entries(a ?? {}).sort(([x], [y]) => x.localeCompare(y)));
    if (canon(prior.answers) !== canon(config.answers)) {
      reject('設定済みの構成と回答が異なります。体制の変化点として反映してください', [
        '/process-change を使うか、node scripts/init/generate-profile.mjs --change <file> を実行する',
      ]);
    }
    for (const [flag, now] of [
      ['--stack', prior.adapters?.stack ?? 'none'],
      ['--project-id', prior.projectId ?? 'P-001'],
      ['--profile-name', prior.profileName ?? null],
    ]) {
      const v = arg(argv, flag, undefined);
      if (v !== undefined && v !== now) {
        reject(`${flag} ${v} は、設定済みの構成の値(${now ?? 'なし'})と異なります。変化点を経ない再生成では値を変えられません`, [
          '種別 settings の変化点で変えます: { "kind": "settings", "summary": "<何を変えたか>", "settings": { "stack": "<スタック>" } }',
        ]);
      }
    }
    // 再生成した構成が、最後の記録の要約値と一致する場合だけ通す。引数(--stack など)や
    // 知識ベースの更新で構成が変わる再生成は、記録を伴わない書き換えになる
    if (configDigest(config) !== prior.changeLog.at(-1).stateHash) {
      const differs = [...new Set([...Object.keys(prior), ...Object.keys(config)])]
        .filter((k) => k !== 'changeLog' && JSON.stringify(prior[k] ?? null) !== JSON.stringify(config[k] ?? null))
        .join(', ');
      reject('再生成すると、構成が変わります。変化点を経ない再生成は、構成を変えない場合だけ受け付けます', [
        `変わる欄: ${differs || '(キーの並びだけ)'}`,
        '引数(--stack / --project-id / --profile-name)で値を変える再生成はできません。種別 settings の変化点で変えます',
        'テンプレートや知識ベースの更新で導出が変わった場合も、/process-change で反映します(種別 settings の空の入力で再導出できます)',
      ]);
    }
    if (prior.d0Version == null && d0InFile != null) {
      // D-0 を作成して最初に版を取得した場合に限り、記録を足して追随する
      config.d0Version = d0InFile;
      config.changeLog = [
        ...config.changeLog,
        changeLogEntry({
          kind: 'init',
          date: localDay(),
          summary: 'D-0 体制図の版を取得した',
          result: 'no-change',
          d0Before: null,
          d0After: d0InFile,
        }),
      ];
      appended = true;
    } else if (d0InFile != null && String(d0InFile) !== String(prior.d0Version)) {
      console.log(
        `[注意] D-0 体制図の版(${d0InFile})が、構成の追随している版(${prior.d0Version})と異なります。` +
          '変化点を経ない再生成では版を進めません。/process-change で変化点として反映してください'
      );
    }
  }

  // --- 体制の変化点(標準 第3章 3.13 / 第8章「再テーラリングの契機」) ---
  if (change) {
    const seatOf = (role) => config.seats.find((s) => s.role === role);
    const signedNow = Boolean(change.decidedBy && change.reason);
    // 承認待ちのあいだ保持していた委任の宣言。規則の承認が入り、席の条件が揃えば、この変化点で有効にする
    const intentApplied = [];
    for (const [role, intent] of Object.entries(intentTried)) {
      const seat = seatOf(role);
      const clamp = clamps.find((c) => c.role === role);
      if (seat.mode === 'delegated') {
        delete seat.intent;
        intentApplied.push({ seat: role, name: seat.name, ...intent });
      } else if (!clamp?.pendingApproval) {
        // 承認待ち以外の理由で委任にできない。宣言を保持しない(条件を整えてから、宣言し直す)
        delete seat.intent;
        intentDropped.push(`${seat.name}: ${clamp?.reason ?? '委任の条件を満たさない'}`);
      }
    }
    // この変化点で委任を宣言したが、規則が承認待ちの席。宣言した意図と決定者を保持する
    for (const c of clamps.filter((x) => x.pendingApproval)) {
      // 委任していた席の規則を広げて承認待ちになった場合も、席の宣言は保持する
      const seat = seatOf(c.role);
      const ownRules = (config.delegation.rules ?? []).filter((r) => r.seat === c.role);
      const returnedOnly =
        change.seats?.[c.role]?.mode === undefined &&
        priorSeat[c.role]?.mode === 'delegated' &&
        ownRules.length &&
        ownRules.every((r) => approvalReturned.includes(r.id)) &&
        seat.accountable &&
        personKey(config, seat.accountable) === personKey(prior, priorSeat[c.role].accountable);
      if (returnedOnly) {
        // AI維持管理者の交代で規則の承認だけが承認待ちへ戻った。席の責任者の委任の決定は変わらないため、
        // 宣言として保持し、承認し直した変化点で委任へ戻す(席の責任者に宣言し直させない)
        seat.intent = {
          mode: 'delegated',
          decidedBy: personName(config, seat.accountable),
          reason: '委任の決定は有効なまま。AI維持管理者の交代で規則の承認が承認待ちへ戻ったため、承認し直すまで宣言として保持する',
          at: day,
          heldFor: 'approval-returned',
        };
      } else if (
        (change.seats?.[c.role]?.mode === 'delegated' || priorSeat[c.role]?.mode === 'delegated') &&
        signedNow &&
        allowedDeciders(config, c.role).has(personKey(config, change.decidedBy))
      ) {
        seat.intent = { mode: 'delegated', decidedBy: change.decidedBy, reason: change.reason, at: day };
      }
    }
    if (change.keepSeparations !== undefined && !(Array.isArray(change.keepSeparations) && change.keepSeparations.every((x) => typeof x === 'string'))) {
      reject('keepSeparations は、兼務を続ける決定をする席の組の id(文字列)の配列で書きます(標準 第3章 3.5・3.13.3)');
    }
    const report = diffConfig(prior, config, { decidedBy: change.decidedBy ?? null, keepSeparations: change.keepSeparations ?? [] });
    // 本人以外の確認で記名者を照合した既存の記録。照合はこの変化点の日付の照合であり、
    // 既存の記録が作られた時点の確認とはみなさない。確認の差分の行に列挙し、変化点の記録(laterSignerCheck)へ自動で載せる
    const laterChecked = [];
    if (laterConfirmation) {
      const ids = new Set(laterConfirmation.nameConfirmations.map(({ id }) => id));
      const keyOf = (n) => (n ? personKey(config, n) : null);
      const ctxNow = recordSignerContext(withAwaiting(config));
      const ctxLater = recordSignerContext(withAwaiting({ ...config, changeLog: [...(config.changeLog ?? []), laterConfirmation] }));
      const priorTypeJson = new Set((prior.delegation?.changeTypes ?? []).map((t) => JSON.stringify(t)));
      for (const t of config.delegation?.changeTypes ?? []) {
        if (priorTypeJson.has(JSON.stringify(t)) && ids.has(keyOf(t.registeredBy)) && aiNameBlocked(ctxNow, t.registeredBy) && !aiNameBlocked(ctxLater, t.registeredBy)) {
          laterChecked.push({ id: keyOf(t.registeredBy), record: `変更種別 "${t.id}" の登録(登録した者 ${t.registeredBy}、${t.registeredAt})` });
        }
      }
      for (const x of clamps.laterChecked ?? []) {
        const r = (config.delegation?.rules ?? []).find((y) => y.id === x.id);
        const roles = [[r?.decidedBy, '決定'], [r?.approvedBy, '承認']].filter(([w]) => w && ids.has(keyOf(w)));
        for (const k of [...new Set(roles.map(([w]) => keyOf(w)))]) {
          const mine = roles.filter(([w]) => keyOf(w) === k);
          laterChecked.push({ id: k, record: `委任の規則 ${x.id}(${x.seatName}の席。${mine.map(([, l]) => l).join('・')}した者 ${mine[0][0]})` });
        }
      }
      for (const i of report.nameConfirmItems ?? []) {
        const mine = laterChecked.filter((c) => c.id === i.id).map((c) => c.record);
        if (!mine.length) continue;
        const at = report.diff.indexOf(i.line);
        i.line = `${i.line}。この確認で記名者を照合する既存の記録: ${mine.join(' / ')}(この変化点の日付の照合であり、作られた時点の確認ではない。既存の記録は書き換えない)`;
        if (at >= 0) report.diff[at] = i.line;
      }
    }
    // 保持していた宣言による委任は、宣言した時点で決定済みである。今回の記名を求めない
    for (const item of report.loosenItems) {
      const applied = intentApplied.find((x) => x.seat === item.seat);
      if (applied && item.line.includes('運用形態')) item.intent = applied;
      // 保持していた範囲の拡大を、規則の承認で反映した。拡大を宣言した者の決定による
      const widened = widenApplied.find((x) => item.line.startsWith(`委任の規則 ${x.id}:`));
      if (widened) item.intent = widened;
    }
    const openItems = report.loosenItems.filter((i) => !i.intent);
    const sep = seatSeparationFindings(config);
    // 即時通知の通知先。出荷判定者の席の責任者が空いた場合は、前任者(名簿に残っていれば)、D-0 表1 の決定者、
    // 品質保証部門の通知先(governance.qaNotice)の順に解決する。いずれも無ければ「通知する者と通知先が同一」として
    // 自動で記録する(K70 / 第3章 3.13.6)
    const qaHolder = seatOf('qa-gatekeeper')?.accountable ?? null;
    let qa = qaHolder;
    let qaVia = qaHolder ? 'qa' : null;
    if (!qa) {
      const pred = report.noticeAlso.find((x) => x.role === 'predecessor');
      const deciderNow = seatOf(structureDeciderSeat(config))?.accountable ?? null;
      if (pred) {
        qa = pred.to;
        qaVia = 'predecessor';
        report.noticeAlso = report.noticeAlso.filter((x) => x !== pred);
      } else if (deciderNow) {
        qa = personName(config, deciderNow);
        qaVia = 'decider';
        report.noticeAlso = report.noticeAlso.filter((x) => x.role !== 'decider');
      }
    }
    const deciderNote = qaVia === 'decider' ? { to: qa } : null;

    // 即時通知(第3章 3.13.6)。対象の変化点では、通知先と通知日を変化点の記録へ残す
    const noticeReasons = change.kind === 'notice' ? (change.noticeFor !== undefined ? prior.changeLog[change.noticeFor].notice?.reasons ?? [] : []) : report.noticeReasons;
    // 通知先: 出荷判定者の席の責任者。事象6 では前任者(離脱済みなら D-0 表1 の決定者)。
    // 品質保証部門の通知先(governance.qaNotice)を定めていれば、すべての即時通知をそこへも送る
    const qaDept = config.governance?.qaNotice ?? null;
    // 過去の変化点の通知を埋める記録は、その変化点で定まった通知先を引き継ぐ
    const also =
      change.kind === 'notice' && change.noticeFor !== undefined
        ? (prior.changeLog[change.noticeFor].notice?.also ?? [])
        : [...(change.kind === 'notice' ? [] : report.noticeAlso), ...(qaDept ? [{ to: qaDept, role: 'qa-dept' }] : [])];
    // 通知する者(第3章 3.13.6 の表)。事象ごとに決まる
    const holder = (role) => seatOf(role)?.accountable ?? null;
    const notifiers = new Set();
    let notifierKnown = change.kind !== 'notice';
    for (const r of noticeReasons) {
      if (r.startsWith('人数の境界') || r.startsWith('独立レビュー') || r.startsWith('出荷判定者の席')) notifiers.add(holder('context-owner'));
      else if (r.startsWith('運用形態')) {
        for (const s of config.seats) if (s.mode !== priorSeat[s.role]?.mode) notifiers.add(s.accountable ?? null);
      } else if (r.startsWith('検出の層')) {
        notifiers.add(holder('ai-maintainer'));
        notifiers.add(holder('ai-ops'));
      } else notifierKnown = false;
    }
    // 通知する者と、人の通知先がすべて同一人物なら、通知の入力を要求しない。「通知する者と通知先が同一」と記録する
    const personTargets = [qa, ...also.filter((x) => x.role !== 'qa-dept').map((x) => x.to)];
    const keys = new Set([...notifiers, ...personTargets].map((n) => personKey(config, n)));
    const selfCase =
      change.kind === 'notice' && change.noticeFor !== undefined
        ? prior.changeLog[change.noticeFor]?.notice?.self === true
        : noticeReasons.length > 0 && notifierKnown && Boolean(qa) && !keys.has(null) && keys.size === 1;
    const selfNotice = noticeReasons.length > 0 && notifierKnown && Boolean(qa) && !keys.has(null) && keys.size === 1 && !change.notice?.to;
    // 通知先が1つも解決できない(出荷判定者の席・前任者・決定者・品質保証部門の通知先がいずれも無い)。
    // 知らせる相手がいないため、「通知する者と通知先が同一」として自動で記録する(K70)
    const noTarget = noticeReasons.length > 0 && change.kind !== 'notice' && !qa && !qaDept && !change.notice?.to;
    // 通知先の記名は、名簿の人へ正規化して記録する。対応づかない名義(品質保証部門の通知先など)は、そのまま記録する
    const noticeTo = change.notice?.to ? (resolveSigner(config, change.notice.to)?.name ?? String(change.notice.to).trim()) : null;
    const notice =
      noticeReasons.length || change.notice
        ? {
            to: noticeTo ?? (selfNotice ? personName(config, qa) : noTarget ? NO_NOTICE_TARGET : null),
            // 部門の通知先を定めている場合は、自分への通知を記録しない場合でも、部門へ送った日を要する
            at: change.notice?.at ?? ((selfNotice && !qaDept) || noTarget ? day : null),
            reasons: noticeReasons,
            ...(also.length ? { also } : {}),
            ...(selfNotice || noTarget ? { self: true } : {}),
            ...(noTarget ? { noTarget: true } : {}),
          }
        : null;
    if (notice && !(notice.to && notice.at)) {
      const NOTIFIER = {
        accountable: `文脈オーナー(${seatOf('context-owner')?.accountable ?? '未記入'})`,
        headcount: `文脈オーナー(${seatOf('context-owner')?.accountable ?? '未記入'})`,
        axis: `文脈オーナー(${seatOf('context-owner')?.accountable ?? '未記入'})`,
        mode: '対象の席の責任者',
        performer: `AI維持管理者(${seatOf('ai-maintainer')?.accountable ?? '未記入'})と AI運用担当者(${seatOf('ai-ops')?.accountable ?? '未記入'})`,
      };
      const ROLE_NOTE = { predecessor: '前任の出荷判定者', decider: 'D-0 表1 の決定者(前任の出荷判定者が体制から外れたため)', 'qa-dept': '品質保証部門の通知先' };
      const alsoText = also.length ? `。あわせて ${also.map((x) => `${x.to}(${ROLE_NOTE[x.role] ?? x.role})`).join('、')} へ知らせる` : '';
      report.remaining.push(
        `即時通知(標準 第3章 3.13.6): この変化点は、出荷判定者の席の責任者(${qa ? personName(config, qa) : '未記入'})へ即時に知らせる対象である(${noticeReasons.join('、')})${alsoText}。` +
          `知らせるのは、変化点を起票する責任を持つ者(${NOTIFIER[change.kind] ?? '起票した者'})。` +
          (notice.self
            ? `通知する者と通知先が同一人物のため、自分への通知の入力は要らない(「通知する者と通知先が同一」と記録する)。品質保証部門の通知先へ送った日を notice.at へ書く。`
            : `通知先と通知日を、この入力の notice({ "to", "at" })へ書く。`) +
          `適用後に記録する場合は、種別 notice の変化点で、noticeFor に ${prior.changeLog.length} を書く。` +
          '未記入のままでは、出荷判定の証跡の集約が記録の欠落として扱う'
      );
    }

    // 受託・委託の構成の任免(標準 第8章 軸D「席の責任者の任免」)。席の責任者の任免は、
    // その人が属する側の組織で任命の権限を持つ者が決定し、相手の組織へ氏名と交替の理由を通知する。名簿は所属を持たないため、
    // どちらの側の任免かを機械は判定しない。通知の記録の置き場を案内するだけにする
    if (change.kind === 'accountable' && ['outsourcer', 'vendor'].includes(config.answers?.['q-dev-form'])) {
      report.remaining.push(
        '受託・委託の構成の任免(標準 第8章 軸D): 席の責任者の任免は、その人が属する側の組織で任命の権限を持つ者が決定する(発注側の人が受注側の要員を、受注側の人が発注側の人を任命しない)。' +
          '相手の組織へ、氏名と交替の理由を通知し、docs/ai-sla.md の「任免の通知の記録の置き場」へ記録する。決定した者の記名(decidedBy)は、D-0 表1 の決定者に限らず、その人が属する側の組織で任命の権限を持つ者を書く(決定者その人を替える行は除く)。名簿へ人を足す行は、今も D-0 表1 の決定者の記名を要する(追加と任命は別の変化点でも、追加の段で決定者の記名が要る)。切り替えと同じ変化点の任免と、任命権者でない外部の確認者の記名は、この扱いにならない。機械が確かめるのは記名が名簿の自然人で空でないことまでで、どちらの側の任免か、記名した者が任命の権限を持つかは確かめない'
      );
    }

    // D-0 体制図が無い状態で、変化点(第3章 3.13.1 の1〜5)を適用しない。版を下げる変更も受け付けない
    const versionParts = (v) => String(v ?? '').split(/[^0-9]+/).filter(Boolean).map(Number);
    const versionLess = (x, y) => {
      const a = versionParts(x);
      const b = versionParts(y);
      // 数字を持たない版(draft など)は、前後を比べられない
      if (!a.length || !b.length) return false;
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
      return false;
    };
    const d0Refused = [];
    if (CHANGE_KINDS[change.kind] != null && d0InFile == null) {
      d0Refused.push(
        `D-0 体制図(${D0_FILE})がありません。体制の変化点は、D-0 を改訂して反映します。templates/00-d0-governance.md を写して作成し、frontmatter と生成区間でない節を人が記入してから、もう一度実行してください`
      );
    }
    if (d0InFile != null && prior.d0Version != null && versionLess(d0InFile, prior.d0Version)) {
      d0Refused.push(`D-0 体制図の版(${d0InFile})が、構成が追随している版(${prior.d0Version})より前です。版を下げる変更は受け付けません。frontmatter の version を戻してください`);
    }
    // 版の形式は N.N に限る(数字を持たない版や、区切りの違う版は、前後を比べられない)。JSON の数値 2.0 は 2 と読まれるため、整数は N.0 とする
    if (typeof change.d0Version === 'number' && Number.isInteger(change.d0Version)) change.d0Version = `${change.d0Version}.0`;
    else if (change.d0Version !== undefined && change.d0Version !== null) change.d0Version = String(change.d0Version).trim();
    if (change.d0Version !== undefined && !/^\d+\.\d+$/.test(String(change.d0Version))) {
      d0Refused.push(`d0Version "${change.d0Version}" は版の形式(N.N。例: 1.3)ではありません`);
    } else if (change.d0Version !== undefined && d0InFile != null && versionLess(String(change.d0Version), d0InFile)) {
      d0Refused.push(`d0Version "${change.d0Version}" は、現在の D-0 の版(${d0InFile})より前です。版を下げる変更は受け付けません`);
    }

    // D-0 体制図の版。構成が変わる変化点では、版を上げる。人が先に上げていれば、その版を使う。
    // 個別の値の変更(種別 settings)は体制を変えないため、版を上げない
    let d0After = d0InFile;
    if (change.d0Version !== undefined && d0InFile != null) d0After = String(change.d0Version);
    else if (
      change.kind !== 'settings' &&
      d0InFile != null &&
      prior.d0Version != null &&
      String(d0InFile) === String(prior.d0Version) &&
      report.diff.length
    ) {
      d0After = bumpD0Version(d0InFile);
    }
    if (d0InFile != null && d0After != null && String(d0After) !== String(d0InFile)) {
      report.remaining.push(`D-0 体制図(${D0_FILE})の版を ${d0InFile} → ${d0After} へ上げ、生成区間(節1・節12・節13)を書き換える(適用時に、このスクリプトが行う)`);
    } else if (d0InFile == null) {
      report.remaining.push(
        `D-0 体制図(${D0_FILE})が未作成。templates/00-d0-governance.md を写して作成し、frontmatter と、生成区間でない節(節2〜節11)を人が記入する。` +
          '作成後に `node scripts/init/generate-profile.mjs --answers process.config.json` を実行すると、生成区間が書き込まれる'
      );
    }
    config.d0Version = d0After;

    console.log(renderChangeReport(report, clamps, config));
    // 既存の規則の成立が、記名者の氏名の確認に本人以外の記録が無いために落ちた場合も、同じ案内を出す
    if (!laterConfirmation) {
      const reasons = [...clamps.map((c) => c.reason), ...(clamps.inactiveRules ?? []).map((x) => x.reason)].filter(Boolean);
      const hint = unconfirmedSignerHint(config, (p) => reasons.some((r) => r.includes(`"${p.name}"`)));
      if (hint) console.log(`[案内] ${hint}`);
    }
    console.log(`## 兼務禁止と独立性の再判定\n\n- ${separationSummary(config)}`);
    for (const v of sep.violations) console.log(`- 抵触: ${v}`);
    // 直し方は最後の 1 行へ添える(行を増やさない)。1〜2名の間は開示として残り、止まらない
    const sepLines = [...sep.deviated.map((v) => `- 列挙に無い離脱として記録(1〜2名の体制): ${v.pair}`), ...sep.notIndependent.map((v) => `- 独立が成立しない: ${v}`)];
    if (sepLines.length) sepLines[sepLines.length - 1] += '。直すには、名簿へ別の人を足し、組の一方の席の責任者をその人へ替える(種別 accountable)';
    for (const l of sepLines) console.log(l);
    for (const n of seatPairingNotes(config)) console.log(`- 注記(兼務禁止ではない組): ${n}`);
    console.log('');

    const refused = [];
    for (const c of clamps) {
      if (c.pendingApproval) continue;
      if (change.seats?.[c.role]?.mode === c.from) {
        const upTo = c.to === 'human' ? 'この席は人確定に限ります' : `${MODE_LABEL[c.to]}までは宣言できます`;
        refused.push(`${c.name} を ${MODE_LABEL[c.from]} にできません: ${c.reason}。${upTo}`);
      }
    }
    // 評価の時点の2類。
    //   類A 付与される者の前提条件(名簿、席の責任者・適合性確認の実施者と承認者に置かれる人の名義、上書きの表示と記録):
    //       この変化点の記録(thisRecord)を足した後の構成 withThis で照らす。確認の記名の要件を先に照らし(下の「氏名の確認」)、
    //       満たさない確認は拒否されるため、満たした確認だけが、この変化点の判定に数えられる
    //   類B 記名・承認する者の資格(変化点の記名者、確認の記名者、任免の決定者、規則の決定者・承認者): config(記録を足す前)で照らす
    // namingProblems の中身(名簿・席の責任者・適合性確認の承認者)は、すべて類A である
    if (thisRecord && JSON.stringify(thisRecord.nameConfirmations) !== JSON.stringify((report.nameConfirmItems ?? []).map(({ id }) => ({ id })))) {
      reject('内部の誤り: 氏名の確認の記録と差分が一致しません(評価と書き出しは同じ記録から作ります)');
    }
    const withThis = withAwaiting({ ...config, changeLog: logWithThis(config.changeLog) });
    // 類B の評価に使う構成。記録は変化点の前のまま。確認待ちの氏名(AR-2)は、前の名簿で効いていたため効かせる
    const cfgB = withAwaiting(config);
    for (const id of awaiting) {
      const p = findPerson(config, id);
      console.log(
        `[確認待ち] ${p?.name ?? id} の氏名の確認は、1名の体制の本人の自己申告でした。体制の内の人が2名以上になるため、この変化点の後は確認待ちになります。` +
          '確認されるまで、契約検査と出荷の証跡の集約は欠落として扱います。次の変化点で、本人以外の名簿の人(この変化点で足した2人目を含む)が記名して確認します' +
          '(/process-change 種別 accountable で名簿をそのまま渡し、decidedBy と reason を付ける。同じ PR に入れてかまいません)'
      );
    }
    // 名簿に既にある確認の旨で、この変化点の記名者の記名では数えられないもの。記録へ載せず、注意を出す
    for (const d of droppedNameConfirmations(prior, { people: config.people }, change.decidedBy)) {
      console.log(
        `[注意] ${d.name} の氏名の確認(名簿に既にある確認の旨)は、この変化点の記名者 "${change.decidedBy}" の記名では数えられないため、この変化点の記録へ載せません。` +
          `**この変化点は、${d.name} の氏名の確認として記録されません**(確認するつもりで記名した場合も同じです。氏名の確認は確認待ちのまま残り、契約検査と出荷の証跡の集約は欠落として扱い続けます)。` +
          '本人以外の確認が済んでいても、AI を示す語を含む氏名の人の記名は、AI の名義の記名に当たります。確認は、確認される本人以外の、AI を示す語を含まない名簿の人が記名する変化点で記録します'
      );
    }
    // 記名の欄(名簿、席の責任者、適合性確認の承認者)。AI の名義と、名簿に無い名義を拒否する
    for (const p of namingProblems(withThis)) refused.push(`記名を受け付けられません: ${p}`);
    // 離脱した人が責任者だった席。後任か、未記入かを、入力で示してもらう
    for (const s of config.seats) {
      if (s.accountable && !findPerson(config, s.accountable) && findPerson(prior, s.accountable)) {
        refused.push(
          `${s.name} の責任者 "${s.accountable}" は、名簿から外れています。離脱した人が責任者だった席は、後任を seats.${s.role}.accountable へ書くか、null(未記入)にしてください。` +
            '未記入の席は、後任が決まるまで表示し続けます'
        );
      }
    }
    if (change.decidedBy) {
      for (const p of nameProblems(cfgB, change.decidedBy)) refused.push(`決定した者の記名を受け付けられません: ${p}`);
    }
    // この変化点で出された適合性確認。実施は AI維持管理者の席の責任者、承認は当該の席の責任者に限る(第3章 3.4.2)
    for (const s of config.seats) {
      if (change.seats?.[s.role]?.qualification && s.qualification) {
        for (const p of qualificationAuthorityProblems(withThis, s, { reapproval: reapproved.includes(s.role) })) {
          refused.push(`適合性確認の記録を受け付けられません: ${p}`);
        }
      }
    }
    // 委任の規則。全域の指定、変更種別、決定した者の名義は、席の運用形態の指定に依らず、書き込む前に確かめる
    const priorRule = Object.fromEntries((prior.delegation?.rules ?? []).map((r) => [r.id, r]));
    const sameRule = (a, b) => {
      const strip = ({ approvedBy, approvedAt, lapsedApproval, ...rest }) => rest;
      return Boolean(a) && JSON.stringify(strip(a)) === JSON.stringify(strip(b));
    };
    const staleRules = [];
    // 判定では常に対象外になるパスを指す規則(保護するパスの内側、強制層・構成の正本)。登録は拒否しないが警告する
    const ruleWarnings = [];
    for (const r of config.delegation.rules ?? []) {
      const id = r.id ?? '(id なし)';
      const seat = seatOf(r.seat);
      const found = [];
      if (!seat) found.push(`席 "${r.seat}" は構成にありません`);
      else if (!seat.delegable) found.push(`${seat.name} は委任できない席です(第5章 5.5.6)`);
      found.push(...delegationRuleProblems(r, config));
      // この変化点で追加・変更した規則は、要件を満たさなければ書き込まない。変えていない既存の規則が
      // 要件を満たさなくなった場合(責任者の交代、変更種別の登録の削除など)は、変化点を止めず、
      // 席を協働へ下げて表示する
      if (!sameRule(priorRule[r.id], r)) {
        for (const p of [...found, ...ruleDeciderProblems(cfgB, r)]) refused.push(`委任の規則 ${id}: ${p}`);
      } else if (!seat || !seat.delegable) {
        staleRules.push(`委任の規則 ${id}: ${found[0]}`);
      }
      // 承認待ちとして保持した範囲の拡大も、書き込む前に要件を確かめる
      if (r.pendingChange && JSON.stringify(priorRule[r.id]?.pendingChange ?? null) !== JSON.stringify(r.pendingChange)) {
        for (const p of [...delegationRuleProblems(r.pendingChange, config), ...ruleDeciderProblems(cfgB, r.pendingChange)]) refused.push(`委任の規則 ${id}(範囲の拡大): ${p}`);
      }
      if (!sameRule(priorRule[r.id], r) || r.pendingChange) {
        const target = r.pendingChange ?? r;
        const probe = (g) => String(g).replace(/\*\*/g, 'zq9/zq7').replace(/\*/g, 'zq8');
        const overlap = (list) => (target.paths ?? []).filter((g) => list.some((x) => matchGlob(x, probe(g)) || matchGlob(g, probe(x))));
        const guarded = overlap(NEVER_DELEGATED);
        const inside = overlap((config.delegation.protectedPaths ?? []).filter((x) => typeof x === 'string' && x.trim()));
        if (guarded.length) ruleWarnings.push(`委任の規則 ${id}: 対象のパス ${guarded.join(' / ')} は、強制層・構成の正本・判定の記録に当たります。判定では常に委任の範囲の外になります`);
        if (inside.length) ruleWarnings.push(`委任の規則 ${id}: 対象のパス ${inside.join(' / ')} は、保護するパスに重なります。重なる変更は、判定では常に委任の範囲の外になります(第5章 5.5.4 条件5)`);
      }
    }
    const priorTypes = new Set((prior.delegation?.changeTypes ?? []).map((t) => JSON.stringify(t)));
    const newTypes = new Set((config.delegation.changeTypes ?? []).filter((t) => !priorTypes.has(JSON.stringify(t))).map((t) => String(t?.id ?? '').trim()));
    // 既存の登録の登録者は、登録した時点の効力で照らす(氏名の確認の状態の移り変わりで照らし直さない。AR-4)。
    // 本人以外の確認を記録する変化点では、その確認を数えた後の構成で照らす(この変化点の日付の照合)
    const existingSignerCtx = laterConfirmation ? recordSignerContext(withAwaiting({ ...config, changeLog: [...(config.changeLog ?? []), laterConfirmation] })) : recordSignerContext(cfgB);
    for (const p of changeTypeProblems(cfgB, { only: newTypes, existingConfig: existingSignerCtx })) {
      refused.push(`標準変更カタログ: ${p}`);
    }
    // 上限が L3 未満の構成では、変更種別を登録しない(第5章 5.4.4・5.4.5。準拠テンプレートは L2 を支えない)
    {
      const refusal = newTypes.size ? capRefusal(config, { q1: readF2Q1({ root: ROOT }) }) : null;
      if (refusal) refused.push(`標準変更カタログ: ${refusal}`);
    }
    // 登録する者がリリース判定会(B-4)のとき、機械が確かめるのは、登録した者が名簿にいることだけである
    const registrarNote =
      newTypes.size && (config.governance?.catalogRegistrar ?? structureDeciderSeat(config)) === 'b4'
        ? 'D-0 表1「標準変更カタログへの登録」の決定者はリリース判定会(B-4)です。機械が確かめるのは、登録した者が名簿にいることだけであり、B-4 の構成員かどうかは確かめません。' +
          'B-4(既存のリリース会議を含む)を置かない体制では、登録する者を「体制と運用形態」の決定者へ改めます: /process-change の governance で { "catalogRegistrar": "' +
          structureDeciderSeat(config) +
          '" } を、変更前の決定者の記名と理由をつけて反映します'
        : null;
    for (const p of protectedPathsProblems(config)) refused.push(p);
    for (const p of delegationSamplingProblems(config)) refused.push(p);

    if (change.ruleApprovedBy) {
      // 規則の承認者は、AI維持管理者の席の責任者に限る。委任を決定した者と同一人物でもよい
      for (const p of nameProblems(cfgB, change.ruleApprovedBy, { requireRoster: true })) {
        refused.push(`規則の承認者の記名を受け付けられません: ${p}`);
      }
      const maintainer = config.seats.find((s) => s.role === RULE_APPROVER_SEAT)?.accountable;
      if (!maintainer || personKey(config, maintainer) !== personKey(config, change.ruleApprovedBy)) {
        refused.push(
          `規則の承認者 "${change.ruleApprovedBy}" は、AI維持管理者の席の責任者ではありません。規則の変更の承認は、AI維持管理者の席の責任者が行います(state:needs-platform)`
        );
      }
      if (!approvedNow.length) refused.push('ruleApprovedBy が書かれていますが、承認の対象になる規則(追加・範囲の拡大・承認待ち)がありません');
    }
    // 即時通知の通知先は、出荷判定者の席の責任者である
    if (change.notice?.to) {
      // 通知先の記名は、氏名の空白・括弧書き・敬称、アカウントの @ の有無を正規化して、名簿の人へ対応づける
      const toPerson = resolveSigner(config, change.notice.to);
      // 品質保証部門の通知先を通知先として記録できるのは、人の通知先が無い場合と、通知する者と人の通知先が同一の場合に限る
      const qaDeptOnly = (!qa || selfCase) && qaDept && normName(change.notice.to) === normName(qaDept);
      const VIA = { qa: '出荷判定者の席の責任者', predecessor: '前任の出荷判定者(出荷判定者の席が空いているため)', decider: 'D-0 表1 の決定者(出荷判定者の席が空いているため)' };
      if (qaDeptOnly) {
        // 出荷判定者の席・前任者・決定者がいずれも無く、品質保証部門の通知先だけが定まっている
      } else if (!toPerson) {
        for (const p of nameProblems(cfgB, change.notice.to, { requireRoster: true })) refused.push(`通知先の記名を受け付けられません: ${p}`);
        if (!nameProblems(cfgB, change.notice.to, { requireRoster: true }).length) refused.push(`通知先の記名 "${change.notice.to}" を、名簿の人へ対応づけられません`);
      } else {
        for (const p of nameProblems(cfgB, toPerson.name, { requireRoster: true })) refused.push(`通知先の記名を受け付けられません: ${p}`);
      }
      if (!qaDeptOnly) {
        if (!qa) {
          refused.push(
            qaDept
              ? `通知先を照合できません。出荷判定者の席の責任者・前任者・D-0 表1 の決定者がいずれも無いため、通知先は品質保証部門の通知先(${qaDept})です`
              : '通知先を照合できません。出荷判定者の席の責任者・前任者・D-0 表1 の決定者・品質保証部門の通知先がいずれも無いため、通知は「通知する者と通知先が同一」として自動で記録されます'
          );
        } else if (toPerson && personKey(config, qa) !== toPerson.id) {
          refused.push(
            `通知先 "${change.notice.to}" は、${VIA[qaVia]}(${personName(config, qa)})ではありません(標準 第3章 3.13.6)。` +
              'notice.to には出荷判定者の席の責任者(空いていれば、前任者、D-0 表1 の決定者の順)を書きます。ほかの通知先は、構成から自動で記録されます'
          );
        }
      }
    }
    for (const p of headcountProblems(config, { requireRoster: false })) refused.push(p);
    // 回答と名簿・席の矛盾(回答は確認者なし、席には別の人の確認者を記入、など。第3章 3.13.5)
    for (const p of answersRosterProblems(config)) refused.push(p);
    // 規模の規則が分離を必須とした組(10名以上)は、10名以上の体制に限る兼務禁止である。拒否の文を書き分ける
    const tenPlus = (config.separations ?? []).filter((s) => s.scope === 'team-size').map((s) => s.roles.map((r) => seatOf(r)?.name ?? r).join(' × '));
    for (const [i, v] of sep.violations.entries()) {
      const isTen = tenPlus.some((pair) => v.startsWith(`${pair}(`));
      // 解き方。名簿の人で組み替えられるなら、その候補を出す。人を増やすことを既定の解き方として示さない
      const detail = sep.violationDetails[i];
      const remedies = detail ? separationRemedies(config, detail) : [];
      const headcount = (config.people ?? []).filter((p) => !p.external).length;
      const how = remedies.length
        ? `今の名簿(${headcount} 名)で解ける割り当て: ${remedies.map((r) => `「${r.seat}」を ${r.to.join(' / ')} へ移す`).join('、または ')}。人を増やす必要はありません`
        : `今の名簿(${headcount} 名)の別の人へ移しても、新たな抵触が生じます。人を名簿へ足して席を割り当てるか、席の割り当て全体を組み直してください`;
      refused.push(
        isTen
          ? `兼務禁止に抵触します: ${v}(10名以上の体制では、同じ人がこの2つの席の責任者になれません。第8章 軸A)。${how}`
          : `兼務禁止に抵触します: ${v}(3名以上の体制では、同じ人がこの2つの席の責任者になれません。成立しない兼務禁止として記録できるのは、体制の人数が 1〜2名の場合に限ります。実際の人数と異なる人数を申告して記録へ逃がさないでください)。${how}`
      );
    }
    refused.push(...d0Refused);
    if (['schedule-only', 'notice'].includes(change.kind) && report.diff.length) {
      refused.push(
        change.kind === 'notice'
          ? '種別 notice では構成を変えられません'
          : '納期だけの変更では構成を変えられません。納期を理由に統制を外す要求は、統制を緩める向きの変更として、種別を改めて決定した者の記名と理由をつけてください'
      );
    }
    if (d0InFile != null && d0After == null) {
      refused.push(`D-0 体制図の版(${d0InFile})を自動で上げられません。変化点の入力の d0Version に、新しい版を書いてください`);
    }
    // 名簿の既存の行の、氏名とアカウントの両方を変える書き換えは、別の人への差し替えである(K67 / 第3章 3.13.3)
    for (const s of report.rosterSwaps) {
      refused.push(
        (s.origin
          ? `人の名簿の行 "${s.id}" の変更(${s.from} → ${s.to})は、氏名とアカウントの両方を、その行を名簿へ足したときの値(${s.origin})と異なるものにします。`
          : `人の名簿の行 "${s.id}" の氏名とアカウントを、両方とも書き換えています(${s.from} → ${s.to})。`) +
          '既存の行を別の人へ差し替えることはできません(変化点を分けても同じです)。別の人は新しい id の行として足します(席への任命は、任免の決定の手続による)。' +
          '同じ人の表記の変更は、名簿へ足したときの値と比べて、氏名かアカウントの一方に限ります'
      );
    }
    // 氏名の確認(nameConfirmed)も、名簿の変更として、本人以外が記名した場合に限る(8 の付記)
    const refusedAtName = refused.length;
    if (report.nameConfirmItems?.length) {
      if (!change.decidedBy) {
        refused.push(
          `氏名の確認(${report.nameConfirmItems.map((i) => i.name).join(', ')})を含みます。決定した者の記名(decidedBy)と理由(reason)が要ります。` +
            '記名できるのは、確認される本人以外の、人の名簿の人です。AI が決めてはなりません'
        );
      } else {
        // 確認の記名者の資格は類B(変化点の前の構成で照らす)。この変化点で名簿へ足した人による確認は数えない。
        // 例外は第3章 3.13.3 の初回の記入に限る(追加の裁定 AR-1): どの席にも責任者が記入されたことのない状態からの記入で、
        // この変化点で D-0 表1「体制と運用形態」の決定者の席に記入する人が記名する場合(任免の決定者の初回の例外と同じ判定)
        const priorSigner = findPerson(prior, change.decidedBy);
        const firstDeciderKey = personKey(config, (config.seats ?? []).find((s) => s.role === structureDeciderSeat(config))?.accountable);
        const firstFill = report.allBlankBefore && Boolean(firstDeciderKey) && firstDeciderKey === personKey(config, change.decidedBy);
        if (!priorSigner && findPerson(config, change.decidedBy) && !firstFill) {
          refused.push(
            `氏名の確認(${report.nameConfirmItems.map((i) => i.name).join(', ')})の記名者 "${change.decidedBy}" は、この変化点で名簿へ足した人です。` +
              'この変化点で名簿へ足した人による確認は数えません。この変化点より前から名簿にいる、確認される本人以外の人が記名します(確認と任命は同じ変化点で出せます)'
          );
        }
        for (const p of nameProblems(cfgB, change.decidedBy, { requireRoster: true })) refused.push(`氏名の確認の記名を受け付けられません: ${p}`);
        const by = personKey(config, change.decidedBy);
        // 確認待ちの本人の記名による確認は、後で数えられない(記名者の名義が AI を示す語を含み、本人の氏名も確認待ちのため)。
        // 効かない確認の記録を受け付けない(追加の裁定 2 の AR-5)
        if (awaiting.includes(by)) {
          refused.push(
            `氏名の確認(${report.nameConfirmItems.map((i) => i.name).join(', ')})の記名者 "${change.decidedBy}" は、この変化点で氏名の確認が確認待ちになる本人です。` +
              'この記名による確認は、後の変化点で数えられません。本人の氏名を本人以外が確認した後の変化点で、確認されていない氏名の確認を出します'
          );
        }
        // 体制の内の人が1名の名簿では、本人の記名を受け付ける(自己申告の氏名として記録し、開示する)
        const single = insiderCount(config) === 1;
        for (const i of report.nameConfirmItems) {
          if (by === i.id && !single) refused.push(`${i.name} の氏名の確認を、本人の記名では確定できません。体制の内の人が2名以上の名簿では、本人以外の人の名簿の人が記名します`);
        }
        // 一般の規則: 明示した確認が、数え方の関数そのもの(nameConfirmationCount)で
        // 記録を足した後の構成で数えられなければ、記録の時点で拒否する。上の確認待ちの本人の記名(AR-5)は、この規則の特例である
        if (refused.length === refusedAtName) {
          const bad = report.nameConfirmItems.filter((i) => i.explicit && !nameConfirmationCount(config, i.id, change.decidedBy));
          if (bad.length) refused.push(uncountableConfirmationText(`氏名の確認(${bad.map((i) => i.name).join(', ')})`, change.decidedBy));
        }
      }
    }
    // アカウント名の確認済みの上書きは、名簿の変更として、そのアカウントの本人以外が記名した場合に限る
    const refusedAtAccount = refused.length;
    if (report.accountConfirmItems?.length) {
      if (!change.decidedBy) {
        refused.push(
          `アカウント名の機械検査の上書き(${report.accountConfirmItems.map((i) => i.account).join(', ')})を含みます。決定した者の記名(decidedBy)と理由(reason)が要ります。` +
            '記名できるのは、そのアカウントの本人以外の、人の名簿の人です。AI が決めてはなりません'
        );
      } else {
        for (const p of nameProblems(cfgB, change.decidedBy, { requireRoster: true })) refused.push(`アカウント名の確認の記名を受け付けられません: ${p}`);
        const by = personKey(config, change.decidedBy);
        for (const i of report.accountConfirmItems) {
          if (by === i.id) refused.push(`アカウント ${i.account} の確認を、本人(${i.name})の記名では確定できません。本人以外の人の名簿の人が記名します`);
        }
        // 一般の規則: 数え方の関数そのもの(accountConfirmationCounts)で数えられない確認は、記録の時点で拒否する
        if (refused.length === refusedAtAccount) {
          const bad = report.accountConfirmItems.filter((i) => !accountConfirmationCounts(config, i.id, i.account, change.decidedBy));
          if (bad.length) refused.push(uncountableConfirmationText(`アカウント名の確認(${bad.map((i) => i.account).join(', ')})`, change.decidedBy));
        }
      }
    }
    // 決定待ちの兼務を続ける決定の入力(keepSeparations)が、続ける決定のできる兼務を指さない(1-D)
    for (const p of report.keepProblems ?? []) refused.push(p);
    if ((openItems.length || report.appointItems.length || report.renameItems.length || report.addItems?.length) && signedNow) {
      // 緩める向きを決定できるのは、対象の席の責任者、または D-0 表1「体制と運用形態」の決定者に限る。
      // 任免は、変更前の決定者(体制から外れていれば、組織上の任命権者)に限る
      for (const p of deciderProblems(cfgB, { ...report, loosenItems: openItems }, change.decidedBy, prior)) if (!refused.includes(p)) refused.push(p);
    }
    // ステージを前へ戻す変更の判定記録は、docs/gates/ 配下の実在する判定記録を指す
    if (report.stageBack && change.sgRecord) {
      const file = path.resolve(ROOT, String(change.sgRecord));
      const rel = path.relative(path.join(ROOT, 'docs/gates'), file);
      const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      if (!inside || !/\.md$/i.test(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        refused.push(`sgRecord "${change.sgRecord}" は、docs/gates/ 配下の実在する判定記録(.md)ではありません。ステージ移行ゲート(SG)の判定記録の所在を書いてください`);
      }
    }
    // 安全重要度を下げる変更は、D-0 節16 の安全重要度の判定の記録に、下げた後の区分と「区分の引き下げの根拠」があり、根拠が引く
    // 判断記録(ADR)と機能仕様(F-NNN)が実在する場合に限って受け付ける(標準 第8章 軸E「設計によって区分を下げる」。IMPL-0451)。
    // 中身(設計が帰結を下げたか、ADR の採らなかった選択肢、必須制約の妥当性)は確かめない
    if (report.criticalityLowered) {
      for (const p of reductionProblems(config, { to: report.criticalityLowered.to, from: report.criticalityLowered.from, root: ROOT })) {
        refused.push(`安全重要度を下げる変更(${report.criticalityLowered.from} → ${report.criticalityLowered.to})の引き下げの根拠: ${p}`);
      }
    }
    // --- 委任の登録の錠と、決定と承認の同一人物 ---
    // (1) 層1 項目4「AI の利用の拡大」の受容できる水準が「認めない」で始まる組織では、委任の登録(席を委任にする、委任の規則・変更種別を
    //     足す、規則を承認する)を構成で拒否する。トップマネジメントの定めが構成に優先する。委任を認めるには、層1 を改めて版を上げる
    // (2) 委任を決定した者(decidedBy。保持していた宣言・規則の決定者を含む)と規則の承認者(ruleApprovedBy。AI維持管理者)が同一人物の承認は、
    //     人数に依らず拒否しない(: どの席で判断したかを記録する)。拒否へ改めるのは条項の新設であり、本巡では採らない(補足)。
    //     代わりに、変化点の記録(ruleApproval.samePersonAsDecider)・D-0 節13・次の一手・出荷の集約に出し、委任を認めない組織は層1 の錠で塞ぐ
    let samePersonNotice = null;
    {
      const delegatedDeclared = Object.entries(change.seats ?? {}).filter(([, s]) => s?.mode === 'delegated').map(([role]) => seatOf(role)?.name ?? role);
      const rulesAdded = (config.delegation.rules ?? []).filter((r) => !priorRule[r.id]).map((r) => r.id ?? '(id なし)');
      const registering = delegatedDeclared.length || rulesAdded.length || newTypes.size || approvedNow.length;
      if (registering) {
        const lock = readPolicy(config).delegationLock ?? { locked: false };
        if (lock.locked) {
          refused.push(
            `層1(docs/quality-assurance-policy.md)の項目4「AI の利用の拡大」の受容できる水準が「${lock.level}」です。委任の登録(${[delegatedDeclared.length ? `席を委任にする: ${delegatedDeclared.join(' / ')}` : null, rulesAdded.length ? `委任の規則を足す: ${rulesAdded.join(', ')}` : null, newTypes.size ? `変更種別を足す: ${[...newTypes].join(', ')}` : null, approvedNow.length ? `規則を承認する: ${approvedNow.join(', ')}` : null].filter(Boolean).join('。')})は、この層1 のもとでは受け付けません。` +
              '委任を認めるには、層1 の記名者が項目4 の水準を改めて版を上げます(体制の変化点。各案件の D-0 の版を更新する)。構成の側だけで錠を外すことはできません'
          );
        }
      }
      if (approvedNow.length && change.ruleApprovedBy) {
        const approverKey = personKey(config, change.ruleApprovedBy);
        const deciders = new Map();
        if (change.decidedBy) deciders.set(personKey(config, change.decidedBy), `この変化点の決定者 ${personName(config, change.decidedBy)}`);
        for (const r of (config.delegation.rules ?? []).filter((x) => approvedNow.includes(x.id))) if (r.decidedBy) deciders.set(personKey(config, r.decidedBy), `規則 ${r.id} を決定した者 ${personName(config, r.decidedBy)}`);
        for (const s of config.seats) if (s.intent?.decidedBy) deciders.set(personKey(config, s.intent.decidedBy), `${s.name} の委任を宣言した者 ${personName(config, s.intent.decidedBy)}`);
        if (approverKey && deciders.has(approverKey)) {
          const small = config.answers?.['q-team-size'] === 'size-1-2';
          samePersonNotice =
            `委任の規則の承認者 "${change.ruleApprovedBy}"(AI維持管理者の席)は、委任を決定した者(${deciders.get(approverKey)})と同一人物です。委任へ緩める手続の2つの記名(決定と承認。第5章 5.5.7)が1人に集まり、この変化点で1人が委任を有効にしています。` +
              (small
                ? 'どの席で判断したかを記録しました(1〜2名の体制)'
                : `どの席で判断したかを記録しました(D-0 節13 に「決定した者と同一人物」と出る。次の一手と出荷の集約にも出る)。別の自然人で行うには、対象の席の責任者が decidedBy に記名して AI維持管理者が承認するか、${seatOf(RULE_APPROVER_SEAT)?.name ?? 'AI維持管理者'}の席を別の人へ移します(種別 accountable)。委任を認めない組織は、層1 項目4「AI の利用の拡大」の水準を「認めない」で始めます(構成の錠)`);
        }
      }
    }
    // 拒否の原因に、氏名の確認に本人以外の記録が無い人(確認の旨はあり、効いていない)が含まれるなら、本人以外が確認すれば
    // 既存の記録も照合して通ることを、拒否の末尾に1回まとめて案内する
    if (refused.length && !laterConfirmation) {
      const hint = unconfirmedSignerHint(config, (p) => refused.some((r) => r.includes(`"${p.name}"`)));
      if (hint) refused.push(hint);
    }
    if (refused.length) reject('この変化点は反映できません', [...new Set(refused)]);
    if (samePersonNotice) console.log(`[注意] ${samePersonNotice}`);

    if (openItems.length && !signedNow) {
      const msg =
        '統制を緩める向きの変更を含みます。決定した者の記名(decidedBy)と理由(reason)が要ります。' +
        `決定できるのは、対象の席の責任者、または${structureDeciderLabel(config)}です。AI が決めてはなりません`;
      if (!dryRun) reject(msg);
      console.log(`[要記名] ${msg}`);
    }
    if (report.appointItems.length && !signedNow) {
      const msg =
        '席の責任者の任免(または D-0 表1 の決定者の変更)を含みます。統制の向きにかかわらず決定であり、決定した者の記名(decidedBy)と理由(reason)が要ります。' +
        (report.priorDeciderPresent
          ? '決定できるのは、変更前の D-0 表1「体制と運用形態」の決定者です(受託・委託の構成で、変化点の前後がともに受託・委託のときは、決定者その人を替える行以外は、その人が属する側の組織で任命の権限を持つ者の記名も受け付けます)。'
          : '前任の決定者が体制から外れている、または未記入のため、決定できるのは組織上の任命権者(名簿に external: true と appointer: true で記載した人)です。') +
        (report.allBlankBefore ? '全席が未記入の状態からの初回の記入は、この変化点で D-0 表1「体制と運用形態」の決定者の席に記入する人の記名と理由で受け付けます。' : '') +
        '離脱(席を空ける)だけなら、記名なしで反映できます。AI が決めてはなりません(標準 第3章 3.13.3)';
      if (!dryRun) reject(msg);
      console.log(`[要記名] ${msg}`);
    }
    // 名簿への追加は効力を持つ記録であり、記名と理由を要する(標準 第4章「アカウントと人の対応表」)。
    // 決定待ちの兼務のために追加を止めることはない(1-D は兼務の決定の記名を待たない意味)。どの席にも責任者が記入されたことのない間は要しない
    if (report.addItems?.length && !report.allBlankBefore && !signedNow) {
      const msg =
        `人の名簿への追加(${report.addItems.map((i) => i.line.replace(/^人の名簿: 追加 /, '')).join('、')})を含みます。名簿の変更は効力を持つ記録であり、` +
        (report.priorDeciderPresent ? '変更前の D-0 表1「体制と運用形態」の決定者' : '組織上の任命権者(前任の決定者が体制から外れているため)') +
        'の記名(decidedBy)と理由(reason)が要ります。AI が決めてはなりません(標準 第4章「アカウントと人の対応表」)。決定待ちの兼務があっても、追加は止まりません(標準 第3章 3.5)';
      if (!dryRun) reject(msg);
      console.log(`[要記名] ${msg}`);
    }
    if (report.renameItems.length && !report.appointItems.length && !signedNow) {
      const msg =
        '人の名簿の表記の変更(氏名だけ、またはアカウントだけ)を含みます。同じ人の表記の変更として扱い、D-0 表1「体制と運用形態」の決定者の記名(decidedBy)と理由(reason)が要ります。' +
        'AI が決めてはなりません(標準 第4章「アカウントと人の対応表」・第3章 3.13.3)。' +
        (report.renameItems.some((i) => i.self)
          ? '決定者本人の行の変更は、本人以外(組織上の任命権者、本人以外の席の責任者、または2名の体制のもう1人)の記名を要します。当事者以外で記名できる者(組織上の任命権者を含む)がいない体制に限り、本人の記名を自己の決定として受け付けます(D-0 節11 の「決裁の権限の出所」の記載を要する。標準 第3章 3.13.3)'
          : '');
      if (!dryRun) reject(msg);
      console.log(`[要記名] ${msg}`);
    }
    for (const w of ruleWarnings) console.log(`[警告] ${w}`);
    if (registrarNote) console.log(`[注意] ${registrarNote}`);
    // ステージを前へ戻す変更は、記名と理由だけでは足りない。ステージ移行ゲート(SG)の判定による
    if (report.stageBack && !change.sgRecord) {
      const msg =
        '事業ステージを前へ戻す変更は、ステージ移行ゲート(SG)の判定によります。判定記録の所在(sgRecord)を書いてください';
      if (!dryRun) reject(msg);
      console.log(`[要 SG 判定] ${msg}`);
    }
    if (chainStarts) {
      console.log('[連鎖の開始] この変化点から、変化点の記録へ要約値を持たせます。これより前の構成と記録は、書き換えの有無を検証できません');
    }
    if (report.arising.length) {
      console.log('[即時反映] 未達・逸脱・列挙に無い離脱の発生を含みます。決定ではないため、記名を待たずに反映します。未達のまま出荷するかどうかは、既存の規定によります(R1 の変更は標準 第7章 7.3 の例外承認。CL1 以上と規制業は不可)');
    }
    if (config.shipBlocked) console.log(`[出荷不可] ${config.shipBlocked.reason}`);
    for (const n of nameOverrides(withThis)) console.log(`[上書き] 名義の機械検査を人が上書きした: ${n}`);
    for (const n of report.standby) console.log(`[協働のまま] ${n}`);
    for (const n of staleRules) console.log(`[要修正] 既存の${n}。この規則では委任は働きません。規則を改めるか、削除してください`);
    // 有効でない規則。席に有効な規則が残っていれば、席は委任のままで、その規則だけが働かない
    for (const x of clamps.inactiveRules) {
      const seat = seatOf(x.seat);
      const rest = seat?.mode === 'delegated' ? '席は、承認済みの既存の規則の範囲で委任のままです' : '席は協働として扱います';
      if (x.pending) {
        console.log(`[承認待ち] 委任の規則 ${x.id}(${x.seatName}): AI維持管理者の承認の記名(ruleApprovedBy)があるまで、この規則では委任は働きません。${rest}`);
      } else {
        console.log(`[要修正] 委任の規則 ${x.id}(${x.seatName}): ${x.reason}。この規則では委任は働きません。${rest}`);
      }
    }
    for (const c of clamps.filter((x) => x.pendingApproval)) {
      const held = seatOf(c.role).intent;
      if (held) {
        console.log(
          `[宣言を保持] ${c.name}: 委任の宣言(決定: ${held.decidedBy}、${held.at})を保持しています。承認待ちのあいだは協働として動きます。` +
            '残っている手続は、AI維持管理者の席の責任者による規則の承認(ruleApprovedBy)だけです。承認が入った変化点で、委任が有効になります(宣言し直す必要はありません)'
        );
      }
    }
    for (const x of intentApplied) {
      console.log(`[委任を有効化] ${x.name}: 保持していた委任の宣言(決定: ${x.decidedBy}、${x.at}。理由: ${x.reason})を、規則の承認により有効にしました`);
    }
    for (const n of intentDropped) console.log(`[宣言の失効] 保持していた委任の宣言を取り下げました(${n})。委任にするには、席の責任者の記名と理由をつけて宣言し直します`);
    for (const n of lapsedNow) console.log(`[失効] ${n}: ${APPROVAL_LAPSED}。承認し直すまで、席は協働を上限とします`);
    for (const role of reapproved) console.log(`[承認し直し] ${seatOf(role).name}: 新しい責任者(${seatOf(role).qualification.approvedBy})が、既存の適合性確認の記録を承認しました。確認の再実施は要しません`);
    for (const n of invalidRequal) console.log(`[無効] 同じ変化点で出された適合性確認の記録を受け付けません(${n})。有効な確認まで、席は協働を上限とします`);
    for (const x of performerDown) {
      console.log(
        `[即時反映] ${x.name}: 担い手の識別が変わったため、委任を協働へ下げました(${x.why})。` +
          '新しい識別で委任を続けるには、新しい識別に対する適合性確認の記録と、席の責任者の記名と理由が要ります(種別 mode で反映します)'
      );
    }
    if (switchedDown.length) {
      console.log(`[即時反映] 一時的な切り替えのため、委任を協働へ下げました: ${switchedDown.join(' / ')}。切り替えが終わっても自動では戻りません`);
    }
    for (const id of approvalReturned) {
      console.log(
        `[承認待ちへ戻る] 委任の規則 ${id}: 承認した AI維持管理者が交代したため、承認待ちへ戻りました。規則を消して足し直す必要はありません。` +
          '新しい AI維持管理者の席の責任者が、ruleApprovedBy だけを書いた変化点(種別 mode)で承認し直します'
      );
    }
    for (const id of widenHeld) {
      console.log(`[拡大は承認待ち] 委任の規則 ${id}: 承認済みの範囲は有効なまま残ります。広げた部分だけが、AI維持管理者の承認(ruleApprovedBy)まで承認待ちです`);
    }
    for (const x of widenApplied) console.log(`[拡大を反映] 委任の規則 ${x.id}: 保持していた範囲の拡大(決定: ${x.decidedBy}、${x.at})を、規則の承認により反映しました`);
    if (notice?.noTarget) {
      console.log(
        '[即時通知] 通知先が1つも定まりません(出荷判定者の席の責任者、前任者、D-0 表1 の決定者、品質保証部門の通知先がいずれも無い)。' +
          '「通知する者と通知先が同一」として自動で記録します'
      );
    } else if (notice?.self) {
      console.log(
        `[即時通知] 通知する者と通知先が同一人物(${notice.to})のため、自分への通知の入力を求めません。「通知する者と通知先が同一」と記録します` +
          (config.governance?.qaNotice ? `。品質保証部門の通知先(${config.governance.qaNotice})へ送った日は、notice.at で記録します` : '')
      );
    }
    if (notice && !(notice.to && notice.at)) {
      console.log(
        `[即時通知] 出荷判定者の席の責任者(${qa ? personName(config, qa) : '未記入'})${(notice.also ?? []).map((x) => `・${x.to}`).join('')}への通知が未記録です(${noticeReasons.join('、')})`
      );
    }

    // 承認だけの変化点で、委任の席に規則が加わり有効になった場合も、緩める向きとして記録する。
    // 決定者は、規則を決定した者(宣言した時点の者)である
    const ruleActivated = [];
    for (const r of (config.delegation.rules ?? []).filter((x) => approvedNow.includes(x.id))) {
      if (seatOf(r.seat)?.mode !== 'delegated') continue;
      if (report.loosenItems.some((i) => i.line.startsWith(`委任の規則 ${r.id}:`) || (i.intent && i.seat === r.seat))) continue;
      const item = { line: `委任の規則 ${r.id}: AI維持管理者の承認により、委任の範囲として有効になる`, seat: r.seat, intent: { decidedBy: r.decidedBy, reason: r.reason, at: r.decidedAt ?? day } };
      report.loosenItems.push(item);
      report.loosens.push(item.line);
      ruleActivated.push(item.intent);
      // 差分の承認の行を緩める行として記録する。行が無ければ足す(突合 F-3。向きと行ごとの種類を食い違わせない)
      const at = report.diff.findIndex((l) => String(l).startsWith(`委任の規則 ${r.id}: AI維持管理者の承認 `));
      if (at >= 0) report.rowKinds[at] = 'loosen';
      else {
        report.diff.push(item.line);
        report.rowKinds.push('loosen');
      }
    }
    if (report.loosens.length) report.direction = 'loosen';
    const heldDecision = intentApplied[0] ?? widenApplied[0] ?? ruleActivated[0] ?? null;
    // 前任の決定者が体制から外れ、組織上の任命権者の記名で任免を決定した(第3章 3.13.3。保証の開示の項目7 へ出す)
    const appointerSigned = report.appointItems.length > 0 && !report.priorDeciderPresent && isAppointer(config, change.decidedBy);
    // 決定者が自分に関わる変更を、当事者以外で記名できる者がいない体制で自分の記名で決めた(自己の決定。第3章 3.13.3。保証の開示の項目7 へ出す)
    const selfDecided = signedNow && selfDecisionOf(cfgB, { ...report, loosenItems: openItems }, change.decidedBy, prior);
    // 1名の体制の自己の任命(第3章 3.13.3 の例外。IMPL-0342。保証の開示の項目7 へ出す)。法人で外部の記録への言及が無ければ、その旨も残す
    const selfAppointed = signedNow && !appointerSigned && selfAppointmentOf(config, report, change.decidedBy, prior);
    const selfAppointedNoExternalRef = selfAppointed && authoritySourceForm(ROOT).form === 'corp' && !authoritySourceForm(ROOT).externalRef;
    // 自己の決定の根拠は、自己の任命の例外と同じく D-0 節11 の「決裁の権限の出所」に書く。機械は記載の有無を確かめる
    if (selfDecided && !authoritySourceFilled(ROOT)) {
      reject(
        '自己の決定(本人以外に決められる者がいない体制で、決定者が自分に関わる変更を自分の記名で決める)には、D-0 体制図(docs/D-0-governance.md)節11 の「決裁の権限の出所」に、' +
          '本人の上に任命の権限を持つ者がいない根拠(個人事業主本人、1名で代表権を持つ法人など)を書きます(標準 第3章 3.13.3)。組織上の任命権者がいるなら、名簿へ置いてその記名で決めます'
      );
    }

    const approvedRules = (config.delegation.rules ?? []).filter((r) => approvedNow.includes(r.id));
    const closing =
      change.kind === 'outage' && change.outage.closes !== undefined ? outagePeriods(prior).find((x) => x.index === change.outage.closes) : null;
    config.changeLog = [
      ...config.changeLog,
      changeLogEntry({
        kind: change.kind,
        date: day,
        summary: change.summary,
        result: report.diff.length ? 'changed' : 'no-change',
        direction: report.direction,
        d0Before: change.d0Before ?? prior.d0Version ?? null,
        d0After: config.d0Version,
        diff: report.diff,
        rowKinds: report.rowKinds,
        arising: report.arising,
        separationRecheck: change.separationRecheck ?? separationSummary(config),
        invalidatedChecks: change.invalidatedChecks ?? [],
        expired: report.expired,
        recheckDue: change.recheckDue ?? null,
        // 保持していた宣言だけで緩める向きになった変化点は、宣言した時点の決定者と理由を記録する
        decidedBy: change.decidedBy ?? heldDecision?.decidedBy ?? null,
        reason: change.reason ?? (heldDecision ? `${heldDecision.reason}(${heldDecision.at} の決定を、規則の承認により有効にした)` : null),
        intentApplied: intentApplied.map(({ seat, decidedBy, reason, at }) => ({ seat, decidedBy, reason, at })),
        ...(appointerSigned ? { appointerSigned: true } : {}),
        ...(selfDecided ? { selfDecided: true } : {}),
        ...(selfAppointed ? { selfAppointed: true, ...(selfAppointedNoExternalRef ? { selfAppointedNoExternalRef: true } : {}) } : {}),
        rosterEdits: report.rosterEdits,
        accountConfirmations: (report.accountConfirmItems ?? []).map(({ id, account }) => ({ id, account })),
        // 評価(withThis)と同じ記録から書く
        nameConfirmations: thisRecord.nameConfirmations,
        // 本人以外の確認で記名者を照合した既存の記録。照合の日付と記名者は、この記録の date と decidedBy
        laterSignerCheck: laterChecked.length ? { confirmations: laterConfirmation.nameConfirmations.map(({ id }) => id), records: laterChecked.map((c) => c.record) } : null,
        ruleApprovedBy: approvedNow.length ? change.ruleApprovedBy : null,
        nameOverrides: nameOverrides(withThis),
        ruleApproval: approvedNow.length
          ? {
              approvedBy: change.ruleApprovedBy,
              seat: RULE_APPROVER_SEAT,
              rules: approvedNow,
              // 席の責任者と同一人物でも拒否しない。どの席で判断したかを記録に残す。
              // 比べる相手は、承認した規則を決定した者である
              samePersonAsDecider: approvedRules.some((r) => personKey(config, r.decidedBy) === personKey(config, change.ruleApprovedBy)),
            }
          : null,
        sgRecord: report.stageBack ? (change.sgRecord ?? null) : null,
        outage:
          change.kind === 'outage'
            ? closing
              ? // 継続中の期間を閉じる記録。開始の記録は書き換えず、終了日を持つ記録を足す
                { from: closing.from, to: change.outage.to, handling: change.outage.handling ?? closing.handling, switched: closing.switched, closes: closing.index }
              : {
                  from: change.outage.from,
                  to: change.outage.to ?? null,
                  handling: change.outage.handling,
                  switched: change.outage.switched === true,
                }
            : null,
        notice,
        noticeFor: change.kind === 'notice' && change.noticeFor !== undefined ? change.noticeFor : null,
        edition: change.kind === 'edition' ? { from: standardEdition(prior), to: change.edition } : null,
        end: change.kind === 'end' ? { reason: change.endReason } : null,
      }),
    ];
    appended = true;
    if (dryRun) {
      console.log('--dry-run のため、構成は書き換えていません。成立済みの判定記録は、適用後も書き換えません');
      process.exit(0);
    }
  }

  // 最後の記録へ、適用後の構成の要約値と、直前の記録の要約値を書く
  // .claude/guard.json と settings.json に書く内容を、構成を書く前に作る。初期化では、強制層の要約値をこの内容で記録する。
  // 書いた直後の要約値の不一致(乖離)を出さないため。設定済みの構成は記録を保つため、権限設定が緩むとその差が乖離として出る
  //
  const tailoredEnforcement = (() => {
    const guardPath = path.join(ROOT, '.claude/guard.json');
    const settingsPath = path.join(ROOT, '.claude/settings.json');
    if (!fs.existsSync(guardPath) || !fs.existsSync(settingsPath)) return { result: null };
    try {
      return { result: tailorGuardAndSettings(config, fs.readFileSync(guardPath, 'utf8'), fs.readFileSync(settingsPath, 'utf8'), { requireSandbox: argv.includes('--require-sandbox') }) };
    } catch (error) {
      return { error };
    }
  })();
  // 初期化は、テーラリングが書き換えない緩み(許可・既定の権限の形)を基準として記録する。その旨を注記に出す(合否に使わない)
  if (!prior && tailoredEnforcement.result) {
    for (const f of enforcementBaselineNotes(config, null)) {
      const loose = f.notes.filter((n) => /permissions\.allow|defaultMode|disableAllHooks/.test(n));
      if (loose.length) console.log(`[注記] ${f.path} の ${loose.join(' / ')} は、テーラリングで書き換えず、強制層の要約値の基準として記録する(以後の乖離には出ない)`);
    }
  }
  if (!prior && tailoredEnforcement.result && config.template?.digests) {
    config.template = {
      ...config.template,
      digests: enforcementDigestsWith(
        { ...config.template.digests },
        { '.claude/guard.json': tailoredEnforcement.result.guardText, '.claude/settings.json': tailoredEnforcement.result.settingsText }
      ),
    };
  }

  if (appended) sealChangeLog(config);

  const md = renderProfileMd(config, result);

  if (dryRun) {
    console.log(md);
    console.log('\n--- process.config.json ---\n');
    console.log(JSON.stringify(config, null, 2));
  } else {
    fs.writeFileSync(path.join(ROOT, 'process.config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(ROOT, 'PROCESS-PROFILE.md'), md, 'utf8');
    console.log('wrote process.config.json / PROCESS-PROFILE.md');

    // D-0 体制図の生成区間(席・責任者・担い手・運用形態の表、委任の範囲、改訂履歴)と、版
    if (fs.existsSync(d0Path)) {
      let text = fs.readFileSync(d0Path, 'utf8');
      // 版を上げるのは変化点だけである。変化点を経ない再生成では、体制図の版に触れない
      const bump = Boolean(change) && config.d0Version != null && String(config.d0Version) !== String(d0InFile);
      if (bump) {
        text = text.replace(/^(---\r?\n[\s\S]*?^version:)[ \t]*(.*)$/m, `$1 ${config.d0Version}`);
        // 承認者は D-0 の承認権限者、すなわち表1「体制と運用形態」の決定者の席の責任者(既定は事業決裁者)である。構成の席の責任者から
        // 読むので、D-0 には氏名も承認日も書かない(承認の記録の所在は人が書く)。変化点の決定者は節13 の列と、frontmatter の
        // last_change_decided_by に書く。決定を要しない変化点(厳しくする向き、発生)では、その旨を last_change_decided_by に書く。
        // 旧い様式(frontmatter に approver・approved_at の行を持つ D-0)は、従来どおり行を更新し、移行の手順を表示する(下)。
        // 変化点のたびに決定者の氏名で上書きしない(開発者の席の責任者が決めた担い手の変更で「体制図の承認者=開発者」になる)
        const last = config.changeLog.at(-1);
        const deciderSeat = (config.seats ?? []).find((s) => s.role === structureDeciderSeat(config));
        const approver = deciderSeat?.accountable
          ? personName(config, deciderSeat.accountable)
          : '(表1「体制と運用形態」の決定者の席の責任者が未記入。記入後の変化点で入る)';
        const decidedBy = last.decidedBy
          ? personName(config, last.decidedBy)
          : `決定を要しない変化点(${directionLabel(last)}。${KIND_NOTE[last.kind] ?? `変化点${last.changePoint ?? ''}`})`;
        const fmOf = (s) => s.split(/^---\s*$/m)[1] ?? '';
        const legacyFm = /^approver:/m.test(fmOf(text)) || /^approved_at:/m.test(fmOf(text));
        if (legacyFm) {
          // 「key:」の直後に必ず空白を1つ置く(空白の無い `approver:氏名` は YAML の鍵と値にならない)
          text = text
            .replace(/^(---\r?\n[\s\S]*?^approver:)[ \t]*(.*)$/m, `$1 ${approver}`)
            .replace(/^(---\r?\n[\s\S]*?^approved_at:)[ \t]*(.*)$/m, `$1 ${String(last.date).slice(0, 10)}`);
          console.log(
            `[注意] ${D0_FILE} は旧い様式です(frontmatter に approver・approved_at の行がある)。承認者は構成の決定者の席の責任者から読むため、` +
              '次の手順で新しい様式へ移してください: 節11 の「承認者」「承認日」の行を「承認の記録の所在」の行(組織の決裁の仕組みの記録の所在の参照、または PR の承認への参照)に替え、' +
              'frontmatter の approver・approved_at の行を削除する。氏名と日付は書きません'
          );
        }
        if (/^last_change_decided_by:/m.test(text.split(/^---\s*$/m)[1] ?? '')) {
          text = text.replace(/^(---\r?\n[\s\S]*?^last_change_decided_by:)[ \t]*(.*)$/m, `$1 ${decidedBy}`);
        } else {
          // 行が無い D-0 には、frontmatter の version の次の行として足す
          text = text.replace(/^(---\r?\n[\s\S]*?^version:[^\n]*\n)/m, `$1last_change_decided_by: ${decidedBy}\n`);
        }
      }
      // 案件 ID(frontmatter の project_id)は構成の projectId から埋める。様式の初期値(P-001)と空欄だけを書き換える。
      // 人が別の値を書いていれば上書きせず警告する(構成と D-0 の案件 ID がずれたままの状態は check-d0 が注意を出す)
      {
        const m = text.match(/^(---\r?\n[\s\S]*?^project_id:)[ \t]*(.*)$/m);
        const current = m ? m[2].trim().replace(/^["']|["']$/g, '') : null;
        if (m && config.projectId && (!current || current === 'P-001' || current === config.projectId)) {
          text = text.replace(/^(---\r?\n[\s\S]*?^project_id:)[ \t]*(.*)$/m, `$1 ${config.projectId}`);
        } else if (m && config.projectId && current !== config.projectId) {
          console.warn(`[警告] ${D0_FILE} の project_id(${current})が、構成の案件 ID(${config.projectId})と異なります。上書きしません。どちらかを直してください(構成は種別 settings の projectId)`);
        }
      }
      const applied = applyD0Sections(text, config);
      fs.writeFileSync(d0Path, applied.text, 'utf8');
      console.log(`wrote ${D0_FILE} (生成区間${bump ? `。版 ${d0InFile} → ${config.d0Version}` : ''})`);
      if (applied.missing.length) {
        console.warn(
          `[警告] ${D0_FILE} に、生成する欄の目印がありません(${applied.missing.map((k) => (D0_SECTIONS.includes(k) ? d0Marks(k)[0] : k)).join(' / ')})。` +
            'templates/00-d0-governance.md の節1・節12・節13 から目印の行を、節3 から「体制と運用形態」「標準変更カタログへの登録」の行を写し、もう一度 `node scripts/init/generate-profile.mjs --answers process.config.json` を実行してください。D-0 の検査は、目印の無い体制図を失敗させます'
        );
      }
    }

    // .claude/guard.json & settings.json の自動テーラリング（Issue）。内容は構成を書く前に作ってある(tailoredEnforcement)
    try {
      if (tailoredEnforcement.error) throw tailoredEnforcement.error;
      if (tailoredEnforcement.result) {
        const t = tailoredEnforcement.result;
        fs.writeFileSync(path.join(ROOT, '.claude/guard.json'), t.guardText, 'utf8');
        fs.writeFileSync(path.join(ROOT, '.claude/settings.json'), t.settingsText, 'utf8');
        for (const m of t.messages) console.log(m);
      }
    } catch (e) {
      console.warn(`[警告] .claude/guard.json または settings.json のカスタマイズ中にエラーが発生しました: ${e.message}`);
    }

    // 3. 案件タイプ (revenue, internal, oss) に応じた 06-project-brief.md テンプレートの選択的コピー（Issue）
    try {
      // 回答から導けないときは型を置かない(既定の型で企画書の様式を替えない)。様式は今の templates/06-project-brief.md のまま
      const productType = answers['q-product-type'];
      const sourceBrief = productType ? path.join(ROOT, `profiles/${productType}/templates/06-project-brief.md`) : null;
      const targetBrief = path.join(ROOT, 'templates/06-project-brief.md');

      if (sourceBrief && fs.existsSync(sourceBrief)) {
        fs.copyFileSync(sourceBrief, targetBrief);
        console.log(`[プロセス構成] 案件タイプ "${productType}" に合わせた 06-project-brief.md テンプレートを配置しました。`);
      } else {
        console.log(
          `[プロセス構成] 案件タイプ(q-product-type)${productType ? ` "${productType}" に対応する様式が profiles/ にありません` : 'が回答にありません'}。06-project-brief.md の様式は替えていません(今の templates/06-project-brief.md のままです)。` +
            '案件タイプ(revenue・internal・oss)の様式は初回の回答で決まります。構成(process.config.json)は手で編集しません。後から使うときは、`profiles/<型>/templates/06-project-brief.md` を `templates/06-project-brief.md` へ写します'
        );
      }
    } catch (e) {
      console.warn(`[警告] 案件タイプ別テンプレートのコピー中にエラーが発生しました: ${e.message}`);
    }

    // エージェントが起動時に読む文書へ、構成から導出した権限と経路を差し込む
    const claudeMd = path.join(ROOT, 'CLAUDE.md');
    if (fs.existsSync(claudeMd)) {
      const applied = applyProcessRules(fs.readFileSync(claudeMd, 'utf8'), config);
      if (applied === null) {
        console.warn(`[警告] CLAUDE.md に ${RULES_BEGIN} / ${RULES_END} がありません。構成依存部分を差し込めませんでした`);
      } else {
        fs.writeFileSync(claudeMd, applied, 'utf8');
        console.log('wrote CLAUDE.md (構成依存部分)');
      }
    }
    // 開発の基盤。初回の G-5 を通すための最小のファイルを、無いものだけ作る
    if (!prior) {
      printScaffold(scaffoldStack(config.adapters.stack));
      console.log('');
      console.log(
        '[最初のコミット] 生成物と基盤のファイルを、ブランチ(例: chore/process-init)で PR にして main へ入れる。main へ直接コミットしない。' +
          'PR の本文の末尾の段落(トレーラ)に `Spec: setup` を書く。独立レビュー(G-6)を適用する体制では、PR を経ないコミットは出荷判定の証跡で欠落になる'
      );
    }
    if (config.shipBlocked) {
      console.log('');
      console.log(`[出荷不可] ${config.shipBlocked.reason}`);
    }
    if (config.unmet.length) {
      console.log('');
      console.log('[未達] 次のゲートは目的を達成する構成を示せていません:');
      for (const u of config.unmet) console.log(`  - ${u.label}: ${u.reason}`);
    }
    if (config.deviations.length) {
      console.log('');
      console.log('[逸脱・列挙に無い離脱] 次のゲート・兼務は、標準が要求する属性を欠いています:');
      for (const d of config.deviations) console.log(`  - ${d.label}(${deviationTerm(d)}): ${d.rule}`);
    }
    // ブランチ保護。初期化の直後に、適用のコマンドを出す。適用は人が行う。独立レビューを強制しない構成でも、
    // 承認を強制しないルールセットを置く。プランによって私有リポジトリでは使えない(README「ブランチ保護」)
    if (!prior) {
      console.log('');
      console.log(
        `[ブランチ保護] 人が適用する(エージェントは実行しない): gh api repos/{owner}/{repo}/rulesets --input .github/rulesets/${config.ruleset ?? 'checks-only'}.json` +
          (config.ruleset ? '' : '。独立レビュー(G-6)の承認は強制せず、強制 push と削除だけを止める(直接の push を許す。PR を必須にするなら、適用の前に checks-only-pr.json を選ぶ)')
      );
      // 担い手の名義の問い(標準 第3章 3.5.3 要求事項1。IMPL-0428)。回答をそのまま写す。推測で埋めない
      console.log('');
      const pa = initPerformerAccount;
      console.log(
        isObject(pa) && pa.kind === 'dedicated'
          ? `[名義] AI の担い手は専用のアカウント(@${pa.account?.login} #${pa.account?.id})で動くと申告した。人確定に限らない席に書いた。担い手の実行環境で env-check を実行し、認証したアカウントを名簿と照合する`
          : isObject(pa) && pa.kind === 'shared'
            ? '[名義] AI の担い手は自分たちのアカウントで動くと申告した(共有)。相手は席の責任者から補う。名簿を記入した後、/process-change(種別 performer)で person を書く。共有は列挙に無い離脱として表示し続ける'
            : `[名義] AI の担い手の名義は${pa === undefined ? '問いの回答が無い' : 'まだ決めていない'}(未申告)。担い手を宣言した席は、席の責任者と名義を共有するものとして扱い、列挙に無い離脱として表示する。決めたら /process-change(種別 performer)で申告する`
      );
    }
    // 署名を必須にする構成で記録用ブランチが無いとき、作り方を案内する(承認レビューの写しが作られず、承認が数えられなくなるため)
    const recordsNotice = recordsBranchNotice(config, ROOT);
    if (recordsNotice) {
      console.log('');
      console.log(`[記録用ブランチ] ${recordsNotice}`);
    }
    // 次の一手。状態から機械が導出する。失敗しても構成の書き込みは終わっている
    const next = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gate/next.mjs'), '--brief'], { cwd: ROOT, encoding: 'utf8' });
    if (next.status === 0 && next.stdout.trim()) {
      console.log('');
      console.log(next.stdout.trimEnd());
    }
  }
}


/**
 * .claude/guard.json と settings.json のテーラリング(Issue)。ファイルを書かずに、書く内容を返す。
 * 初期化が強制層の要約値を、書く前の内容から記録するために分けた。
 * 戻り値: { guardText, settingsText, messages }
 */
export function tailorGuardAndSettings(config, guardSource, settingsSource, { requireSandbox = false } = {}) {
  const messages = [];
  const guardObj = JSON.parse(guardSource);
  const settingsObj = JSON.parse(settingsSource);
  // 既存の settings.json が permissions を持たない持ち込みでも、遮断の書き込みを飛ばさない
  if (!settingsObj.permissions || typeof settingsObj.permissions !== 'object') settingsObj.permissions = {};
  // 道具の利用統計を既定で送らない(DO_NOT_TRACK。標準 第5章 5.8.6)。
  // 採用者が値を変えた場合は残す(送ると決めるのは組織の判断であり、/process-change ではなく AI維持管理者の承認による強制層の変更)
  if (!settingsObj.env || typeof settingsObj.env !== 'object') settingsObj.env = {};
  if (settingsObj.env.DO_NOT_TRACK === undefined) settingsObj.env.DO_NOT_TRACK = '1';
  // 確認を省くモード(bypassPermissions)に入れないようにする。このモードでは、確認つきの操作と、許可の一覧に無い宛先への通信が、
  // 確認なしに通る(標準 第5章 5.8.6)。版管理下の設定は、各自の端末の設定で外せる。外せなくするのは組織の管理用の設定
  settingsObj.permissions.disableBypassPermissionsMode = 'disable';

  // 1. 最小限の保護パターン（Category A & B）
  const baseProtectedPatterns = [
    { "pattern": ".claude/settings.json", "reason": "遮断の定義そのもの。書き換えられると他がすべて無効になります" },
    { "pattern": ".claude/guard.json", "reason": "遮断の定義そのもの。書き換えられると他がすべて無効になります" },
    { "pattern": ".claude/hooks/**", "reason": "書き込み遮断フック。書き換えられると遮断が無効になります" },
    { "pattern": "process.config.json", "reason": "有効なゲートと品質閾値（カバレッジ等）の正本" },
    { "pattern": "PROCESS-PROFILE.md", "reason": "人間向けのプロセス構成正本（ゲート、未達、逸脱と列挙に無い離脱の記録）" },
    { "pattern": "CODEOWNERS", "reason": "PR の自動アサインと承認ルール" },
    { "pattern": ".github/CODEOWNERS", "reason": "PR の自動アサインと承認ルール" }
  ];
  // 追記だけの置き場(判定記録と写しの置き場)。既にあるファイルの編集を、フック guard-write.mjs が拒否する(新しいファイルは拒否しない。
  // 草案の文脈が新しい様式の機械が出す欄を埋める経路は残す)。成立した記録の変更は、出荷の集約が書き換えとして欠落に数える
  //
  const appendOnlyPatterns = [
    // 置き場は記録用ブランチ(作業木に取り出した records/)に限る(裁定 R-1。基底ブランチの docs/ は対象にしない。突合 L-3)。
    // フックは Write・Edit の道具だけに効き、Bash による編集(sed -i・リダイレクト)は止めない(抑止の層)
    { "pattern": "records/**", "reason": "判定記録と承認レビューの写しの置き場(記録用ブランチ)。成立した記録は書き換えません。訂正は元の記録を指す訂正の記録を人が足します" }
  ];

  const standardSecrets = [
    "Read(./.env)",
    "Read(./.env.*)",
    "Read(./**/*.pem)",
    "Read(./**/*.key)",
    "Read(./**/id_rsa*)",
    "Read(./**/.aws/**)",
    "Read(./**/.ssh/**)",
    // ホームの認証情報。リポジトリの中の型(./)は、ホームに掛からない。gh・npm・git・docker・kubectl の認証情報は含めない
    // (拒否は隔離の中のシェルにも効き、このテンプレートの手順が使う gh などの命令が動かなくなるため。読めることは README に開示する)
    "Read(~/.ssh/**)",
    "Read(~/.aws/**)",
    "Read(~/.azure/**)",
    "Read(~/.config/gcloud/**)",
    "Read(~/AppData/Roaming/gcloud/**)",
    "Read(~/.gnupg/**)"
  ];

  // 保管領域の読み込みの拒否(標準 第3章 3.11.4 要求事項7)。ステージと guard.enabled に依らず残す。
  // 全部を置き換えた判断記録・廃止した判断記録も、ここへ移して読み込みから外す(第6章 テンプレ2「置き換えと廃止」)
  const standardArchive = [
    "Read(./context/_archive/**)"
  ];

  // 例外承認・停止の解除の宣言行のレビューを、AI の担い手が出さない(標準 第4章「判定記録を基底ブランチへ入れる操作」、
  // IMPL-0417)。レビューは記名者本人のアカウントの操作として帰属の裏づけに数えるため、
  // 担い手が記名者の認証情報で動く構成では、担い手がレビューを出すと帰属が崩れる。standardBash から移した。
  // ステージと guard.enabled に依らず残す。gh api で直接レビューを作る経路は、前方一致で表せる形をここで、それ以外を Bash のフック(guard-bash.mjs)で拒否する。
  // 常駐の規則が残りを受ける
  const standardReview = [
    "Bash(gh pr review:*)",
    // PR のマージ。フック(guard-bash.mjs)が guard.enabled に依らず拒否するため、権限設定も拒否に揃える(確認つきにしない)
    "Bash(gh pr merge:*)",
    // 認証情報そのものの読み出しと、前方一致で表せる書き込みの形の gh api(標準 第3章 3.5.3)。-f・-F・--input による POST と GraphQL の mutation は .claude/hooks/guard-bash.mjs が拒否する(どちらも抑止の層)
    "Bash(gh auth token:*)",
    "Bash(gh api -X POST:*)",
    "Bash(gh api --method POST:*)",
    "Bash(gh api -X PUT:*)",
    "Bash(gh api --method PUT:*)",
    "Bash(gh api -X PATCH:*)",
    "Bash(gh api --method PATCH:*)",
    "Bash(gh api -X DELETE:*)",
    "Bash(gh api --method DELETE:*)"
  ];

  const standardCategoryAB = [
    "Edit(./.claude/settings.json)",
    "Edit(./.claude/guard.json)",
    "Edit(./.claude/hooks/**)",
    "Edit(./process.config.json)"
  ];

  const standardCategoryC = [
    "Edit(./.github/rulesets/**)",
    "Edit(./.github/workflows/**)",
    "Edit(./.githooks/**)",
    "Edit(./adapters/**)",
    "Edit(./scripts/gate/**)",
    "Edit(./scripts/vendor/**)"
  ];

  const standardBash = [
    "Bash(git push --force:*)",
    "Bash(git push -f:*)"
  ];

  // 以前の版が書いた、道具が照合しない行。再生成で外す(残すと採用者が足した規則と読まれ、起動のたびに警告が出る)。
  // ファイルの書き込みは Edit の行がすべての書き込みの道具に効く。ルールセットへの書き込みは gh api の書き込みの形の拒否とフックが受ける
  const retired = ["Write(./scripts/vendor/**)", "Bash(gh api repos/*/rulesets:*)"];

  // PowerShell の道具にも、Bash と同じ命令の拒否を掛ける(Bash の規則は PowerShell の道具に掛からない)
  const asPowerShell = (rules) => rules.filter((r) => r.startsWith('Bash(')).map((r) => r.replace(/^Bash\(/, 'PowerShell('));
  standardReview.push(...asPowerShell(standardReview));
  standardBash.push(...asPowerShell(standardBash));

  // テンプレート標準プロセスが管理する全遮断パターンの集合
  const allStandardRules = [
    ...standardSecrets,
    ...standardArchive,
    ...standardReview,
    ...standardCategoryAB,
    ...standardCategoryC,
    ...standardBash,
    ...retired
  ];

  // 既存の deny リストを取得し、カスタム（手動追加）されたルールを抽出（Issue 解決）
  const existingDeny = Array.isArray(settingsObj.permissions?.deny) ? settingsObj.permissions.deny : [...standardSecrets];
  const customDenyRules = existingDeny.filter(rule => !allStandardRules.includes(rule));

  // 2. guard.enabled の設定。事業ステージ(PoC を含む)に依らず有効にする(標準 第8章 軸B「本軸は、強制層に置くと決めた規則
  // そのものを動かしません」)。かつては PoC で無効にしており が
  // 退けた「S0 に限り強制層の適用を免除する」を初期化が既定で行っていた(評価で重大)。
  // 外すのは process.config.json の guard の上書き(期限 guard.reviewBy と理由 guard.reason を要し、契約検査が期限を確かめる)だけ
  let guardEnabled = true;
  let isOverridden = false;
  // AI の担い手のマージ(gh pr merge)。フック(guard-bash.mjs)が .claude/guard.json の performerMerge を読む。
  // guard.enabled に依らない値で、既定は false(拒否)。許すのは人の決定(緩める向きの変化点。process-compass #495)
  const performerMergeAllowed = config.guard?.performerMerge === true;
  guardObj.performerMerge = performerMergeAllowed;
  if (performerMergeAllowed) {
    messages.push('[プロセス構成] AI の担い手のマージを許す設定(guard.performerMerge: true)です。gh pr merge の拒否を権限設定から外し、フックは gh pr merge(--admin を除く)を通します。承認・レビュー(gh pr review)と、gh api・curl による PR のマージは拒否のままです。AI の担い手のマージは承認ではありません');
  }

  // 人の判定の写し(gh pr review --comment と records への push)。フックが .claude/guard.json の performerRecord を読む。
  // 既定は false(拒否)。許すのは人の決定(緩める向きの変化点。process-compass #497)
  const performerRecordAllowed = config.guard?.performerRecord === true;
  guardObj.performerRecord = performerRecordAllowed;
  if (performerRecordAllowed) {
    messages.push('[プロセス構成] 人の判定を AI の担い手が写すことを許す設定(guard.performerRecord: true)です。gh pr review の拒否を権限設定から外し、フックはコメントのレビュー(gh pr review --comment)と記録用ブランチ records への push を通します。承認(--approve)と変更要求(--request-changes)は拒否のままです。写すのは、席の責任者が質問への回答で行った判定だけです(質問の文と回答を添える)。');
  }

  if (config.guard && typeof config.guard.enabled === 'boolean') {
    guardEnabled = config.guard.enabled;
    isOverridden = true;
  }

  if (!guardEnabled) {
    guardObj.enabled = false;
    guardObj.protectedPatterns = baseProtectedPatterns;

    // guard.enabled: false（一時緩和・探索フェーズ）の時は、標準の編集・書き込み遮断や Bash 遮断を一切適用せず、
    // 最小限の秘匿ファイル Read 遮断および利用者が手動で追加したカスタムルールのみを残します（Issue 解決）。
    settingsObj.permissions.deny = [
      ...standardSecrets,
      ...standardArchive,
      ...standardReview,
      ...customDenyRules
    ];

    messages.push(`[プロセス構成] process.config.json の上書き設定を検出したため、ガードを無効化（enabled: false）状態のまま維持しました。settings.json の編集遮断や Bash 遮断も一時的に解放されています。理由: ${config.guard.reason || '未記入'}`);
    // 自己修正のロック中のテストへの書き込みの遮断(5.8.5 の禁止事項3)は、enabled に依らずフックが適用する
    messages.push('[プロセス構成] 自己修正のロック中のテストへの書き込みの遮断(5.8.5 の禁止事項3)は、段階に依らず有効です(scripts/gate/self-heal.mjs)。');
  } else {
    // 事業ステージに依らず、エージェント用ガードを有効化（enabled: true）し、
    // 標準規定に基づき検査コードやワークフロー（Category C）への厳格な書き込み制限（ロックダウン）を有効にします
    guardObj.enabled = true;
    guardObj.appendOnlyPatterns = appendOnlyPatterns;

    guardObj.protectedPatterns = [
      ...baseProtectedPatterns,
      { "pattern": ".github/rulesets/**", "reason": "ブランチ保護ルール。書き換えられると独立レビューの強制力が失われます" },
      { "pattern": ".github/workflows/**", "reason": "CI ワークフロー定義。書き換えられると自動検証がバイパスされます" },
      { "pattern": "adapters/**", "reason": "スタック別アダプタ定義。書き換えられると検査コマンドの偽装が可能です" },
      { "pattern": "scripts/gate/**", "reason": "ゲート検証コード。書き換えられると合否判定ロジックの書き換えが可能です" },
      { "pattern": "scripts/vendor/**", "reason": "テーラリング規則。書き換えられると不変条件の無効化が可能です" }
    ];

    settingsObj.permissions.deny = [
      ...standardSecrets,
      ...standardArchive,
      // AI の担い手のマージを構成が許したとき(guard.performerMerge: true)は、gh pr merge の拒否だけを外す。
      // 許可リストへは足さない(実行のたびの確認は、利用者の権限のモードに従う)。gh pr review の拒否は残す(process-compass #495)
      // 人の判定の写しを構成が許したとき(guard.performerRecord: true)は、gh pr review の拒否も外す(承認と変更要求はフックが拒否する)
      ...standardReview.filter((r) => !(performerMergeAllowed && /\(gh pr merge:\*\)$/.test(r)) && !(performerRecordAllowed && /\(gh pr review:\*\)$/.test(r))),
      ...standardCategoryAB,
      ...standardCategoryC,
      ...standardBash,
      ...customDenyRules
    ];

    if (isOverridden) {
      messages.push(`[プロセス構成] process.config.json の上書き設定を検出したため、ガードを有効化（enabled: true）状態に維持し、全ファイルを厳格にロックダウン（遮断）しました。理由: ${config.guard.reason || '未記入'}`);
    } else {
      messages.push('[プロセス構成] エージェント用ガードを有効化（enabled: true）し、検査コードやワークフロー（Category C）への直接編集をロックダウン（遮断）しました。事業ステージ（PoC を含む）に依らず有効です（標準 第8章 軸B）。');
    }
  }

  // 実行基盤の隔離(Claude Code の sandbox。標準 第5章 5.8.6 要求事項3 のシェルとネットワーク。IMPL-0506)。
  // 隔離を有効にし、隔離の外での実行の要求を拒み、許可する宛先をテンプレート自身の手順が通信する宛先に限る。
  // 採用者が足した宛先は残す(社内レジストリなど。足すのは緩める向きで、強制層の変更として AI維持管理者が承認する)。
  // 隔離はシェルだけに掛かる(ファイルの道具・MCP・フックは隔離の外)。確認済みの基盤は WSL2 だけで、ネイティブの Windows では効かない(IMPL-0507)。
  // この生成は設定の値を置くだけで、隔離が効くことは確かめない(EV-0318)
  const sandbox = settingsObj.sandbox && typeof settingsObj.sandbox === 'object' && !Array.isArray(settingsObj.sandbox) ? settingsObj.sandbox : {};
  const keptDomains = Array.isArray(sandbox.network?.allowedDomains) ? sandbox.network.allowedDomains.filter((d) => typeof d === 'string') : [];
  settingsObj.sandbox = {
    ...sandbox,
    enabled: true,
    allowUnsandboxedCommands: false,
    // 隔離が使えないときに起動しない設定。全員の端末で隔離が使えるチームだけが、初期化の --require-sandbox で選ぶ。
    // 一律の既定にしない(使えない端末の人が設定ごと外し、ほかの拒否も失うため。見込みで、測っていない)。一度置いた値は再生成で変えない
    ...(requireSandbox ? { failIfUnavailable: true } : {}),
    network: { ...(sandbox.network ?? {}), allowedDomains: [...new Set([...SANDBOX_DEFAULT_DOMAINS, ...keptDomains])] },
  };

  return {
    guardText: JSON.stringify(guardObj, null, 2) + '\n',
    // テンプレートのフックの登録を併合する(既存の登録は残す)。既存の settings.json を残す持ち込みで、登録が黙って外れないようにする
    // (5.8.5 の禁止事項3 の機械の遮断)
    settingsText: JSON.stringify(mergeHookRegistration(settingsObj), null, 2) + '\n',
    messages,
  };
}

/**
 * 権限設定(.claude/settings.json)と遮断の定義(.claude/guard.json)を初めて要約値に記録するときの、テンプレートの既定との差。
 * 既定は、この構成で tailorGuardAndSettings が作る内容とする。記録済みのパスは対象にしない。
 * 戻り値: [{ path, matchesTemplate, notes: [文] }](合否には使わない)
 */
export function enforcementBaselineNotes(config, recordedDigests, root = ROOT) {
  const paths = ['.claude/settings.json', '.claude/guard.json'];
  const fresh = paths.filter((p) => !(recordedDigests && p in recordedDigests));
  if (!fresh.length) return [];
  const read = (p) => (fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p), 'utf8') : null);
  const guardText = read('.claude/guard.json');
  const settingsText = read('.claude/settings.json');
  if (guardText === null || settingsText === null) return fresh.map((p) => ({ path: p, matchesTemplate: false, notes: ['ファイルが無い'] }));
  let t;
  try {
    t = tailorGuardAndSettings(config, guardText, settingsText);
  } catch (e) {
    return fresh.map((p) => ({ path: p, matchesTemplate: false, notes: [`読めない(${String(e.message).split('\n')[0]})`] }));
  }
  const out = [];
  if (fresh.includes('.claude/settings.json')) {
    const cur = JSON.parse(settingsText);
    const tpl = JSON.parse(t.settingsText);
    const notes = [];
    const curDeny = new Set(cur.permissions?.deny ?? []);
    const missing = (tpl.permissions?.deny ?? []).filter((r) => !curDeny.has(r));
    if (missing.length) notes.push(`テンプレートの遮断のうち無いもの ${missing.join(', ')}`);
    const allow = cur.permissions?.allow ?? [];
    if (allow.length) notes.push(`許可(permissions.allow) ${allow.join(', ')}`);
    if (cur.permissions?.defaultMode) notes.push(`既定の権限の形(defaultMode) ${cur.permissions.defaultMode}`);
    if (cur.disableAllHooks === true) notes.push('disableAllHooks が true');
    if (settingsText !== t.settingsText && !notes.length) notes.push('内容がテンプレートの既定と異なる(遮断の不足・許可・既定の権限の形には当たらない)');
    out.push({ path: '.claude/settings.json', matchesTemplate: settingsText === t.settingsText, notes });
  }
  if (fresh.includes('.claude/guard.json')) {
    const cur = JSON.parse(guardText);
    const tpl = JSON.parse(t.guardText);
    const notes = [];
    if (cur.enabled !== tpl.enabled) notes.push(`enabled が ${cur.enabled}(既定は ${tpl.enabled})`);
    const curP = new Set((cur.protectedPatterns ?? []).map((x) => x.pattern));
    const missing = (tpl.protectedPatterns ?? []).map((x) => x.pattern).filter((x) => !curP.has(x));
    if (missing.length) notes.push(`テンプレートの保護のうち無いもの ${missing.join(', ')}`);
    if (guardText !== t.guardText && !notes.length) notes.push('内容がテンプレートの既定と異なる(有効・保護の不足には当たらない)');
    out.push({ path: '.claude/guard.json', matchesTemplate: guardText === t.guardText, notes });
  }
  return out;
}
