// モデルの導入の記録の検査(model-adoption.mjs)の試験
// (標準 第3章 3.12.3。IMPL-0405)。
//
//   node scripts/gate/test-model-adoption.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seatQualificationProblems as SQ, continuityState, coreRemediationState } from './org-assurance.mjs';
import { modelAdoptionState, MODEL_ADOPTION_FILE } from './model-adoption.mjs';

let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).slice(0, 600)}`}`);
}

const config = {
  aiNames: ['Claude'],
  people: [
    { id: 'p1', name: '山田 太郎' },
    { id: 'p2', name: '鈴木 一郎' },
    { id: 'p3', name: '佐藤 花子' },
  ],
  seats: [
    { role: 'ai-ops', accountable: 'p1' },
    { role: 'tech-lead', accountable: 'p2' },
    { role: 'independent-reviewer', accountable: 'p3' },
  ],
};
// ---------------------------------------------------------------- 導入の記録(IMPL-0405)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-model-adoption-'));
const write = (rel, v) => {
  fs.mkdirSync(path.dirname(path.join(TMP, rel)), { recursive: true });
  fs.writeFileSync(path.join(TMP, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 2));
};
write('docs/eval-baseline/cases.json', '[]');
const adoption = (over = {}) => ({
  model: 'model-b', provider: 'p', replaces: 'model-a', baseline: 'docs/eval-baseline/', evaluatedAt: '2026-10-03', diff: 'docs/eval-baseline/diff-2026-10-03.md',
  approvedBy: '山田 太郎', approvedAt: '2026-10-04', reason: '自組織の作業で現行と同等だった', change: '#42', grading: 'ai', humanComparison: '人が 20 件を採点し、AI の採点と一致した', ...over,
});
const run = (adoptions) => {
  write(MODEL_ADOPTION_FILE, { adoptions });
  return modelAdoptionState(config, { root: TMP });
};
// IMPL-0405:ok(違反と適合の対。標準の実装マーク。process-compass #314)
let s = run([adoption()]);
check('導入: 欄のそろった記録は承認ありとする', s.adoptions[0].approved === true, JSON.stringify(s.problems));
// IMPL-0405:ng(違反と適合の対。標準の実装マーク。process-compass #314)
s = run([adoption({ approvedBy: '鈴木 一郎', diff: '' })]);
check('導入: AI運用担当者でない承認と差分の欠けを出す', !s.adoptions[0].approved && s.problems.some((p) => /AI運用担当者の席の責任者でない/.test(p) && /差分の記録/.test(p)), JSON.stringify(s.problems));
s = run([adoption({ approvedAt: '2026-10-01' })]);
check('導入: 試した日より前に決めた記録を出す', s.problems.some((p) => /決めた日が試した日より前/.test(p)), JSON.stringify(s.problems));
// IMPL-0405:ng(AI に採点させたが、人の採点と比べた結果も比べていないことも書かれていない)
s = run([adoption({ humanComparison: undefined })]);
check('導入: AI に採点させたのに、人の採点と比べた結果か比べていないことが無ければ出す', !s.adoptions[0].approved && s.problems.some((p) => /humanComparison/.test(p)), JSON.stringify(s.problems));
// IMPL-0405:ok(比べていないと書けば、記録の欠けにしない。根拠にしない注記だけを出す)
let s0 = run([adoption({ change: undefined })]);
check('導入: 差し替えの変更の記録(change)が無くても、欠けにしない', s0.adoptions[0].approved, JSON.stringify(s0));
s = run([adoption({ humanComparison: '比べていない' })]);
check('導入: 比べていないと書けば欠けにせず、根拠にしない注記を出す', s.adoptions[0].approved && s.notes.some((n) => /導入の根拠にしない/.test(n)), JSON.stringify(s));
// IMPL-0405:ng(決めた理由が無い)
s = run([adoption({ reason: '' })]);
check('導入: 決めた理由が無ければ出す', s.problems.some((p) => /決めた理由/.test(p)), JSON.stringify(s.problems));
// IMPL-0405:ng(結果を見た後に変えた正解に、変える前の結果の併記が無い)
s = run([adoption({ revisedAfterResults: [{ case: 'C-1', beforeResult: '' }] })]);
check('導入: 結果を見た後に変えた正解に、変える前の結果の併記が無ければ出す', s.problems.some((p) => /変える前の結果/.test(p)), JSON.stringify(s.problems));
// ---------------------------------------------------------------- 席の確認の対象のモデルと確認の記録の所在(IMPL-0643・0640)
{
  const seat = (over = {}) => ({ role: 'dev-verifier', name: '開発者(検証)', performer: { model: 'model-b' }, qualification: { performer: { model: 'model-b' }, record: 'docs/qualification/dev-verifier.md' }, ...over });
  // IMPL-0643:ok(適合の入力。問題の無い導入の記録に在る)
  s = run([adoption()]);
  check('IMPL-0643:ok 席の確認の対象のモデルが、問題の無い導入の記録に在れば何も出さない', SQ([seat()], s).length === 0, JSON.stringify(SQ([seat()], s)));
  // IMPL-0643:ng(違反の入力。導入の記録に無い)
  check('IMPL-0643:ng 席の確認の対象のモデルが導入の記録に無ければ出す', SQ([seat({ qualification: { performer: { model: 'model-z' }, record: 'docs/q.md' } })], s).some((p) => /model-z/.test(p) && /導入の記録/.test(p) && /に無い/.test(p)), '');
  check('IMPL-0643:ok 識別の正規化(大文字小文字・空白)の一致は同じ識別とする', SQ([seat({ qualification: { performer: { model: 'Model-B ' }, record: 'docs/q.md' } })], s).length === 0, JSON.stringify(SQ([seat({ qualification: { performer: { model: 'Model-B ' }, record: 'docs/q.md' } })], s)));
  // IMPL-0643:ng(括弧の違いは別のモデルに数える。導入の記録の側の正規化は空白だけを除く)
  check('IMPL-0643:ng 括弧の有無だけが違う識別(model-b(1) と model-b1)は別のモデルとして、導入の記録に無いと出す', SQ([seat({ qualification: { performer: { model: 'model-b(1)' }, record: 'docs/q.md' } })], run([adoption({ model: 'model-b1' })])).some((p) => /に無い/.test(p) && !/問題がある/.test(p)), JSON.stringify(SQ([seat({ qualification: { performer: { model: 'model-b(1)' }, record: 'docs/q.md' } })], run([adoption({ model: 'model-b1' })]))));
  check('IMPL-0643:ok 確認の記録の担い手の識別が無ければ、席の担い手のモデルで照らす', SQ([seat({ qualification: { record: 'docs/q.md' }, performer: { model: 'model-z' } })], s).some((p) => /model-z/.test(p)), '');
  // IMPL-0643:ng(違反の入力。記録に問題がある)
  const bad = run([adoption({ diff: '' })]);
  check('IMPL-0643:ng 導入の記録に問題があるモデルを確認の対象にしていれば出す', SQ([seat()], bad).some((p) => /model-b/.test(p) && /問題がある/.test(p) && /差分/.test(p)), JSON.stringify(SQ([seat()], bad)));
  // IMPL-0643:ng(導入の記録のファイルが無い。確かめられないと出す)
  fs.rmSync(path.join(TMP, MODEL_ADOPTION_FILE));
  const none = modelAdoptionState(config, { root: TMP });
  check('IMPL-0643:ng 導入の記録のファイルが無ければ「確かめられない」と出す', SQ([seat()], none).some((p) => /確かめられない/.test(p)), JSON.stringify(SQ([seat()], none)));
  check('IMPL-0643:ok 適合性確認の記録が無い席(qualification なし)は対象にしない', SQ([seat({ qualification: undefined })], none).length === 0, '');
  // IMPL-0640:ng / ok(確認の記録の所在の実在)
  check('IMPL-0640:ng 適合性確認の記録の所在(qualification.record)が無ければ出す', SQ([seat({ qualification: { performer: { model: 'model-b' } } })], s).some((p) => /qualification\.record/.test(p)), '');
  check('IMPL-0640:ok 所在が書かれていれば出さない', !SQ([seat()], s).some((p) => /qualification\.record/.test(p)), '');
  // 結線:continuityState の問題の一覧に出る(読み取りの経路が同じ関数を呼ぶ)
  write(MODEL_ADOPTION_FILE, { adoptions: [adoption()] });
  const ct = continuityState({ ...config, seats: [...config.seats, seat({ qualification: { performer: { model: 'model-z' } } })] }, null, { root: TMP, day: '2026-10-10' });
  check('IMPL-0643・0640:continuityState の問題に、モデルの不在と所在の欠けが出る', ct.problems.some((p) => /model-z/.test(p)) && ct.problems.some((p) => /qualification\.record/.test(p)), JSON.stringify(ct.problems));
  write(MODEL_ADOPTION_FILE, { adoptions: [adoption()] });
}

