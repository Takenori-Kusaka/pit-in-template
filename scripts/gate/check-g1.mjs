// G-1(企画書)の前提条件を検査する。
//
// 品質の約束と保証範囲(層2)の4欄と、AI の利用の効果を比べる指標と値の2行(標準 第4章 G-1・第6章 テンプレ6)は、
// 空欄と様式の説明(<…>)を残したままの欄を検出します。壊してはならない品質条件の識別子(QC-NN)の欠落と重複、
// 指標の閾値・停止条件の値も検出します。投資の評価の欄(戦略整合・期待効果・総費用の内訳など)は、組織の決まりに
// よるので、検査しません。記述の内容は判定しません(第5章 5.7.4)。
// (scripts/gate/check-g1.mjs としてコピーして使用してください)

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { loadConfig, ROOT, fail, notice, warn, isFilledValue, readGateRecords, resolveSigner, aiNameBlocked, personName } from './config.mjs';
import { readBriefQuality } from './verification-trace.mjs';
import { BRIEF_SCOPE_ROW, briefScopeRowState, BRIEF_SCOPE_GAP_TEXT, BRIEF_BASELINE_ROW } from './coverage-check.mjs';
import { briefThresholdProblems, briefThresholdMessage, briefStopConditionState, briefStopConditionMessages } from './brief-thresholds.mjs';
import { briefEvidenceProblems } from './customer-voice.mjs';
import { sraApprovalCheck, sraResidualProblems, parseClRecord, dateOnly } from './cl-judgment.mjs';
import { g1PassState } from './records.mjs';

const config = loadConfig();
const G1 = path.join(ROOT, 'docs/project-brief.md');

if (config.configured === false) {
  notice('プロセス構成が未設定のため、G-1 の検査は実施しません');
  process.exit(0);
}

if (!fs.existsSync(G1)) {
  fail('docs/project-brief.md がありません。templates/06-project-brief.md を写して作成してください');
  process.exit(1);
}

const text = fs.readFileSync(G1, 'utf8');
const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);

const fm = {};
for (const line of (m?.[1] ?? '').split(/\r?\n/)) {
  const kv = line.match(/^([a-z_]+):\s*(.*)$/i);
  if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
}

// 企画書の様式(標準 第6章 テンプレ6、templates/06-project-brief.md)は frontmatter を持たない。frontmatter は任意とし、書いた project_id が構成の案件 ID と違えば失敗にする(下の案件の登録の検査)
const problems = [];

const lines = text.split(/\r?\n/);

