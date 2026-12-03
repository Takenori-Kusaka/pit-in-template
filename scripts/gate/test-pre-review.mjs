// 意見の応答の揃いの確認の見本(応答の揃いの検査・意見を聞く担当の導出)の試験(IMPL-0217・0214)
// 時計と TZ に依らない: now は固定の時刻を渡し、子プロセスで TZ=UTC と TZ=Asia/Tokyo の結果が同じことを確かめる。
//
//   node scripts/gate/test-pre-review.mjs

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { parseIssueForm, isProposalForm, targetOf, riskOf, parseOpinion, fetchIssues, fetchProposals, readProposal, materialPrOf, prRefOf, requiredOwners, requiredLoginsOf, fetchPrFiles, parseGateRecord, bindRecord, respondedCheck, fetchPrRecordFiles, fetchGateRecords, VERDICTS, EXAMPLE_NOTE } from './pre-review.mjs';

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).slice(0, 700)}`}`);
}

const config = {
  people: [
    { id: 'p1', name: '山田 太郎', accounts: [{ login: 'boss', id: 1 }] },
    { id: 'p2', name: '鈴木 一郎', accounts: [{ login: 'alice', id: 2 }] },
  ],
  seats: [{ role: 'biz-approver', accountable: 'p1' }],
};


// 判定予定日 T の欄は様式に無い(催促に使っていたため外した)。欄が無くても読める
const form = (o = {}) => {
  const f = { 種別: 'B-2', 工程ゲート: '', リスク区分: 'R3', 起案者: '@alice', 指名レビュア: '@bob @carol', 判定資料の所在: '', ...o };
  return Object.entries(f)
    .map(([k, v]) => `### ${k}\n\n${v || '_No response_'}\n`)
    .join('\n');
};
let cid = 1000;
const cm = (login, body, at, o = {}) => ({ id: ++cid, login, body, at, userId: null, bot: false, ...o });
const issue = (o = {}) => ({ number: 5, state: 'open', title: '事前レビュー: x', labels: ['pre-review'], body: form(), comments: [], association: 'OWNER', ...o });
const op = (stance = '賛成', reason = '妥当', alt = '') => `賛否: ${stance}\n理由: ${reason}\n代替案または充足条件: ${alt}`;
// 2026-11-16 は月曜。T=11-27(金)・R3: 公開 11-20、締切 11-25、締切の2営業日前 11-23、前営業日 11-24
const at = (d, t = '03:00:00') => `${d}T${t}Z`;

// ---- 欄の読み ----
const pf = parseIssueForm(form());
check('Issue の様式: 欄を見出しごとに読み、_No response_ は空。判定予定日 T の欄が無くても上程として読める', pf['種別'] === 'B-2' && pf['工程ゲート'] === '' && !('判定予定日 T' in pf) && readProposal(issue(), { config }).problems.length === 0);
check('様式の上程かは、ラベルに依らず欄の見出し(種別・指名レビュア)で見る', isProposalForm(form()) && !isProposalForm('ただの Issue の本文') && !isProposalForm('### 種別\n\nB-2\n'));
check('リスク区分を読む', riskOf({ リスク区分: 'R1' }) === 'R1' && riskOf({ リスク区分: '?' }) === null);

// ---- 0571 対象の選び方 ----

