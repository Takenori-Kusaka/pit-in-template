// 現在の状態から、次の一手を出す。決定的であり、AI に判定させない。
//
//   node scripts/gate/next.mjs            機能(F)ごと・ロールごとの段階と次の一手
//   node scripts/gate/next.mjs --brief    セッションの開始時に注入する要約(数百トークン)
//   node scripts/gate/next.mjs --json     機械可読
//   node scripts/gate/next.mjs --role <ロール>   ロールの詳細(判定するゲート・受信箱など)と、そのロールの次の一手
//   node scripts/gate/next.mjs --remaining-periods N --confirmed YYYY-MM-DD   到達の見込みの入力(比べる残りの期間。SC-M を確定した日)
//   node scripts/gate/next.mjs --scopes   標準の条項の適用範囲と判定の単位
//   node scripts/gate/next.mjs --offline  記録用ブランチの fetch と gh api を行わない(手元の参照だけで読む)
//   node scripts/gate/next.mjs --pickup <ラベル> <対象> [--from <前のラベル>]   受信箱から拾った作業単位に、着手の前提の判定記録があるか(第3章 3.5.5 要求事項5)
//
// 未確定事項の印([NEEDS CLARIFICATION])が残る機能は G-2・G-4 の判定待ちへ進めない(G-2・G-4 の前提条件1)。
// G-4 の判定待ちには、どのタスクにも現れない受入基準の一覧を材料として添える(G-4 基準6。合否は出さない)。
//
// 読むもの: process.config.json、docs/D-0-governance.md(check-d0 と、節3 の手で書く行の空欄)、docs/project-brief.md、
// docs/assumptions.md(前提の台帳の有無だけ)、
// 判定記録(下記の 3 つの出所)、specs/F-NNN/(spec.md・plan.md)、ローカルの git(既定ブランチのトレーラ
// `Spec: F-NNN / Task-N` と、ブランチ feature/F-NNN-task-N)、自己修正のロック(self-heal.mjs)。
//
// 判定記録の出所は 3 つである(読み方は records.mjs)。どれも「記録が無い = 未判定」。
//   (a) 基底ブランチの docs/gates/*.md(様式。従来どおり)
//   (b) 記録用ブランチ records の records/gates/*.md(様式。対象が PR でない判定の受け皿)
//   (c) 記録用ブランチ records の records/reviews/pr-<番号>.json(承認レビューの写し。record-copy.yml がマージを契機に置く)。
//       宣言行(1 行目 `G-4: 通過` / `G-4: 差し戻し / 基準 N / 期限 YYYY-MM-DD`)つきの判定者本人のレビューを G-2・G-3・G-4 の
//       記録として読む。通過は、レビューの commit_id が取り込んだ版(head)と一致するものだけを成立と見る。ずれたものは
//       「確定していない版を取り込んだ」として未判定に戻す。G-6 は、承認者本人の挙動要約つきの承認(承認者ごとの最後の状態。
//       bot を除く。commit_id が head と一致)を記録として読む。G-2・G-4 の宣言行つきの承認は G-6 に数えない
//   写しを機能へ対応づける手がかりは、PR 本文の `Spec:` トレーラ(check-pr.mjs と同じ形)、または PR のタイトル・ブランチ名の
//   F-NNN。写しに PR 本文が無ければ、取り込んだコミット(merge_commit_sha)のメッセージ、次に gh api で補う。どれでも引けなければ
//   「対応づけ不能」として注記に出す(推測で機能へ割り当てない)
//
// 出す一手は3種類である。
//   command      AI の担い手が実行してよいコマンド
//   human-wait   人の判断待ち(ゲートの判定、任免、受入基準へ戻る判断、出荷の実行など)。終端であり、
//                AI の担い手が実行するコマンドを出さない。待つ席と受信箱のラベルを出す
//   undetermined 判定できない。理由を出し、推測で次のコマンドを出さない
//
// 限界: PR・ラベル・CI の状態は見ない。ネットワークを使うのは、記録用ブランチが手元に無いときの fetch 1 回と、写しを機能へ
// 対応づける PR 本文の補完(gh api)だけである(--brief と --offline では行わない)。それ以外はローカルの git にある情報だけで判定する。

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { overdueExceptionNote, validDay } from './exception-expiry.mjs';
import { ROOT, resolveSigner, isGateActive, readGateRecords, readGateReferences, personName, structureDeciderSeat, MODE_LABEL, localDay, reviewersRequiredOf, corePathsOf, hasBehaviorSummary, behaviorSummaryShortfall, aiNameReason, identifyAccount, accountsWithoutId, numericAccountId, trackedFiles, unmatchedCoreText, nameConfirmationNotices } from './config.mjs';
import { readRecordsBranch, judgementsFromCopy, headMatches, parseDeclaration, recordFromForm, RECORDS_REF, REVIEWS_DIR, GATES_DIR } from './records.mjs';
import { readLock } from './self-heal.mjs';
import { missingShipRecordsNote } from './ship-records.mjs';
import { doneConditionOf, isDefaultDoneCondition, unitPeriodDaysOf } from './brief-estimates.mjs';
import { briefScopeRowState, BRIEF_SCOPE_GAP_TEXT } from './coverage-check.mjs';
import { readTrialChecklist } from './trial-checklist.mjs';
import { correctionGapNote } from './adoption-trial.mjs';
import { samplingOverdueNote, quarterOf as sampleQuarterOf } from './content-sampling.mjs';
import { countClarifications, unmappedCriteria } from './verification-trace.mjs';
import { autonomyState, readAutonomyRecords, autonomyNoteLines, warningLines, specTrailersOf, specTaskOfLine } from './autonomy.mjs';
import { undefinedValues } from './detection-values.mjs';
import { lastParagraph } from './check-pr.mjs';
import { retiredDetectionTypes, valueOwnerAgreementState, observationWindowAt } from './config.mjs';
import { mailboxFor, renderRoleCard, renderClauseScopes, renderEscalation, seatPairingNotes, d0LegacyOnlySections, pendingTightenings } from '../init/generate-profile.mjs';
import { readPolicy, continuityState, coreRemediationState, coreRemediationLines, readSeededRecord, aiIdentityMismatch, humanFinderState, competenceState, appointmentConfirmationState, readEnvCheck, checkAuthority, coreReviewText, qaAffiliationText } from './org-assurance.mjs';
import { soloMaintainer } from './material-attribution.mjs';
import { clJudgmentState, clJudgmentText, clStopText, gateRecordsForCl } from './cl-judgment.mjs';
import { usageGuard } from './usage.mjs';
usageGuard(import.meta.url, { known: ['--brief', '--json', '--role', '--remaining-periods', '--confirmed', '--scopes', '--offline', '--pickup', '--from', '--today'] });

/**
 * 直近の出荷の集約の出力(evidence/evidence.json。.gitignore の下。手元で集約を実行したときだけある)。
 * 10名以上の規則の件数(項目1)は PR のレビューを読んで初めて出るため、次の一手は PR を読まず、集約の出力を写す。
 * 集約の後に既定ブランチが進んでいれば、その旨を添える(件数は集約の時点のもの)
 */
function lastAggregate() {
  const p = path.join(ROOT, 'evidence/evidence.json');
  if (!fs.existsSync(p)) return null;
  try {
    const ev = JSON.parse(fs.readFileSync(p, 'utf8'));
    const toCommit = ev.range?.toCommit ?? null;
    const behindRaw = toCommit ? git(['rev-list', '--count', `${toCommit}..HEAD`]) : null;
    const behind = behindRaw === null ? null : Number(behindRaw);
    return {
      independence: ev.assurance?.independence ?? null,
      range: ev.range ?? null,
      generatedAt: typeof ev.generatedAt === 'string' ? ev.generatedAt : null,
      behind: Number.isFinite(behind) ? behind : null,
    };
  } catch {
    return null;
  }
}

const PASS = '通過';
const REJECT = '差し戻し';

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** ゲートを判定する席(ロール)を構成から引く */
function gateRole(config, key) {
  return (config.roles ?? []).find((r) => r.gatesOwned.includes(key)) ?? null;
}

/** 席の表示(席名と責任者)と受信箱のラベル */
function seatOf(config, roleId) {
  const role = (config.roles ?? []).find((r) => r.id === roleId);
  const seat = (config.seats ?? []).find((s) => s.role === roleId);
  const who = seat?.accountable ? personName(config, seat.accountable) : '責任者未記入';
  return {
    role: roleId,
    name: `${role?.name ?? roleId}(${who})`,
    labels: mailboxFor(config)[roleId]?.inbox ?? [],
  };
}

function gateLabel(config, key) {
  return config.gates?.[key]?.label ?? key.toUpperCase();
}

/** ゲートの構成のキー(g4)から、/gate の引数(G-4)を作る */
const gateArg = (key) => key.toUpperCase().replace(/^G(\d)/, 'G-$1');

// 読むべき補助ファイルの所在(段2)。入口のスキルが1枚だけ読ませる。どれを読むかを AI に選ばせないため、ここで出す
const SKILL = '.claude/skills';
const READ = {
  gate: (key) => `${SKILL}/gate/gates/${gateArg(key)}.md`,
  artifact: (file) => `${SKILL}/artifact/artifacts/${file}.md`,
  change: (kind) => `${SKILL}/process-change/kinds/${kind}.md`,
};

/**
 * ゲートの判定待ち(人の判断待ち)を組み立てる。records を渡すと、記録の受け皿(判定者本人のレビュー / 様式)を
 * 対象に合わせて「その後」に出す(recordRoute)
 */
function gateWait(config, key, target, extra = {}, records = null) {
  const role = gateRole(config, key);
  if (!role) {
    return { kind: 'undetermined', reason: `${gateLabel(config, key)} を判定する席が構成にありません(未達の可能性)。PROCESS-PROFILE.md の「未達のゲート」を人が確かめる` };
  }
  const seat = seatOf(config, role.id);
  return {
    kind: 'human-wait',
    what: `${gateLabel(config, key)} の判定${target ? `(対象 ${target})` : ''}`,
    seat,
    after: `記録の作成で判定が成立する。${recordRoute(key, target, records ?? [])}`,
    read: READ.gate(key),
    roles: [
      { role: role.id, action: `${gateLabel(config, key)} を判定し、記録する(人が判定する。受け皿は \`/gate ${gateArg(key)}\`)` },
      { role: 'ai-agent', action: 'この項目で実行するコマンドはありません。質問のツールで判定者に聞き、並行して進められる項目を進める' },
    ],
    ...extra,
  };
}

const forTarget = (r, target) => target === null || (r.target ?? '').split(/[\s,、/]+/).includes(target);

/** 記録の「対象」が当該の PR を指すか(写しの PR 番号、または様式の対象の `PR `) */
const refersPr = (r, n) => r.prNumber === n || new RegExp(`PR\\s*#?${n}(?!\\d)`).test(r.target ?? '');

// ---------------------------------------------------------------- 判定記録の 3 つの出所
//
// 3 つの出所の記録を同じ形に揃える。{ file, source, gate, target, result, resultRaw, judgedAt, ... }。
// 写しから起こした記録は prNumber・reviewId・commitId・login を持つ。通過に数えない記録は issue に理由を持つ
// (結果欄が 2 値でない、確定していない版を取り込んだ、挙動要約が無い、など)。passed は issue の無い「通過」だけを数える。
// 判定者が席の責任者本人かは、ここでは照合しない(docs/gates/ の様式と同じ。出荷の証跡の集約と内部監査が確かめる)

/** 対象が PR として存在し得るゲート(判定者本人のレビューの本文が受け皿になるもの。標準 第4章「判定の成立」) */
const PR_RECORD_GATES = new Set(['g2', 'g3', 'g4', 'g6']);

/**
 * 様式の本文から記録を起こす(記録用ブランチの様式に使う)。欄の読み方は records.mjs の recordFromForm(docs/gates/ を読む
 * config.mjs の readGateRecords と同じ)。対象の欄だけは ` / ` を含んでも読む(G-2・G-4 の対象「機能の ID / 確定した版」の形)
 */
export function gateRecordFromText(text, file, source = 'records-branch') {
  return recordFromForm(text, file, source);
}

/** check-pr.mjs が読むトレーラ `Spec: F-NNN / Task-N` と同じ形 */
const SPEC_LINE = /^Spec:\s*(F-\d+)\s*\/\s*(Task-\d+)\s*$/m;

/**
 * PR の記録(本文・タイトル・ブランチ名)から機能 ID を引く。手がかりは、本文の `Spec:` トレーラ、タイトル・ブランチ名の F-NNN
 * (ブランチ名 feature/F-NNN-task-N からはタスクも)。引けなければ null(推測で割り当てない)
 */
export function featureOfPr(info) {
  if (!info) return null;
  const m = String(info.body ?? '').match(SPEC_LINE);
  if (m) return { feature: m[1], task: m[2], from: 'Spec トレーラ' };
  for (const [from, text] of [['タイトル', info.title], ['ブランチ名', info.headRef]]) {
    const f = String(text ?? '').match(/(?<![A-Za-z0-9])F-(\d+)/i);
    if (!f) continue;
    const t = String(text ?? '').match(/(?<![A-Za-z0-9])task-(\d+)/i);
    return { feature: `F-${f[1]}`, task: t ? `Task-${t[1]}` : null, from };
  }
  return null;
}