// 品質の約束と保証範囲(層2)の4欄と、AI の利用の効果を比べる指標と値の2行。行が無い、空欄、様式の説明を残したままの欄を検出する。
// 「組織として保証しない」「層1 なし」「基準値なし」は記入として受け付ける(その案件の変更は保証の主張の成立条件を満たさない)
const REQUIRED_ROWS = [
  ['品質の約束と保証範囲', '想定する利用者・目的・利用状況・制約'],
  ['品質の約束と保証範囲', '壊してはならない品質条件'],
  ['品質の約束と保証範囲', '保証範囲と範囲外'],
  ['品質の約束と保証範囲', 'この案件に掛かる外枠'],
  ['判定に使う値', 'AI の利用で期待する成果'],
  ['判定に使う値', 'AI を使わない場合との比較の基準値'],
  // 基準3 の基準値は、測る範囲を併せて企画時に決めて記録する(標準 第4章 G-5。#296)。構成との一致は契約検査が確かめる。
  // G-1 を通過済みの企画書に行が無い場合は、遡って失敗させず欠落として出す(突合 X-4)
  ['判定に使う値', BRIEF_SCOPE_ROW],
  // 基準値の行(#337 項目1)。G-1 の前の企画書では行と記入を必須にする。G-1 を通過済みの企画書に行が無い場合は、warn も gaps も出さずに飛ばす
  // (基準値は既に自由記述で記録されている。構造化のために既存の採用者の G-7 を落とさない)
  ['判定に使う値', BRIEF_BASELINE_ROW],
];
// G-1 を通過済みか。基底ブランチの docs/gates/ と、記録用ブランチ records の records/gates/(判定記録の正本)の両方を読む
// (process-compass #359 の独立の突合 高-1)。記録用ブランチを読めず、基底ブランチにも通過の記録が無い間は、G-1 の前とも通過済みとも
// 扱わない。G-1 の前なら失敗になる欠けは undecided へ集め、最後に「判定記録を読めない」という1つの失敗として理由を添えて出す
// 判定者の記名は名簿の人へ対応づけ、AI の名義は除く(G-1 は人確定。突合の再確認 3回目)
const g1 = g1PassState({ cwd: ROOT, baseRecords: readGateRecords(), resolveJudge: (name) => (name && !aiNameBlocked(config, name) ? resolveSigner(config, name) : null) });
const gateRecs = g1.records;
const undecided = [];
const g1Dependent = (msg) => {
  if (g1.passed === null) undecided.push(msg);
  else problems.push(msg);
};
// 案件の登録(標準 第5章 5.7 案件の登録 手順1。IMPL-0883)。企画書の project_id が構成の projectId と一致すること、
// 案件の記録 context/projects/<案件ID>.md が実在すること。G-1 を通過済みの既存の案件は、記録ファイルの不在を注意にとどめる(遡って失敗させない)。
// 一致の検査は通過済みでも失敗にする(別の案件の企画書を指している)。機械が見るのは値の一致とファイルの実在だけで、記録の内容は見ない
{
  const cfgId = typeof config.projectId === 'string' ? config.projectId.trim() : '';
  if (cfgId && fm.project_id && fm.project_id !== cfgId) {
    problems.push(`企画書の案件 ID(project_id: ${fm.project_id})が構成の projectId(${cfgId})と一致しません。案件の登録の記録は構成の案件 ID で作ります`);
  } else if (cfgId) {
    const rel = `context/projects/${cfgId}.md`;
    if (!fs.existsSync(path.join(ROOT, rel))) {
      const msg = `案件の記録 ${rel} がありません(案件の登録。S0 の開始時に案件 ID を付けて残す。context/projects/README.md の項目で作る)`;
      if (g1.passed === true) warn(`${msg}(G-1 を通過済みのため、遡って失敗させません)`);
      else g1Dependent(msg);
    }
  }
}
const scopeRowState = briefScopeRowState(text, gateRecs);
for (const [section, key] of REQUIRED_ROWS) {
  const row = lines.find((l) => l.replace(/\*/g, '').startsWith(`| ${key} |`));
  if (!row && key === BRIEF_SCOPE_ROW && scopeRowState === 'gap') {
    warn(BRIEF_SCOPE_GAP_TEXT);
    continue;
  }
  if (!row && key === BRIEF_BASELINE_ROW && g1.passed === true) continue;
  if (!row) {
    const msg = `「${section}」の欄「${key}」がありません(templates/06-project-brief.md の様式から写す)`;
    if (key === BRIEF_SCOPE_ROW || key === BRIEF_BASELINE_ROW) g1Dependent(msg);
    else problems.push(msg);
    continue;
  }
  const value = row.replace(/\*/g, '').slice(`| ${key} |`.length).replace(/\|\s*$/, '').trim();
  if (!isFilledValue(value)) problems.push(`「${section}」の欄「${key}」が未記入です(空欄、または様式の説明 <…> のまま)`);
}

// 7.6 のエスカレーション閾値(組織が定める値。標準 第1章 1.7.7、第7章 7.6)。
// 記録の無い企画書は G-1 の基準4 を満たさない。G-1 を通過済みの企画書は遡って失敗させず、欠落として出す
for (const p of briefThresholdProblems(text, gateRecs, isFilledValue)) {
  if (p.state === 'gap') warn(briefThresholdMessage(p));
  else g1Dependent(briefThresholdMessage(p));
}

// 停止条件の値(標準 第3章 3.12.10 の要求事項4。process-compass #359 / IMPL-0280)。G-1 を通過済みの企画書は遡って失敗させず、欠落として出す。
// 構成の自己修正の上限と異なる値は注意にする(効くのは構成の値)
for (const m of briefStopConditionMessages(briefStopConditionState(text, gateRecs, isFilledValue, config.task ?? {}))) {
  if (m.level === 'problem') g1Dependent(m.text);
  else warn(m.text);
}

// 観点3 の裏づけの出所の区分(標準 第6章 テンプレ6 観点3、ADR-0091。process-compass #411)。G-1 を通過済みの企画書は遡って失敗させず注意にする
{
  const g1Passed = g1.passed === true;
  const ev = briefEvidenceProblems(text);
  if (ev.missing) warn('観点3 の裏づけの表(裏づけ / 出所の区分 / 観測の記録への到達先)がありません(旧い様式)。templates/06-project-brief.md の観点3 から表を写してください(標準 第6章 テンプレ6 観点3)');
  for (const p of ev.problems) {
    if (g1Passed) warn(`${p}(G-1 を通過済みのため、遡って失敗させません。次の改訂で直す)`);
    else g1Dependent(`${p}(標準 第6章 テンプレ6 観点3)`);
  }
}