check('IMPL-0571:ok B-2 を対象にする', targetOf({ 種別: 'B-2' }).target === 'proposal' && targetOf({ 種別: 'B-1' }).target === 'proposal' && targetOf({ 種別: 'B-4' }).target === 'proposal');
check('IMPL-0571:ok 工程ゲートは非同期コメント期間だけ(target=gate)', targetOf({ 種別: '工程ゲート' }).target === 'gate');
check('IMPL-0571:ng 標準変更を対象にしない', targetOf({ 種別: '標準変更(対象外)' }).target === null && /3\.7\.4/.test(targetOf({ 種別: '標準変更(対象外)' }).reason));
check('IMPL-0571:ng 種別を読めない Issue は対象にしない', targetOf({ 種別: 'B-9' }).target === null);
check('IMPL-0571:ok 工程ゲートの欄が G-1〜G-8 でなければ問題として出し、読める欄は問題にしない', readProposal(issue({ body: form({ 種別: '工程ゲート', 工程ゲート: 'G-99' }) }), { config }).problems.some((n) => /工程ゲートの欄/.test(n)) && readProposal(issue({ body: form({ 種別: '工程ゲート', 工程ゲート: 'G-5' }) }), { config }).problems.length === 0);
check('起案者の欄に @ が無いときは問題として出す', readProposal(issue({ body: form({ 起案者: 'alice' }) }), { config }).problems.some((n) => /起案者を読めない/.test(n)));
const ext = (assoc) => readProposal(issue({ association: assoc }), { config });
check('起票者の関係が OWNER・MEMBER・COLLABORATOR 以外なら対象にしない', ext('NONE').target === null && /COLLABORATOR/.test(ext('FIRST_TIME_CONTRIBUTOR').reason) && ext('COLLABORATOR').target === 'proposal' && ext('MEMBER').target === 'proposal');

const rp = readProposal(issue({ body: form({ 指名レビュア: '@bob bob@example.com @org/team @carol-x' }) }), { config });
const rpBad = readProposal(issue({ body: form({ 指名レビュア: '@bob_x @bob/ @carol' }) }), { config });
check('login として成り立たない綴り(bob_x)は読まず、注意に出す', JSON.stringify(rpBad.reviewers) === '["carol"]' && rpBad.cautions.some((c) => /@bob_x/.test(c)), JSON.stringify(rpBad.reviewers));
check('記名は電子メールのドメイン・チーム名を login に数えない', JSON.stringify(rp.reviewers) === '["bob","carol-x"]', JSON.stringify(rp.reviewers));

// ---- 読み取りの差し替え(ラベルに依らない) ----
// ラベルの無いリポジトリ(様式の labels が付かなかった・ラベルを作っていない)を模す: Issue の labels は空。様式の Issue と、様式でない Issue と、PR が混ざる
const noLabelGh = (args) => {
  const p = args[args.length - 1];
  if (/issues\?state=all&per_page=100/.test(p) && !/labels=/.test(p)) {
    return JSON.stringify([[{ number: 5, state: 'open', title: 't', body: form({ 判定資料の所在: 'PR #12' }), labels: [], author_association: 'OWNER' }, { number: 6, state: 'open', title: '別の Issue', body: '様式でない', labels: [] }, { number: 7, pull_request: {} }]]);
  }
  if (/issues\/5\/comments/.test(p)) return JSON.stringify([[{ id: 1, body: op(), user: { login: 'bob', id: 3, type: 'User' }, created_at: at('2026-11-22') }]]);
  if (/issues\/6\/comments/.test(p)) throw new Error('様式でない Issue のコメントは読まない');
  return '[[]]';
};
const noLabel = fetchProposals(noLabelGh, 'o/r');
check('ラベルの無いリポジトリでも、様式で起票した Issue だけを上程として読む(PR・様式でない Issue は外す。様式でない Issue のコメントは読まない)', noLabel.length === 1 && noLabel[0].number === 5 && noLabel[0].labels.length === 0 && noLabel[0].comments[0].login === 'bob');
const recNoLabel = { path: 'docs/gates/g6-x.md', text: `| 項目 | 値 |\n| --- | --- |\n| ゲート | G-6 ソースコード品質 |\n| 対象 | 上程 #5 |\n| 判定日時 | 2026-11-27 10:00 |\n` };
const noLabelFail = respondedCheck({ records: [recNoLabel], issues: [{ ...noLabel[0], body: form({ 種別: '工程ゲート', 工程ゲート: 'G-6', リスク区分: 'R1' }) }], config });
check('IMPL-0214:ng ラベルの無いリポジトリで、様式から起票した Issue が検査で記録と結べる(R1 の上程で carol の応答が欠ければ失敗)', noLabelFail.status === 'fail' && noLabelFail.lines.some((l) => /@carol/.test(l)), JSON.stringify(noLabelFail));