/** ISO の日時を、様式の判定日時と同じ形(ローカルの YYYY-MM-DD HH:MM)にする。読めなければ null */
function localStamp(iso) {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return null;
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const short = (sha) => (sha ? String(sha).slice(0, 7) : '(無し)');

/** 写しの user が bot か。写しに user.type があれば使い、無ければ login の形(aiNameReason)で見る */
const isBotUser = (user) => String(user?.type ?? '').toLowerCase() === 'bot' || Boolean(aiNameReason(user?.login ?? '', { account: true }));

/**
 * 承認レビューの写し 1 件から記録を起こす。prInfo は PR の記録({ body, title, headRef })。config を渡すと、G-6 の承認者を
 * 名簿(people の accounts)と対応づける(名簿が無い構成では対応づけを行わない)。
 *   - 宣言行つきのレビュー(判定者本人の判定。G-2・G-3・G-4 と、G-6 の差し戻し): 結果は宣言行の 2 値。通過は commit_id が
 *     取り込んだ版(head)と一致するものだけを成立と見る。ずれは issue「確定していない版を取り込んだ」
 *   - G-6 の通過: 承認者ごとの最後の状態が APPROVED で、挙動要約の形を満たし、commit_id が head と一致するもの。bot を除く。
 *     別のゲートの宣言行(G-2・G-4 など)を持つ承認は、取り込みの事務であり G-6 に数えない(D4)
 */
export function recordsFromCopy(copy, prInfo, { config = null, file = null } = {}) {
  const n = copy?.pr ?? null;
  const where = file ?? `${REVIEWS_DIR}/pr-${n}.json`;
  const fid = featureOfPr(prInfo);
  const target = [fid?.feature, fid?.task, n !== null ? `PR #${n}` : null].filter(Boolean).join(' / ');
  const { head } = headMatches(copy, {});
  const reviews = Array.isArray(copy?.reviews) ? copy.reviews : [];
  const base = (r, extra) => ({
    file: `${where}#${r.id ?? '?'}`,
    source: 'copy',
    prNumber: n,
    feature: fid?.feature ?? null,
    task: fid?.task ?? null,
    target,
    mode: null,
    riskConfirmedBy: null,
    d0Version: null,
    judgedAt: localStamp(r.submitted_at),
    submittedAt: r.submitted_at ?? null,
    reviewId: r.id ?? null,
    login: r.user?.login ?? null,
    userId: r.user?.id ?? null,
    commitId: r.commit_id ?? null,
    state: r.state ?? null,
    issue: null,
    ...extra,
  });
  const out = [];
  const whoAt = (r) => `レビュー ${r.id ?? '?'}(@${r.user?.login ?? '?'})`;

  // 宣言行つきの判定(同じ (ゲート, login) は提出の最後の 1 件)
  for (const j of judgementsFromCopy(copy)) {
    const r = reviews.find((x) => x.id === j.reviewId) ?? {};
    if (isBotUser(r.user)) continue;
    const firstLine = String(r.body ?? '').split(/\r?\n/).map((l) => l.replace(/^[\s>]+/, '').trim()).find((l) => l) ?? '';
    const rec = base(r, { gate: j.gate, result: j.result, resultRaw: firstLine, criteria: j.criteria, deadline: j.deadline });
    if (j.gate === 'G-6' && j.result === PASS) {
      // G-6 の通過は承認レビュー(APPROVED)で記録する。承認でない宣言は数えず、下の承認の読み方に任せる
      if (String(r.state ?? '').toUpperCase() !== 'APPROVED') {
        rec.result = null;
        rec.issue = `写し ${where} の ${whoAt(r)} は宣言行 \`G-6: 通過\` を持つが承認(APPROVED)でない(${r.state ?? '状態なし'})ため、G-6 に数えていない。G-6 の通過は、承認者本人の挙動要約つきの承認レビューで記録する`;
        out.push(rec);
      }
      continue;
    }
    if (j.result === PASS) {
      if (head === null) {
        rec.issue = `写し ${where} の ${whoAt(r)}(${j.gate}: 通過)は、写しに取り込んだ版(head_sha_at_merge)が無く、レビューの commit_id ${short(j.commitId)} が確定した版かを確かめられないため、通過に数えていない`;
      } else if (!headMatches(copy, j).match) {
        rec.issue =
          `写し ${where} の ${whoAt(r)}(${j.gate}: 通過)は、確定していない版を取り込んだ(レビューの commit_id ${short(j.commitId)} が取り込んだ版 ${short(head)} と異なる)ため、通過に数えていない(未判定)。` +
          '判定者本人が版を特定し直して宣言し直す(PR のレビューで宣言し直せなければ、対象の版(コミットの識別子)を書いた様式を records/gates/ へ置いて records ブランチへ push する)';
      }
    }
    out.push(rec);
  }

  // G-6 の承認(承認者ごとの最後の状態。check-pr.mjs の approverFindings・出荷の証跡の集約と同じ読み方)
  const last = new Map();
  for (const r of reviews) {
    const login = r?.user?.login;
    const state = String(r?.state ?? '').toUpperCase();
    if (!login || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(state)) continue;
    // 承認者は数値の識別子(写しの user.id)で区別する。識別子が無ければログイン名
    const id = numericAccountId(r?.user?.id ?? null);
    const lkey = id !== null ? `#${id}` : login;
    const before = last.get(lkey);
    const body = hasBehaviorSummary(r.body);
    if (state === 'APPROVED') last.set(lkey, { r, login, id, approved: true, summary: body || Boolean(before?.approved && before.summary), summaryWhy: body ? null : behaviorSummaryShortfall(r.body) });
    else last.set(lkey, { r, login, id, approved: false });
  }
  for (const v of last.values()) {
    const { login } = v;
    const r = v.r;
    if (isBotUser(r.user)) continue;
    const d = parseDeclaration(r.body);
    if (!v.approved) {
      // 変更要求は、宣言行つきなら上で G-6 の差し戻しとして読んでいる。宣言行の無い変更要求は、理由の無い差し戻し
      if (!d) {
        out.push(base(r, { gate: 'G-6', result: null, resultRaw: '変更要求(宣言行なし)', issue: `写し ${where} の ${whoAt(r)} の変更要求に宣言行(\`G-6: 差し戻し / 基準 N / 期限 YYYY-MM-DD\`)が無い。理由の無い差し戻しであり、満たさない基準の項目番号と再提出の期限を本文に書く` }));
      }
      continue;
    }
    if (d && d.gate !== 'G-6') continue; // G-2・G-4 などの確定の承認は、独立した人の確認(G-6)ではない
    const rec = base(r, { gate: 'G-6', result: PASS, resultRaw: '承認(挙動要約つき)' });
    if (head !== null && r.commit_id !== head) {
      rec.result = null;
      rec.resultRaw = '承認(失効)';
      rec.issue = `写し ${where} の承認 ${whoAt(r)} は、承認の後に push があり失効した(commit_id ${short(r.commit_id)} が取り込んだ版 ${short(head)} と異なる)ため、G-6 に数えていない。失効の後の承認で記録し直す`;
    } else if (head === null) {
      rec.result = null;
      rec.issue = `写し ${where} の承認 ${whoAt(r)} は、写しに取り込んだ版(head_sha_at_merge)が無く、失効していないかを確かめられないため、G-6 に数えていない`;
    } else if (!v.summary) {
      rec.result = null;
      rec.resultRaw = '承認(挙動要約なし)';
      rec.issue = `写し ${where} の承認 ${whoAt(r)} は挙動要約が無い(${v.summaryWhy ?? '形を満たさない'})ため、G-6 に数えていない。承認者本人が自分の挙動要約(1〜2文)を付けて承認し直す`;
    } else if (Array.isArray(config?.people) && config.people.length && !identifyAccount(config, { login, id: v.id }).person) {
      // 名簿の照合は数値の識別子で行う。ログイン名だけの一致は同定に数えない(標準 第4章「アカウントと人の対応表」)
      const ident = identifyAccount(config, { login, id: v.id });
      rec.result = null;
      rec.issue = ident.problem
        ? `写し ${where} の承認 ${whoAt(r)} は、承認者を名簿(D-0 表5)の人へ対応づけない(${ident.problem})ため、G-6 に数えていない。` +
          '名簿の数値の識別子は `node scripts/gate/roster-ids.mjs` の提案を確かめ、人が /process-change(種別 accountable)で記入する'
        : `写し ${where} の承認 ${whoAt(r)} は、承認者を名簿(D-0 表5)と対応づけられないため、G-6 に数えていない。名簿に accounts を書くか、名簿の人が承認する`;
    }
    out.push(rec);
  }
  return out;
}

/**
 * 3 つの出所の記録を 1 つの配列に揃える。gateRecords は docs/gates/ の記録(readGateRecords)、branch は readRecordsBranch の
 * 結果(null なら読んでいない)、prInfoOf(copy) は写しの PR の記録 { info, from, failed } を返す関数。
 * 戻り値: records(揃えた記録)、prs(写しの PR と機能の対応。対応づけ不能は feature=null)、notes(読めない写し・対応づけ不能)、summary
 */
export function collectRecords({ gateRecords = [], gateReferences = [], branch = null, prInfoOf = () => ({ info: null, from: null, failed: 'PR の記録を読んでいない' }), config = null } = {}) {
  const records = gateRecords.map((r) => ({ ...r, source: 'base', issue: null }));
  const prs = [];
  const notes = [];
  const summary = { base: gateRecords.length, baseReferences: gateReferences.length, branch: { available: false, reason: branch?.reason ?? `記録用ブランチ ${RECORDS_REF} を読んでいない` } };
  if (!branch?.available) return { records, prs, notes, summary };
  for (const g of branch.gates) records.push(gateRecordFromText(g.text, g.file));
  let judgements = 0;
  for (const [n, copy] of branch.reviews) {
    const file = `${REVIEWS_DIR}/pr-${n}.json`;
    const { info = null, from = null, failed = null } = prInfoOf(copy) ?? {};
    const fid = featureOfPr(info);
    const recs = recordsFromCopy(copy, info, { config, file });
    judgements += recs.length;
    prs.push({ pr: n, file, feature: fid?.feature ?? null, task: fid?.task ?? null, from: fid?.from ?? null, records: recs.length });
    records.push(...recs);
    if (!fid) {
      const why = info ? `PR 本文の Spec: トレーラ・タイトル・ブランチ名に F-NNN が無い(読んだ出所: ${from ?? '写し'})` : `PR 本文を取れない(${failed ?? '理由不明'})`;
      const gates = [...new Set(recs.map((r) => r.gate))].join(' / ');
      notes.push(`写し ${file} を機能へ対応づけられない(${why})。${recs.length ? `この PR の判定 ${recs.length} 件(${gates})は機能の段階に数えていない。` : ''}PR 本文のトレーラ \`Spec: F-NNN / Task-N\`、またはタイトル・ブランチ名の F-NNN で対応づける。オフラインなら --offline を外して gh api で補う`);
    }
  }
  for (const s of branch.skipped ?? []) notes.push(`記録用ブランチ ${RECORDS_REF} の ${s.file} を読めない(${s.reason})。黙って落とさず、置いた者が直す`);
  summary.branch = { available: true, head: branch.head, gates: branch.gates.length, copies: branch.reviews.size, judgements };
  return { records, prs, notes, summary };
}

/** 写しの PR の記録を、写し → 取り込んだコミットのメッセージ(ローカルの git)→ gh api の順に引く。network=false なら gh を使わない */
export function prInfoLookup(copy, { network = true } = {}) {
  if (copy?.body != null || copy?.title != null || copy?.head_ref != null) {
    return { info: { body: copy.body ?? null, title: copy.title ?? null, headRef: copy.head_ref ?? null }, from: '写し', failed: null };
  }
  const sha = copy?.merge_commit_sha ?? null;
  if (sha) {
    const msg = git(['log', '-1', '--format=%s%x00%B', sha]);
    if (msg !== null) {
      const [title, ...rest] = msg.split('\0');
      const info = { body: rest.join('\0'), title, headRef: null };
      if (featureOfPr(info)) return { info, from: `取り込んだコミット ${short(sha)} のメッセージ`, failed: null };
    }
  }
  if (!network) return { info: null, from: null, failed: `取り込んだコミット ${short(sha)} のメッセージに F-NNN が無く、オフライン(gh api を使わない)` };
  const repo = copy?.repository ?? null;
  if (!repo || copy?.pr == null) return { info: null, from: null, failed: '写しに repository・pr が無く、gh api で引けない' };
  try {
    const out = execFileSync('gh', ['api', `repos/${repo}/pulls/${copy.pr}`, '--jq', '{title: .title, body: .body, head_ref: .head.ref}'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
    const j = JSON.parse(out);
    return { info: { body: j.body ?? null, title: j.title ?? null, headRef: j.head_ref ?? null }, from: 'gh api', failed: null };
  } catch (e) {
    return { info: null, from: null, failed: `gh api で PR #${copy.pr} を読めない(${String(e.message).split('\n')[0].slice(0, 80)})` };
  }
}

/** 通過に数える記録(結果の語の完全一致で、通過に数えない理由の無いもの) */
const validPass = (r) => r.result === PASS && !r.issue;
/**
 * 後の判定として前の通過を打ち消す記録。差し戻し、結果欄が2値でない様式、宣言行の無い変更要求など、通過でない判定の記録。
 * 承認レビュー(APPROVED)で通過に数えなかったもの(失効・挙動要約なし・名簿の外)は、判定のやり直しではなく承認の不備のため含めない
 */
const overrides = (r) => !validPass(r) && String(r.state ?? '').toUpperCase() !== 'APPROVED';
const timeOf = (r) => r.judgedAt ?? '';

/**
 * 同じ対象の記録の集合で、通過が最新の判定として効いているか。
 * 通過の記録より後(同じ時刻を含む。様式の判定日時は分の精度のため、同時刻は安全側に打ち消しとみなす)に、通過でない判定の記録が
 * あれば、その通過は効いていない。成立した記録は書き換えず、判定者が新しい記録で判定し直す運用(recordIssues の注記)と同じ読み方
 */
export function latestPassIn(own) {
  return own.some((p) => validPass(p) && !own.some((s) => s !== p && overrides(s) && timeOf(s) >= timeOf(p)));
}

/** 同じ対象の記録の集合で、差し戻しが最新の判定として効いているか(差し戻しより後に通過が無い) */
export function latestRejectIn(own) {
  return own.some((s) => s.result === REJECT && !own.some((p) => validPass(p) && timeOf(p) > timeOf(s)));
}

/** 判定が成立しているか。対象の記録のうち、最新の判定が通過であるものだけを成立と見る(latestPassIn) */
export function passed(records, gateKey, target = null) {
  const prefix = gateArg(gateKey);
  return latestPassIn(records.filter((r) => r.gate?.startsWith(prefix) && forTarget(r, target)));
}

/**
 * 通過に数えなかった判定記録の所在と理由。結果欄は「通過」「差し戻し」の語だけを完全一致で読む。
 * 注記を足した値・様式の文言のままの値は通過に数えない(安全側)。数えなかったことを黙って「待ち」と出さず、
 * 記録の所在と理由を出す。直すのは判定者本人であり、AI の担い手は結果欄を書き換えない。
 * 写しから起こした記録は、通過に数えない理由を issue に持つ(確定していない版、失効、挙動要約なし など)
 */
export function recordIssues(records, gateKey, target = null, since = null) {
  const prefix = gateArg(gateKey);
  const own = records.filter((r) => r.gate?.startsWith(prefix) && forTarget(r, target) && (since === null || !r.judgedAt || r.judgedAt >= since));
  const out = [];
  for (const r of own) {
    if (r.issue) {
      out.push(r.issue);
      continue;
    }
    if (r.result === PASS) continue;
    if (r.result === REJECT) {
      out.push(`差し戻しの記録 ${r.file} がある${r.criteria?.length ? `(基準 ${r.criteria.join(', ')}${r.deadline ? `。期限 ${r.deadline}` : ''})` : ''}。差し戻し理由(判定基準の項目番号)を直した後に、判定者が新しい記録で判定する(成立した記録は書き換えない)`);
      continue;
    }
    const v = r.resultRaw;
    const shown = !v || v.includes(' / ') || v.startsWith('<') ? '未記入、または様式の文言のまま' : `値: "${v.slice(0, 60)}"`;
    out.push(
      `記録 ${r.file} の結果欄が「通過」「差し戻し」のどちらでもない(${shown})ため、通過に数えていない。` +
        '結果欄には2値の語だけを書き、転記の注記などは本文へ書く。直すのは判定者本人(AI の担い手は結果欄を書き換えない)'
    );
  }
  return out;
}

/**
 * 記録の受け皿(標準 第4章「判定の成立」。見本の機械が読む受け皿は 2 つ。会社の決裁の仕組みの記録は読まない)。対象の写しがあるゲートでは、その PR への判定者本人の
 * レビュー。対象が PR になり得るゲートでは両方の経路。それ以外は様式を records/gates/ へ置いて records ブランチへ push する
 */
export function recordRoute(gateKey, target, records = []) {
  const arg = gateArg(gateKey);
  const prs = [...new Set(records.filter((r) => r.source === 'copy' && r.gate?.startsWith(arg) && forTarget(r, target) && r.prNumber !== null).map((r) => r.prNumber))];
  const line = gateKey === 'g6' ? '承認者本人の挙動要約つきの承認レビュー(変更要求は 1 行目 `G-6: 差し戻し / 基準 N / 期限 YYYY-MM-DD`)' : `1 行目 \`${arg}: 通過\`(差し戻しは \`${arg}: 差し戻し / 基準 N / 期限 YYYY-MM-DD\`)、続けて確認した項目`;
  const form = `様式を ${GATES_DIR}/ へ置いて ${RECORDS_REF} ブランチへ push する(\`/gate ${arg}\`。記名者本人の操作で置く)`;
  if (prs.length) {
    return `PR ${prs.map((n) => `#${n}`).join(' / ')} に判定者本人のレビューを出す(${line})。写しはマージの時点のものであり、マージ後に出したレビューは写しに入らない。その場合は、対象の版(コミットの識別子)を書いた${form}`;
  }
  if (PR_RECORD_GATES.has(gateKey)) {
    return `対象が PR として存在するなら、その PR に判定者本人のレビューを出す(${line}。写しはマージの時点で ${RECORDS_REF} ブランチへ置かれる)。PR でなければ、${form}`;
  }
  return form;
}

/**
 * 実装済みの機能について、写しのある PR ごとに G-6 の記録の有無を出す(記録が無い = 未判定)。
 * 記録は、写しの承認(挙動要約つき)、または対象がその PR を指す様式(docs/gates/・records/gates/)のどちらでもよい
 */
export function g6Status(records, prs) {
  const out = [];
  for (const p of prs) {
    const own = records.filter((r) => r.gate?.startsWith('G-6') && refersPr(r, p.pr));
    const ok = latestPassIn(own);
    out.push({ pr: p.pr, task: p.task, passed: ok, issues: ok ? [] : own.map((r) => r.issue).filter(Boolean) });
  }
  return out;
}

/** ゲートの判定待ちに、通過に数えなかった記録の所在と理由を添える */
function withIssues(step, issues) {
  return issues.length ? { ...step, detail: issues.join(' / '), recordIssues: issues } : step;
}

// ---------------------------------------------------------------- 着手の前の判定記録の確認(標準 第3章 3.5.5 要求事項5。IMPL-0331)
//
//   node scripts/gate/next.mjs --pickup <ラベル> <対象> [--from <前のラベル>] [--offline]
//
// 受信箱から作業単位を拾った席が、着手の前に実行する。ラベルが遷移していて、その遷移の前提の判定記録が無い作業単位は、
// 未判定のまま渡ったものとして扱い、着手しない(判定者へ差し戻す)。オプションの名は、/process-change の種別 intake
// (準拠テンプレートの更新の取り込み)と別物であることを示すため pickup とした。
// 前提の判定記録(で、3.5.5 の状態の遷移の表から導ける範囲にそろえた):
//   state:ready-to-merge(対象は PR)  G-6 の通過。3.5.5 の語彙「独立レビュアが G-6 の判定記録を作成し」から
//   state:qm-blocked(対象は PR)      G-6 の差し戻し。3.5.5 の遷移「G-6 で差し戻しを判定記録へ書く」から。無ければ判定できない
//                                      (出荷判定者の記録の突合による差し戻しは、テンプレートに判定記録の様式が無い)
//   state:needs-dev(対象は機能 F-NNN。--from で前のラベルを渡す)
//     --from state:needs-tech        G-3 の通過。3.5.5 の遷移「技術判断者が G-3 の判定記録を作成し」から
//     --from state:needs-po / needs-owner  価値責任者の判断・事業決裁者の決裁の記録(テンプレ4 のゲート欄「価値責任者の判断」「事業決裁者の決裁」、
//                                         対象は作業単位。標準 第3章 3.5.5 要求事項9。IMPL-0467)
//     いずれの経路でも G-2・G-4 の通過を求める。これは 3.5.5 からではなく、第5章 5.8.5 の禁止事項1(受入基準を確定せずに
//     実装を始めない)と /implement の前提による。次の一手が /implement を出す条件と同じ
//   --from が無い needs-dev は、前提を導けないため判定できない。機能へ対応づけない作業単位は「類型 <名>」で指定し、価値責任者が前もって
//   記録した類型の判断(ゲート欄「価値責任者の判断」、対象「類型 <名>」)の通過を前提とする。類型の記録が無ければ判定できない
//   G-6 が省略・未達の構成の state:qm-blocked は、出荷判定者の G-7 の判定記録(結果「差し戻し」、対象 PR #N)を前提とする
//   遷移の前提に特定の判定記録を置かないラベル(dev-done・needs-po・needs-tech・needs-owner・needs-audit・needs-platform)は着手してよい
// 判定記録は最新の判定で読む(passed・latestPassIn)。構成にゲートのキーが無い・状態が語彙に無いときは
// 判定できない(X-3)。判定記録の読み方は次の一手と同じ 3 つの出所。開いている PR の判定はマージの前で写しが無いため、
// PR のレビューを gh api で読む(--offline では読まない。読めずに記録が見つからなければ判定できない)。
// 出力: 着手してよい(終了コード 0) / 着手しない(3) / 判定できない(4)。判定者の本人性・人数は確かめない(G-5 と出荷の証跡の集約が見る)

/** 遷移の前提の判定記録 */
export const PICKUP_RULES = {
  'state:needs-dev': { target: 'feature', gates: ['g2', 'g4'], result: PASS },
  'state:ready-to-merge': { target: 'pr', gates: ['g6'], result: PASS },
  'state:qm-blocked': { target: 'pr', gates: ['g6'], result: REJECT },
};
/** state:needs-dev へ替えた前のラベル(3.5.5 の状態の遷移で needs-dev へ入る経路)と、その経路で足す判定記録 */
export const PICKUP_FROM = {
  'state:needs-po': { gates: [], decision: { gate: '価値責任者の判断', role: 'value-owner' } },
  'state:needs-tech': { gates: ['g3'], decision: null },
  'state:needs-owner': { gates: [], decision: { gate: '事業決裁者の決裁', role: 'biz-approver' } },
};
/** ゲートでない判断の記録(テンプレ4 のゲート欄の値。標準 第3章 3.5.5 要求事項9)。対象(作業単位・類型)の最新の判断が通過か */
const decisionPassed = (records, gateName, matches) => latestPassIn(records.filter((r) => String(r.gate ?? '').normalize('NFKC').startsWith(gateName) && matches(r)));
/**
 * 遷移の前提に特定の判定記録を置かないラベル。3.5.5 の語彙で、開発者・AI維持管理者・誰でも付けられ、付ける契機を判定に限らない
 * (state:needs-po へは監査の判定・G-3 の差し戻しの後にも遷移するが、誰でも付けられるため特定の記録を前提にしない)
 */
export const PICKUP_NO_RECORD = ['state:dev-done', 'state:needs-po', 'state:needs-tech', 'state:needs-owner', 'state:needs-audit', 'state:needs-platform'];
const GATE_STATES = new Set(['required', 'simplified', 'omitted', 'unmet']);

/** 作業単位の指定(F-NNN、F-NNN / Task-N、PR #N、#N、N)を読む。読めなければ null */
export function parsePickupTarget(text) {
  const s = String(text ?? '').trim();
  const f = s.match(/^(F-\d+)(?:\s*\/\s*(Task-\d+))?$/i);
  if (f) return { feature: f[1].toUpperCase(), task: f[2] ? `Task-${f[2].split('-')[1]}` : null };
  const p = s.match(/^(?:PR\s*)?#?(\d+)$/i);
  if (p) return { pr: Number(p[1]) };
  // 機能へ対応づけない作業単位(標準 第3章 3.5.5 要求事項9)。「Issue #N」「Issue #N / 類型 <名>」「類型 <名>」(作業単位の無い指定は判定できない)
  const n = s.normalize('NFKC');
  const iss = n.match(/^Issue\s*#\s*(\d+)(?:\s*\/\s*類型\s*[::]?\s*(\S.*))?$/i);
  if (iss) return { issue: Number(iss[1]), type: iss[2] ? iss[2].trim() : null };
  const ty = n.match(/^類型\s*[::]?\s*(\S.*)$/);
  if (ty) return { type: ty[1].trim(), issue: null };
  return null;
}

/**
 * 着手の前の確認(純粋関数)。records は 3 つの出所を揃えた記録(collectRecords)、openPr は開いている PR のレビューから
 * 起こした記録 { available, reason, records }(PR の対象のときだけ。null は読んでいない)。
 * 戻り値: { decision: 'start' | 'hold' | 'undetermined', label, target, reason, required, returnTo, issues }
 */
export function pickupCheck({ label, target, from = null, records = [], config = null, openPr = null }) {
  const res = (decision, reason, extra = {}) => ({ decision, label, target, reason, required: [], returnTo: null, issues: [], ...extra });
  if (!config || config.configured === false) return res('undetermined', '構成が未設定です(/process-init)。前提の判定記録を導けない');
  if (PICKUP_NO_RECORD.includes(label)) return res('start', `${label} への遷移は、特定の判定記録を前提にしない(標準 第3章 3.5.5 のラベルの語彙。開発者・AI維持管理者・誰でも付けられ、付ける契機を判定に限らない)`);
  const rule = PICKUP_RULES[label];
  if (!rule) return res('undetermined', `ラベル ${label ?? '(無し)'} は引き渡しのラベルの語彙(標準 第3章 3.5.5)に無い。推測で着手しない`);
  const t = parsePickupTarget(target);
  if (rule.target === 'feature' && !t?.feature && (t?.issue || t?.type)) return pickupUnfeatured({ label, t, from, records, config, res });
  if (rule.target === 'feature' && !t?.feature) return res('undetermined', `${label} の作業単位は機能 ID(F-NNN)で指定する。機能へ対応づけない作業単位は「Issue #N / 類型 <名>」で指定し、価値責任者が前もって記録した類型の判断を前提とする(標準 第3章 3.5.5 要求事項9)。推測で着手せず、付けた席へ確かめる`);
  if (rule.target === 'pr' && !t?.pr) return res('undetermined', `${label} の作業単位は PR の番号(PR #N)で指定する`);
  const judgeSeat = (key) => {
    const role = gateRole(config, key);
    return role ? seatOf(config, role.id) : null;
  };
  // 構成のゲートの状態。キーが無い・語彙に無い状態は、有効かどうかを導けない
  const unknownGates = (keys) => keys.filter((k) => !GATE_STATES.has(config.gates?.[k]?.state));
  const unknownRes = (keys) => res('undetermined', `構成の gates に ${keys.map(gateArg).join('・')} のキーが無いか、状態が語彙(required・simplified・omitted・unmet)に無い。前提の判定記録を導けない。構成を /process-change で直す`);

  if (rule.target === 'feature') {
    const route = PICKUP_FROM[from];
    if (!route) return res('undetermined', `${label} へ替えた前のラベルを --from で渡す(${Object.keys(PICKUP_FROM).join(' / ')}。作業単位のラベルの履歴で確かめる)。経路によって前提の判定記録が違う(3.5.5 の状態の遷移)ため、前のラベルが無ければ導けない`);
    const keys = [...rule.gates, ...route.gates];
    const unknown = unknownGates(keys);
    if (unknown.length) return unknownRes(unknown);
    if (route.gates.some((g) => !isGateActive(config, g))) return res('undetermined', `${from} を経たが、${route.gates.map((g) => gateLabel(config, g)).join('・')} がこの構成で有効でない。経路の判定記録の様式を導けない。付けた席へ確かめる`);
    const active = keys.filter((g) => isGateActive(config, g));
    const missing = active.filter((g) => !passed(records, g, t.feature));
    // 経路の判断の記録(価値責任者の判断・事業決裁者の決裁。標準 第3章 3.5.5 要求事項9)。ゲートの通過を先に確かめ、
    // ゲートが揃っていても判断の記録が無ければ、未判定のまま渡ったものとして扱う
    const decisionHold = () =>
      res(
        'hold',
        `${from} を経た ${label} に、${route.decision.gate}の記録(テンプレ4 のゲート欄「${route.decision.gate}」、対象 ${t.feature}、結果「通過」)が最新の判定として無い。未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5・9)。` +
          `判定の様式・スキル・次の一手の欠けを埋めた更新を取り込む前から ${label} にある作業単位も同じ扱いで、猶予は無い。${route.decision.gate}の席の責任者がこの記録を書けば着手できる(docs/template-update.md「判定の様式・スキル・次の一手の欠けを埋めた更新を取り込むとき」)`,
        { required: [...active.map(gateArg), route.decision.gate], missing: [route.decision.gate], returnTo: seatOf(config, route.decision.role) }
      );
    const decisionOk = !route.decision || decisionPassed(records, route.decision.gate, (r) => forTarget(r, t.feature));
    const note = route.decision ? `。${route.decision.gate}の通過が記録にある` : '';
    if (!active.length) {
      if (!decisionOk) return decisionHold();
      return res('start', `${keys.map((g) => gateLabel(config, g)).join('・')} がこの構成で有効でない(省略・未達は PROCESS-PROFILE.md の開示による)${note}`);
    }
    if (!missing.length) {
      if (!decisionOk) return decisionHold();
      return res('start', `${active.map((g) => gateLabel(config, g)).join('・')} の通過が最新の判定として記録にある(対象 ${t.feature})${note}`, { required: active.map(gateArg) });
    }
    const g = missing.find((x) => route.gates.includes(x)) ?? missing[0];
    return res(
      'hold',
      `${gateLabel(config, g)} の通過が最新の判定として記録に無い(対象 ${t.feature})。${label} は付いているが、未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5)`,
      { required: active.map(gateArg), missing: missing.map(gateArg), returnTo: judgeSeat(g), issues: recordIssues(records, g, t.feature) }
    );
  }

  // 対象が PR(G-6)
  const unknown = unknownGates(['g6']);
  if (unknown.length) return unknownRes(unknown);
  if (!isGateActive(config, 'g6')) {
    if (label === 'state:ready-to-merge') return res('undetermined', 'G-6 が省略・未達の構成では state:ready-to-merge を使わない(標準 第3章 3.5.5)。付けた者へ確かめる');
    // 出荷判定者の記録の突合による差し戻しは、G-7 の判定記録(結果「差し戻し」、対象 PR #N)を前提とする(標準 第3章 3.5.5 要求事項9)
    const g7 = records.filter((r) => r.gate?.startsWith('G-7') && refersPr(r, t.pr));
    if (latestRejectIn(g7)) return res('start', `G-6 が省略・未達の構成で、出荷判定者の G-7 の差し戻しが最新の判定として記録にある(PR #${t.pr})`, { required: ['G-7'] });
    return res(
      'hold',
      `G-6 が省略・未達の構成の state:qm-blocked に、出荷判定者の G-7 の差し戻しの記録(対象 PR #${t.pr}、結果「差し戻し」)が最新の判定として無い。未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5・9)`,
      { required: ['G-7'], missing: ['G-7'], returnTo: seatOf(config, 'qa-gatekeeper') }
    );
  }
  const all = [...records, ...(openPr?.records ?? [])];
  const own = all.filter((r) => r.gate?.startsWith('G-6') && refersPr(r, t.pr));
  const ok = rule.result === PASS ? latestPassIn(own) : latestRejectIn(own);
  if (ok) return res('start', `G-6 の${rule.result}が最新の判定として記録にある(PR #${t.pr})`, { required: ['G-6'] });
  const issues = own.map((r) => r.issue).filter(Boolean);
  if (!openPr?.available) {
    return res('undetermined', `PR #${t.pr} の G-6 の${rule.result}の記録が、手元の記録(docs/gates/・記録用ブランチ)に無く、開いている PR のレビューを読んでいない(${openPr?.reason ?? '読んでいない'})。推測で着手しない。--offline を外して実行するか、人が確かめる`, { required: ['G-6'], issues });
  }
  if (rule.result === REJECT) {
    return res('undetermined', `PR #${t.pr} に G-6 の差し戻しの記録(宣言行 \`G-6: 差し戻し / 基準 N / 期限 YYYY-MM-DD\` の変更要求、または様式)が無い。出荷判定者の記録の突合による差し戻しは機械では確かめない。着手せず、差し戻した席へ理由の所在を確かめる`, { required: ['G-6'], returnTo: judgeSeat('g6'), issues });
  }
  return res('hold', `PR #${t.pr} に G-6 の通過(承認者本人の挙動要約つきの承認)が最新の判定として記録に無い。${label} は付いているが、未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5)`, { required: ['G-6'], missing: ['G-6'], returnTo: judgeSeat('g6'), issues });
}

/**
 * 機能へ対応づけない作業単位の着手の確認(標準 第3章 3.5.5 要求事項9)。
 * 作業単位(Issue #N)と類型を両方とも指定させ、--from の経路の前提も照らす:
 *   - 類型の判断: 価値責任者が前もって記録した判断(ゲート欄「価値責任者の判断」、対象「類型 <名>」)の最新が通過であること
 *   - needs-po: 類型の判断が価値責任者の判断に当たる(作業単位ごとの判断の記録 Issue #N があればそれも読む。差し戻しなら着手しない)
 *   - needs-owner: 事業決裁者の決裁の記録(対象 Issue #N)の最新が通過であること
 *   - needs-tech: G-3 の通過の記録(対象 Issue #N)の最新が通過であること(G-3 が有効な構成)
 * 作業単位がその類型に当たるかは機械が確かめない(価値責任者が類型の範囲を定め、内部監査が見る)
 */
function pickupUnfeatured({ label, t, from, records, config, res }) {
  if (!t.issue) return res('undetermined', `類型「${t.type}」だけでは作業単位を照らせない。作業単位とあわせて「Issue #N / 類型 ${t.type}」で指定する(標準 第3章 3.5.5 要求事項9)`);
  if (!t.type) return res('undetermined', `Issue #${t.issue} は機能へ対応づけない作業単位として指定された。前提とする類型を「Issue #${t.issue} / 類型 <名>」で指定する。類型の判断が無ければ、価値責任者へ確かめる(標準 第3章 3.5.5 要求事項9)`, { returnTo: seatOf(config, 'value-owner') });
  const route = PICKUP_FROM[from];
  if (!route) return res('undetermined', `${label} へ替えた前のラベルを --from で渡す(${Object.keys(PICKUP_FROM).join(' / ')})。経路によって前提の判定記録が違う`);
  const norm = (r) => String(r.target ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const typeOwn = (r) => norm(r) === `類型 ${t.type}`;
  const unit = (r) => new RegExp(`Issue\\s*#?${t.issue}(?!\\d)`, 'i').test(norm(r));
  if (!decisionPassed(records, '価値責任者の判断', typeOwn)) {
    return res('undetermined', `類型「${t.type}」について、価値責任者が前もって記録した判断(テンプレ4 のゲート欄「価値責任者の判断」、対象「類型 ${t.type}」、結果「通過」)が無い。機能へ対応づけない作業単位の前提を導けない。推測で着手せず、価値責任者へ確かめる(標準 第3章 3.5.5 要求事項9)`, { returnTo: seatOf(config, 'value-owner') });
  }
  const unitPo = records.filter((r) => String(r.gate ?? '').normalize('NFKC').startsWith('価値責任者の判断') && unit(r));
  if (unitPo.length && !latestPassIn(unitPo)) {
    return res('hold', `Issue #${t.issue} に、価値責任者の判断の差し戻しが最新の判定として記録にある。着手しない(標準 第3章 3.5.5 要求事項5)`, { required: ['価値責任者の判断'], missing: ['価値責任者の判断'], returnTo: seatOf(config, 'value-owner') });
  }
  if (route.gates.includes('g3') && isGateActive(config, 'g3') && !latestPassIn(records.filter((r) => r.gate?.startsWith('G-3') && unit(r)))) {
    return res('hold', `${from} を経た ${label} に、G-3 の通過の記録(対象 Issue #${t.issue})が最新の判定として無い。未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5)`, { required: ['G-3'], missing: ['G-3'], returnTo: seatOf(config, 'tech-lead') });
  }
  if (route.decision && route.decision.gate !== '価値責任者の判断' && !decisionPassed(records, route.decision.gate, unit)) {
    return res('hold', `${from} を経た ${label} に、${route.decision.gate}の記録(対象 Issue #${t.issue}、結果「通過」)が最新の判定として無い。未判定のまま渡ったものとして扱う(標準 第3章 3.5.5 要求事項5・9)`, { required: [route.decision.gate], missing: [route.decision.gate], returnTo: seatOf(config, route.decision.role) });
  }
  return res('start', `類型「${t.type}」の価値責任者の判断と、${from} の経路の前提が記録にある(Issue #${t.issue})。Issue #${t.issue} がその類型に当たるかは機械が確かめない(価値責任者が類型の範囲を定め、内部監査が見る)`, { required: ['価値責任者の判断'] });
}

/** 開いている PR のレビューを gh api で読み、写しと同じ形にして記録を起こす(着手の前の確認だけが使う) */
export function openPrRecords(n, { network = true, config = null } = {}) {
  if (!network) return { available: false, reason: '--offline のため読んでいない', records: [] };
  const gh = (args) => execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
  try {
    const head = gh(['api', `repos/{owner}/{repo}/pulls/${n}`, '--jq', '.head.sha']).trim();
    const lines = gh(['api', '--paginate', `repos/{owner}/{repo}/pulls/${n}/reviews`, '--jq', '.[] | {id, state, commit_id, submitted_at, body, user: {id: .user.id, login: .user.login, type: .user.type}}']);
    const reviews = lines.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    const copy = { pr: n, head_sha: head || null, reviews };
    return { available: true, reason: null, records: recordsFromCopy(copy, null, { config, file: `PR #${n} のレビュー(gh api)` }) };
  } catch (e) {
    return { available: false, reason: `gh api で PR #${n} のレビューを読めない(${String(e.message).split('\n')[0].slice(0, 80)})`, records: [] };
  }
}

const PICKUP_HEAD = { start: '[着手してよい]', hold: '[着手しない]', undetermined: '[判定できない]' };
export const PICKUP_EXIT = { start: 0, hold: 3, undetermined: 4 };

/** 着手の前の確認の出力 */
export function renderPickup(c) {
  const L = [`${PICKUP_HEAD[c.decision]} ${c.label ?? ''} ${c.target ?? ''}: ${c.reason}`];
  if (c.issues?.length) L.push(`- 通過に数えなかった記録: ${c.issues.join(' / ')}`);
  if (c.decision === 'hold') {
    const seat = c.returnTo;
    L.push(`- 次の一手: 着手しない。判定者へ差し戻す${seat ? `(${seat.name}${seat.labels.length ? `。受信箱 ${seat.labels.map((l) => `\`${l}\``).join(' ')}` : ''})` : ''}。作業単位に「判定記録が無いため着手しない」と書き、ラベルを判定者の受信箱へ替える`);
    L.push('- 判定記録を書くのは判定者本人。AI の担い手は記録を作らず、結果欄を書き換えない');
  } else if (c.decision === 'undetermined') {
    L.push('- 次の一手: 着手しない。推測で進めず、理由を利用者へ伝える');
  }
  return L.join('\n');
}

/**
 * G-2・G-4 の前提条件1: 未確定事項の印([NEEDS CLARIFICATION])が残る機能は、判定待ちへ進めない(判定を開始しない)。
 * waiting は、そのゲートが有効で、対象の機能の通過の記録がまだ無いこと。印が無いか待っていなければ null
 */
export function clarificationStep(feature, specText, { gate, waiting }) {
  const clar = countClarifications(specText);
  if (!waiting || !clar.count) return null;
  const basis = gate === 'g2' ? 'G-2 前提条件1' : 'G-4 前提条件1';
  return {
    stage: '未確定事項が残る',
    ...cmd(
      `/spec-write ${feature}`,
      `specs/${feature}/spec.md に [NEEDS CLARIFICATION] が ${clar.count} 件(行 ${clar.lines.join(', ')})。${basis} により判定を開始しない。決めて本文に書く / 確かめて本文に書く / 前提として引き受け、前提の表へ移す、のいずれかで閉じる(どれで閉じるかを決めるのは人)`
    ),
    read: ['.claude/skills/spec-write/SKILL.md', READ.artifact('01-feature-spec')],
  };
}

/** G-4 基準6 の材料: どのタスクにも現れない受入基準の一覧を、G-4 の判定待ちの詳細へ添える。合否は出さない */
export function withG4Material(step, feature, { root = ROOT } = {}) {
  const u = unmappedCriteria(feature, { root });
  const material = `G-4 基準6 の材料(合否は出さない。判定者が見る): どのタスクにも現れない受入基準 ${u.unmapped.length ? u.unmapped.join(', ') : 'なし'}${u.problem ? `(${u.problem})` : ''}`;
  return { ...step, detail: [material, step.detail].filter(Boolean).join(' / '), unmappedCriteria: u.unmapped };
}

/** D-0 節3「決定の権限」の、「決定」が空欄の行(手で書く欄。/process-change の種別は無い) */
function d0DecisionBlanks(text) {
  const sec = text.split(/^##\s*3\.\s*決定の権限.*$/m)[1]?.split(/^##\s/m)[0];
  if (!sec) return [];
  const blanks = [];
  for (const line of sec.split(/\r?\n/)) {
    if (!/^\|/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c)) || cells[0] === '決定の種類') continue;
    if (!cells[1] || /^(—|-|TBD|未定)$/i.test(cells[1])) blanks.push(cells[0].replace(/[((].*$/, ''));
  }
  return blanks;
}

/** spec.md の「受入基準」の表から、記入済みの行を数える */
function criteriaCount(text) {
  const m = text.match(/^##\s*受入基準\s*$([\s\S]*?)(?=^##\s)/m) ?? text.match(/^##\s*受入基準\s*$([\s\S]*)/m);
  if (!m) return 0;
  return m[1].split(/\r?\n/).filter((l) => /^\|\s*\d+\s*\|[^|]*\|\s*[^|\s][^|]*\|/.test(l)).length;
}

/**
 * ブランチ名が、機能 ID とタスク ID を指すか。後ろが区切り(行末か英数字以外)のものだけを当てる(task-1 が task-10 に当たらない)
 */
export function taskBranchMatches(branch, feature, taskId) {
  const head = `feature/${feature.toLowerCase()}-${taskId.toLowerCase()}`;
  const lb = String(branch).toLowerCase();
  return lb.startsWith(head) && !/[a-z0-9]/.test(lb.charAt(head.length));
}

/**
 * 計画の状態の列が「完了」なのに、既定ブランチにトレーラ Spec: を持つコミットが無いタスク(渡すのは未取り込みのタスクだけ)。
 * トレーラ無しで取り込まれたと見える。検出できるのは、状態の列に「完了」が書かれている場合だけ(書かれていなければ、未取り込みと区別できない)
 */
export function unknownDoneTasks(remainingTasks) {
  return remainingTasks.filter((t) => t.state === '完了');
}

/** plan.md の「タスク」の表から、タスクの ID と依存を読む */
function planTasks(text) {
  const tasks = [];
  for (const l of text.split(/\r?\n/)) {
    const m = l.match(/^\|\s*(Task-\d+)\s*\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|/);
    if (m) {
      // 状態の列(最後の升)。導出に使うのは、人が「完了」と書いたのに取り込みの記録が無い食い違いを「不明」と出すときだけ
      const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      tasks.push({ id: m[1], deps: (m[5].match(/Task-\d+/g) ?? []), state: cells.length >= 7 ? cells[cells.length - 1] : '' });
    }
  }
  return tasks;
}

/**
 * 既定ブランチ(git log へ渡す参照)。origin の HEAD を先に読み、手元に同名のブランチがあればそれを、無ければ origin/<名> を返す。
 * origin の HEAD を読めなければ手元の main・master。既定ブランチの名は main に限らない
 */
export function defaultBranchOf(gitFn = git) {
  const remote = gitFn(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (remote) {
    const name = remote.replace(/^refs\/remotes\/origin\//, '');
    if (gitFn(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null) return name;
    if (gitFn(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]) !== null) return `origin/${name}`;
  }
  for (const b of ['main', 'master']) if (gitFn(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) !== null) return b;
  return null;
}
const defaultBranch = () => defaultBranchOf(git);

/** 済みのタスクに数えるトレーラの行の形は、手戻り率と同じ定義(autonomy.mjs の specTaskOfLine)を共有する。doneTasksOf と specOutsideLastParagraph が使う */
const doneSpecTasks = (text) => String(text ?? '').split('\n').map(specTaskOfLine).filter(Boolean);

/**
 * 本文の配列から、済みのタスク `F-NNN/Task-N` の集合を作る。読むのは各本文の末尾の段落のトレーラ `Spec:` だけ
 * (段落の読み方は手戻り率の specTrailersOf と同じ。process-compass)
 */
export function doneTasksOf(bodies) {
  const done = new Set();
  for (const body of bodies) for (const t of doneSpecTasks(lastParagraph(body))) done.add(t);
  return done;
}

/**
 * 末尾の段落の外に、済みのタスクに数える形(doneTasksOf と同じ述語)の `Spec:` 行を持つ本文の件数。
 * 末尾の段落にあれば済みに数えたはずのコミットの件数として注記に出す(`Spec: setup` のようにタスクの形でない行は数えない)
 */
export function specOutsideLastParagraph(bodies) {
  let n = 0;
  for (const body of bodies) {
    if (doneSpecTasks(body).length > doneSpecTasks(lastParagraph(body)).length) n++;
  }
  return n;
}

/** 段落の外の件数から、次の一手の注記の文を作る。0 件なら null */
export function outsideSpecNote(outside) {
  return outside > 0
    ? `既定ブランチのコミットのうち ${outside} 件は、トレーラ \`Spec: F-NNN / Task-N\` が本文の末尾の段落の外にあり、済みのタスクに数えていない(末尾の段落だけを読む。段落の読み方は手戻り率と同じ)`
    : null;
}

/** 既定ブランチのコミットのトレーラ Spec: F-NNN / Task-N を集める。読めなければ null */
export function doneTasks(branch, gitFn = git) {
  const out = gitFn(['log', branch, '--format=%B%x00']);
  if (out === null) return null;
  const bodies = out.split('\0');
  return { done: doneTasksOf(bodies), outside: specOutsideLastParagraph(bodies) };
}

/** 出荷の判定の基準にしない記録の置き場(判定記録と証跡)。ここだけを変えるコミットは、出荷の範囲の変更に数えない */
const SHIP_RECORD_PATHS = [/^docs\/gates\//, /^evidence\//];

/**
 * 出荷の範囲(最後のタグ..既定ブランチ。タグが無ければ既定ブランチの全体)のコミットのうち、記録の置き場の外を
 * 変えたもの。新しい順に { hash, at }。git を読めなければ null
 */
function shipChanges(lastTag, branch) {
  const out = git(['log', '--format=%x00%H%x09%cI', '--name-only', lastTag ? `${lastTag}..${branch}` : branch]);
  if (out === null) return null;
  const list = [];
  for (const chunk of out.split('\0').filter(Boolean)) {
    const [head, ...files] = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    const [hash, at] = head.split('\t');
    // ファイルの変更を持たないコミット(マージなど)は数えない
    if (files.length && files.some((f) => !SHIP_RECORD_PATHS.some((re) => re.test(f)))) list.push({ hash, at });
  }
  return list;
}

function localBranches() {
  const out = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  return out === null ? null : out.split('\n').filter(Boolean);
}

function cmd(command, reason, extra = {}) {
  return { kind: 'command', command, reason, ...extra };
}

// ---------------------------------------------------------------- 状態の導出

/** 委託・受託の構成(軸D)の開発形態の値 */
const OUTSOURCING_FORMS = ['outsourcer', 'vendor'];
/** 様式 08 で、判定の結果を受け取る者を書く行(節の番号に依らず行を探す。旧い様式では第2節にある) */
const RECEIVER_ROWS = ['判定の結果を受け取る者(発注側)', '判定の結果を受け取る者(受注側)'];

/**
 * 委託・受託の構成で、判定の結果を受け取る者が様式 08(docs/ai-sla.md 第9節)に無い・空欄・雛形の記入例のままなら、注記の文を返す。
 * それ以外は null。段階を止めない(注記。合否に使わない)。値は構成へ写さず、様式の1か所を読む
 */
export function outsourcingReceiverNote(config, slaText) {
  if (!OUTSOURCING_FORMS.includes(config?.answers?.['q-dev-form'])) return null;
  const blank = [];
  for (const row of RECEIVER_ROWS) {
    const line = (slaText ?? '').split('\n').find((l) => l.startsWith(`| ${row} |`));
    const cell = line ? (line.split('|')[2] ?? '').trim() : '';
    if (!cell || cell.startsWith('<')) blank.push(row);
  }
  if (!blank.length) return null;
  return (
    (slaText == null ? '委託・受託の構成だが、docs/ai-sla.md が無い。' : `docs/ai-sla.md の「${blank.join('」「')}」が空欄(雛形の記入例のまま)。`) +
    '判定の結果を相手の組織へ渡す先が決まっていない。締結時に当事者が決めて記入する(AI が氏名を推測で埋めない)。' +
    `読む: ${READ.artifact('08-ai-sla')}`
  );
}

/**
 * 機能の残りのタスクから、実装の段(実装中・実装前・不明)を 1 つ返す。取り込み済みでない作業が残るときに使う。
 * 状態が「完了」なのに取り込みの記録が無いタスク(不明)は、段の判定から外し、detail として併記する(同じ機能のほかのタスクの進みを隠さない)。
 * remaining は取り込まれていないタスク({ id, deps, state })、done は取り込み済みの「機能/タスク」の集合、branches はローカルのブランチ名
 */
export function taskProgressStep({ f, tasks, remaining, done, branches, config }) {
  const unknownTasks = unknownDoneTasks(remaining);
  const unknownReason = `計画の状態は「完了」だが、既定ブランチにトレーラ Spec: ${f} / Task-N を持つコミットが無い。トレーラ無しで取り込まれたと見える。取り込みのコミットにトレーラが無いか、状態の記入が誤りかを人が確かめる`;
  // 「不明」のタスクは段の判定から外し、同じ機能のほかのタスクの進みを隠さない。不明は detail として併記する
  const pending = remaining.filter((t) => !unknownTasks.includes(t));
  if (unknownTasks.length && !pending.length) {
    return {
      stage: `取り込みの状態が不明(${unknownTasks.map((t) => t.id).join(', ')})`,
      kind: 'undetermined',
      reason: unknownReason,
    };
  }
  const withUnknown = (step) => (unknownTasks.length ? { ...step, detail: [step.detail, `取り込みの状態が不明(${unknownTasks.map((t) => t.id).join(', ')}): ${unknownReason}`].filter(Boolean).join('。') } : step);
  const inProgress = pending.filter((t) => branches.some((b) => taskBranchMatches(b, f, t.id)));
  if (inProgress.length) {
    const t = inProgress[0];
    return withUnknown({
      stage: `実装中(${t.id})`,
      ...cmd(`/implement ${f} ${t.id}`, `ブランチ feature/${f}-${t.id.toLowerCase()} があり、既定ブランチにこのタスクのコミットがまだない。PR とレビューの状態は見ていない`),
      read: '.claude/skills/implement/SKILL.md',
      roles: [
        { role: 'dev-verifier', action: `/implement で ${t.id} を続け、Draft PR を出す` },
        ...(isGateActive(config, 'g6')
          ? [{ role: 'independent-reviewer', action: `PR が \`state:dev-done\` になったら G-6 を判定する(/human-verify で材料を集める${(config.review?.reviewerCount ?? 1) >= 2 ? `。承認者 ${config.review.reviewerCount} 名。各自が自分の挙動要約を書く` : ''}${config.review?.recordFormat === 'audit' ? '。判定記録は監査対応書式' : ''})。判定記録の後に \`state:ready-to-merge\` を付ける` }]
          : [{ role: 'qa-gatekeeper', action: 'PR が `state:dev-done` になったら受ける(この構成では G-6 が省略・未達)。PR に G-6 の省略・未達を開示したうえで扱い、`state:ready-to-merge` は使わない(第3章 3.5.5)' }]),
      ],
    });
  }
  const ready = pending.find((t) => t.deps.every((d) => done.has(`${f}/${d}`)));
  if (!ready) {
    return withUnknown({ stage: '実装', kind: 'undetermined', reason: `残りのタスク(${pending.map((t) => t.id).join(', ')})の依存が取り込まれていない。依存の記載を人が確かめる` });
  }
  return withUnknown({ stage: `実装前(${ready.id})`, ...cmd(`/implement ${f} ${ready.id}`, `${remaining.length} / ${tasks.length} タスクが未取り込み。依存が揃った最初のタスク`), read: '.claude/skills/implement/SKILL.md' });
}

/**
 * fetch: 記録用ブランチが手元に無いときに origin から 1 回 fetch するか。network: 写しの PR 本文を gh api で補うか。
 * --brief(セッションの開始時)と --offline では、どちらも行わない
 */
export function computeNext({ fetch = true, network = true, today = localDay(), forecastInput = {} } = {}) {
  const result = { generatedAt: new Date().toISOString(), configured: null, summary: null, records: null, project: [], features: [], ship: [], notes: [], notSeen: [] };
  const cfgPath = path.join(ROOT, 'process.config.json');
  let config;
  try {
    config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    result.project.push({ kind: 'undetermined', stage: '構成', reason: `process.config.json を読めません(${e.message.split('\n')[0]})` });
    return result;
  }
  result.configured = config.configured !== false;
  if (!result.configured) {
    result.project.push({ stage: '構成が未設定', ...cmd('/process-init', 'プロセス構成が決まる前に実装を始めない。設問に答えると構成が生成される'), read: '.claude/skills/process-init/SKILL.md' });
    return result;
  }
  const al = config.answerLabels ?? {};
  // 用語の説明に使うゲートの名称(G-4 → G-4 機能仕様承認)
  result.gateLabels = Object.fromEntries(Object.entries(config.gates ?? {}).map(([k, v]) => [gateArg(k), v?.label ?? gateArg(k)]));
  result.summary = {
    team: al['q-team-size'] ?? null,
    phase: al['q-biz-phase'] ?? null,
    shipBlocked: config.shipBlocked?.reason ?? null,
    unmet: (config.unmet ?? []).map((u) => u.label),
    modes: Object.fromEntries((config.seats ?? []).map((s) => [s.role, MODE_LABEL[s.mode] ?? s.mode])),
  };
  const decider = structureDeciderSeat(config);
  // 判定記録の 3 つの出所(冒頭の説明)。記録用ブランチが無い構成では、その旨を出して docs/gates/ だけで従来どおり動く
  let recBranch;
  try {
    recBranch = readRecordsBranch({ cwd: ROOT, fetch });
  } catch (e) {
    recBranch = { available: false, reason: `記録用ブランチ ${RECORDS_REF} を読めない(${String(e.message).split('\n')[0]})` };
  }
  const collected = collectRecords({ gateRecords: readGateRecords(), gateReferences: readGateReferences(), branch: recBranch, prInfoOf: (copy) => prInfoLookup(copy, { network }), config });
  const records = collected.records;
  const copiedPrs = collected.prs;
  result.records = { ...collected.summary, offline: !fetch && !network };
  for (const n of collected.notes) result.notes.push(n);
  const lock = readLock();

  // --- 案件の段階: D-0 → 任免 → D-0 の承認 → G-1 ---
  const d0 = path.join(ROOT, 'docs/D-0-governance.md');
  let projectBlocked = false;
  if (!fs.existsSync(d0)) {
    result.project.push({
      stage: 'D-0 体制図なし',
      ...cmd(
        'cp templates/00-d0-governance.md docs/D-0-governance.md && node scripts/init/generate-profile.mjs --answers process.config.json',
        'D-0 は規模によらず必須で、体制の変化点(/process-change)の前提。生成区間は構成から書き込まれる'
      ),
      read: READ.artifact('00-d0-governance'),
    });
    projectBlocked = true;
  } else {
    const seats = config.seats ?? [];
    const empty = seats.filter((s) => !s.accountable);
    if (empty.length === seats.length && seats.length) {
      result.project.push({
        stage: '席の責任者が未記入',
        kind: 'human-wait',
        what: `席の責任者の任免(${seats.length} 席。名簿と全席を1回の変化点で出す)`,
        seat: seatOf(config, decider),
        after: '人が氏名と記名を決めた後に `/process-change`(種別 accountable)で反映する。氏名を推測で埋めない',
        read: READ.change('accountable'),
        roles: [
          { role: decider, action: '名簿と席の責任者を決め、記名する(D-0 表1「体制と運用形態」の決定者)' },
          { role: 'ai-agent', action: 'この項目で実行するコマンドはありません。質問のツールで人に聞き、決まった内容を受け取ってから /process-change で反映する' },
        ],
      });
      projectBlocked = true;
    } else {
      // D-0 の承認・生成区間の不備(判定の記録は下で分けて出すため --no-cl)。D-0 の承認が前提条件1、判定の記録が前提条件2 の順に出す
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gate/check-d0.mjs'), '--no-cl'], { cwd: ROOT, encoding: 'utf8' });
      if (r.status !== 0) {
        const why = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').find((l) => /error|失敗|ありません|空|過ぎ/.test(l)) ?? 'check-d0 が失敗';
        result.project.push({
          stage: 'D-0 体制図が未承認または不備',
          kind: 'human-wait',
          what: 'D-0 体制図の記入と承認(frontmatter の承認者・承認日・見直し期限など)',
          seat: seatOf(config, decider),
          after: '人が記入・承認した後に `node scripts/gate/check-d0.mjs` で確かめる',
          detail: why.replace(/^::error::/, '').trim().slice(0, 200),
          read: READ.artifact('00-d0-governance'),
          roles: [
            { role: decider, action: 'D-0 の人が決める欄を記入し、承認する' },
            { role: 'ai-agent', action: '人が決める欄(承認の記録の所在・決定者・閾値)を推測で埋めない。不備の一覧は check-d0 の出力' },
          ],
        });
        projectBlocked = true;
      }
      // 安全重要度の判定の記録(D-0 節16。標準 第8章 軸E「判定の記録と確認」。IMPL-0449)。初期化の回答は仮の判定で、
      // 判定の欄がそろい、判定者を決定者の席から導けるまで G-1 の審議を開始しない。D-0 の不備と分けて、判定者の席の人の判断待ちとして出す。
      // 確認者の欠落は段階を止めず、注記に出す(未達)。G-1 を通過済みの旧い構成は止めない
      const cl = clJudgmentState(config, { text: fs.readFileSync(d0, 'utf8'), gateRecords: gateRecordsForCl({ branch: recBranch }), root: ROOT });
      if (cl.recordProblems.length && !cl.legacy) {
        result.project.push({
          stage: '安全重要度の判定の記録が無い(仮の判定)',
          kind: 'human-wait',
          what: `D-0 節16「安全重要度の判定の記録」の記入(初期化の回答 ${config.answers?.['q-criticality'] ?? '未記入'} は仮の判定)`,
          seat: seatOf(config, decider),
          after: '席の責任者が記入した後に `node scripts/gate/check-d0.mjs` で確かめる。区分を変えるなら /process-change(種別 axis)',
          // 止めた理由と次の一手(議長の「修正の帰結への裁定」。旧い構成で止まる場合も理由を出す)
          detail: `${clStopText(cl)} / ${cl.recordProblems.slice(0, 2).join(' / ').slice(0, 300)}`,
          read: READ.artifact('00-d0-governance'),
          roles: [
            { role: decider, action: '最悪の帰結(対策の前)・1つ上の区分に当たらない理由・附属書F F.2 の回答を書く(判定者は決定者の席の責任者として機械が導く。氏名の行は無い)。判定者と別の自然人に確認を頼み、確認者の氏名を書く' },
            { role: 'ai-agent', action: '判定の欄・確認者を推測で埋めない(人が書く欄。AI の名義を書かない)' },
          ],
        });
        projectBlocked = true;
      } else if (cl.recordProblems.length) {
        result.notes.push(`安全重要度の判定の記録に不備がある(判定の記録を求める前に G-1 を通過した旧い構成のため止めない。出荷の証跡の集約が判定の確認を未達として出す): ${cl.recordProblems.slice(0, 2).join(' / ')}`);
      } else if (!cl.confirmation.ok) {
        result.notes.push(`安全重要度の判定の確認: ${clJudgmentText(cl)}。確認者は判定者と別の自然人(チームの外の人は名簿へ外部の確認者として載せる)。AI が確認者を書かない`);
      }
    }
  }
  // 期限を過ぎた未返却の例外承認(第7章 7.3。IMPL-0574)。段階を止めない。出荷の直前まで気づけない状態を作らない
  try {
    const ledger = path.join(ROOT, 'docs/debt-ledger.md');
    const note = overdueExceptionNote({ ledgerText: fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : null, today });
    if (note) result.notes.push(note);
    else if (!validDay(today)) result.notes.push(`--today の値 "${today}" が実在する日付(YYYY-MM-DD)として読めず、期限を過ぎた例外承認の注記を出していません`);
  } catch {
    // 読めなければ出さない(次の一手は止めない)
  }
  // D-0 節3 の手で書く行の空欄。段階を止めない(A-O1 の観測の材料であり、例外承認の決定者を引く表でもある)
  if (fs.existsSync(d0)) {
    // 例外承認の決定者は、基準を満たさないまま進めるときに最初に要るため、先に出す
    const blanks = d0DecisionBlanks(fs.readFileSync(d0, 'utf8')).sort((a, b) => (b === '例外承認') - (a === '例外承認'));
    if (blanks.length) {
      result.notes.push(
        `D-0 節3「決定の権限」の「決定」が空欄の行が ${blanks.length} 件(${blanks.slice(0, 4).join(' / ')}${blanks.length > 4 ? ' ほか' : ''})。` +
          '手で書く欄で、/process-change の種別は無い。記入しても version は上げない(版を上げるのは /process-change だけ)。決定者は人が決め、PR で入れる'
      );
    }
  }
  // 従う本標準の版の欄(第8章「調整は宣言を伴う」要求事項4。標準 X-15)。要求事項4 を足す前の D-0 には欄が無い。
  // 欄が無い・空欄のあいだは宣言の記載の欠け(記録の欠落)。段階を止めない。旧い構成の移行は標準 
  if (fs.existsSync(d0) && config.configured !== false) {
    const line = fs.readFileSync(d0, 'utf8').split('\n').find((l) => /^- 従う本標準の版:/.test(l));
    const value = line ? line.replace(/^- 従う本標準の版:\s*/, '').trim() : '';
    if (!line || !value || /^<.*>$/.test(value)) {
      result.notes.push(
        `D-0 冒頭の「従う本標準の版」が${line ? '空欄' : '無い'}。テーラリングの宣言の要求事項4(第8章)の欠けで、記録の欠落に当たる(段階は止めない)。` +
          `構成の standard.edition(${config.standard?.edition ?? '作業中の版'})と同じ版が、生成区間へ構成から書かれる。欄が無い D-0 は templates/00-d0-governance.md の冒頭の生成区間(目印と行)を写し、\`node scripts/init/generate-profile.mjs --answers process.config.json\` で書き込む`
      );
    }
  }
  // 前提の台帳(テンプレ10)。全ゲート共通の通過条件の入力であり、最初のゲートの材料と同じ時点で作る。
  // 前提の崩れを理由に判定を止めない(第7章 7.10.1)ため、段階を止めない
  const ledgerStep = !projectBlocked && !fs.existsSync(path.join(ROOT, 'docs/assumptions.md'))
    ? {
        stage: '前提の台帳なし',
        ...cmd(
          'cp templates/10-assumption-ledger.md docs/assumptions.md',
          '全ゲート共通の通過条件(関係する前提の充足状態の記録)の入力。様式は6行の観測日と観測した事象を、出所つきの初期値(起案。立ち上げの時点)で起こしてある。観測の期間ができたら補助ファイルの「観測の手がかり」から書き換える。充足状態の確定と受容の決裁は人が行う'
        ),
        read: READ.artifact('10-assumption-ledger'),
      }
    : null;
  // 層1(品質保証の方針と受容の基準。テンプレ11)。組織に1つ置き、G-1 で層2 を照らす先。無くても段階を止めない
  // (保証の主張の成立条件1 を満たさず、出荷が「品質保証の対象外」と出るだけ)。G-1 の材料と同じ時点で作成を案内する
  const policyMissing = !fs.existsSync(path.join(ROOT, 'docs/quality-assurance-policy.md'));
  const policyStep = policyMissing
    ? {
        stage: '層1(品質保証の方針と受容の基準)なし',
        ...cmd(
          'cp templates/11-quality-assurance-policy.md docs/quality-assurance-policy.md',
          '組織に1つ。5項目と記名はトップマネジメント(人)が書く。AI は欄を推測で埋めない。無いあいだも段階は止まらないが、出荷はすべて「品質保証の対象外」と出る'
        ),
        read: READ.artifact('11-quality-assurance-policy'),
      }
    : null;
  if (!projectBlocked && isGateActive(config, 'g1') && !passed(records, 'g1')) {
    const brief = path.join(ROOT, 'docs/project-brief.md');
    if (!fs.existsSync(brief)) {
      result.project.push({ stage: '企画書なし', ...cmd('cp templates/06-project-brief.md docs/project-brief.md', '企画承認(G-1)の審議の材料。観点1(戦略整合)・観点2(自社が勝てる理由)は人が書く。書いたら node scripts/gate/check-g1.mjs'), read: READ.artifact('06-project-brief') });
      if (ledgerStep) result.project.push(ledgerStep);
    } else {
      if (ledgerStep) result.project.push(ledgerStep);
      result.project.push({ stage: '企画承認(G-1)待ち', ...withIssues(gateWait(config, 'g1', null, {}, records), recordIssues(records, 'g1')) });
    }
    if (policyStep) result.project.push(policyStep);
    projectBlocked = true;
  } else if (ledgerStep) {
    result.project.push(ledgerStep);
  }
  if (policyMissing && !result.project.includes(policyStep) && config.configured !== false) {
    result.notes.push(
      '層1(docs/quality-assurance-policy.md。品質保証の方針と受容の基準)が無い。出荷はすべて「品質保証の対象外」と出る(段階は止めない)。' +
        '作るなら cp templates/11-quality-assurance-policy.md docs/quality-assurance-policy.md。5項目と記名はトップマネジメントが書く(読む: .claude/skills/artifact/artifacts/11-quality-assurance-policy.md)'
    );
  }

  // 導入前の検証(標準 附属書I I.11)。採用を判断する時点の証拠。段階を止めない。記録が1件でもあれば案内しない
  const trialDir = path.join(ROOT, 'docs/adoption-trial');
  const trialRecords = fs.existsSync(trialDir) ? fs.readdirSync(trialDir).filter((f) => /^record-.*\.md$/.test(f)) : [];
  if (!trialRecords.length) {
    result.notes.push(
      `導入前の検証の記録が無い(採用を判断する時点の証拠。附属書I I.11)。${fs.existsSync(path.join(trialDir, 'criteria.md')) ? '合否の基準を採用者が書いてコミットした後に' : '採用者が node scripts/gate/adoption-trial.mjs init で合否の基準を写して書き、コミットした後に'} node scripts/gate/adoption-trial.mjs run(読む: ${READ.artifact('adoption-trial')})。基準と記入者は人が書く`
    );
  }

  // 非推奨の兼務は D-0 節2 の記録の有無で出し分ける(記録のある兼務は出さない。突合 X-6)
  const d0Path = path.join(ROOT, 'docs/D-0-governance.md');
  const d0Text = fs.existsSync(d0Path) ? fs.readFileSync(d0Path, 'utf8') : undefined;
  if (config.configured !== false) for (const n of seatPairingNotes(config, { d0: d0Text })) result.notes.push(n);
  // 旧い生成区間(氏名の確認の列を足す前)とだけ一致する D-0 は受け付けるが、再生成を勧める(突合 X-8。期限は置かない)
  if (config.configured !== false && d0Text) {
    const legacy = d0LegacyOnlySections(d0Text, config);
    if (legacy.length) {
      result.notes.push(
        `D-0 の${legacy.join('・')}の生成区間が旧い生成(氏名の確認の列の無い形)です。一致として受け付けますが、` +
          '`node scripts/init/generate-profile.mjs --answers process.config.json` で再生成すると、表5-2 の氏名の確認の列が出ます'
      );
    }
  }

  // 企画書のカバレッジの測る範囲の行(後から足した行)。G-1 を通過済みの企画書に無ければ欠落として出す(突合 X-4)
  if (config.configured !== false) {
    const briefPath = path.join(ROOT, 'docs/project-brief.md');
    const briefText = fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : null;
    if (briefScopeRowState(briefText, records) === 'gap') result.notes.push(BRIEF_SCOPE_GAP_TEXT);
    // 試行前チェックリスト(T-1 開始条件。標準 第8章「社会実装の段階の調整」。IMPL-0465・IMPL-0466)。
    // 置いた写しに形の問題があれば出す。写しが無いことは出さない(移行段階は組織が適用を広げる計画の区切りで、T-1 を済ませた組織の
    // 案件にまで写しを求めない)
    {
      // 判定記録の記述の内容の四半期の抽出(標準 第5章 5.7.4。IMPL-0174)。直前の四半期の記録が無ければ出す
      try {
        const d = new Date();
        const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const sn = samplingOverdueNote({ root: ROOT, today, startQuarter: sampleQuarterOf(config.changeLog?.[0]?.date ?? config.generatedAt ?? null) });
        if (sn) result.notes.push(sn);
      } catch {
        // 読めなければ出さない(次の一手は止めない)
      }
      const tc = readTrialChecklist(ROOT);
      if (tc.present && tc.problems.length) {
        result.notes.push(
          `試行前チェックリスト(docs/trial-checklist.md)に ${tc.problems.length} 件: ${tc.problems.slice(0, 2).join(' / ')}${tc.problems.length > 2 ? ' ほか' : ''}。` +
            '未記入の項目がある。標準 第8章が試行の前に求めるのは、免除の期限・署名の意味の置き換え・撤退の条件で、ほかの項目は例。全件は `node scripts/gate/trial-checklist.mjs`'
        );
      }
    }
    // 氏名の確認のうち、1名の体制の自己申告と未記録の確認(追加の裁定。2名以上の名簿の記録の無い確認は契約検査が落とす)
    for (const n of nameConfirmationNotices(config)) result.notes.push(n);
    // 未適用の厳格化(現行の規則で再導出すると厳しくなるゲート)。適用されるまで出し続ける。構成は書き換えない
    for (const t of pendingTightenings(config)) result.notes.push(t.text);
    // 委託・受託の構成で、判定の結果を受け取る者が空欄
    const slaPath = path.join(ROOT, 'docs/ai-sla.md');
    const slaText = fs.existsSync(slaPath) ? fs.readFileSync(slaPath, 'utf8') : null;
    const rn = outsourcingReceiverNote(config, slaText);
    if (rn) result.notes.push(rn);
    // 受託・委託の構成の価値責任者(発注側が選任した者)と席の責任者の照合。
    // 空欄・食い違いを注記する。食い違いは出荷の証跡の集約が記録の欠落にする
    const vo = valueOwnerAgreementState(config, slaText);
    if (vo.applies && vo.state !== 'match' && vo.state !== 'no-sla' && vo.state !== 'not-placed') result.notes.push(`${vo.text}。読む: ${READ.artifact('08-ai-sla')}`);
  }

  // 独立レビュー(G-6)の承認者の数と記録の書式(標準 第8章 軸C 規制業・軸E CL2/CL3)。2名の体制で1名の承認を「確認あり」と
  // 読まれないよう、注記として常に出す。段階を止めない
  if (config.configured !== false && isGateActive(config, 'g6')) {
    const rc = reviewersRequiredOf(config);
    const n = rc.all;
    const audit = config.review?.recordFormat === 'audit';
    const safety = config.gates?.g6?.params?.independentSafetyAssessment === true;
    // コア機能の変更の承認者の数(第8章 軸C 高 coreReviewerCount)。パスの未宣言は確かめられない旨を出す
    const coreApplies = rc.coreDeclared && rc.core > n;
    const cp = coreApplies ? corePathsOf(config, { tracked: trackedFiles(ROOT, 'HEAD') }) : null;
    if (n >= 2 || audit || safety || coreApplies) {
      result.notes.push(
        `独立レビュー(G-6)は承認者 ${n} 名(構成 review.reviewerCount。名簿の別人が各自の挙動要約を書く。挙動要約は承認の語だけ(LGTM など)でなく、1〜2文(8文字以上)の本文)。` +
          (n >= 2 ? '1名の承認でマージした変更は、出荷の証跡の集約が「G-6 の承認者 1 名 / 要求 2 名」として独立した人の確認を経ていない変更に数える。G-5(pr-rules)はレビューを読めるとき承認者の数を出す(合否にしない)。' : '') +
          (coreApplies
            ? `**コア機能の独立レビューは ${rc.core} 名**(構成 gates.g6.params.coreReviewerCount。パス: ${cp.declared ? (cp.paths.length ? cp.paths.map((g) => `\`${g}\``).join(' ') : 'なし(宣言済み)') : '**未宣言。コア機能に当たる変更を確かめられない**。/process-change の種別 mode で delegation.protectedPaths を宣言するか、区分の下限の規則 riskFloor.rules のパスを置く'})。${cp.unmatched.length ? `${unmatchedCoreText(cp)}(当たるパスが無ければ未宣言として扱う)。` : ''}コア機能に触れる変更の承認者が ${rc.core} 名に満たなければ、G-5 が警告し、出荷の集約が「承認者 N 名 / 要求 ${rc.core} 名(コア機能)」として独立した人の確認を経ていない変更に数える。`
            : '') +
          (audit ? '判定記録は監査対応書式(構成 review.recordFormat: audit)。変更ごとに G-6 の判定記録を残し、「監査対応書式」の表(2人目の承認者・安全性の評価者)を埋める。PR の承認だけでは記録にならない。' : '') +
          (safety ? '独立した安全性の評価者(実装の責任者から組織上の距離の段で CL2 は段2 以上・CL3 は段3 以上。標準 第1章 1.4・附属書F。AI の担い手は数えない)の記名と記録の所在を判定記録に要する(構成 independentSafetyAssessment)。独立した安全性の評価の記録をリポジトリに置くなら docs/safety/(記録の置き場。製品の変更に数えない)。文書管理システムに置くなら、その識別子を判定記録の「安全性の評価の記録の所在」に書く。' : '') +
          `読む: ${READ.gate('g6')}`
      );
    }
  }

  // 変化点の後に失効・後継不在・未確認になったものを、担当の席への次の一手として出す。
  // 第5巡の判定では、これらが出荷の直前の集約でしか現れず、「/pit → 出力に従う」の運用の形が閉じなかった。
  // 読むのは出荷の集約と同じ関数(org-assurance.mjs)。段階は止めない(注記)。要約・評価は足さない
  if (config.configured !== false && fs.existsSync(d0)) {
    for (const n of continuityNotes(config)) result.notes.push(n);
  }
  // 是正の記録の欠け(IMPL-0497)。state:needs-platform の履歴と導入前の検証で見逃した類型のうち、欠陥の台帳の節「是正の記録」に
  // 対応する行(対象の欄に #番号か類型の名)が無いものを、品質保証の担当への次の一手として出す。注記に留め、段階は止めない。行の中身は読まない
  if (config.configured !== false) {
    const ghRun = network ? (args) => execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, maxBuffer: 64 * 1024 * 1024 }) : null;
    const gapNote = correctionGapNote({ root: ROOT, gh: ghRun, seatText: seatText(config, 'qa-gatekeeper') });
    if (gapNote) result.notes.push(gapNote);
  }
  // AI自律レベル(第5章 5.4.4・5.4.6)。登録した変更種別ごとの現在のレベル・停止・差し戻し率の窓を出す。
  // 判定不能を「異常なし」と出さない。窓ごとに受信箱へ渡さない(注記に留める)
  if (config.configured !== false && (config.delegation?.changeTypes ?? []).length) {
    for (const n of autonomyNotes(config)) result.notes.push(n);
  } else if (config.configured !== false) {
    // 委任を使わない構成(安全重要度 CL1 以上・規制業を含む)でも、定めていない値と働いていない検知の名は黙って外さない
    for (const n of undefinedValueNotes(config, `${String(today).slice(0, 7)}-01`)) result.notes.push(n);
  }
  // --- 名簿の数値の識別子(標準 第4章「アカウントと人の対応表」) ---
  // 識別子の無いアカウントは、ホスティングの記録(承認・判定・帰属)を名簿の人へ対応づけない。提案は機械が出し、名簿へ書くのは人。
  // 段階を止めない(承認を数えない側に倒れているため)
  {
    const missing = accountsWithoutId(config);
    if (missing.length) {
      result.project.push({
        stage: '名簿に数値の識別子の無いアカウント',
        ...cmd(
          'node scripts/gate/roster-ids.mjs',
          `名簿のアカウント ${missing.length} 件(${missing.slice(0, 5).map((m) => `${m.person.name} @${m.login}`).join('、')}${missing.length > 5 ? ' ほか' : ''})に数値の識別子が無く、` +
            'ホスティングの承認・判定・帰属を名簿の人へ対応づけていない。記録用ブランチの写しの user.id から提案を出す(写しに無い人は --lookup)。' +
            '提案を確かめたうえで、人が `/process-change`(種別 accountable)で名簿へ書く。AI は名簿を書き換えない'
        ),
        read: READ.change('accountable'),
      });
    }
  }

  // --- 自己修正のロック ---
  if (lock?.state === 'held') {
    result.project.push({
      stage: '自己修正が保留',
      kind: 'human-wait',
      what: `受入基準へ戻るかの判断(${[lock.spec, lock.task].filter(Boolean).join(' / ') || '対象不明'}。理由: ${lock.reason ?? '—'})`,
      seat: seatOf(config, 'value-owner'),
      after: '人が判断した後に、名簿の人が `node scripts/gate/self-heal.mjs release --by "<氏名>"` で保留を解く(名簿に無い名義・AI の名義は受け付けない)。同じタスクで保留が繰り返されるなら、実装計画へ差し戻す(標準 第3章 3.12.10)',
      read: '.claude/skills/implement/SKILL.md',
      roles: [
        { role: 'value-owner', action: '失敗し続けている受入基準を見て、受入基準・分解を直すかを決める' },
        { role: 'ai-agent', action: '実行するコマンドはありません。テストを書き換えない。保留を自分で解かない' },
      ],
    });
  }

  // --- 機能ごと ---
  const specsDir = path.join(ROOT, 'specs');
  const fids = fs.existsSync(specsDir)
    ? fs.readdirSync(specsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^F-\d+$/.test(e.name)).map((e) => e.name).sort()
    : [];
  const branch = defaultBranch();
  const doneInfo = branch ? doneTasks(branch) : null;
  const done = doneInfo ? doneInfo.done : null;
  const outsideNote = doneInfo ? outsideSpecNote(doneInfo.outside) : null;
  if (outsideNote) result.notes.push(outsideNote);
  const branches = localBranches();
  let complete = 0;
  let g4Passed = false; // G-4 の通過の後の段(実装中から出荷の前)に入った機能があるか

  if (!fids.length && !projectBlocked) {
    result.features.push({ feature: null, stage: '機能仕様なし', ...cmd('/spec-write', '受入基準を確定せずに実装を始めない。最初の機能の受入基準を書く'), read: ['.claude/skills/spec-write/SKILL.md', READ.artifact('01-feature-spec')] });
  }
  for (const f of fids) {
    const F = (x) => result.features.push({ feature: f, ...x });
    if (projectBlocked) {
      F({ stage: '案件の段階を待つ', kind: 'human-wait', what: '案件の段階(上の「案件」)が先', seat: null, after: '案件の段階が進んだ後に、もう一度 next.mjs を実行する', roles: [] });
      continue;
    }
    const specP = path.join(specsDir, f, 'spec.md');
    const planP = path.join(specsDir, f, 'plan.md');
    if (!fs.existsSync(specP)) {
      F({ stage: '機能仕様なし', ...cmd(`/spec-write ${f}`, 'specs/' + f + '/spec.md がない'), read: ['.claude/skills/spec-write/SKILL.md', READ.artifact('01-feature-spec')] });
      continue;
    }
    const spec = fs.readFileSync(specP, 'utf8');
    if (criteriaCount(spec) === 0) {
      F({ stage: '受入基準なし', ...cmd(`/spec-write ${f}`, '「受入基準」の表に記入済みの行がない'), read: ['.claude/skills/spec-write/SKILL.md', READ.artifact('01-feature-spec')] });
      continue;
    }
    const lint = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gate/spec-lint.mjs'), `specs/${f}`], { cwd: ROOT, encoding: 'utf8' });
    if (lint.status !== 0) {
      F({ stage: '受入基準に曖昧語', ...cmd(`/spec-write ${f}`, `spec-lint が検出した(node scripts/gate/spec-lint.mjs specs/${f})`), read: ['.claude/skills/spec-write/SKILL.md', READ.artifact('01-feature-spec')] });
      continue;
    }
    // G-2・G-4 の前提条件1: 未確定事項の印が残る機能は、判定待ちへ進めない(判定を開始しない)
    const g2Waiting = isGateActive(config, 'g2') && !passed(records, 'g2', f);
    const g4Waiting = isGateActive(config, 'g4') && !passed(records, 'g4', f);
    const clarG2 = clarificationStep(f, spec, { gate: 'g2', waiting: g2Waiting });
    if (clarG2) {
      F(clarG2);
      continue;
    }
    if (isGateActive(config, 'g2') && !passed(records, 'g2', f)) {
      F({ stage: '要件合意(G-2)待ち', ...withIssues(gateWait(config, 'g2', f, {}, records), recordIssues(records, 'g2', f)) });
      continue;
    }
    if (!fs.existsSync(planP)) {
      F({ stage: '実装計画なし', ...cmd(`/task-breakdown ${f}`, 'specs/' + f + '/plan.md がない'), read: ['.claude/skills/task-breakdown/SKILL.md', READ.artifact('07-implementation-plan')] });
      continue;
    }
    const tasks = planTasks(fs.readFileSync(planP, 'utf8'));
    if (!tasks.length) {
      F({ stage: '実装計画にタスクなし', ...cmd(`/task-breakdown ${f}`, '「タスク」の表に Task-N の行がない'), read: ['.claude/skills/task-breakdown/SKILL.md', READ.artifact('07-implementation-plan')] });
      continue;
    }
    const clarG4 = clarificationStep(f, spec, { gate: 'g4', waiting: g4Waiting });
    if (clarG4) {
      F(clarG4);
      continue;
    }
    if (g4Waiting) {
      F({ stage: '機能仕様承認(G-4)待ち', ...withG4Material(withIssues(gateWait(config, 'g4', f, {}, records), recordIssues(records, 'g4', f)), f) });
      continue;
    }
    g4Passed = true;
    if (done === null || branches === null) {
      F({ stage: '実装', kind: 'undetermined', reason: 'git の履歴を読めないため、どのタスクが取り込まれたかを判定できない' });
      continue;
    }
    const remaining = tasks.filter((t) => !done.has(`${f}/${t.id}`));
    if (!remaining.length) {
      complete++;
      const step = { stage: '実装済み(既定ブランチへ取り込み済み)', kind: 'done', reason: `${tasks.length} タスクすべてに、本文の末尾の段落にトレーラ Spec: ${f} / Task-N を持つコミットがある` };
      // 写しのある PR ごとの G-6 の記録の有無(記録が無い = 未判定)。段階は止めない(出荷の証跡の集約が欠落にする)
      if (isGateActive(config, 'g6')) {
        const missing = g6Status(records, copiedPrs.filter((p) => p.feature === f)).filter((s) => !s.passed);
        if (missing.length) {
          step.detail =
            `G-6 の記録が無い(未判定): ${missing.map((s) => `PR #${s.pr}${s.task ? `(${s.task})` : ''}`).join(' / ')}。` +
            `${missing.flatMap((s) => s.issues).join(' / ')}${missing.some((s) => s.issues.length) ? '。' : ''}` +
            `写しに承認者本人の挙動要約つきの承認が無い。マージ後のレビューは写しに入らないため、独立した人が G-6 を判定し、対象に \`PR #<番号>\` を書いた様式を ${GATES_DIR}/ へ置いて ${RECORDS_REF} ブランチへ push する(\`/gate G-6\`)`;
          step.recordIssues = missing.flatMap((s) => s.issues);
        }
      }
      F(step);
      continue;
    }
    if (lock && lock.state !== 'held' && lock.spec === f) {
      F({
        stage: `自己修正ループ中(${lock.task})`,
        ...cmd('node scripts/gate/self-heal.mjs iterate', `失敗の反復 ${lock.iterations ?? 0} / ${lock.max ?? '—'}。直したら iterate を実行する(スクリプトがテストを実行し、失敗したテストを記録する。同じ失敗が続く・上限に達すると保留、通ればロックを終える)。テストの修正を要するなら stop --reason test-change`),
        read: '.claude/skills/implement/SKILL.md',
      });
      continue;
    }
    F(taskProgressStep({ f, tasks, remaining, done, branches, config }));
  }

  // --- 出荷 ---
  if (complete && !projectBlocked) {
    if (config.shipBlocked) {
      result.ship.push({
        stage: '出荷できない状態',
        kind: 'human-wait',
        what: `出荷できない状態の解消(${config.shipBlocked.reason})`,
        seat: seatOf(config, decider),
        after: '体制を確保した後に `/process-change` で反映する',
        read: `${SKILL}/process-change/reference/dry-run.md`,
        roles: [{ role: 'ai-agent', action: '実行するコマンドはありません。出荷の手順を進めない' }],
      });
    } else {
      // 出荷の範囲は、最後のタグから既定ブランチの先頭まで。範囲の中の「変更」(判定記録と証跡だけのコミットを除く)の
      // 最後のコミットより後に判定された記録を、この出荷の判定に数える。判定記録を PR で取り込むと、その取り込みの
      // コミットが最後のコミットになるため、記録だけのコミットを基準にしない
      const lastTag = git(['describe', '--tags', '--abbrev=0', branch]);
      const changes = shipChanges(lastTag, branch);
      if (lastTag && changes !== null && !changes.length) {
        result.ship.push({ stage: `出荷済み(${lastTag})`, kind: 'done', reason: `タグ ${lastTag} より後に、判定記録と証跡のほかの変更がない。次の出荷は、変更を取り込んだ後に出る` });
        result.notSeen.push(NOT_SEEN);
        return result;
      }
      const head = (changes?.[0]?.at ?? git(['log', '-1', '--format=%cI', branch]) ?? '').slice(0, 16).replace('T', ' ');
      const judgedAfter = (key) => records.some((r) => r.gate?.startsWith(key) && r.result === PASS && (r.judgedAt ?? '') >= head);
      if (isGateActive(config, 'g7') && !judgedAfter('G-7') && !fs.existsSync(path.join(ROOT, 'docs/handover.md'))) {
        // G-7 基準4。証跡の集約は引き継ぎ文書が無いことを欠落として扱うため、集約より先に作る
        result.ship.push({
          stage: '出荷前(運用引き継ぎ文書なし)',
          ...cmd('cp templates/05-handover.md docs/handover.md', '出荷判定(G-7)の判定の材料(基準4。判定の対象は出荷)。監視項目・障害時の連絡先・復旧手順と、出荷の後に公表された脆弱性をだれが何をきっかけに確かめるかを書く。切り戻しは実行した実績のある経路だけを書く'),
          read: READ.artifact('05-handover'),
        });
      } else if (isGateActive(config, 'g7') && !judgedAfter('G-7')) {
        const from = lastTag ?? git(['rev-list', '--max-parents=0', branch])?.split('\n')[0]?.slice(0, 12) ?? '<起点>';
        result.ship.push({
          stage: '出荷前(証跡の集約)',
          ...cmd(`node scripts/gate/aggregate-evidence.mjs --from ${from} --to ${branch}`, `実装済みの機能が ${complete} 件。出荷の範囲の最後の変更(${head})より後の G-7 の判定記録がない。欠落があれば先に埋める`),
          then: withIssues(gateWait(config, 'g7', null, {}, records), recordIssues(records, 'g7', null, head)),
          read: READ.gate('g7'),
        });
      } else if (isGateActive(config, 'g8') && !judgedAfter('G-8')) {
        result.ship.push({ stage: 'リリース決裁(G-8)待ち', ...withIssues(gateWait(config, 'g8', null, {}, records), recordIssues(records, 'g8', null, head)) });
      } else {
        result.ship.push({
          stage: '出荷の実行',
          kind: 'human-wait',
          what: '出荷の実行(タグの push・配備は取り消せない操作)',
          seat: seatOf(config, 'biz-approver'),
          after: '人が実行する',
          roles: [{ role: 'ai-agent', action: '実行するコマンドはありません。取り消せない操作を実行しない' }],
        });
      }
    }
  }
  // 出荷の前に手元で作る記録の未作成(出荷の集約と同じ定義 ship-records.mjs から読む。止めない。G-4 の前の段では出さない)
  if (g4Passed) {
    let emergencyMissing = [];
    try { emergencyMissing = continuityState(config, readPolicy(config, { today }), { day: today }).emergencyMissing ?? []; } catch { /* 読めないときは出さない(組織継続の注記が別に出る) */ }
    const sn = missingShipRecordsNote({ g7State: config.gates?.g7?.state, exists: (p) => fs.existsSync(path.join(ROOT, p)), emergencyMissing });
    if (sn) result.notes.push(sn);
  }
  // フローの集計と --pickup が止めた件数(表示のみ。合否に使わない。0377・0614・0500)
  try {
    const fl = flowSection({ config, records, today, network, forecastInput });
    result.flow = fl.text;
    for (const l of fl.lines) result.notes.push(l);
  } catch (e) {
    result.notes.push(`フローの集計を読めない(${String(e.message).split('\n')[0].slice(0, 80)})`);
  }
  try {
    let unwritten = 0;
    try {
      unwritten = countUnwrittenPickup(fs.readFileSync(UNWRITTEN_PICKUP, 'utf8'));
    } catch {
      /* 記録が無い = 0 件 */
    }
    let byIssue = {};
    let readFailed = null;
    if (network) {
      try {
        byIssue = countPickupUndecided(fetchPickupComments());
      } catch (e) {
        readFailed = String(e.message).split('\n')[0].slice(0, 60);
      }
    } else readFailed = '--offline のため GitHub を読んでいない';
    result.pickupUndecided = pickupUndecidedNote({ byIssue, unwritten, readFailed });
  } catch {
    /* 表示だけ。読めなくても段階の導出を止めない */
  }
  result.notSeen.push(NOT_SEEN);
  return result;
}

/** 見ていないものの定型の文。記録用ブランチの写しはマージの時点のものであり、開いている PR の状態は見ない */
const NOT_SEEN = 'PR・ラベル・CI の状態(ローカルの git と、記録用ブランチにあるマージ時点の写しだけを見ています)';

/** 記録の出所の 1 行(全文と --json の records)。記録用ブランチが無い構成では、その旨を出して従来どおり動く */
function recordsLine(rec) {
  if (!rec) return null;
  const b = rec.branch;
  // 3 つの読み: 様式の判定記録がある / 所在の参照だけがある / 何も無い。参照は中身を機械が読まない(会社の決裁の仕組みの記録は人が確かめる)
  const refs = rec.baseReferences ?? 0;
  const baseText = refs && !rec.base ? `様式の判定記録 0 件(所在の参照か未記入の様式だけ ${refs} 件。中身は機械が読んでいない。人が確かめる)` : `${rec.base} 件${!rec.base && !refs ? '(何も無い)' : ''}${refs ? `(ほかに所在の参照 ${refs} 件。中身は機械が読んでいない)` : ''}`;
  if (!b?.available) return `判定記録: docs/gates/ ${baseText}。${b?.reason ?? `記録用ブランチ ${RECORDS_REF} を読んでいない`}(様式は docs/gates/ だけを読む)`;
  return `判定記録: docs/gates/ ${baseText} / 記録用ブランチ ${RECORDS_REF}(${String(b.head ?? '').slice(0, 7)}): 様式 ${b.gates} 件・写し ${b.copies} 件(写しから読んだ記録 ${b.judgements} 件)${rec.offline ? '。手元の参照だけ(fetch・gh api なし)' : ''}`;
}

// ---------------------------------------------------------------- 変化点の後の注記(O・R・Q・⑦)

/** 席の表示(席名と責任者)。注記に担当の席を書くために使う */
function seatText(config, roleId) {
  const role = (config.roles ?? []).find((r) => r.id === roleId);
  const seat = (config.seats ?? []).find((s) => s.role === roleId);
  return `${role?.name ?? seat?.name ?? roleId}の席の責任者 ${seat?.accountable ? personName(config, seat.accountable) : '(未記入)'}`;
}

/** 定めていない値の注記の行(委任の有無に依らず出す)。day は評価の日(当月1日)で、これより後の記録を当てない。無ければ空 */
export function undefinedValueNotes(config, day = null) {
  return warningLines({ warnings: [], undefinedValues: undefinedValues(config, day) });
}

/** 登録した変更種別ごとの AI自律レベルの注記(第5章 5.4.6)。委任の判定(check-delegation)と同じ導出を使う */
function autonomyNotes(config) {
  const out = [];
  try {
    out.push(...autonomyNoteLines(autonomyState(config, readAutonomyRecords({ config, root: ROOT }))));
  } catch (e) {
    out.push(`AI自律レベル: 検知の記録を読めない(${String(e.message).split('\n')[0]})。委任の判定は、判定できないものとして登録した変更種別を止める`);
  }
  const retired = retiredDetectionTypes(config);
  if (retired.length) {
    out.push(`登録の根拠に、検知条件から外した欄 duplicationRate が残っている(変更種別: ${retired.join(', ')})。読まず、登録の要件にも数えない。消す場合は /process-change で行う`); // retired-ok: 外した旧い欄を示す
  }
  return out;
}

/** 作業木の技術負債台帳の本文。無ければ null */
function localLedgerText() {
  const p = path.join(ROOT, 'docs/debt-ledger.md');
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

/** コア機能の是正の行の案内(IMPL-0645)。台帳が無ければ「確かめられない」、行が無ければ機能ごとに1行。印の無い行は見分けない旨を添える */
export function coreRemediationNotes(core, ledgerText) {
  return coreRemediationLines(coreRemediationState({ core, ledgerText }));
}

const STANDING_STATES = new Set(['後継不在の席', 'コア理解の保持者が1名以下']);

/**
 * 変化点の後に現れる失効・後継不在・依存先の欄の空欄・実環境の統制の未確認・席の責任者の力量の未確認を、
 * 担当の席と次に実行するものを添えて出す。出荷の集約(aggregate-evidence)と同じ関数で読む。読めないものは出さない
 */
function continuityNotes(config) {
  const notes = [];
  // すぐには解消できない注記(後継不在・コア理解・力量の確認)。消さず、1件の束にまとめて末尾へ出す
  const standing = [];
  let policy;
  let ct;
  const today = localDay();
  try {
    policy = readPolicy(config, { today });
    ct = continuityState(config, policy, { day: today });
  } catch (e) {
    return [`層1・D-0 の読み取りに失敗したため、組織継続の状態の注記を出せない(${String(e.message).split('\n')[0]})`];
  }
  const authorityOf = (re) => {
    const row = (policy?.authority ?? []).find((r) => re.test(String(r.target ?? '').normalize('NFKC')));
    return row && row.role ? `層1 の項目4 の権限者(${row.role})` : '層1 の項目4 の権限者(行が空欄。層1 を先に埋める)';
  };
  const cont = `${READ.change('settings')}`;

  // 層1 の帰属(第4章「判定記録を基底ブランチへ入れる操作」。IMPL-0415)。手元ではホスティングの記録を引かないため、
  // 名簿の側で確かめられる前提(記名者が名簿の人で、数値の識別子つきのアカウントを持つ)だけを確かめ、欠けていれば移行の手順を出す。
  // 層1 を入れた PR の作成者・承認者の照合は、G-5 の pr-rules と出荷の証跡の集約が行う
  if (policy?.present && policy.signerFrom === 'registry' && policy.signer && policy.signerVerified === false) {
    // 登録はあるが、登録された人を受け付けられない(AI の名義・名簿に無い人など)。名簿へ置く手順は出さず、直す先を指す
    notes.push(
      `層1 の記名者(体制の登録: ${policy.signer})を受け付けられない。層1 は有効にならず、保証の主張の成立条件1 を満たさない(出荷は止まらない)。` +
        `理由は node scripts/gate/org-assurance.mjs の問題の行。次の一手: 決定者が /process-change(種別 accountable)の governance で、名簿の人(AI の名義でない人)を記名者に登録し直す(読む: ${READ.artifact('11-quality-assurance-policy')} の作成の手順7)`
    );
  } else if (policy?.present && policy.signerFrom === 'registry' && !policy.signer) {
    notes.push(
      '層1 の記名者が体制に登録されていない(または登録した席の責任者が未記入)。層1 は有効にならず、保証の主張の成立条件1 を満たさない(出荷は止まらない)。' +
        `次の一手: 決定者が /process-change(種別 accountable)の governance で記名する人を 1 度だけ決める(既にある席の人が記名するなら、その席のロール ID を指す。席に置かない人は人の名簿の id で指す。読む: ${READ.artifact('11-quality-assurance-policy')} の作成の手順7)`
    );
  } else if (policy?.present) {
    const signer = policy.signer ? resolveSigner(config, policy.signerId ?? policy.signer) : null;
    const withId = signer ? (Array.isArray(signer.accounts) ? signer.accounts : []).filter((a) => a && typeof a === 'object' && numericAccountId(a.id ?? null) !== null) : [];
    if (!signer || !withId.length) {
      notes.push(
        `層1 の帰属を確かめられない(記名者 ${policy.signer ?? '未記入'} が${!signer ? '人の名簿(people[])に無い' : '数値の識別子つきのアカウントを持たない'})。` +
          '帰属を確かめられない層1 では、停止の解除と組織継続の受容の権限者が事業決裁者の席へ戻り、保証の主張の成立条件1 を満たさない。' +
          `次の一手: 決定者が /process-change(種別 accountable)で記名者を名簿へ置き(体制の外のトップマネジメントは組織上の任命権者。アカウントは { login, id })、層1 を記名者本人が作成または承認する PR で入れ直す(読む: ${READ.artifact('11-quality-assurance-policy')} の作成の手順7)`
      );
    }
  }
  if (policy?.present) for (const n of policy.notices ?? []) notes.push(`${n}(読む: ${READ.artifact('11-quality-assurance-policy')})`);

  // 層1 項目4「AI の利用の拡大」の錠(委任の登録を認めない)と、構成の委任の登録の食い違い。委任の決定と承認が同一人物の記録
  {
    const lock = policy?.delegationLock ?? { locked: false, unclear: false };
    const delegatedSeats = (config.seats ?? []).filter((s) => s.mode === 'delegated').map((s) => s.name);
    const rules = Array.isArray(config.delegation?.rules) ? config.delegation.rules.map((r) => r.id ?? '(id なし)') : [];
    if (lock.locked) {
      notes.push(
        `層1 項目4「AI の利用の拡大」の水準「${lock.level}」: 委任の登録は構成で拒否される(/process-change の種別 mode・performer が席の委任・規則・変更種別・規則の承認を受け付けない)。` +
          (delegatedSeats.length || rules.length
            ? `**構成に委任の登録が残っている**(${[delegatedSeats.length ? `委任の席: ${delegatedSeats.join(' / ')}` : null, rules.length ? `規則: ${rules.join(', ')}` : null].filter(Boolean).join('。')})。出荷の集約は記載の欠落にする。${seatText(config, 'biz-approver')}が種別 mode で席を協働へ戻し規則を削除する(厳しくする向き。記名不要。${READ.change('mode')})`
            : '委任を認めるには、層1 の記名者が水準を改めて版を上げる(体制の変化点)')
      );
    } else if (lock.unclear) {
      notes.push(`層1 項目4「AI の利用の拡大」の水準「${lock.level}」は語「認めない」を含むが、機械が読む形(欄の先頭が「認めない」)でないため、委任の登録の錠は掛かっていない。意図が「認めない」なら層1 の記名者が欄の先頭に「認めない」と書く(人が確かめる。${READ.artifact('11')})`);
    }
    const same = (config.changeLog ?? []).map((e, i) => ({ e, i })).filter(({ e }) => e?.ruleApproval?.samePersonAsDecider);
    if (same.length) {
      notes.push(
        `委任の規則の承認(AI維持管理者)が、委任を決定した者と同一人物の変化点: ${same.map(({ e, i }) => `changeLog[${i}](${String(e.date ?? '').slice(0, 10)}。承認 ${e.ruleApprovedBy})`).join(' / ')}。` +
          (config.answers?.['q-team-size'] === 'size-1-2' ? '1〜2名の体制では、どの席で判断したかの記録として受け付けている(第5章 5.5.7)' : '3名以上の体制でも、どの席で判断したかの記録として受け付けている(第5章 5.5.7)。別の人の AI維持管理者が承認し直す(種別 mode の ruleApprovedBy)まで、この印は出続ける')
      );
    }
  }

  // AI の層・人の層の検出率の失効(測定の記録 docs/adoption-trial/seeded-errors.json と現在の構成の比較)
  const seeded = readSeededRecord();
  if (seeded.value) {
    const ai = seeded.ai;
    if (ai && ai.blind === true) {
      const diffs = aiIdentityMismatch(config, ai);
      if (diffs && diffs.length) {
        notes.push(
          `AI の層の検出率の測定値が失効(測定した担い手の識別が現在と一致しない: ${diffs.join(' / ')})。出荷の集約は AI の層を未測定と出す。` +
            `${seatText(config, 'ai-ops')}が目隠しの欠陥注入の tally をやり直す(node scripts/gate/adoption-trial.mjs seal → tally。読む: ${READ.artifact('adoption-trial')})`
        );
      }
    }
    const hf = humanFinderState(config, policy, seeded.human);
    if (hf && hf.recorded) {
      if (hf.expired) {
        notes.push(
          `人の層の検出率の測定値が失効(${hf.why})。出荷の集約は人の層を未測定と出す。${seatText(config, 'ai-ops')}が、現在の独立レビュア(${seatText(config, 'independent-reviewer')}と名簿の2人目)を見つける者にして tally をやり直す(読む: ${READ.artifact('adoption-trial')})`
        );
      } else if (hf.notes.length) {
        notes.push(`人の層の検出率の測定値の注記: ${hf.notes.join('。')}。再測定の契機として ${seatText(config, 'ai-ops')}が判断する(層1 の「人の層の再測定の契機」を定めれば失効の規則になる)`);
      }
    }
  }

  // 組織継続の側の状態(単一障害点の一覧)のうち、受容が無い・期限切れのもの。状態ごとに担当の席と次の一手を添える
  const HINT = {
    代替の無い依存先: (s) => `${seatText(config, 'ai-ops')}が別の提供者での退出の予行を行い docs/exit-rehearsal.json へ記録する(読む: ${READ.artifact('11-quality-assurance-policy')})`,
    退出を試していない依存先: (s) => `${seatText(config, 'ai-ops')}が退出の予行(別の提供者で試す)を行い docs/exit-rehearsal.json へ記録する`,
    通知の期間またはデータが空欄の依存先: (s) => `${seatText(config, 'ai-ops')}が構成の dependencies[](提供者・通知の期間・データ)を \`/process-change\`(種別 settings)で記入する(読む: ${cont})`,
    縮退を確かめていない業務: (s) => `類型E の演習の実測を D-0 表7(節12 の縮退の3列)へ、実測の日とともに ${seatText(config, structureDeciderSeat(config))}が書く(読む: ${READ.artifact('00-d0-governance')})`,
    止める席: (s) => `AI が使えないときの扱いが「止める」。人へ戻せるなら \`/process-change\`(種別 performer の fallback)で改める`,
    後継不在の席: (s) => `育成の担当(${ct.cycle?.trainer ?? '層1 の欄が**空欄**。空欄のあいだ受容を更新できない'})が後継候補を力量の確認へ進めて D-0 節9 へ書くか、${authorityOf(/後継のいない|理解の保持者/)}が D-0 節15 で期限つきで受容する(読む: ${READ.artifact('00-d0-governance')})`,
    コア理解の保持者が1名以下: (s) => `本人以外の者が日付を付けて理解を確認した記録(2.9 の確かめの記録など)を docs/handover.md の節2 へ ${seatText(config, 'tech-lead')}が足すか、${authorityOf(/後継のいない|理解の保持者/)}が D-0 節15 で受容する`,
    自組織に無い資産: (s) => `指示資産・試すための材料を自組織のリポジトリへ置く(${seatText(config, 'ai-maintainer')})`,
  };
  const spof = (ct.spof ?? []).filter((s) => s.acceptance?.status !== 'accepted');
  for (const s of spof) {
    const acc = s.acceptance?.status === 'expired' ? `**受容の期限切れ**(${s.acceptance.until}。記載の欠落。出荷の集約が失敗する)` : s.acceptance?.status === 'invalid' ? `受容の記録が無効(${(s.acceptance.why ?? []).join('。')})` : '受容なし';
    const hint = HINT[s.state] ? HINT[s.state](s) : `${authorityOf(/代替の無い依存先/)}が解消するか D-0 節15 で受容する`;
    const line = `組織継続の状態「${s.state}: ${s.subject}」(${s.detail})。${acc}。次の一手: ${hint}`;
    // 受容の期限切れ・無効は束に入れない(記載の欠落になるため、単独で出す)
    (STANDING_STATES.has(s.state) && !['expired', 'invalid'].includes(s.acceptance?.status) ? standing : notes).push(line);
  }

  // コア機能の是正の行(3.4.3 要求事項6。IMPL-0645)。作業木の技術負債台帳を読む。表示だけで、止める条件にも記載の欠落にも数えない(要求事項7)
  notes.push(...coreRemediationNotes(ct.core, localLedgerText()));

  // 席の責任者本人の力量の確認(3.4.3 要求事項1)。未確認・失効を、席ごとに1つの注記へまとめて出す
  {
    const comp = competenceState(config, policy, { day: today });
    // 確認した者が名簿の外の記録。受け付けたうえで注記し、内部監査の観点6(名簿の実在)へつなぐ
    const outside = comp.filter((c) => c.outsideRoster);
    if (outside.length) {
      notes.push(
        `席の責任者本人の力量の確認で、確認した者が名簿の外: ${outside.map((c) => `${c.seat}(${c.accountable})の確認した者 ${c.record.confirmedBy}(記録 ${c.record.record ?? '所在なし'})`).join(' / ')}。` +
          '受け付けている(外部の研修機関・前任の部門長などがあり得る)。名簿の外の名前は機械で突合できないため、確認の記録に所属・役職を書き、内部監査の観点6(名簿の実在)で突合する。D-0 節9 と出荷の集約の項目7 に「(名簿の外)」と出る'
      );
    }
    const bad = comp.filter((c) => c.status !== 'valid' && c.status !== 'no-accountable');
    if (bad.length) {
      const label = (c) => (c.status === 'expired' ? '**失効**' : c.status === 'cycle-blank' ? '有効性を判定できない' : '**未確認**');
      const cycleBlank = bad.some((c) => c.status === 'cycle-blank');
      standing.push(
        `席の責任者本人の AI を使わない力量の確認(3.4.3 要求事項1。任命時と層1 の周期): ${bad.map((c) => `${c.seat}(${c.accountable})${label(c)}(${c.why})`).join(' / ')}。` +
          (cycleBlank ? `層1 の「AI を使わない力量の確認の周期」を記名者が埋める(読む: ${READ.artifact('11-quality-assurance-policy')})。` : '') +
          `確認は本人以外の者が行い(AI を使っていない期間の成果物、または判定者の面前の演習。自己申告は認めない)、\`/process-change\`(種別 accountable。seats.<席>.competence に確認日・確認した者・記録の所在。決定者の記名は要らない)で構成へ書く。出荷の集約の項目7 に出続ける(読む: ${READ.change('accountable')})`
      );
    }
  }

  // 判断を担う4席の外の席の任命の確認(3.4.1 要求事項1〜3。IMPL-0636)。任意。失敗にせず、記録の欠けと不備を注意として出す。
  // 確認の有効期間(要求事項5)は4席の外では確かめない。確かめる者: 任命する者(D-0 表1)
  // 1名の体制では、任命する相手がいないため出さない(任意の注意)
  if (!soloMaintainer(config)) {
    const appt = appointmentConfirmationState(config);
    const missing = appt.filter((a) => a.status === 'unrecorded');
    const invalid = appt.filter((a) => a.status === 'invalid');
    if (missing.length || invalid.length) {
      notes.push(
        `判断を担う4席の外の席の任命の確認(3.4.1 要求事項1〜3。任意): ` +
          [
            missing.length ? `記録なし: ${missing.map((a) => `${a.seat}(${a.accountable})`).join(' / ')}` : null,
            invalid.length ? `記録に不備: ${invalid.map((a) => `${a.seat}(${a.accountable})の${a.why}`).join(' / ')}` : null,
          ].filter(Boolean).join('。') +
          '。失敗にはしない。実務の成果物か演習の記録での確認の後に、`/process-change`(種別 accountable。seats.<席>.competence に確認日・本人以外の確認した者・記録の所在)で書く。確認の有効期間は4席の外では機械が確かめない(確かめる者: 任命する者)'
      );
    }
  }

  // 実環境の統制の確認(附属書I I.11 要件⑦)。未確認は消えない
  const env = readEnvCheck(config);
  if (!env.confirmed) {
    notes.push(
      `実環境の統制の確認(ルールセット・旧来のブランチ保護・CODEOWNERS・バイパスの主体・PR のレビューの取得・ship-evidence の成果物。確認済み / 不一致 / 未確認 / 対象外の4値。対象外は確認済みに数えない): ${env.summary}。` +
        `${seatText(config, 'qa-gatekeeper')}または採用者が、実環境の gh で \`node scripts/gate/adoption-trial.mjs env-check --by <氏名>\` を実行し、記録 ${'docs/adoption-trial/env-check.json'} をコミットする。模擬の gh では「読めない」と出て未確認のまま残る(読む: ${READ.artifact('adoption-trial')})`
    );
  }
  // 記録用ブランチの所見(段階 2)。確認済みの判定には入れない。一致しない所見は、保護の欠落または強制層の縮小であり、
  // 強制層を持つ AI維持管理者の席へ渡す(緩める向きの変更は state:needs-platform の経路)。記録が無いときは、上の注記が env-check を促している
  if (env.present && env.attention.length) {
    notes.push(
      `記録用ブランチの所見(env-check の findings): **一致しない所見 ${env.attention.length} 件** — ${env.attention.map((f) => `${f.label.split('(')[0]}: ${f.detail}`).join(' / ')}。` +
        `${seatText(config, 'ai-maintainer')}が、ルールセット(.github/rulesets/records.json または records-signed.json)の適用と bypass actor の有無を確かめる。bypass actor を足した変更は強制層の縮小であり、state:needs-platform の経路で記録する。所見は欠落にしない(出荷の集約の項目4 の表に出続ける)`
    );
  } else if (env.present && env.findings.some((f) => f.status === 'unknown')) {
    notes.push(
      `記録用ブランチの所見(env-check の findings)に API で取れない事実がある: ${env.findings.filter((f) => f.status === 'unknown').map((f) => `${f.label.split('(')[0]}(${f.detail})`).join(' / ')}。組織の設定の画面で人が確かめ、導入前の検証の記録の節9 へ書く`
    );
  }

  // 10名以上の規則(第8章 軸A)。構成の値が実行層で何を要するかを、名簿の所属の有無とともに出す
  if (config.answers?.['q-team-size'] === 'size-10plus') {
    const core = config.review?.mode === 'internal-plus-core-external';
    const qaMode = config.gates?.g7?.params?.approverMode === 'dedicated-qa';
    const teams = (config.people ?? []).some((p) => typeof p.team === 'string' && p.team.trim());
    const paths = Array.isArray(config.delegation?.protectedPaths);
    const parts = [];
    if (core) parts.push(`コア機能(保護するパス${paths ? '' : '。**未宣言**。/process-change の種別 mode で protectedPaths を宣言する'})の独立レビューに、作成を指示した者と別の所属の人を含める(構成 review.mode)`);
    if (qaMode) parts.push('出荷判定は QA 部門・専任者(構成 approverMode: dedicated-qa)');
    parts.push('機能責任者への仕様承認の委譲は機械で確かめない(台帳に「降りていない」と開示)');
    // 直近の出荷の集約の項目1 の件数(同じ文)。集約の出力が無ければ、件数は集約で読む旨だけを出す
    const agg = lastAggregate();
    const counts = [];
    if (agg?.independence) {
      if (core && agg.independence.coreReview) counts.push(`コア機能の独立レビューに別チームを含むか: ${coreReviewText(agg.independence.coreReview)}`);
      if (qaMode && agg.independence.qaAffiliation) counts.push(`出荷判定は QA 部門・専任者か: ${qaAffiliationText(agg.independence.qaAffiliation)}`);
    }
    const same = agg?.independence?.coreReview?.sameTeamOnly?.length ?? 0;
    const aggWhere = agg
      ? `直近の出荷の集約(${agg.range?.from ?? '起点なし'}..${agg.range?.to ?? '?'}${agg.generatedAt ? `、生成 ${agg.generatedAt.slice(0, 19)}` : ''}${agg.behind === null ? '' : agg.behind ? `。集約の後に ${agg.behind} コミット。件数は集約の時点のもの。出荷の前に集約し直す` : '。集約の後のコミットなし'})の項目1`
      : null;
    const countText = counts.length
      ? `。${aggWhere}: ${counts.join(' / ')}${same ? `。**同じ所属の承認者だけの変更 ${same} 件**(コア機能の独立レビューに別の所属の人を含める規則に外れる。欠落にはしない(第8章の表は手引き)。出荷判定者が判定記録の「人が判断する項目」に扱いを書く)` : ''}`
      : agg
        ? `。${aggWhere}に件数の行なし`
        : '。件数は出荷の集約の項目1 で読む(直近の集約の出力 evidence/evidence.json が手元に無い)';
    notes.push(`10名以上の規則: ${parts.join('。')}。${teams ? '名簿の所属(team)から出荷の集約が項目1 に判定を出す' : '名簿に所属(team)の欄が無く、出荷の集約は「判定できない」と出す。/process-change(種別 accountable)の people に team を書く'}${countText}`);
  }
  if (standing.length) notes.push(`すぐには解消できない注記 ${standing.length} 件(出荷は止まらない。解消するか受容するまで出る):\n${standing.map((x) => `  - ${x}`).join('\n')}`);
  return notes;
}

// ---------------------------------------------------------------- 出力

function stepLine(s) {
  if (s.kind === 'command') return `[次のコマンド] ${s.command} — ${s.reason}`;
  if (s.kind === 'human-wait') {
    const seat = s.seat ? `待つ席: ${s.seat.name}${s.seat.labels.length ? ` / 受信箱 ${s.seat.labels.map((l) => `\`${l}\``).join(' ')}` : ''}` : '';
    return `[人の判断待ち] ${s.what}${seat ? ` — ${seat}` : ''}`;
  }
  if (s.kind === 'undetermined') return `[判定できない] ${s.reason}`;
  if (s.kind === 'done') return `[完了] ${s.reason}`;
  return '';
}

// ---- フローの集計(0377・0614・0500) ----
// 純粋関数(git と GitHub を使わない)と、GitHub から材料を読む部分(gh api。--offline では呼ばない)に分ける。
// 表示だけで、合否には使わない。評価と発火の判断は価値責任者が行い、機械はしない。
// 作業単位は「閉じた Issue」で数える。企画書の「1件の作業単位の定義」の意味は機械が読まない(定義が Issue でない案件は、
// 完了の条件を既定の文にしない=算定しない、とする運用に頼る)。

/** 確約範囲(SC-M)の作業単位の Issue に付けるラベル名。母集団はラベルで数える。SG で記名した一覧との照合は人が行う(機械は意味を読まない) */
export const SC_M_LABEL = 'SC-M';
/** 到達の見込みの算定に要る窓の中の単位期間の最小数(任意の道具) */
export const FORECAST_MIN_PERIODS = 3;

const DAY_MS = 86400000;
const dayNum = (day) => Math.floor(Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`) / DAY_MS);
const dayStr = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
function monthsBefore(day, months) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/**
 * 観測の窓の単位期間ごとの完了スループット。units は { number, closedAt, completed }(completed は「既定ブランチへ取り込んだ PR が
 * closes で結び付き、完了の理由で閉じた」)。完了の条件が既定の文と一致しなければ算定しない。
 * 期間は今日(含む)から単位期間の長さで遡って切り、窓に収まる整数個だけ数える。完了が 0 の期間も除かない
 */
export function completionThroughput({ doneCondition, units = [], today, periodDays, windowMonths }) {
  if (doneCondition == null) return { computable: false, reason: '企画書の欄「作業単位の完了の条件」が無い' };
  if (!isDefaultDoneCondition(doneCondition)) return { computable: false, reason: '完了の条件が既定の文と一致しない(一致する案件でだけ算定する)' };
  if (!periodDays) return { computable: false, reason: '企画書の欄「単位期間の長さ」を「N日」「N週間」で読めない' };
  const end = dayNum(today);
  const start = dayNum(monthsBefore(today, windowMonths));
  const n = Math.floor((end - start + 1) / periodDays);
  const periods = [];
  for (let j = 0; j < n; j++) {
    const to = end - (n - 1 - j) * periodDays;
    const from = to - periodDays + 1;
    periods.push({ from: dayStr(from), to: dayStr(to), completed: 0, notCompleted: 0 });
  }
  for (const u of units) {
    if (!u?.closedAt) continue;
    const d = dayNum(u.closedAt);
    const p = periods.find((x) => d >= dayNum(x.from) && d <= dayNum(x.to));
    if (!p) continue;
    if (u.completed) p.completed++;
    else p.notCompleted++;
  }
  const counts = periods.map((p) => p.completed);
  return { computable: true, periodDays, windowMonths, periods, n, min: n ? Math.min(...counts) : null, max: n ? Math.max(...counts) : null, notCompleted: periods.reduce((a, p) => a + p.notCompleted, 0) };
}

/**
 * 到達の見込み(任意の道具)。remainingUnits は未完了の SC-M の作業単位の個数、remainingPeriods は比べる残りの期間(単位期間の数。
 * 確定した期日からの導出は機械が読まない=呼び出す側が与える。無ければ区分は算定できない)。費用の組は採用者が入力する
 * 区分: 甲(遅い側の端でも収まる)/ 乙(遅い側は超え、速い側は収まる)/ 丙(速い側でも超える)/ 算定できない / 対象外
 */
export function reachForecast({ throughput, remainingUnits, remainingPeriods = null }) {
  const base = { remainingUnits, remainingPeriods, min: throughput?.min ?? null, max: throughput?.max ?? null, n: throughput?.n ?? 0, slow: null, fast: null };
  if (!throughput?.computable) return { ...base, klass: '算定できない', reason: throughput?.reason ?? '完了スループットを算定できない' };
  if (!Number.isInteger(remainingUnits)) return { ...base, klass: '算定できない', reason: '未完了の SC-M の個数を読めない' };
  if (remainingUnits === 0) return { ...base, klass: '対象外', reason: `未完了の SC-M(ラベル ${SC_M_LABEL})が 0 件(SC-M を置かない場合を含む)` };
  if (throughput.n < FORECAST_MIN_PERIODS) return { ...base, klass: '算定できない', reason: `窓の中の単位期間が ${throughput.n} 個で、${FORECAST_MIN_PERIODS} 個に満たない` };
  // 完了 0 の期間があれば遅い側の端は無限(null)。速い側が 0 でも同じ
  const slow = throughput.min > 0 ? Math.ceil(remainingUnits / throughput.min) : null;
  const fast = throughput.max > 0 ? Math.ceil(remainingUnits / throughput.max) : null;
  const out = { ...base, slow, fast };
  if (!Number.isInteger(remainingPeriods) || remainingPeriods < 0) return { ...out, klass: '算定できない', reason: '比べる残りの期間の入力が無い、または読めない(--remaining-periods には 0 以上の整数だけを渡す。3.5 のような小数は受けない。期間の組の区分だけ。費用の組は採用者の入力)' };
  if (slow !== null && slow <= remainingPeriods) return { ...out, klass: '甲', reason: '遅い側の端でも残りに収まる' };
  if (fast !== null && fast <= remainingPeriods) return { ...out, klass: '乙', reason: '遅い側の端は残りを超えるが、速い側の端は収まる' };
  return { ...out, klass: '丙', reason: '速い側の端でも残りを超える' };
}

/**
 * SC-M ラベルの付け外しの履歴から、未完了の個数・確定時の個数・確定後の追加と削除の累計を数える(7.6。IMPL-0614)。
 * items: { number, open, events: [{ type: 'labeled'|'unlabeled', at }] }(SC-M ラベルの履歴だけ)。
 * 確定の日(confirmedOn。S0 の初回は G-1、その後はステージ移行ゲート)以前の履歴で確定時の状態を定める。SC-P・SC-B へ移すこと
 * (ラベルを外すこと)と分割して外すことは削除に数える。完了による閉じは削除に数えない(ラベルを外さない限り)
 */
export function scMChanges(items, confirmedOn) {
  let baseline = 0;
  let added = 0;
  let removed = 0;
  let remaining = 0;
  // 出来事の時刻(UTC)は手元の暦の日付に直して、手元の暦の確定の日と比べる(fetchClosedUnits と同じ暦)
  const dayOf = (t) => {
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? String(t).slice(0, 10) : localDay(d);
  };
  for (const it of items ?? []) {
    const ev = [...(it.events ?? [])].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    // 確定の日以前に閉じた Issue は、確定時には完了済みで母集団に入らず、その後のラベルの整理は追加にも削除にも数えない
    const closedBefore = Boolean(it.closedAt) && dayOf(it.closedAt) <= confirmedOn;
    let on = false;
    for (const e of ev) {
      const before = dayOf(e.at) <= confirmedOn;
      if (e.type === 'labeled') {
        on = true;
        if (!before && !closedBefore) added++;
      } else if (e.type === 'unlabeled') {
        on = false;
        if (!before && !closedBefore) removed++;
      }
    }
    const upto = ev.filter((e) => dayOf(e.at) <= confirmedOn);
    // 確定の日までの履歴で最後がラベルありなら、確定時の SC-M
    if (upto.length && upto[upto.length - 1].type === 'labeled' && !closedBefore) baseline++;
    // ラベルの検索で返った Issue(hasLabel)は、出来事が読めなくても今ラベルが付いている
    if ((on || it.hasLabel) && it.open) remaining++;
  }
  return { baseline, added, removed, remaining };
}

/** SC-M の変動率 = (追加 + 削除)の累計 ÷ 確定時の個数。確定時が 0 件なら null */
export function scMVariationRate({ baseline, added, removed }) {
  return baseline > 0 ? (added + removed) / baseline : null;
}

/** 見込みの報告の Issue の節「材料の集計」へ置く文面(IMPL-0614)。評価と発火の判断は書かない */
export const ADJUSTMENT_GATE = '価値責任者の調整';

/**
 * 観測の窓の中の「価値責任者の調整」の判定記録の件数(テンプレート独自の任意の表示。標準の定めではない)。ゲート欄が 価値責任者の調整 の記録を、
 * 判定日時の日付が [today の windowMonths か月前, today] にあるものだけ数える(判定日時を読めない記録は窓の外とせず、別に数える)。
 * 種別(表の行1〜3)は本文の文で、機械は読まない。同じ所在(file)の記録は 1 件に数える。
 */
export function adjustmentRecordCount(records, { today, windowMonths }) {
  const since = monthsBefore(today, windowMonths);
  const seen = new Set();
  let inWindow = 0;
  let undated = 0;
  let future = 0;
  for (const r of records ?? []) {
    const g = String(r?.gate ?? '').normalize('NFKC').replace(/\*/g, '').trim();
    if (!g.startsWith(ADJUSTMENT_GATE)) continue;
    const key = r.file ?? r;
    if (seen.has(key)) continue;
    seen.add(key);
    const day = String(r.judgedAt ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) undated++;
    else if (day > today) future++;
    else if (day >= since) inWindow++;
  }
  return { count: inWindow, undated, future, windowMonths };
}

export function flowReportText({ throughput, forecast, changes = null, confirmedOn = null, changesError = null, adjustments = null }) {
  const L = ['### 材料の集計(機械の出力。評価と発火の判断は価値責任者が行う。合否に使わない)'];
  if (!throughput?.computable) {
    L.push(`- 実測スループット: 算定できない(${throughput?.reason ?? '入力が無い'})`);
  } else {
    L.push(`- 実測スループット: 窓 ${throughput.windowMonths} か月・単位期間 ${throughput.periodDays} 日 × ${throughput.n} 期。完了した作業単位の個数は期ごとに ${throughput.periods.map((p) => `${p.from}〜${p.to}: ${p.completed}`).join(' / ') || 'なし'}(最小 ${throughput.min ?? '—'}・最大 ${throughput.max ?? '—'})`);
    L.push(`- 同じ期間に閉じたが完了に当たらない作業単位: ${throughput.notCompleted} 件(完了の理由で閉じていない、または既定ブランチへ取り込んだ PR が closes で結び付かない)`);
  }
  if (forecast) {
    const f = forecast;
    L.push(`- 残る作業単位(未完了の SC-M): ${Number.isInteger(f.remainingUnits) ? `${f.remainingUnits} 件` : '読めない'}`);
    const edge = (v) => (v === null ? (f.klass === '算定できない' || f.klass === '対象外' ? '—' : '果てしない(完了 0 の期がある)') : `${v} 期`);
    L.push(`- 残る期間の見込み: 遅い側 ${edge(f.slow)} / 速い側 ${edge(f.fast)}。比べる残り ${Number.isInteger(f.remainingPeriods) ? `${f.remainingPeriods} 期` : '(入力なし)'}`);
    L.push(`- 区分(期間の組): ${f.klass}(${f.reason})。費用の組は採用者の入力が無いため算定しない`);
    if (f.klass === '算定できない') L.push(`- 区分の算定に要る入力: 企画書(docs/project-brief.md)の欄「作業単位の完了の条件」(既定の文)と「単位期間の長さ」/ ラベル ${SC_M_LABEL} を付けた Issue / 実行時の引数 --remaining-periods N(比べる残りの期間。0 以上の整数)`);
  }
  if (!changes && changesError) {
    L.push(`- SC-M の変動率: 算定できない(SC-M の履歴を読めない: ${changesError})`);
  }
  if (adjustments) {
    L.push(`- 価値責任者の調整の判定記録(観測の窓 ${adjustments.windowMonths} か月。ゲート欄「${ADJUSTMENT_GATE}」): ${adjustments.count} 件${adjustments.undated ? `(判定日時を読めない記録 ${adjustments.undated} 件は窓の件数に入れていない)` : ''}${adjustments.future ? `(判定日時が今日より後の記録 ${adjustments.future} 件も窓の件数に入れていない。日付の誤記か時計のずれを確かめる)` : ''}。調整の種別は本文に書かれ、機械は読まない`);
  }
  if (changes) {
    const rate = scMVariationRate(changes);
    L.push(`- SC-M の変動率: ${rate === null ? '算定できない(確定時の SC-M が 0 件、または確定の日の入力なし)' : `${Math.round(rate * 1000) / 10}%`}(確定の日 ${confirmedOn ?? '—'} 以降の追加 ${changes.added} 件・削除 ${changes.removed} 件の累計 ÷ 確定時 ${changes.baseline} 件。SC-P・SC-B へ移すこと、分割して外すことは削除に数える)`);
  }
  return L.join('\n');
}

// ---- --pickup が止めた件数(IMPL-0500) ----
export const PICKUP_UNDECIDED = 'pit-in: pickup-undecided';
/** 作業単位の Issue へ残す宣言行(1行)。結果を書くだけで、判定には読まない */
export const pickupUndecidedLine = (day, label) => `${PICKUP_UNDECIDED} ${day} ${label ?? '(無し)'}`;
/** 宣言行を残す Issue の番号(Issue #N・PR #N・#N の指定)。F-NNN や類型だけの指定は null */
export function pickupIssueNumber(target) {
  const t = parsePickupTarget(target);
  return t?.issue ?? t?.pr ?? null;
}
/** コメントの一覧から宣言行を作業単位(Issue の番号)ごとに数える。comments: { issue, body } */
export function countPickupUndecided(comments) {
  const re = new RegExp(`^${PICKUP_UNDECIDED} \\d{4}-\\d{2}-\\d{2} \\S+\\s*$`, 'm');
  const by = {};
  for (const c of comments ?? []) {
    if (re.test(String(c?.body ?? ''))) by[c.issue] = (by[c.issue] ?? 0) + 1;
  }
  return by;
}
/** 書けなかった記録(1行1件の JSON)の件数 */
export const countUnwrittenPickup = (text) => String(text ?? '').split(/\r?\n/).filter((l) => l.trim().startsWith('{')).length;
const UNWRITTEN_PICKUP = path.join(ROOT, 'evidence', 'pickup-undecided-unwritten.jsonl');

/** 止めたとき、作業単位の Issue へ宣言行を1行コメントする。書けなければ手元の記録へ数える。戻り値: 'written' | 'unwritten' */
export function recordPickupUndecided({ label, target, day = localDay(), network = true, run = null, appendFile = null }) {
  const n = pickupIssueNumber(target);
  const line = pickupUndecidedLine(day, label);
  const gh = run ?? ((args) => execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }));
  let why = null;
  if (!network) why = '--offline のため書いていない';
  else if (!n) why = '作業単位の Issue の番号を指定から導けない';
  else {
    try {
      gh(['issue', 'comment', String(n), '--body', line]);
      return 'written';
    } catch (e) {
      why = `コメントを書けない(${String(e.message).split('\n')[0].slice(0, 80)})`;
    }
  }
  const rec = JSON.stringify({ day, label, target, why });
  if (appendFile) appendFile(rec);
  else {
    try {
      fs.mkdirSync(path.dirname(UNWRITTEN_PICKUP), { recursive: true });
      fs.appendFileSync(UNWRITTEN_PICKUP, `${rec}\n`);
    } catch {
      /* 手元にも残せないときは、出力に理由を出して終える(件数は欠ける) */
    }
  }
  return 'unwritten';
}

/** /pit に出す行: 作業単位ごとの宣言行の件数と、書けなかった件数。合否に使わない */
export function pickupUndecidedNote({ byIssue = {}, unwritten = 0, readFailed = null }) {
  const entries = Object.entries(byIssue);
  const total = entries.reduce((a, [, c]) => a + c, 0);
  const parts = [`--pickup が「判定できない」で止めた件数(合否に使わない表示): ${entries.length ? `${total} 件(${entries.map(([i, c]) => `#${i}: ${c}`).join(' / ')})` : '0 件'}`];
  if (unwritten) parts.push(`宣言行を書けず手元に数えた件数(evidence/pickup-undecided-unwritten.jsonl): ${unwritten} 件`);
  if (readFailed) parts.push(`宣言行を読めない(${readFailed})`);
  return parts.join('。');
}

// ---- GitHub から材料を読む(gh api。--offline では呼ばない。この試験では確かめていない) ----
function ghJson(args) {
  return JSON.parse(execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 64 * 1024 * 1024 }));
}

/** 完了した作業単位か: 完了の理由で閉じ、closes で結び付いた PR が既定ブランチへ取り込まれている。flow-observation.mjs も同じ判定を使う(定義を二つにしない) */
export function isCompletedUnit({ stateReason, prs = [], base }) {
  return stateReason === 'COMPLETED' && prs.some((p) => p.merged && (p.baseRefName === base || `origin/${p.baseRefName}` === base));
}

/** 窓の開始日以降に閉じた Issue(PR を除く)と、closes で結び付いて既定ブランチへ取り込んだ PR の有無から completed を決める */
export function fetchClosedUnits({ sinceDay, base }) {
  const q = 'query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{...on Issue{number closedAt stateReason closedByPullRequestsReferences(first:5,includeClosedPrs:true){nodes{merged baseRefName}}}}}}';
  const out = [];
  let after = null;
  const repo = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim();
  for (let page = 0; page < 20; page++) {
    const args = ['api', 'graphql', '-f', `query=${q}`, '-f', `q=repo:${repo} is:issue is:closed closed:>=${sinceDay}`];
    if (after) args.push('-f', `after=${after}`);
    const r = ghJson(args).data.search;
    for (const n of r.nodes) {
      if (!n?.number) continue;
      const prs = n.closedByPullRequestsReferences?.nodes ?? [];
      const completed = isCompletedUnit({ stateReason: n.stateReason, prs, base });
      out.push({ number: n.number, closedAt: localDay(new Date(n.closedAt)), completed }); // 手元の日付に直す(today と同じ暦で期へ分ける)
    }
    if (!r.pageInfo.hasNextPage) break;
    if (page === 19) throw new Error('検索の上限(20 ページ)に達し、欠かずに読めない');
    after = r.pageInfo.endCursor;
  }
  return out;
}

/**
 * SC-M ラベルの付け外しの履歴。ラベルの検索は今付いている Issue しか返さず、外した Issue を落とすため、
 * 「今 SC-M が付いている Issue」と「確定の日以降に更新された Issue」(ラベルを外すと更新される)の和集合から、
 * 出来事の記録(labeled / unlabeled)を読む。run(args) は gh の引数から JSON を返す関数で、試験では固定の入力に差し替える。
 * 1件の履歴が 100 件を超えるときは、黙って欠かずに読めないと出す
 */
export function fetchScMItems({ confirmedOn = null, run = ghJson, repo = null } = {}) {
  const q = 'query($q:String!,$after:String){search(query:$q,type:ISSUE,first:50,after:$after){issueCount pageInfo{hasNextPage endCursor}nodes{...on Issue{number state closedAt timelineItems(first:100,itemTypes:[LABELED_EVENT,UNLABELED_EVENT]){pageInfo{hasNextPage} nodes{__typename ...on LabeledEvent{createdAt label{name}} ...on UnlabeledEvent{createdAt label{name}}}}}}}}';
  const repoName = repo ?? execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim();
  const queries = [`repo:${repoName} is:issue label:"${SC_M_LABEL}"`];
  if (confirmedOn) queries.push(`repo:${repoName} is:issue updated:>=${confirmedOn} -label:"${SC_M_LABEL}"`); // 今付いている Issue は1つ目の検索で読む(範囲を狭める)
  const byNumber = new Map();
  for (const query of queries) {
    let after = null;
    for (let page = 0; page < 20; page++) {
      const args = ['api', 'graphql', '-f', `query=${q}`, '-f', `q=${query}`];
      if (after) args.push('-f', `after=${after}`);
      const r = run(args).data.search;
      if (r.issueCount > 1000) throw new Error('検索の結果が上限(1000 件)を超え、欠かずに読めない');
      for (const n of r.nodes) {
        if (!n?.number || byNumber.has(n.number)) continue;
        if (n.timelineItems?.pageInfo?.hasNextPage) throw new Error(`#${n.number} のラベルの出来事が 100 件を超える`);
        const events = (n.timelineItems?.nodes ?? []).filter((e) => e.label?.name === SC_M_LABEL).map((e) => ({ type: e.__typename === 'LabeledEvent' ? 'labeled' : 'unlabeled', at: e.createdAt }));
        const hasLabel = query === queries[0];
        if (events.length || hasLabel) byNumber.set(n.number, { number: n.number, open: n.state === 'OPEN', closedAt: n.closedAt ?? null, events, hasLabel });
      }
      if (!r.pageInfo.hasNextPage) break;
      if (page === 19) throw new Error('検索の上限(20 ページ)に達し、欠かずに読めない');
      after = r.pageInfo.endCursor;
    }
  }
  return [...byNumber.values()];
}

/** 宣言行を持つコメント(作業単位ごとの件数を数える材料) */
export function fetchPickupComments() {
  const raw = execFileSync('gh', ['api', '--paginate', 'repos/{owner}/{repo}/issues/comments', '--jq', '.[] | select(.body | contains("pit-in: pickup-undecided")) | {issue: (.issue_url | split("/") | last | tonumber), body: .body}'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  return raw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * /pit の「フロー」の節の材料を集める(computeNext から呼ぶ)。S0 の初回は企画書の欄(見込み)、ステージ移行ゲートの後はその判定記録の欄を
 * 読む定めで、通過したステージ移行ゲートの記録(validPass)が1件でもある案件は、最新の通過の記録の完了の条件と単位期間の長さ(様式 04)を読む。
 * 後に別のステージ移行ゲートの差し戻しがあっても、企画書の欄へは戻らない
 */
export function doneConditionSource({ brief, records }) {
  const sgPasses = records.filter((r) => r.gate?.startsWith('SG') && validPass(r)).sort((a, b) => timeOf(b).localeCompare(timeOf(a)));
  if (!sgPasses.length) return { value: doneConditionOf(brief), periodDays: unitPeriodDaysOf(brief), source: 'brief' };
  const sg = sgPasses[0];
  const v = sg.doneCondition ?? null;
  if (v == null) return { value: null, periodDays: null, source: 'sg', reason: 'ステージ移行ゲートの判定記録の欄「作業単位の完了の条件」が未記入または読めない。企画書の欄は移行の後の条件を表さないため使わない' };
  const pd = sg.unitPeriod == null ? null : unitPeriodDaysOf(`- 単位期間の長さ: ${sg.unitPeriod}`);
  if (pd == null) return { value: v, periodDays: null, source: 'sg', reason: 'ステージ移行ゲートの判定記録の欄「単位期間の長さ」が未記入または読めない(N日・N週間のように書く)。企画書の欄は移行の後の長さを表さないため使わない' };
  return { value: v, periodDays: pd, source: 'sg' };
}

export function flowSection({ config, records, today, network, forecastInput = {} }) {
  const lines = [];
  const briefPath = path.join(ROOT, 'docs/project-brief.md');
  let brief = null;
  try {
    brief = fs.readFileSync(briefPath, 'utf8');
  } catch {
    /* 企画書が無い */
  }
  let throughput;
  let units = [];
  const win = observationWindowAt(config, today);
  if (brief == null) throughput = { computable: false, reason: '企画書(docs/project-brief.md)が無い' };
  const dcs = brief == null ? null : doneConditionSource({ brief, records });
  if (brief == null) throughput = { computable: false, reason: '企画書(docs/project-brief.md)が無い' };
  else if (dcs.reason) throughput = { computable: false, reason: dcs.reason };
  else if (!network) throughput = { computable: false, reason: '--offline のため GitHub を読んでいない' };
  else {
    const dc = dcs.value;
    const pd = dcs.periodDays;
    if (isDefaultDoneCondition(dc) && pd) {
      try {
        units = fetchClosedUnits({ sinceDay: monthsBefore(today, win), base: defaultBranchOf(git) ?? 'main' });
      } catch (e) {
        units = null;
        throughput = { computable: false, reason: `閉じた作業単位を読めない(${String(e.message).split('\n')[0].slice(0, 80)})` };
      }
    }
    if (!throughput) throughput = completionThroughput({ doneCondition: dc, units, today, periodDays: pd, windowMonths: win });
  }
  let remainingUnits = null;
  let changes = null;
  let changesError = null;
  if (network && throughput.computable) {
    try {
      const items = fetchScMItems({ confirmedOn: forecastInput.confirmedOn ?? null });
      changes = scMChanges(items, forecastInput.confirmedOn ?? '0000-00-00');
      remainingUnits = changes.remaining;
    } catch (e) {
      changesError = String(e.message).split('\n')[0].slice(0, 80);
      lines.push(`SC-M の履歴を読めない(${changesError})`);
    }
  }
  const forecast = reachForecast({ throughput, remainingUnits, remainingPeriods: forecastInput.remainingPeriods ?? null });
  if (!forecastInput.confirmedOn) changes = null;
  return { text: flowReportText({ throughput, forecast, changes, confirmedOn: forecastInput.confirmedOn ?? null, changesError: forecastInput.confirmedOn ? changesError : null, adjustments: adjustmentRecordCount(records, { today, windowMonths: win }) }), lines, throughput, forecast };
}

/** 次のコマンドがある項目(人の判断待ちの項目があっても、並行して進められる)の一覧。表示の文字列 */
export function parallelSteps(r) {
  return [...(r.project ?? []), ...(r.features ?? []), ...(r.ship ?? [])]
    .filter((s) => s.kind === 'command')
    .map((s) => `${s.feature ? `${s.feature} ` : ''}${s.stage}(${s.command})`);
}

const hasHumanWait = (r) => [...(r.project ?? []), ...(r.features ?? []), ...(r.ship ?? [])].some((s) => s.kind === 'human-wait');

/** 人の判断待ちがあるときの、待つ間の動き方の1行 */
function waitGuide(r) {
  const list = parallelSteps(r);
  return `人の判断待ちは、その項目の終端です。質問のツールで人に聞くか、待つ席へ受信箱のラベルで渡します。並行して進められる項目: ${list.length ? list.join(' / ') : 'この出力には無い'}`;
}

function renderFull(r, roleFilter = null) {
  const L = ['# 次の一手(scripts/gate/next.mjs。状態から機械が導出)', ''];
  if (r.summary) {
    L.push(`構成: ${r.summary.team ?? '—'} / ${r.summary.phase ?? '—'}。出荷できない状態: ${r.summary.shipBlocked ?? 'なし'}。未達: ${r.summary.unmet.join(' / ') || 'なし'}`);
    const rl = recordsLine(r.records);
    if (rl) L.push(rl);
    L.push('');
  }
  const block = (title, steps, label) => {
    if (!steps.length) return;
    L.push(`## ${title}`);
    for (const s of steps) {
      const roles = (s.roles ?? []).filter((x) => !roleFilter || x.role === roleFilter);
      L.push(`- ${label(s)}${s.stage}: ${stepLine(s)}`);
      if (s.after) L.push(`  - その後: ${s.after}`);
      if (s.detail) L.push(`  - 詳細: ${s.detail}`);
      if (s.then) L.push(`  - 続いて: ${stepLine(s.then)}`);
      if (s.then?.detail) L.push(`  - 詳細: ${s.then.detail}`);
      for (const x of roles) L.push(`  - ${x.role}: ${x.action}`);
      if (s.read) L.push(`  - 読む: ${[].concat(s.read).join(' / ')}`);
    }
    L.push('');
  };
  block('案件', r.project, () => '');
  block('機能', r.features, (s) => (s.feature ? `${s.feature} ` : ''));
  block('出荷', r.ship, () => '');
  if (hasHumanWait(r)) L.push(waitGuide(r), '');
  if (r.notes?.length) {
    L.push('## 注記(段階を止めない)');
    for (const n of r.notes) L.push(`- ${n}`);
    L.push('');
  }
  if (r.flow || r.pickupUndecided) {
    L.push('## フロー(表示のみ。合否に使わない)');
    if (r.flow) L.push(r.flow);
    if (r.pickupUndecided) L.push(`- ${r.pickupUndecided}`);
    L.push('');
  }
  const terms = glossaryFor(L.join('\n'), r.gateLabels ?? {});
  if (terms.length) {
    L.push('用語(この出力に出たもの):');
    for (const t of terms) L.push(`- ${t}`);
    L.push('');
  }
  if (r.notSeen.length) L.push(`見ていないもの: ${r.notSeen.join(' / ')}`);
  return L.join('\n');
}

/**
 * 初めて読む人が引っかかる用語の1行の説明。出力に現れた用語だけを出す。定義の正本は標準と
 * context/glossary.md であり、ここは読み進めるための要約に留める
 */
const TERMS = [
  [/席/, '席: 責任を持つ役割の枠。席ごとに責任者(人)を1人記名する。1人が複数の席を兼ねることがある'],
  [/責任者/, '責任者: 席の結果に責任を持つ人。AI を書かない。記入は任免(決定)であり、/process-change で反映する'],
  [/任免/, '任免: 席の責任者を決める(任命・交代・解任)こと'],
  [/D-0/, 'D-0 体制図: 誰がどの席の責任者で、何を誰が決めるかの記録(docs/D-0-governance.md)。規模によらず必須'],
  [/運用形態|人確定|協働|委任/, '運用形態: 席ごとに AI の担い手へ任せる度合い。人確定(人が行う)/ 協働(AI が起案し、人が変更ごとに確かめて確定する)/ 委任(定めた範囲の変更の検証を AI に任せ、人は事後に抜き取る)'],
  [/受信箱|state:/, '受信箱: 席ごとに見る Issue・PR のラベル(state:*)。人の判断待ちは、このラベルを付けて渡す'],
  [/判定記録|\/gate /, '判定記録: ゲートの判定を残したもの。記録を作った時点で判定が成立する。受け皿は、対象が PR なら判定者本人のレビューの本文(写しが記録用ブランチ records へ置かれる)、それ以外は様式(records/gates/。従来の docs/gates/ も読む)'],
  [/写し/, '写し: 承認レビューを、マージの時点で機械が記録用ブランチ records へ複製したもの(records/reviews/pr-<番号>.json)。要約と評価を含まない'],
  [/未達/, '未達: 体制などの都合で、目的を達成する構成を示せていないゲート。隠さずに構成書と出荷の証跡へ出る'],
  [/受入基準/, '受入基準: 機能が完成したと言える条件。「条件 + 期待動作」で書き、テストで確かめる'],
  [/自己修正/, '自己修正: テストが通るまで AI が実装を直す反復。上限に達すると止まり、人が受入基準へ戻るかを決める'],
  [/前提の台帳/, '前提の台帳: 標準が置く前提(A-T3・A-O3 など6つ)が成り立っているかを、観測した事象で記録する台帳(docs/assumptions.md)。全ゲート共通の通過条件の入力'],
  [/証跡の集約/, '証跡の集約: 出荷判定(G-7)の前に、記録の欠落を機械で洗い出すこと(aggregate-evidence.mjs)'],
  [/層1/, '層1: 組織が品質を保証すると主張するための最上位の文書(品質保証の方針と受容の基準。docs/quality-assurance-policy.md)。トップマネジメントが記名する。無くても進めるが、出荷は「品質保証の対象外」と出る'],
];

function glossaryFor(text, gateLabels) {
  const out = [];
  const gates = [...new Set(text.match(/G-\d/g) ?? [])].sort();
  if (gates.length) {
    const named = gates.map((g) => gateLabels[g] ?? g);
    out.push(`ゲート(${named.join(' / ')}): 先へ進む前に、決められた席の人(G-5 は機械)が判定して記録を残す関門`);
  }
  for (const [re, line] of TERMS) if (re.test(text)) out.push(line);
  return out;
}

const BRIEF_MAX = 6;

function renderBrief(r) {
  const L = ['[ピットイン] 次の一手(node scripts/gate/next.mjs。詳細は /pit)'];
  if (r.summary) {
    const flags = [r.summary.shipBlocked ? '出荷できない状態あり' : null, r.summary.unmet.length ? `未達 ${r.summary.unmet.length} 件` : null].filter(Boolean);
    L.push(`構成: ${r.summary.team ?? '—'} / ${r.summary.phase ?? '—'}${flags.length ? `。${flags.join('。')}` : ''}`);
    // 記録用ブランチが無い構成では、その旨を 1 行出す(読めている場合の件数は全文)
    if (r.records && !r.records.branch?.available) L.push(recordsLine(r.records));
  }
  const all = [...r.project, ...r.features, ...r.ship];
  for (const s of all.slice(0, BRIEF_MAX)) {
    L.push(`- ${s.feature ? `${s.feature} ` : ''}${s.stage}: ${stepLine(s)}`);
    // 通過に数えなかった判定記録は、所在だけを添える(理由は /pit の全文)
    const issues = s.recordIssues ?? s.then?.recordIssues ?? [];
    if (issues.length) L.push(`  - 通過に数えなかった記録: ${[...new Set(issues.map((x) => x.match(/(?:docs\/gates|records\/gates)\/\S+?\.md|records\/reviews\/pr-\d+\.json/)?.[0]).filter(Boolean))].join(' / ')}(理由は node scripts/gate/next.mjs)`);
  }
  if (all.length > BRIEF_MAX) L.push(`- ほか ${all.length - BRIEF_MAX} 件(node scripts/gate/next.mjs)`);
  if (r.notes?.length) L.push(`- 注記 ${r.notes.length} 件(段階を止めない。node scripts/gate/next.mjs)`);
  if (hasHumanWait(r)) L.push(waitGuide(r));
  return L.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--scopes')) {
    console.log(renderClauseScopes());
    process.exit(0);
  }
  // --brief(セッションの開始時)と --offline では、記録用ブランチの fetch と gh api を行わず、手元の参照だけで読む
  const local = argv.includes('--offline') || argv.includes('--brief');
  const pi = argv.indexOf('--pickup');
  if (pi >= 0) {
    // 着手の前の判定記録の確認(標準 第3章 3.5.5 要求事項5)。段階の導出(computeNext)は行わない
    const rest = argv.slice(pi + 1);
    const fi = rest.indexOf('--from');
    const from = fi >= 0 ? rest[fi + 1] ?? null : null;
    const [label, ...words] = rest.filter((a, i) => !a.startsWith('--') && !(fi >= 0 && i === fi + 1));
    const target = words.join(' ');
    let c;
    try {
      let config = null;
      try {
        config = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
      } catch {
        /* pickupCheck が構成なしとして扱う */
      }
      let branch;
      try {
        branch = readRecordsBranch({ cwd: ROOT, fetch: !local });
      } catch (e) {
        branch = { available: false, reason: `記録用ブランチ ${RECORDS_REF} を読めない(${String(e.message).split('\n')[0]})` };
      }
      const { records } = collectRecords({ gateRecords: readGateRecords(), branch, prInfoOf: (copy) => prInfoLookup(copy, { network: !local }), config });
      const t = parsePickupTarget(target);
      const openPr = PICKUP_RULES[label]?.target === 'pr' && t?.pr ? openPrRecords(t.pr, { network: !local, config }) : null;
      c = pickupCheck({ label, target, from, records, config, openPr });
    } catch (e) {
      // 記録を読めない(置き場の破損など)は、手順に無い出力で終えず、判定できないとして出す
      c = { decision: 'undetermined', label, target, reason: `判定記録を読めない(${String(e.message).split('\n')[0].slice(0, 120)})。推測で着手しない`, issues: [] };
    }
    console.log(renderPickup(c));
    // 判定できずに止めたとき、作業単位の Issue へ宣言行を1行残す(IMPL-0500)。書けなければ件数を別に数える。判定には使わない
    if (c.decision === 'undetermined') {
      const w = recordPickupUndecided({ label, target, network: !local });
      console.log(w === 'written' ? '- 止めた記録: 作業単位の Issue へ宣言行を1行残した(/pit が数えて出す。合否に使わない)' : '- 止めた記録: 宣言行を書けなかったため、手元の件数に数えた(/pit が別に出す)');
    }
    process.exit(PICKUP_EXIT[c.decision]);
  }
  // --today YYYY-MM-DD: 期限との比較に使う日(試験用。無ければ手元の今日)
  const ti = argv.indexOf('--today');
  // --remaining-periods N(比べる残りの期間。単位期間の数)と --confirmed YYYY-MM-DD(SC-M を確定した日)は、到達の見込みの入力。
  // 確定した期日からの導出や記録の自由な文は、機械が読まない
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rp = flag('--remaining-periods');
  const cf = flag('--confirmed');
  const forecastInput = { remainingPeriods: rp !== undefined && /^\d+$/.test(rp) ? Number(rp) : null, confirmedOn: /^\d{4}-\d{2}-\d{2}$/.test(cf ?? '') ? cf : null };
  const r = computeNext({ fetch: !local, network: !local, forecastInput, ...(ti >= 0 && argv[ti + 1] ? { today: argv[ti + 1] } : {}) });
  const ri = argv.indexOf('--role');
  if (ri >= 0) {
    const roleId = argv[ri + 1];
    let config = null;
    try {
      config = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
    } catch {
      /* 下で扱う */
    }
    const card = config && config.configured !== false ? renderRoleCard(config, roleId) : null;
    if (!card) {
      const ids = (config?.roles ?? []).map((x) => x.id).join(' / ');
      console.error(`[next] ロール "${roleId ?? ''}" が構成にありません。${ids ? `ロール: ${ids}` : '構成が未設定です(/process-init)'}`);
      process.exit(2);
    }
    console.log(card);
    console.log('');
    // 受信箱から拾った作業単位に着手する前の確認(標準 第3章 3.5.5 要求事項5)
    console.log('受信箱から作業単位を拾ったら、着手の前に `node scripts/gate/next.mjs --pickup <ラベル> <対象>`(state:needs-dev は `--from <前のラベル>` も)を実行する。終了コードが 0 でなければ着手しない(`.claude/skills/pit/reference/handoff.md`「拾った作業単位に着手する前に」)');
    console.log('');
    console.log('### エスカレーションの段階とラベル');
    console.log('');
    console.log(renderEscalation());
    console.log('');
    console.log(renderFull(r, roleId));
    process.exit(0);
  }
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (argv.includes('--brief')) console.log(renderBrief(r));
  else console.log(renderFull(r));
}

if (isMain) {
  try {
    main();
  } catch (e) {
    // セッションの開始時(--brief)は、失敗しても何も注入せずに終える。推測の状態を文脈へ入れない
    if (process.argv.includes('--brief')) process.exit(0);
    console.error(`[next] 判定できない: ${e.message}`);
    process.exit(1);
  }
}