fs.rmSync(path.join(TMP, MODEL_ADOPTION_FILE), { force: true });
check('導入: 記録の無い構成は present: false', modelAdoptionState(config, { root: os.tmpdir() + '/nonexistent-pit-in' }).present === false);

// ---------------------------------------------------------------- コア機能の是正の行の確認(IMPL-0645。標準 3.4.3 要求事項6。process-compass #348・#441・#450)
// 純粋な関数 coreRemediationState({ core, ledgerText })。区分「負債」・対象 `コア理解: <名前>`・状態「未返却」・返却の目安が空でなく「—」でない行だけを是正の行と数える。日付の形は求めない
{
  const ledger = (...rows) => ['| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...rows].join(String.fromCharCode(10));
  const row = ({ kind = '負債', target = 'コア理解: 決済', due = 'S2 移行時。責任者 佐藤 花子', state = '未返却' } = {}) => `| D-001 | ${kind} | ${target} | 決済の理解を2名にする | 人員 | 離脱 | ${due} | ${state} | 山田 太郎 | — |`;
  const one = [{ name: '決済', holders: ['yamada'] }];
  const st = (rows, core = one) => coreRemediationState({ core, ledgerText: ledger(...rows) });
  // IMPL-0645:ng(違反の入力。是正の行が無い)
  const none = st([]);
  check('IMPL-0645:ng 保持者1名で是正の行が無ければ missing に出す', none.ledger === 'present' && none.missing.join() === '決済' && none.checked.join() === '決済', JSON.stringify(none));
  check('IMPL-0645:ng 区分「例外」の行は是正の行に数えない', st([row({ kind: '例外' })]).missing.join() === '決済');
  check('IMPL-0645:ng 状態「返却済み(日付)」の行は是正の行に数えない', st([row({ state: '返却済み(2026-10-01)' })]).missing.join() === '決済');
  check('IMPL-0645:ng 返却の目安が「—」の行は是正の行に数えない', st([row({ due: '—' })]).missing.join() === '決済');
  check('IMPL-0645:ng 返却の目安が空の行は是正の行に数えない', st([row({ due: '' })]).missing.join() === '決済');
  check('IMPL-0645:ng 対象の印が無い行は是正の行として見分けない', st([row({ target: '決済' })]).missing.join() === '決済');
  check('IMPL-0645:ng 別の機能の名前の行は一致しない', st([row({ target: 'コア理解: 招待' })]).missing.join() === '決済');
  // IMPL-0645:ok
  const ok = st([row()]);
  check('IMPL-0645:ok 区分「負債」・対象 コア理解: 決済・未返却・返却の目安「S2 移行時。責任者 佐藤 花子」なら missing なし(日付の形を求めない)', ok.missing.length === 0 && ok.checked.join() === '決済', JSON.stringify(ok));
  check('IMPL-0645:ok 全角のコロン コア理解：決済 も一致する', st([row({ target: 'コア理解：決済' })]).missing.length === 0);
  check('IMPL-0645:ok 保持者2名のコア機能は checked に入らない', st([], [{ name: '決済', holders: ['a', 'b'] }]).checked.length === 0 && st([], [{ name: '決済', holders: ['a', 'b'] }]).missing.length === 0);
  const absent = coreRemediationState({ core: one, ledgerText: null });
  check('IMPL-0645:ok 台帳が無ければ ledger は absent(0 件と出さず、missing も空)', absent.ledger === 'absent' && absent.missing.length === 0 && absent.checked.join() === '決済', JSON.stringify(absent));
  // continuityState の problems は変わらない(記載の欠落・G-7 の判定に流さない。要求事項7)
  const before = JSON.stringify(continuityState(config, null, { root: TMP, day: '2026-10-10' }).problems);
  coreRemediationState({ core: one, ledgerText: ledger() });
  check('IMPL-0645:ok 同じ入力で continuityState の problems が変わらない', before === JSON.stringify(continuityState(config, null, { root: TMP, day: '2026-10-10' }).problems));
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log('');
if (failures) {
  console.log(`モデルの導入の検査の試験: ${failures} 件が期待と一致しません`);
  process.exit(1);
}
console.log(`モデルの導入の検査の試験: ${checks} 件が期待と一致しました`);