// ---- 0217 意見を聞く担当(CODEOWNERS から導出) ----
const PR_URL = 'https://github.com/o/r/pull/77';
const coText = '* @boss\n/src/ @bob @dave\ndocs/ @carol @org/team\n';
check('判定資料の所在から PR の番号を読む(URL と PR #N。PR でなければ null)', materialPrOf(PR_URL) === 77 && materialPrOf('PR #12 の本文') === 12 && materialPrOf('https://example.com/x') === null && materialPrOf('') === null);

const own = requiredOwners(coText, ['src/a.ts', 'docs/x.md', 'README.md', 'other/y.txt']);
check('IMPL-0217:ok 変更ファイルごとに最後に当たった行の所有者を使う(チームは個人に解決しない)', JSON.stringify(own.logins) === JSON.stringify(['bob', 'dave', 'carol', 'boss']) && JSON.stringify(own.teams) === JSON.stringify(['@org/team']) && own.unowned.length === 0, JSON.stringify(own));
check('IMPL-0217:ok どの行にも当たらないファイルは unowned に出す', JSON.stringify(requiredOwners('docs/ @carol\n', ['src/a.ts']).unowned) === JSON.stringify(['src/a.ts']));
check('IMPL-0217:ok 起案者本人と AI の名義(bot)の所有者は意見を聞く担当に数えない', (() => {
  const p = readProposal(issue({ body: form({ 判定資料の所在: PR_URL }) }), { config, repo: 'o/r' });
  const r = requiredLoginsOf(p, { prFiles: { 77: ['a.ts'] }, codeownersText: '* @alice @ci-bot @bob\n', config });
  return JSON.stringify(r.logins) === JSON.stringify(['bob']);
})());
check('IMPL-0217:ok 判定資料の所在が PR でなければ導出しない。変更ファイルを読めなければ導出せず理由を返す。CODEOWNERS が無ければ導出しない', (() => {
  const noPr = readProposal(issue(), { config });
  const withPr = readProposal(issue({ body: form({ 判定資料の所在: PR_URL }) }), { config, repo: 'o/r' });
  return requiredLoginsOf(noPr, { config }).logins === null && /変更ファイルを読めない/.test(requiredLoginsOf(withPr, { prFiles: { 77: null }, codeownersText: coText, config }).why) && /CODEOWNERS が既定ブランチに無い/.test(requiredLoginsOf(withPr, { prFiles: { 77: ['a.ts'] }, codeownersText: null, config }).why);
})());

