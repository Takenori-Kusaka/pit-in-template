// 当初の見積りの保存と、見積りと実績の差の記録の検査(brief-estimates.mjs、check-g1、出荷の証跡の集約)の試験。
// process-compass #416 / ADR-0093(任意の道具の試験。標準の定めではない)
import { g1EstimateBlank, g1EstimateChanges, briefVersionOf, estimateGapBlank, DEFAULT_DONE_CONDITION, doneConditionOf, isDefaultDoneCondition, unitPeriodDaysOf, stagnationThresholdOf } from './brief-estimates.mjs';
import { isFilledValue } from './config.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++;
  else {
    failed++;
    console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

const costTable = (g1) =>
  [
    '## 総費用の内訳',
    '',
    '| 区分 | 内容 | 値 | 実績 / 見積り | 出所 | G-1 の時点の見積り |',
    '| --- | --- | --- | --- | --- | --- |',
    ...['AI の実行', '検証', '修正', '教育', '管理'].map((l) => `| ${l} | 内容 | 10時間 | 見積り | 見積りの方法 | ${g1[l] ?? '10時間'} |`),
    '',
  ].join('\n');

// 関数
check('G-1 の時点の見積りが埋まっていれば空欄は無い', g1EstimateBlank(costTable({}), isFilledValue).length === 0);
check('G-1 の時点の見積りの空欄を区分の名で返す', g1EstimateBlank(costTable({ 教育: '' }), isFilledValue).join(',') === '教育');
check('列が無ければ null を返す', g1EstimateBlank('## 総費用の内訳\n\n| 区分 | 値 |\n| --- | --- |\n| AI の実行 | 1 |\n', isFilledValue) === null);
check('書き換えた区分を返す', g1EstimateChanges(costTable({}), costTable({ 検証: '20時間' })).map((c) => c.label).join(',') === '検証');
check('書き換えが無ければ空', g1EstimateChanges(costTable({}), costTable({})).length === 0);
check('参照した企画書の版からコミットの識別子を読む', briefVersionOf('| 参照した企画書の版 | `a1b2c3d` |') === 'a1b2c3d' && briefVersionOf('| 参照した企画書の版 | 該当なし |') === null);
const gap = (rows) => `## 見積りと実績の差(適用: ステージ移行ゲート)\n\n| 欄 | 記載 |\n| --- | --- |\n${rows}\n`;
check('見積りと実績の差の3欄が書かれていれば空欄は無い', estimateGapBlank(gap('| 当初の見積り | 100時間 |\n| 実績 | 130時間 |\n| 差と主な原因 | +30時間。範囲の変更 |'), isFilledValue).length === 0);
check('見積りと実績の差の空欄と説明のままを返す', estimateGapBlank(gap('| 当初の見積り | <企画書の見積り値> |\n| 実績 | |\n| 差と主な原因 | +30時間 |'), isFilledValue).join(',') === '当初の見積り,実績');
check('節が無ければ null を返す', estimateGapBlank('# ゲート判定記録\n', isFilledValue) === null);

// 入口(check-g1)を、git の履歴を持つ一時の置き場で通す
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-g1-estimates-'));
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'templates'), path.join(dir, 'templates'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'process.config.json'), JSON.stringify({ configured: true }) + '\n');
  fs.mkdirSync(path.join(dir, 'docs/gates'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'tester');
  git('config', 'core.autocrlf', 'false');
  const write = (rel, t) => fs.writeFileSync(path.join(dir, rel), t);
  const commit = (msg) => {
    git('add', '-A');
    git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD').trim();
  };
  const g1 = () => {
    const r = spawnSync(process.execPath, ['scripts/gate/check-g1.mjs'], { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { dir, write, commit, g1 };
}
const brief = (g1) => `---\nproject_id: P-001\nversion: v1\napprover: 承認 花子\nstatus: 承認待ち\n---\n\n# 企画書\n\n${costTable(g1)}`;
const g1Record = (ver) => ['# ゲート判定記録', '', '| 項目 | 値 |', '| --- | --- |', '| ゲート | G-1 企画承認 |', '| 対象 | P-001 |', '| 判定者 | 承認 花子 |', '| 判定日時 | 2026-11-04 10:00 |', '| 結果 | 通過 |', '| 確定の形態 | 人確定 |', '| 参照した D-0 の版 | v1.0 |', `| 参照した企画書の版 | ${ver} |`, ''].join('\n');

// 完了スループットの集計: 完了の条件の欄の読み(既定の文との完全な一致だけを見る。文の意味は読まない)
{
  const row = (v) => `- 作業単位の完了の条件: ${v}
- 単位期間の長さ: 2週間
`;
  check('完了スループットの集計:ok 既定の文と一致する欄は既定として読む', isDefaultDoneCondition(doneConditionOf(row(DEFAULT_DONE_CONDITION))));
  check('完了スループットの集計:ng 別の文の欄は既定として読まない', !isDefaultDoneCondition(doneConditionOf(row('作業単位を指す変更が取り込まれ、受入基準を満たした記録がある'))));
  check('完了スループットの集計:ng 様式のままの欄(<…>)・欄なしは既定として読まない', !isDefaultDoneCondition(doneConditionOf(row('<閉じた者の申告以外の記録で示せる条件>'))) && !isDefaultDoneCondition(doneConditionOf('欄なし')));
  check('完了スループットの集計:ok 単位期間の長さを日数へ読む(2週間=14、3日=3)。読めない書き方は null', unitPeriodDaysOf(row('x')) === 14 && unitPeriodDaysOf('- 単位期間の長さ: 3日') === 3 && unitPeriodDaysOf('- 単位期間の長さ: 隔週') === null);
  const sf = (v) => `- 滞留と判定する経過時間: ${v}\n`;
  check('滞留の観測:ok 合意した値は N日・N週間・N週 を日数へ読む(3日=3、2週間=14、1週=7)', stagnationThresholdOf(sf('3日')).days === 3 && stagnationThresholdOf(sf('2週間')).days === 14 && stagnationThresholdOf(sf('1週')).days === 7 && stagnationThresholdOf(sf('３日')).kind === 'agreed');
  check('滞留の観測:ok 欄が無い・空・85パーセンタイルの語(様式の例の文を含む)は agreed にしない', ['欄なし', sf(''), sf('実測サイクルタイムの85パーセンタイル'), sf('<実測サイクルタイムの85パーセンタイル、または合意した値。合意した値は N日・N週間 で書く>')].map((t) => stagnationThresholdOf(t).kind).join() === 'none,none,percentile,percentile');
  // 独立の突合 1 巡目 中-1: 語と数値・単位の両方を含む値は、どちらを指すか決められないので unreadable で注意を出す
  check('滞留の観測:ng 85パーセンタイルの語と数値・単位(日・週間・週)の両方を含む値は unreadable(注意が出る)。語だけ・様式の例の文は percentile のまま', ['5日、または85パーセンタイル', '85パーセンタイル、または 5日', '3日(実測サイクルタイムの85パーセンタイルではなく合意した値)', '2週間か85パーセンタイル'].every((v) => stagnationThresholdOf(sf(v)).kind === 'unreadable') && stagnationThresholdOf(sf('実測サイクルタイムの85パーセンタイル')).kind === 'percentile' && stagnationThresholdOf(sf('85パーセンタイル')).kind === 'percentile');
  check('滞留の観測:ng 値があるのに書式が読めない(しばらく・0日・3営業日)は unreadable', ['しばらく', '0日', '3営業日', '2.5日'].every((v) => stagnationThresholdOf(sf(v)).kind === 'unreadable'));
}

// IMPL-0884: 立ち上げの順序(入口 check-g1 を一時の git で通す)
{
  const view = (goal, win, alt) => `## 戦略整合(観点1)

| 項目 | 記載 |
| --- | --- |
| 対応する戦略目標 | ${goal} |
| 対応が成立しなくなる条件 | 前提が変わる |

## 自社が勝てる理由(観点2)

| 項目 | 内容 |
| --- | --- |
| 資産・能力 | ${win} |
| 現在の代替手段 | ${alt} |

`;
  const brief2 = (goal, win, alt) => `---
project_id: P-001
version: v1
status: 承認待ち
---

# 企画書

${view(goal, win, alt)}${costTable({})}`;
  const GOOD = ['成長(中期経営計画 2027 の目標 G3)', '決済基盤の運用実績(2019 年から)', '手作業の表計算'];
  const W = workspace();
  const run = (env = {}) => {
    const r = spawnSync(process.execPath, ['scripts/gate/check-g1.mjs'], { cwd: W.dir, encoding: 'utf8', env: { ...process.env, ...env } });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  let r;
  // IMPL-0884: 最初の G-1(通過の記録が無い)だけ順序を比べる。D-0 と企画書を同じコミットに入れて版を作る
  const d0 = (approved, judged) => `---
project_id: P-001
version: v1
approver: 承認 花子
approved_at: ${approved}
approval_scope: x
next_review: 2027-05-01
---

# D-0

## 16. 安全重要度の判定の記録

| 項目 | 値 |
| --- | --- |
| 判定日 | ${judged} |
`;
  let seqNo = 0;
  const versionWith = (approved, judged) => {
    W.write('docs/D-0-governance.md', d0(approved, judged));
    W.write('docs/project-brief.md', `${brief2(...GOOD)}\n<!-- 版 ${++seqNo} -->\n`);
    return W.commit(`docs: D-0 と企画書 ${seqNo}`);
  };
  // 企画書の最後のコミットの日付(今日)より後の判定日を持つ D-0: 逆
  versionWith('2026-01-01', '2999-01-01');
  r = run();
  check('IMPL-0884:ng 節16 の判定日が企画書のコミットの日付より後なら失敗する', !r.ok && r.out.includes('立ち上げの順序が逆です') && r.out.includes('2999-01-01'), r.out);
  versionWith('2026-01-01', '2026-01-02');
  r = run();
  check('IMPL-0884:ok 承認日 ≤ 判定日 ≤ 企画書のコミットの日付なら順序で止めない', !r.out.includes('立ち上げの順序が逆です') && !r.out.includes('確かめられません'), r.out);
  versionWith('2026-03-01', '2026-01-02');
  r = run();
  check('IMPL-0884:ng 旧い様式。版を上げた変化点が無く、D-0 の承認日が節16 の判定日より後なら失敗する。見出しは「D-0 の承認日(旧い様式の approved_at)」', !r.ok && r.out.includes('立ち上げの順序が逆です') && r.out.includes('2026-03-01') && r.out.includes('D-0 の承認日(旧い様式の approved_at)') && !r.out.includes('版を定めた変化点の日'), r.out);
  // 新しい様式の D-0(approver・approved_at を持たない): D-0 の日付は、D-0 の版を上げた最後の変化点(構成の changeLog。初期化の記録は除く)の日から取る。
  // 初版(初期化の記録しか無い)は、承認の時点を示す履歴が無いので順序に使わず、確認できない日付として出す(止めない)
  const d0New = (judged) => d0('x', judged).replace(/^approver:.*\n/m, '').replace(/^approved_at:.*\n/m, '');
  const cfgLog = (changeLog) => W.write('process.config.json', JSON.stringify({ configured: true, changeLog }) + '\n');
  const bump = (date, from = 'v1', to = 'v2') => ({ kind: 'process-change', date, d0Before: from, d0After: to });
  const versionNew = (judged) => {
    W.write('docs/D-0-governance.md', d0New(judged));
    W.write('docs/project-brief.md', `${brief2(...GOOD)}\n<!-- 版 ${++seqNo} -->\n`);
    return W.commit(`docs: 新しい様式の D-0 と企画書 ${seqNo}`);
  };
  cfgLog([{ kind: 'init', date: '2026-01-01', d0After: 'v1' }, bump('2026-03-01')]);
  versionNew('2026-01-02');
  r = run();
  // 期待を改めた場面(旧: 版を上げた変化点の日が判定日より後なら「逆」で失敗)。裁定(束 D20 まとまり C の C1)に基づく: 版を上げた日は初めて承認した日の根拠にならないので、逆と断定せず「確認できない」と出す
  check('IMPL-0884:ok 新しい様式。D-0 の版を上げた変化点の日が節16 の判定日より後でも、順序が逆とは出さず、確認できない日付として出す(止めない)', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があります') && r.out.includes('D-0 の版を上げた変化点があり'), r.out);
  // 旧い様式 × 版を上げた変化点あり: approved_at は最新の承認日かもしれず初版の日と区別できないので、使わず確認できないと出す(止めない)
  versionWith('2026-03-01', '2026-01-02');
  r = run();
  check('IMPL-0884:ok 旧い様式でも、版を上げた変化点があれば approved_at を順序に使わず、確認できないと出す(止めない)', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('D-0 の版を上げた変化点があり'), r.out);
  // 判定日が企画書のコミットの日付より後の「逆」は、版を上げた変化点があっても止める
  versionWith('2026-03-01', '2999-01-01');
  r = run();
  check('IMPL-0884:ng 版を上げた変化点があっても、判定日が企画書のコミットの日付より後なら失敗する', !r.ok && r.out.includes('立ち上げの順序が逆です') && r.out.includes('2999-01-01'), r.out);
  versionNew('2026-01-02');
  cfgLog([{ kind: 'init', date: '2026-01-01', d0After: 'v1' }, bump('2026-01-01')]);
  r = run();
  // 期待を改めた場面(旧: 「確認できない日付があり」が出ないことを求めた)。裁定に基づく: 版を上げた変化点があれば、日付が前でも順序に使わず確認できないと出す
  check('IMPL-0884:ok 新しい様式。版を上げた変化点があれば、日付が判定日より前でも順序に使わず、確認できないと出す(止めない)', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があり') && r.out.includes('D-0 の版を上げた変化点があり'), r.out);
  // 版を上げない変化点(結果 no-change など)は、D-0 の版を定めた日に数えない(偽の失敗を出さない)
  cfgLog([{ kind: 'init', date: '2026-01-01', d0After: 'v1' }, bump('2026-01-01'), { kind: 'process-change', date: '2026-03-01', d0Before: 'v2', d0After: 'v2' }]);
  r = run();
  // 期待を改めた場面(旧: 「確認できない日付があり」が出ないことを求めた)。裁定に基づく。版を上げない変化点は、版を上げた変化点に数えない(表示は、版を上げた記録が別にあるため出る)
  check('IMPL-0884:ok 新しい様式。版を上げない変化点が最後にあっても、版を上げた変化点だけで扱い、止めない', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があり'), r.out);
  // 初版(初期化の記録だけ): 初期化の日は承認の日ではないので、順序に使わず確認できないと出す。止めない・通ったとも言わない。
  // 初期化の日が判定日より後でも、逆順とは出さない(承認の時点を持たないので判断しない)
  cfgLog([{ kind: 'init', date: '2026-03-01', d0After: 'v1' }]);
  r = run();
  check('IMPL-0884:ok 新しい様式の初版(初期化の記録だけ)は、D-0 の承認の時点を順序に使わず、確認できないと出す(失敗にしない)', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があり') && r.out.includes('D-0 の承認の時点'), r.out);
  cfgLog([]);
  r = run();
  check('IMPL-0884:ok 新しい様式で changeLog が空なら、D-0 の日付は確認できないと出し、失敗にしない', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があり'), r.out);
  W.write('process.config.json', JSON.stringify({ configured: true }) + '\n');
  versionWith('日付ではない', '日付ではない');
  r = run();
  check('IMPL-0884:ok 読めない日付は確認できないと出し、失敗にしない', !r.out.includes('立ち上げの順序が逆です') && r.out.includes('確認できない日付があります'), r.out);
  // G-1 の通過の記録がある: 順序を機械で比べない。承認し直した D-0・様式 09 で失敗にしない。表示の行を出す
  const NOTE = '立ち上げの順序を機械で比べない';
  const verOk = versionWith('2026-01-01', '2026-01-02');
  W.write('docs/gates/g1.md', g1Record(verOk));
  W.write('docs/D-0-governance.md', d0('2026-03-01', '2026-01-02'));
  W.commit('docs: G-1 と、変化点で承認日を改めた D-0');
  r = run();
  check('IMPL-0884:ok 通過の記録があり、変化点で D-0 を承認し直しても失敗にしない。表示の行が出る', !r.out.includes('立ち上げの順序が逆です') && !r.out.includes('確かめられません') && r.out.includes(NOTE), r.out);
  W.write('docs/safety-risk-assessment.md', '# 安全リスクアセスメント\n\n## 承認\n\n| 作成者 | 承認者 | 承認日 |\n| --- | --- | --- |\n| 作成 太郎 | 承認 花子 | 2999-12-31 |\n');
  W.commit('docs: 通過の後に様式 09 を承認し直す');
  r = run();
  check('IMPL-0884:ok 通過の記録があり、様式 09 を承認し直しても失敗にしない。表示の行が出る', !r.out.includes('立ち上げの順序が逆です') && !r.out.includes('確かめられません') && r.out.includes(NOTE), r.out);
  // 通過の記録が無く、様式 09 の承認日が企画書より後: 逆
  fs.rmSync(path.join(W.dir, 'docs/gates/g1.md'));
  W.commit('docs: G-1 の記録を外す');
  r = run();
  // 様式 09 の承認日は、順序の検査から外した(承認の日は表が持たず、承認の記録の所在の先にある)。表に日付があっても比べず、確認できない日付として出す。
  // 守る決定: 承認の日と誤読する偽の通過・誤字の直しで出る偽の失敗を作らない(議長の裁定 7。ADR-0288 決定6・所有者の回答 2026-12-04)。D-0 と節16 の順序の逆は、上の場面が引き続き失敗にする
  check('IMPL-0884:ok 通過の記録が無くても、様式 09 の承認日は順序で比べず、確認できない日付として出す(未来の日付でも失敗にしない)', !/順序が逆です[^\n]*2999-12-31/.test(r.out) && r.out.includes('確認できない日付があります') && r.out.includes('様式 09'), r.out);
  fs.rmSync(W.dir, { recursive: true, force: true });
}

console.log(`test-brief-estimates: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