// 壊してはならない品質条件の識別子(QC-NN)。標準 第6章 テンプレ6、第4章 G-7「壊してはならない品質条件の突合」。識別子の欠落と重複を検出する
const quality = readBriefQuality({ text });
if (quality.missingIds.length) {
  problems.push(
    `「壊してはならない品質条件」に識別子(QC-NN)を持たない条件があります(${quality.missingIds.slice(0, 3).map((t) => t.slice(0, 40)).join(' / ')})。` +
      '「壊してはならない品質条件(識別子)」の表で、条件ごとに QC-01 の形の識別子を振ります(識別子の無い条件は、出荷判定で記載の欠落になる)'
  );
}
if (quality.duplicates.length) problems.push(`「壊してはならない品質条件」の識別子が重複しています(${[...new Set(quality.duplicates)].join(', ')})`);

// 本文全体での TBD / 未定 / ??? 検査
const generalEmpty = lines
  .filter((l) => /^\|/.test(l) && !/^[|:-]+$/.test(l) && /\|\s*(TBD|未定|\?\?\?)\s*\|/i.test(l));
if (generalEmpty.length) {
  problems.push(`企画書本文に未記入の欄が ${generalEmpty.length} 件あります(TBD / 未定 / ???)`);
}

// 立ち上げの順序(標準 第2章 2.8・第5章 5.7 案件の立ち上げ手順。IMPL-0884)。日付の前後だけを見る:
// (a) D-0 の承認日(旧い様式で、版を上げた変化点が無い間だけ読める) ≤ (b) 節16 の判定日 ≤ (d) 企画書(docs/project-brief.md)の最後のコミットの日付。様式 09 の承認日は、表が持たないので比べない(確認できない日付として出す)。
// 機械が失敗にするのは、G-1 の通過の記録がまだ無いとき(最初の G-1)だけ。作業ツリーの文書で比べる。
// 通過の記録があるとき(通過の後の実行と、判定し直しの G-1)は比べない: 変化点・設定の変更で D-0 と様式 09 を承認し直すと承認日が正当に改まり、
// 判定した版の文書は squash の取り込みの後に辿れなくなるため、決定可能な条件にならない。確かめる者は G-1 の判定者
// 読めない日付は「確認できない」と注意に出し、失敗にしない(欠落は check-d0 などが別に落とす)。案件の登録(組織の台帳)はリポジトリの外で確かめない
if (g1.passed === true) {
  notice('G-1 の通過の後は立ち上げの順序を機械で比べない。判定し直すときは G-1 の判定者が確かめる');
} else {
  const day = (s) => dateOnly(String(s ?? '').trim().replace(/^["']|["']$/g, ''));
  const git = (args) => {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  const seq = [];
  const unknown = [];
  const push = (label, d) => (d ? seq.push([label, d]) : unknown.push(label));
  const d0Path = path.join(ROOT, 'docs/D-0-governance.md');
  if (fs.existsSync(d0Path)) {
    const d0 = fs.readFileSync(d0Path, 'utf8');
    // D-0 の日付: 版を上げた変化点(構成の changeLog。初期化の記録は除く)が 1 件でもあれば、順序の比べに使わず「確認できない」と出す。
    // 版を上げた日は、初めて承認した日の根拠にならない(承認者の登録などでも版が上がるため、逆と断定できない)。
    // 旧い様式の approved_at は、版を上げた変化点が無い間(初版の承認の自己申告)だけ読む。承認の日時は、承認の記録の所在の先の記録が持つ
    const log = Array.isArray(config.changeLog) ? config.changeLog : [];
    const versioned = log.filter((e) => e?.kind !== 'init' && e?.d0After != null && String(e.d0After) !== String(e.d0Before ?? ''));
    const legacy = d0.match(/^---\r?\n([\S\s]*?)\r?\n---/)?.[1]?.match(/^approved_at:[ \t]*(.*)$/m)?.[1];
    if (versioned.length) {
      unknown.push('D-0 の承認の時点(D-0 の版を上げた変化点があり、その日は初めて承認した日ではないため、順序に使いません。承認の記録の所在の先にある)');
    } else {
      const d0Day = day(legacy);
      if (d0Day) push('D-0 の承認日(旧い様式の approved_at)', d0Day);
      else unknown.push('D-0 の承認の時点(初版は承認の時点を示す履歴が無い。承認の記録の所在の先にある)');
    }
    push('安全重要度の判定の記録の判定日(D-0 節16)', day(parseClRecord(d0).values.judgedAt));
  } else {
    unknown.push('D-0 の承認の時点(節11。承認の記録の所在の先にある)', '安全重要度の判定の記録の判定日(D-0 節16)');
  }
  const sraPath = path.join(ROOT, 'docs/safety-risk-assessment.md');
  if (fs.existsSync(sraPath)) {
    // 承認の日は、表が持たない(承認の記録の所在の先の記録が持つ)。順序の比べには使わず、確認できない日付として表示する
    unknown.push('安全リスクアセスメント表の承認日(様式 09。承認の記録の所在の先にある)');
  }
  const iso = git(['log', '-1', '--format=%cI', '--', 'docs/project-brief.md']);
  push('企画書(docs/project-brief.md)の最後のコミットの日付', day(String(iso ?? '').slice(0, 10)));
  if (unknown.length) notice(`立ち上げの順序のうち、確認できない日付があります(${unknown.join(' / ')})。読めた日付の間だけ前後を確かめました。確認できない日付の前後は、G-1 の判定者が確かめます`);
  for (let i = 1; i < seq.length; i++) {
    if (seq[i - 1][1] > seq[i][1]) {
      const msg = `立ち上げの順序が逆です: ${seq[i - 1][0]} ${seq[i - 1][1]} が ${seq[i][0]} ${seq[i][1]} より後です。D-0 の承認 → 安全重要度の判定 → 安全リスクアセスメント → 企画書の順に進めます(標準 第2章 2.8・第5章 5.7)`;
      g1Dependent(msg);
    }
  }
}

// テンプレ9(安全リスクアセスメント表)の承認の欄(標準 第6章、第2章 2.8 の手順3b。process-compass #373 突合 X-8 / IMPL-0453)。
// 表を置いた案件で、承認者が作成者と別の名簿の人で AI の名義でないことを確かめる。表の要否(第6章の4条件)は人が判定する。
// G-1 を通過済みの案件は遡って失敗させず注意にする
{
  const sra = path.join(ROOT, 'docs/safety-risk-assessment.md');
  if (fs.existsSync(sra)) {
    const g1Passed = g1.passed === true;
    const approval = sraApprovalCheck(config, fs.readFileSync(sra, 'utf8'));
    for (const p of approval.problems) {
      if (g1Passed) warn(`${p}(G-1 を通過済みのため、遡って失敗させません)`);
      else g1Dependent(`${p}(承認済みの安全リスクアセスメント表が G-1 の前提条件です。標準 第2章 2.8)`);
    }
    for (const n of approval.notices) notice(n);
    // SR4 が残る間は G-1 の審議を開始できない(第4章 G-1 前提条件3・第2章 2.8。IMPL-0849)。危険源ごとの最新の値の一致だけを見る
    const residual = sraResidualProblems(fs.readFileSync(sra, 'utf8'));
    if (residual.length) {
      const msg = `安全リスクアセスメント表に SR4 の危険源が残っています(Hz: ${residual.join('、')})。SR4 が残る間は G-1 の審議を開始できません(標準 第4章 G-1 前提条件3・第2章 2.8)`;
      if (g1Passed) warn(`${msg}(G-1 を通過済みのため、遡って失敗させません)`);
      else g1Dependent(msg);
    }
  }
}

if (undecided.length) {
  problems.push(
    `G-1 の通過を判定記録で決められない: ${g1.reason}。G-1 を通過済みかを判定記録で確かめられないため、次の欠けを「G-1 の前の失敗」とも「通過済みの欠落」とも決められません` +
      `(遡って失敗させず、黙って通しません)。理由に書いた原因を解いてから実行し直します(記録用ブランチがまだ無い最初の判定の前の案件は、欄を埋めれば解けます): ${undecided.join(' / ')}`
  );
}

for (const p of problems) fail(p);
if (problems.length) {
  console.log('');
  console.log('G-1 企画書の前提条件検査に不合格でした。内容を埋めてから再度お試しください');
  process.exit(1);
}

// G-1 の判定者は、構成の席から引く(企画書は承認予定者を持たない)
const g1Owner = (config.roles ?? []).find((r) => (r.gatesOwned ?? []).includes('g1'));
const g1Seat = g1Owner ? (config.seats ?? []).find((s) => s.role === g1Owner.id) : null;
const g1Who = g1Seat?.accountable ? `${g1Seat.name ?? g1Seat.role}の席の責任者(${personName(config, g1Seat.accountable)})` : null;
notice(`G-1 企画書は機械検査を通過しました${g1Who ? `(G-1 の判定者: ${g1Who})` : ''}`);