const pubTitle = '判定資料: #5';
const gIssue = (f = {}, o = {}) => issue({ body: form({ 種別: '工程ゲート', 工程ゲート: 'G-6', ...f }), ...o });
// ---- 0214 応答の揃いを確かめる検査(下位命令 responded) ----
const recText = (gate, target, when = '2026-11-27 10:00') => `| 項目 | 値 |\n| --- | --- |\n| ゲート | ${gate} |\n| 対象 | ${target} |\n| 判定者 | 山田 太郎 |\n| 判定日時 | ${when} |\n`;
const rec6 = (target = '上程 #5', when) => ({ path: 'docs/gates/g6-x-2026-11-27.md', text: recText('G-6 ソースコード品質', target, when) });
const rIssue = (risk, comments, f = {}) => gIssue({ リスク区分: risk, 指名レビュア: '@bob @carol', ...f }, { comments });
const rcheck = (o) => respondedCheck({ records: [rec6()], issues: [rIssue('R1', [])], config, ...o });
const pr1 = parseGateRecord(recText('G-6 ソースコード品質', 'PR #12', '2026-11-27 10:00'));
check('IMPL-0214:ok 判定の記録の読み: ゲートの語・対象・判定日時の日付を欄から読む。プレースホルダは null', pr1.gate === 'G-6' && pr1.target === 'PR #12' && pr1.day === '2026-11-27' && pr1.time === '10:00' && parseGateRecord(recText('G-6', 'x', 'YYYY-MM-DD HH:MM')).day === null);
const okAll = [cm('bob', op(), at('2026-11-25')), cm('carol', op('反対', 'x', 'y'), at('2026-11-26'))];
const r1fail = rcheck({ issues: [rIssue('R1', [okAll[0]])] });
check('IMPL-0214:ng R1 の上程で指名レビュア1名(carol)の宣言行が欠ければ失敗とし、欠けた者を出す', r1fail.status === 'fail' && r1fail.lines.some((l) => /@carol/.test(l) && !/@bob/.test(l)), JSON.stringify(r1fail));
const r1ok = rcheck({ issues: [rIssue('R1', okAll)] });
check('IMPL-0214:ok R1 の上程で指名レビュアの全員に宣言行があれば合格(応答の中身は確かめないと書く)', r1ok.status === 'pass' && r1ok.lines.some((l) => /応答の中身は確かめていない/.test(l)), JSON.stringify(r1ok));
check('IMPL-0214:ng 判定日より後の意見は宣言行に数えない(判定日の欄までで切る)', rcheck({ issues: [rIssue('R1', [okAll[0], cm('carol', op(), at('2026-11-28'))])] }).status === 'fail');
check('IMPL-0214:ok 賛否の欄が空の意見・AI の担い手の意見は宣言行に数えない', rcheck({ issues: [rIssue('R1', [okAll[0], cm('carol', '賛否:\n理由: x', at('2026-11-26'))])] }).status === 'fail' && rcheck({ issues: [rIssue('R1', [okAll[0], cm('carol', op(), at('2026-11-26'), { bot: true })])] }).status === 'fail');
for (const target of ['F-012', '上程 #99', '']) {
  const u = rcheck({ records: [rec6(target)] });
  check(`IMPL-0214:ng でも ok でもない 上程と結べない記録(対象「${target}」)は失敗にせず「確かめていない」`, u.status === 'unverified' && u.lines.some((l) => /確かめていない/.test(l)) && VERDICTS[u.status].startsWith('確かめていない'), JSON.stringify(u));
}
check('IMPL-0214:ng ゲートの語が違う記録は結ばない(G-5 の記録は G-6 の上程に結ばない)', rcheck({ records: [{ path: 'docs/gates/x.md', text: recText('G-5 実装品質', '上程 #5') }] }).status === 'unverified');
check('IMPL-0214:ok 記録を含まない PR は「確かめていない」', respondedCheck({ records: [], issues: [rIssue('R1', [])], config }).status === 'unverified');
check('IMPL-0214:ok 対象の番号が判定資料の PR 番号でも結べる。同じ番号に結べる上程が2件あれば結ばない', respondedCheck({ records: [rec6('PR #77')], issues: [rIssue('R1', okAll, { 判定資料の所在: PR_URL })], config, prFiles: { 77: ['src/a.ts'] }, codeownersText: '# 所有者なし\n' }).status === 'pass' && respondedCheck({ records: [rec6('PR #77')], issues: [rIssue('R1', okAll, { 判定資料の所在: PR_URL }), { ...rIssue('R1', okAll, { 判定資料の所在: PR_URL }), number: 6 }], config }).status === 'unverified');
check('IMPL-0214:ok bindRecord: ちょうど1件に結べたときだけ結ぶ', bindRecord(parseGateRecord(recText('G-6', '#5')), [readProposal(rIssue('R1', []), { config })])?.number === 5 && bindRecord(parseGateRecord(recText('G-6', '#6')), [readProposal(rIssue('R1', []), { config })]) === null);
// 必須応答の者を記載できる上程は必須応答の者の全員
const sc2 = rcheck({ issues: [rIssue('R2', [], { 判定資料の所在: PR_URL })], prFiles: { 77: ['src/a.ts'] }, codeownersText: '# 所有者なし\n', repo: 'o/r' });
check('IMPL-0214:ok R2 の短縮の上程(必須応答の者を記載する上程でもない)は、この検査の範囲外', sc2.status === 'out' && /範囲外/.test(sc2.lines[0]), JSON.stringify(sc2));
check('IMPL-0214:ok R2 で必須応答の者を導出できなければ、範囲かを確かめていない(失敗にしない)', rcheck({ issues: [rIssue('R2', [])] }).status === 'unverified');
const sc3 = (comments) => rcheck({ issues: [rIssue('R3', comments, { 判定資料の所在: PR_URL })], prFiles: { 77: ['src/a.ts'] }, codeownersText: '* @dave\n', repo: 'o/r' });
check('IMPL-0214:ng 必須応答の者を記載できる上程(R3)で必須応答の者(dave)の宣言行が無ければ失敗。指名レビュアの分は問わない', sc3([cm('bob', op(), at('2026-11-25'))]).status === 'fail' && sc3([cm('bob', op(), at('2026-11-25'))]).lines.some((l) => /@dave/.test(l) && !/@bob/.test(l)));
check('IMPL-0214:ok 必須応答の者を記載できる上程(R3)で必須応答の者の宣言行があれば合格', sc3([cm('dave', op(), at('2026-11-25'))]).status === 'pass');
// 高-2 R1 で判定資料の PR があるのに必須応答の者を導出できない: 合格にしない
const r1NoReq = (comments, o = {}) => respondedCheck({ records: [rec6('PR #77')], issues: [rIssue('R1', comments, { 判定資料の所在: PR_URL })], config, prFiles: {}, codeownersText: '* @dave\n', ...o });
const hi2 = r1NoReq(okAll);
check('IMPL-0214:ng R1 で判定資料の PR の変更ファイルを読めず必須応答の者を導出できないとき、指名レビュアが揃っていても合格にせず「確かめていない」とし、指名レビュアの分だけ照らした旨を出す', hi2.status === 'unverified' && hi2.lines.some((l) => /必須応答の者を導出できない/.test(l) && /指名レビュアの分だけ照らした/.test(l)), JSON.stringify(hi2));
check('IMPL-0214:ng 同じ条件で指名レビュアに欠けがあれば失敗(導出できない旨も出す)。変更ファイルを読めて必須応答の者(dave)が欠ければ失敗', r1NoReq([okAll[0]]).status === 'fail' && r1NoReq([okAll[0]]).lines.some((l) => /指名レビュアの分だけ照らした/.test(l)) && r1NoReq(okAll, { prFiles: { 77: ['src/a.ts'] } }).status === 'fail');
// 中-2 混在の優先: fail > unverified > pass > out
const mixPass = rec6('PR #77');
const mixUnb = { path: 'docs/gates/unbound.md', text: recText('G-6', 'F-012') };
const mixIssues = [rIssue('R1', okAll, { 判定資料の所在: PR_URL })];
const mixCfg = { config, prFiles: { 77: ['src/a.ts'] }, codeownersText: '# 所有者なし\n' };
const mix = respondedCheck({ records: [mixPass, mixUnb], issues: mixIssues, ...mixCfg });
check('IMPL-0214:ng 結べる記録(揃った)と結べない記録が混ざる PR は、総合を合格にせず「確かめていない」とする', mix.status === 'unverified' && mix.lines.some((l) => /確かめていない/.test(l)) && respondedCheck({ records: [mixPass], issues: mixIssues, ...mixCfg }).status === 'pass', JSON.stringify(mix));
check('IMPL-0214:ng 失敗と確かめていないが混ざる PR は失敗。範囲外と確かめていないが混ざる PR は確かめていない', respondedCheck({ records: [mixUnb, rec6('PR #77')], issues: [rIssue('R1', [okAll[0]], { 判定資料の所在: PR_URL })], ...mixCfg }).status === 'fail' && respondedCheck({ records: [mixUnb, rec6('PR #77')], issues: [rIssue('R2', [], { 判定資料の所在: PR_URL })], ...mixCfg }).status === 'unverified');
// 読み取りの整形
const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
const recGh = (args) => {
  const p = args[args.length - 1];
  if (/pulls\/12\/files/.test(p)) return JSON.stringify([[{ filename: 'docs/gates/g6-x.md', status: 'added' }, { filename: 'src/a.ts', status: 'modified' }, { filename: 'docs/gates/old.md', status: 'removed' }]]);
  if (/pulls\/12$/.test(p)) return JSON.stringify([{ head: { sha: 'abc123' } }]);
  if (/contents\/docs\/gates\/g6-x\.md\?ref=abc123/.test(p)) return JSON.stringify([{ encoding: 'base64', content: b64(recText('G-6', '#5')) }]);
  return '[[]]';
};
const fr = fetchPrRecordFiles(recGh, 'o/r', 12);
check('IMPL-0214:ok 記録ファイルの読み取り: docs/gates/*.md の追加・変更だけを head の版で読む(削除・他のパスは読まない)', fr.length === 1 && fr[0].path === 'docs/gates/g6-x.md' && /ゲート \| G-6/.test(fr[0].text), JSON.stringify(fr));
const gcalls = [];
fetchPrRecordFiles((args) => { gcalls.push(args.join(' ')); return recGh(args); }, 'o/r', 12);
check('IMPL-0214:ok 読み取りの API だけを使う(書き込みの -X を含まない)', gcalls.length > 0 && gcalls.every((c) => !/-X/.test(c)));
// 高-N1 記録ファイルを読めないとき、「記録を含まない PR」と表示せず、注記の対象にする
const failGh = (args) => {
  const p = args[args.length - 1];
  if (/contents\//.test(p)) throw new Error('HTTP 500');
  return recGh(args);
};
const frFail = fetchPrRecordFiles(failGh, 'o/r', 12);
check('IMPL-0214:ng 記録ファイルを読めないとき、落とさず text: null と理由で返す', frFail.length === 1 && frFail[0].path === 'docs/gates/g6-x.md' && frFail[0].text === null && /HTTP 500/.test(frFail[0].why), JSON.stringify(frFail));
const unreadOnly = respondedCheck({ records: frFail, issues: mixIssues, ...mixCfg });
check('IMPL-0214:ng 読めない記録だけの PR は「記録を含まない」と出さず、確かめていない(注記の対象)にする', unreadOnly.status === 'unverified' && unreadOnly.noRecords === false && unreadOnly.flagged.length === 1 && /記録を読めない/.test(unreadOnly.lines[0]) && !/記録を含まない/.test(unreadOnly.lines.join('')), JSON.stringify(unreadOnly));
const unreadMix = respondedCheck({ records: [mixPass, { path: 'docs/gates/b.md', text: null, why: 'HTTP 500' }], issues: mixIssues, ...mixCfg });
check('IMPL-0214:ng 記録2件のうち1件を読めない PR は、揃った1件があっても合格にしない。注記の対象は読めない行だけで、合格の行を含めない', unreadMix.status === 'unverified' && unreadMix.flagged.length === 1 && /b\.md/.test(unreadMix.flagged[0]), JSON.stringify(unreadMix));
check('IMPL-0214:ng 失敗の記録と読めない記録が混ざる PR は失敗(優先は fail > unverified)', respondedCheck({ records: [{ path: 'docs/gates/b.md', text: null }, rec6('PR #77')], issues: [rIssue('R1', [okAll[0]], { 判定資料の所在: PR_URL })], ...mixCfg }).status === 'fail');
const listUn = respondedCheck({ records: [], issues: mixIssues, ...mixCfg, listUnreadable: 'HTTP 500' });
check('IMPL-0214:ng 変更ファイルの一覧そのものを読めないときは「記録を含まない」と出さず、確かめていない(変更ファイルを読めない)にして注記の対象にする', listUn.status === 'unverified' && listUn.noRecords === false && listUn.flagged.length === 1 && /変更ファイルを読めない/.test(listUn.lines[0]) && !/記録を含まない/.test(listUn.lines[0]), JSON.stringify(listUn));
const noRec = respondedCheck({ records: [], issues: mixIssues, ...mixCfg });
check('IMPL-0214:ok 一覧を読めて記録のパスが無いときだけ「記録を含まない PR」とし、注記の対象にしない', noRec.noRecords === true && noRec.flagged.length === 0 && /記録を含まない PR/.test(noRec.lines[0]));
check('IMPL-0214:ok 混在の注記の対象には合格の行を含めない(応答の中身は確かめていない、の行)', mix.flagged.length >= 1 && mix.flagged.every((l) => !/応答の中身は確かめていない/.test(l)), JSON.stringify(mix.flagged));

// 検査の出力: 導出した意見を聞く担当を、結べた上程ごとに出す。実装の例である旨を持つ
const derivedOut = respondedCheck({ records: [rec6('PR #77')], issues: [rIssue('R3', [], { 判定資料の所在: PR_URL })], config, prFiles: { 77: ['src/a.ts', 'docs/x.md'] }, codeownersText: coText, repo: 'o/r' });
check('IMPL-0217:ok 検査の出力に、導出した意見を聞く担当(dave・bob・carol)を出す。チーム・導出しない担当の注記も出す', derivedOut.lines.some((l) => /意見を聞く担当\(CODEOWNERS から導出\): @bob @dave @carol/.test(l) && /導出しない/.test(l)) && derivedOut.status === 'fail', JSON.stringify(derivedOut));
check('IMPL-0217:ok 導出できないときは、理由を出力に出す', respondedCheck({ records: [rec6()], issues: [rIssue('R1', [])], config }).lines.some((l) => /意見を聞く担当\(CODEOWNERS から導出\): 導出できない\(判定資料の所在が PR を指さない\)/.test(l)));
check('検査の出力と手引きの文: この検査は実装の例で、ほかの方法で確かめてもよいと読める', /実装の例/.test(EXAMPLE_NOTE) && /ほかの方法で確かめてもかまいません/.test(EXAMPLE_NOTE) && /判定へ進まない/.test(EXAMPLE_NOTE));

const gr = fetchGateRecords((args) => {
  const p = args[args.length - 1];
  if (/contents\/docs\/gates$/.test(p)) return JSON.stringify([[{ type: 'file', name: 'g6-5.md', path: 'docs/gates/g6-5.md' }, { type: 'dir', name: 'sub', path: 'docs/gates/sub' }]]);
  if (/contents\/docs\/gates\/g6-5\.md$/.test(p)) return JSON.stringify([{ encoding: 'base64', content: b64(recText('G-6', '#5')) }]);
  if (/commits\?path=/.test(p)) return JSON.stringify([[{ sha: 's2' }, { sha: 's1' }]]);
  if (/commits\/s1\/pulls/.test(p)) return JSON.stringify([[{ merged_at: '2026-11-27T01:00:00Z' }]]);
  return '[[]]';
}, 'o/r');
check('見本:ok 既定ブランチの docs/gates の記録を、最初に入れた PR のマージの時刻つきで読む。読めなければ []', gr.length === 1 && gr[0].mergedAt === '2026-11-27T01:00:00Z' && fetchGateRecords(() => { throw new Error('404'); }, 'o/r').length === 0, JSON.stringify(gr));
const prGh = (args) => JSON.stringify([[{ filename: 'src/a.ts' }, { filename: 'docs/b.md', previous_filename: 'docs/a.md' }]]);
check('変更ファイルの読み取り: 改名前のパスも含める。読めなければ null', JSON.stringify(fetchPrFiles(prGh, 'o/r', 77)) === JSON.stringify(['src/a.ts', 'docs/b.md', 'docs/a.md']) && fetchPrFiles(() => { throw new Error('404'); }, 'o/r', 77) === null);
const ghCalls = [];
fetchPrFiles((args) => { ghCalls.push(args.join(' ')); return '[[]]'; }, 'o/r', 77);
check('変更ファイルの読み取りは読み取りの API だけ', ghCalls.length === 1 && /repos\/o\/r\/pulls\/77\/files/.test(ghCalls[0]) && !/-X/.test(ghCalls[0]));
check('M-3 別のリポジトリの PR の URL は、このリポジトリの同じ番号と読まない(repo を渡したとき)', materialPrOf('https://github.com/other/repo/pull/77', 'o/r') === null && materialPrOf('https://github.com/O/R/pull/77', 'o/r') === 77 && materialPrOf('PR #5', 'o/r') === 5 && prRefOf('https://github.com/other/repo/pull/77', 'o/r').foreign === 'https://github.com/other/repo/pull/77');
check('M-3b スキームの無い別のリポジトリの URL も読まない。同じリポジトリのものは読む', materialPrOf('github.com/other/repo/pull/77', 'o/r') === null && prRefOf('github.com/other/repo/pull/77', 'o/r').foreign === 'github.com/other/repo/pull/77' && materialPrOf('github.com/o/r/pull/77', 'o/r') === 77 && materialPrOf('[x](https://github.com/other/repo/pull/77)', 'o/r') === null && materialPrOf('<https://github.com/o/r/pull/9>', 'o/r') === 9 && materialPrOf('/pull/12', 'o/r') === 12);
check('M-3 別のリポジトリの PR は意見を聞く担当を導出せず、注意に出す', (() => {
  const p = readProposal(issue({ body: form({ 判定資料の所在: 'https://github.com/other/repo/pull/77' }) }), { config, repo: 'o/r' });
  return p.materialPr === null && p.cautions.some((n) => /別のリポジトリの PR/.test(n)) && requiredLoginsOf(p, { prFiles: { 77: ['src/a.ts'] }, codeownersText: coText, config }).logins === null;
})());

const ow2 = requiredOwners('* dev@example.com @bob\n', ['a.ts']);
check('L-1 電子メールの所有者は個人に解決できず、意見を聞く担当に数えない', requiredLoginsOf(readProposal(issue({ body: form({ 判定資料の所在: PR_URL }) }), { config, repo: 'o/r' }), { prFiles: { 77: ['a.ts'] }, codeownersText: '* dev@example.com @bob\n', config }).logins.join() === 'bob');
check('L-2 後の行が所有者の無い行なら、unowned に出す', JSON.stringify(requiredOwners('* @bob\nsrc/gen/\n', ['src/gen/x.ts']).unowned) === JSON.stringify(['src/gen/x.ts']));
const slurped = (args) => {
  const p = args[args.length - 1];
  if (!args.includes('--slurp')) return '[[BROKEN]]';
  if (/issues\?state=all&labels=pre-review/.test(p)) return JSON.stringify([[{ number: 5, state: 'open', title: 't', body: '案 [A] [B]', labels: [], author_association: 'OWNER' }], [{ number: 7, state: 'open', title: 't', body: 'x', labels: [] }]]);
  return JSON.stringify([[{ id: 1, body: '[a] [b]', user: { login: 'bob', id: 3, type: 'User' }, created_at: at('2026-11-22') }], []]);
};
const sf = fetchIssues(slurped, 'o/r', { label: 'pre-review' });
check('ページ送りは --slurp で平らにし、本文の「] [」を壊さない。起票者の関係を読む', sf.length === 2 && sf[0].body === '案 [A] [B]' && sf[0].comments[0].body === '[a] [b]' && sf[0].association === 'OWNER' && sf[1].association === '');

// ---- 外した道具が戻っていない ----
const src = fs.readFileSync(fileURLToPath(new URL('./pre-review.mjs', import.meta.url)), 'utf8');
check('判定資料の自動の起票・締切の通知・未応答の催促の道具が、検査の側に残っていない(GitHub へ書く API を持たない)', !/-X', 'POST'|-X', 'PATCH'|planNotify|createIssue|postComment/.test(src) && !fs.existsSync(fileURLToPath(new URL('../../.github/workflows/pre-review.yml', import.meta.url))));

// ---- TZ に依らない ----
if (process.argv.includes('--emit')) {
  const r = respondedCheck({ records: [rec6('PR #77')], issues: [rIssue('R1', okAll, { 判定資料の所在: PR_URL })], config, prFiles: { 77: ['src/a.ts'] }, codeownersText: '* @dave\n', repo: 'o/r' });
  console.log(JSON.stringify({ status: r.status, lines: r.lines }));
  process.exit(0);
}
const run = (tz) => execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--emit'], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }).trim();
const [a, b] = [run('UTC'), run('Asia/Tokyo')];
check('TZ に依らない: TZ=UTC と TZ=Asia/Tokyo で同じ結果', a === b && a.length > 50, `${a.slice(0, 200)} / ${b.slice(0, 200)}`);

console.log(failures === 0 ? '\n意見の応答の揃いの試験: すべて期待どおり' : `\n意見の応答の揃いの試験: ${failures} 件が期待と違う`);
process.exit(failures === 0 ? 0 : 1);
