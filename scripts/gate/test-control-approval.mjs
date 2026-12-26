// 統制の設定の変更の承認と、基底から読む判定の読み方を試験する(標準 第4章 G-5「判定のコードの読み元」「統制の設定の変更の承認」)。
//
//   node scripts/gate/test-control-approval.mjs
//
// 確かめること:
//   - controlApprovalBacking: AI維持管理者の席の責任者本人のアカウント(名簿の数値の識別子)の、PR の先頭への承認のレビューで成立する。
//     本文の記名・他の人の承認・失効した承認・ログイン名だけの一致は数えない。作成者が席の責任者本人なら、別の人の承認で帰属を確かめ、
//     1名の体制では自己申告として受け付ける
//   - analyzePr の --head(基底から読む判定): 作業ツリー(既定ブランチ)ではなく、取得した PR の先頭をデータとして読む
//   - analyzePr の --require-control-approval(3c): 統制の設定を変える PR は承認のレビューが無ければ落ち、本文の記名だけでも落ちる。
//     CONTROL_FILES に足した .github/actions/**・.github/gate-node-version と、新しいワークフローの追加も統制の設定の変更に数える
//   - 1名の体制の自己申告は、本人のアカウントのレビュー(意見のレビューでよい)を数値の識別子で照らして成立させる。本文の記名だけでは通さない
//   - PR の時点の判定と出荷の集約が、統制の設定を変えたファイルを同じ範囲で数える(controlTouchedBetween)
//   - 本人の回答の写し(docs/gates/ の様式): 帰属の確認者を置けない体制では自己申告の承認として受け、置ける体制では帰属の確認を要する。
//     出所の3項目が無い写し、人が書く欄の文が回答の原文に無い写し、対象の版が違う写しは数えない
//   - 出荷の証跡の集約(controlApprovalSummary): 承認の無い変更を欠落に数え、自己申告と規定を取り込む前の変更は欠落に数えない。
//     規定を取り込む前かは、基底ブランチの第1親の連鎖で gate-g5-base.yml を初めて足したコミットで決める(controlRuleBoundary。日付に依らない)
// GitHub へ問い合わせません。実際の GitHub 上での承認の振る舞い(別のアカウントの承認。実機の確認 E-7・E-13)は確かめていません。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzePr, decisionRecordFindings, CONTROL_FILES, controlTouchedOf, controlTouchedBetween, outsideEnforcementLayer } from './check-pr.mjs';
import { approvalByCorePaths } from './config.mjs';
import { answerCopyOf, controlApprovalBacking, introducedBacking, recordBacking, rowTargetOf, RECORD_COPY_GATES, soloMaintainer } from './material-attribution.mjs';
import { controlApprovalSummary, controlDirectChanges, controlDirectSummary, controlRuleBoundary, CONTROL_RULE_FILE } from './aggregate-evidence.mjs';

let failures = 0;
let n = 0;
const check = (name, ok, detail = '') => {
  n++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok ? '' : `\n       ${detail}`}`);
};

// 名簿(架空の人名)。鈴木 一郎が AI維持管理者の席の責任者
const UID = { yamada: 2001, suzuki: 2002, sato: 2003, bot: 2099 };
const acct = (login) => ({ login, id: UID[login] });
const people = [
  { id: 'p1', name: '山田 太郎', accounts: [acct('yamada')] },
  { id: 'p2', name: '鈴木 一郎', accounts: [acct('suzuki')] },
  { id: 'p3', name: '佐藤 花子', accounts: [acct('sato')] },
];
const seats = [
  { role: 'developer', accountable: '山田 太郎' },
  { role: 'ai-maintainer', accountable: '鈴木 一郎' },
];
const cfg = { configured: true, people, seats, changeLog: [] };
const HEAD = 'a'.repeat(40);
const review = (login, { state = 'APPROVED', commit = HEAD, id = UID[login], editedBy = null, body = '' } = {}) => ({
  id: Math.floor(Math.random() * 1e9),
  state,
  body,
  submitted_at: '2026-11-05T10:00:00Z',
  commit_id: commit,
  author_association: 'MEMBER',
  author: { login, id, is_bot: false },
  edited_by: editedBy,
});
const yamadaAuthor = { login: 'yamada', id: UID.yamada };

/** 統制の設定の変更の承認を、本人の回答の写しで残した様式 */
const copyRecord = (version, { judge = '鈴木 一郎', number = 1, result = '通過', confirmed = 'CI の設定の差分を読んで、止まる場面が残ることを確かめた', answer = 'CI の設定の差分を読んで、止まる場面が残ることを確かめた。通してよい', question = '統制の設定の変更を承認しますか' } = {}) =>
  [
    '# ゲート判定記録',
    '',
    '| 項目 | 値 |',
    '| --- | --- |',
    '| ゲート | 統制の設定の変更の承認 |',
    `| 対象 | PR #${number} / ${version.slice(0, 7)} |`,
    `| 判定者 | ${judge} |`,
    '| 判定日時 | 2026-11-05 10:00 |',
    `| 結果 | ${result} |`,
    '',
    '## 確認した項目',
    '',
    `- ${confirmed}`,
    '',
    '## 出所(本人の回答の写し)',
    '',
    ...(question ? [`質問の文: ${question}`] : []),
    `回答の原文: ${answer}`,
    `対象の版: ${version}`,
    '',
  ].join('\n');

// ---------------------------------------------------------------- controlApprovalBacking
{
  // IMPL-0456:ok
  const ok = controlApprovalBacking(cfg, { reviews: [review('suzuki')], author: yamadaAuthor, head: HEAD });
  check('AI維持管理者本人(数値の識別子)の先頭への承認のレビューで成立する', ok.backed && ok.how === 'review' && !ok.selfAttested, JSON.stringify(ok));
  // IMPL-0456:ng
  const none = controlApprovalBacking(cfg, { reviews: [], author: yamadaAuthor, head: HEAD });
  check('承認のレビューが無ければ成立しない', !none.backed && /本人の承認のレビュー/.test(none.why.join()), JSON.stringify(none));
  const other = controlApprovalBacking(cfg, { reviews: [review('sato')], author: yamadaAuthor, head: HEAD });
  check('AI維持管理者でない人の承認は数えない', !other.backed, JSON.stringify(other));
  const stale = controlApprovalBacking(cfg, { reviews: [review('suzuki', { commit: 'b'.repeat(40) })], author: yamadaAuthor, head: HEAD });
  check('先頭と違うコミットへの承認(失効)は数えない', !stale.backed && /失効/.test(stale.why.join()), JSON.stringify(stale));
  const wrongId = controlApprovalBacking(cfg, { reviews: [review('suzuki', { id: 9999 })], author: yamadaAuthor, head: HEAD });
  check('ログイン名が一致しても数値の識別子が違う書き手は数えない', !wrongId.backed, JSON.stringify(wrongId));
  const withdrawn = controlApprovalBacking(cfg, { reviews: [review('suzuki'), review('suzuki', { state: 'CHANGES_REQUESTED' })], author: yamadaAuthor, head: HEAD });
  check('承認の後に同じ人が変更要求を出したら数えない(最後の状態)', !withdrawn.backed, JSON.stringify(withdrawn));
  const edited = controlApprovalBacking(cfg, { reviews: [review('suzuki', { editedBy: 'yamada' })], author: yamadaAuthor, head: HEAD });
  check('書き手以外が本文を編集した承認は数えない', !edited.backed, JSON.stringify(edited));
  const noSeat = controlApprovalBacking({ ...cfg, seats: [{ role: 'developer', accountable: '山田 太郎' }] }, { reviews: [review('suzuki')], author: yamadaAuthor, head: HEAD });
  check('AI維持管理者の席が無い構成では成立しない', !noSeat.backed && /席の責任者が構成/.test(noSeat.why.join()), JSON.stringify(noSeat));
  // 作成者が席の責任者本人(本人は自分の PR を承認できない)
  const suzukiAuthor = { login: 'suzuki', id: UID.suzuki };
  const selfNoConf = controlApprovalBacking(cfg, { reviews: [], author: suzukiAuthor, head: HEAD });
  check('作成者が AI維持管理者本人で、名簿に別の人がいるのに確認の承認が無ければ成立しない', !selfNoConf.backed && /自分の PR を承認できない/.test(selfNoConf.why.join()), JSON.stringify(selfNoConf));
  const selfConf = controlApprovalBacking(cfg, { reviews: [review('sato')], author: suzukiAuthor, head: HEAD });
  check('作成者が AI維持管理者本人なら、別の名簿の人の承認で成立する(帰属の確認)', selfConf.backed && selfConf.how === 'author', JSON.stringify(selfConf));
  const alone = { configured: true, people: [people[1]], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }], changeLog: [] };
  // IMPL-0456:ng(1名の体制でも、本文の記名だけ・本人の操作の無い自己申告は数えない。突合 C-6、実機の確認 F-5)
  const selfNone = controlApprovalBacking(alone, { reviews: [], author: suzukiAuthor, head: HEAD });
  check('1名の体制でも、本人のアカウントのレビューが無ければ自己申告は成立しない(本文の記名だけでは通さない)', !selfNone.backed && /本文の記名だけでは数えない/.test(selfNone.why.join()), JSON.stringify(selfNone));
  const selfAlone = controlApprovalBacking(alone, { reviews: [review('suzuki', { state: 'COMMENTED', body: '承認します' })], author: suzukiAuthor, head: HEAD });
  check('1名の体制で、本人が PR の先頭に意見のレビューを出せば、自己申告として受け付ける(AR-3・C-6)', selfAlone.backed && selfAlone.selfAttested && selfAlone.how === 'self-attested' && selfAlone.review?.state === 'COMMENTED', JSON.stringify(selfAlone));
  const selfStale = controlApprovalBacking(alone, { reviews: [review('suzuki', { state: 'COMMENTED', commit: 'c'.repeat(40) })], author: suzukiAuthor, head: HEAD });
  check('1名の体制で、本人のレビューが PR の先頭でなければ自己申告は成立しない', !selfStale.backed, JSON.stringify(selfStale));
  const selfWrongId = controlApprovalBacking(alone, { reviews: [review('suzuki', { state: 'COMMENTED', id: 9999 })], author: suzukiAuthor, head: HEAD });
  check('1名の体制で、ログイン名だけが一致する(数値の識別子が違う)レビューは本人の操作に数えない', !selfWrongId.backed, JSON.stringify(selfWrongId));
  const botAuthor = controlApprovalBacking(cfg, { reviews: [review('suzuki')], author: { login: 'dependabot[bot]', id: 49699333 }, head: HEAD });
  check('依存の更新の bot の PR も、AI維持管理者本人の承認で成立する', botAuthor.backed, JSON.stringify(botAuthor));
}

{
  // 写しの形
  // IMPL-1142:ng(出所の3項目を欠く写し、人が書く欄の文が回答の原文に無い写しは満たさない)
  // IMPL-1142:ok
  check('写し: 出所の3項目があり、人が書く欄の文が回答の原文に含まれれば満たす', answerCopyOf(copyRecord(HEAD))?.ok === true && answerCopyOf(copyRecord(HEAD)).version === HEAD, JSON.stringify(answerCopyOf(copyRecord(HEAD))));
  check('写し: 出所の節が無い記録は写しとして読まない', answerCopyOf('## 確認した項目\n\n- 読んだ\n') === null);
  const added = answerCopyOf(copyRecord(HEAD, { confirmed: '影響が無いことも確かめた' }));
  check('写し: 人が書く欄に回答の原文に無い文があれば満たさない', added.ok === false && /回答の原文に含まれない/.test(added.problems.join()), JSON.stringify(added));
  const noQ = answerCopyOf(copyRecord(HEAD, { question: null }));
  check('写し: 質問の文が無ければ満たさない', noQ.ok === false && /質問の文/.test(noQ.problems.join()), JSON.stringify(noQ));

  // IMPL-1141:ng(帰属の確認者を置ける体制の写しだけ、形を満たさない写しは承認に数えない)
  // IMPL-1141:ok(置けない体制は自己申告、置ける体制は確認者の承認で受け、本人の操作を求めない)
  const rec = (text) => [{ file: 'docs/gates/control-pr1.md', text }];
  const alone = { ...cfg, people: [people[1]] };
  const back = (config, text, extra = {}) => controlApprovalBacking(config, { reviews: [], author: yamadaAuthor, head: HEAD, pr: 1, copies: rec(text), ...extra });
  const a = back(alone, copyRecord(HEAD));
  check('写し: 帰属の確認者を置けない体制では、自己申告の承認として受ける', a.backed && a.selfAttested === true && a.how === 'copy', JSON.stringify(a));
  const bad = back(alone, copyRecord(HEAD, { confirmed: '影響が無いことも確かめた' }));
  check('写し: 形を満たさない写しは承認に数えず、理由を出す', !bad.backed && /回答の原文に含まれない/.test(bad.why.join()), JSON.stringify(bad));
  const old = back(alone, copyRecord('b'.repeat(40)));
  check('写し: 対象の版が PR の先頭でない写しは数えない', !old.backed && /対象の版/.test(old.why.join()), JSON.stringify(old));
  check('写し: 別の PR を指す写しは数えない', !back(alone, copyRecord(HEAD, { number: 11 })).backed);
  check('写し: 結果が差し戻しの写しは承認に数えない', !back(alone, copyRecord(HEAD, { result: '差し戻し' })).backed);
  check('写し: 本人の変更要求のレビューがあれば、写しより優先する', !back(alone, copyRecord(HEAD), { reviews: [review('suzuki', { state: 'CHANGES_REQUESTED' })] }).backed);
  const c0 = back(cfg, copyRecord(HEAD));
  check('写し: 帰属の確認者を置ける体制では、写しだけでは承認に数えない', !c0.backed && /帰属の確認/.test(c0.why.join()), JSON.stringify(c0));
  const c1 = back(cfg, copyRecord(HEAD), { reviews: [review('sato')] });
  check('写し: 帰属の確認者を置ける体制では、確認者の承認があれば通り、本人の操作を求めない', c1.backed && !c1.selfAttested && c1.how === 'copy', JSON.stringify(c1));
  const c2 = back(cfg, copyRecord(HEAD), { introducedOf: () => ({ number: 9, author: 'suzuki', authorId: UID.suzuki, approvers: [acct('sato')], commitAuthors: [acct('suzuki')] }) });
  check('写し: 写しの記録を入れた PR の確認者の承認でも、帰属の確認になる', c2.backed && !c2.selfAttested, JSON.stringify(c2));

  // 作成者が AI維持管理者本人の PR: 本人の写しは受けず、席の責任者以外の名簿の人の写しを受ける
  const own = { author: { login: 'suzuki', id: UID.suzuki } };
  const byAuthor = { introducedOf: () => ({ number: 9, author: 'suzuki', authorId: UID.suzuki, approvers: [acct('sato')], commitAuthors: [acct('suzuki')] }) };
  const h1 = back(cfg, copyRecord(HEAD), { ...own, ...byAuthor });
  check('写し: 作成者が AI維持管理者本人なら、本人の写しは確認者の承認があっても数えない', !h1.backed && /席の責任者以外/.test(h1.why.join()), JSON.stringify(h1));
  const h2 = back(cfg, copyRecord(HEAD, { judge: '佐藤 花子' }), { ...own, ...byAuthor });
  check('写し: 作成者が AI維持管理者本人なら、席の責任者以外の名簿の人の写しを受ける', h2.backed && h2.how === 'copy' && !h2.selfAttested, JSON.stringify(h2));
  const h3 = back(cfg, copyRecord(HEAD, { judge: '佐藤 花子' }), own);
  check('写し: 席の責任者以外の写しも、帰属の確認が無ければ数えない', !h3.backed && /帰属の確認/.test(h3.why.join()), JSON.stringify(h3));
  const h4 = back(alone, copyRecord(HEAD), own);
  check('写し: 1名の体制では、作成者である本人の写しを自己申告として受ける', h4.backed && h4.selfAttested === true, JSON.stringify(h4));
  const h5 = back(cfg, copyRecord(HEAD, { judge: '佐藤 花子' }), byAuthor);
  check('写し: 作成者が席の責任者でなければ、判定者は席の責任者に限る', !h5.backed, JSON.stringify(h5));

  // 効力を持つ記録(停止の解除・SG の様式)の帰属。担い手の専用の名義が記録の PR を開いた場合
  const info = { number: 9, author: 'agent', authorId: UID.bot, approvers: [], commitAuthors: [acct('bot')] };
  const person = people[1];
  check('写し: 写しでない様式は、記名者の操作の無い PR では裏づけない', introducedBacking(alone, person, info, {}).backed === false);
  const e = introducedBacking(alone, person, info, { copy: answerCopyOf(copyRecord(HEAD)) });
  check('写し: 帰属の確認者を置けない体制では、写しの様式を自己申告として受ける', e.backed && e.selfAttested === true, JSON.stringify(e));
  check('写し: 帰属の確認者を置ける体制では、確認者の承認の無い写しの様式を裏づけない', introducedBacking(cfg, person, info, { copy: answerCopyOf(copyRecord(HEAD)) }).backed === false);
}

// ---------------------------------------------------------------- CONTROL_FILES
check('写しの照合が読む様式(templates/04-gate-record.md)の変更は、統制の設定の変更に数える', controlTouchedOf([{ path: 'templates/04-gate-record.md' }]).length === 1);
check('CONTROL_FILES に .github/actions/** と .github/gate-node-version がある', CONTROL_FILES.includes('.github/actions/**') && CONTROL_FILES.includes('.github/gate-node-version'), JSON.stringify(CONTROL_FILES));
check(
  'controlTouchedOf: 手元の action・Node の版・新しいワークフロー・名前の変更の元を数え、製品のコードは数えない',
  JSON.stringify(controlTouchedOf([{ path: '.github/actions/setup-stack/action.yml' }, { path: '.github/gate-node-version' }, { path: '.github/workflows/fake.yml' }, { path: 'src/x.js', from: 'scripts/gate/old.mjs' }, { path: 'src/a.js' }]).sort()) ===
    JSON.stringify(['.github/actions/setup-stack/action.yml', '.github/gate-node-version', '.github/workflows/fake.yml', 'scripts/gate/old.mjs'].sort())
);

// ---------------------------------------------------------------- analyzePr(--head と --require-control-approval)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-control-approval-'));
const git = (...args) => execFileSync('git', args, { cwd: TMP, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(TMP, rel)), { recursive: true });
  fs.writeFileSync(path.join(TMP, rel), typeof text === 'string' ? text : JSON.stringify(text, null, 2) + '\n');
};
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 'tester');
git('config', 'core.autocrlf', 'false');
write('process.config.json', { ...cfg, adapters: { stack: 'node' }, task: { maxChangedLines: 400, maxChangedFiles: 15 } });
write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\n');
write('.github/actions/setup-stack/action.yml', 'name: setup\n');
write('.github/gate-node-version', '22\n');
write('scripts/gate/check-pr.mjs', "export const CONTROL_FILES = ['.github/workflows/**'];\n");
write('src/a.js', 'export const a = 1;\n');
git('add', '-A');
git('commit', '-q', '-m', 'chore: base');

const RISK = '## リスク区分\n\nR3\n\n';
const NEG = '## 統制の設定の陰性の確認\n\n通した違反の場面: 必須の検査を外した PR を通した\n結果: 止まった\n確かめた者: 佐藤 花子\n\n';
const REMOVED = '## 統制の設定の陰性の確認\n\n結果: 外した\n外した検査: pr-rules\n止めていた場面: 陰性の確認の無い PR\n外した後に止めるもの: なし(止めないと決めた)\n受け入れた者: 鈴木 一郎\n\n';
const BODY = (extra = '') => `## 変更の概要\n\n説明\n\n## 作成を指示した者\n\n山田 太郎\n\n${RISK}${extra}## トレーラ\n\nSpec: setup\n`;
let k = 0;
/** PR のブランチを作り、既定ブランチへ戻ってから(作業ツリーは既定ブランチ)、取得した参照を head として判定する */
function pr(name, mutate, { body = BODY(NEG), reviews = [], author = 'yamada', copy = null, introduced = null } = {}) {
  k++;
  const branch = `pr-${k}`;
  git('switch', '-q', '-C', branch, 'main');
  mutate();
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', `change ${k}`);
  const head = git('rev-parse', 'HEAD').trim();
  git('switch', '-q', 'main');
  if (copy) {
    // 写しの記録を、記録を入れる PR の代わりに既定ブランチへ直接置く
    write(`docs/gates/control-pr${100 + k}.md`, copyRecord(head, { number: 100 + k, ...copy }));
    git('add', '-A');
    git('commit', '-q', '-m', `record ${k}`);
  }
  const prIn = { number: 100 + k, title: 'chore: x', body, author, authorId: UID[author] ?? null, reviews: reviews.map((r) => ({ ...r, commit_id: r.commit_id === HEAD ? head : r.commit_id })), head, hostingLookup: { prOfCommit: () => introduced } };
  return analyzePr({ root: TMP, base: 'main', pr: prIn, head: `refs/heads/${branch}`, requireControlApproval: true });
}
const hasErr = (r, re) => r.errors.some((e) => re.test(e));

{
  // 作業ツリーは既定ブランチのまま、取得した PR の先頭の差分を読む(ワークフローの定義の側は test-base-judge-workflow.mjs)
  const r = pr('PR の先頭の差分を読む', () => write('src/a.js', 'export const a = 2;\nexport const b = 3;\n'), { body: BODY() });
  check('--head: 作業ツリー(既定ブランチ)でなく、PR の先頭の差分を読む', r.size?.lines === 2 && r.size?.files === 1, JSON.stringify(r.size));
  check('--head: 作業ツリーは既定ブランチのまま(PR のファイルを取り出さない)', fs.readFileSync(path.join(TMP, 'src/a.js'), 'utf8') === 'export const a = 1;\n');
  // PR の側が判定のコードの一覧を空にしても、判定は PR の側のコードを使わず、統制の設定の変更として承認を求める(実機の確認 E-2 の経路)
  const r2 = pr('PR の側が CONTROL_FILES を空にする', () => write('scripts/gate/check-pr.mjs', 'export const CONTROL_FILES = [];\n'));
  check('PR の側が判定のコード(CONTROL_FILES)を空にしても、既定ブランチの判定のコードが統制の設定の変更として扱い、承認を求めて落ちる', hasErr(r2, /統制の設定の変更の承認/), JSON.stringify(r2.errors));
}
{
  // IMPL-0456:ng(強制層の変更を含む PR で、承認のレビューが無ければ落ちる)
  const r = pr('ワークフローを書き換え、承認なし', () => write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\njobs: {}\n'));
  check('強制層(ワークフロー)の変更を含む PR で、承認のレビューが無ければ落ちる', hasErr(r, /統制の設定の変更の承認/) && r.controlApproval?.backing?.backed === false, JSON.stringify(r.errors));
  const r2 = pr('本文の記名だけ', () => write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\njobs: {}\n'), { body: BODY(REMOVED) });
  check('本文の記名(受け入れた者: AI維持管理者)だけでは落ちる', hasErr(r2, /統制の設定の変更の承認/) && hasErr(r2, /本文の記名は承認に数えない/), JSON.stringify(r2.errors));
  const r3 = pr('承認あり', () => write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\njobs: {}\n'), { reviews: [review('suzuki')] });
  check('AI維持管理者本人の承認のレビューがあれば、承認の検査は通る', !hasErr(r3, /統制の設定の変更の承認/) && r3.controlApproval?.backing?.backed === true, JSON.stringify(r3.errors));
  const r4 = pr('手元の action', () => write('.github/actions/setup-stack/action.yml', 'name: setup\nruns: { using: composite, steps: [] }\n'));
  check('.github/actions/** の変更は統制の設定の変更に数える', hasErr(r4, /統制の設定の変更の承認/) && r4.controlApproval.changed.includes('.github/actions/setup-stack/action.yml'), JSON.stringify(r4.controlApproval));
  const r5 = pr('Node の版', () => write('.github/gate-node-version', '20\n'));
  check('.github/gate-node-version の変更は統制の設定の変更に数える', hasErr(r5, /統制の設定の変更の承認/) && r5.controlApproval.changed.includes('.github/gate-node-version'), JSON.stringify(r5.controlApproval));
  const r6 = pr('同じ名前のジョブを足す新しいワークフロー', () => write('.github/workflows/fake.yml', 'name: fake\non: pull_request\njobs:\n  gate-g5-base:\n    runs-on: ubuntu-latest\n    steps: [{ run: exit 0 }]\n'), { body: BODY() });
  check('基底に無いワークフローの追加も統制の設定の変更に数え、承認を求める', hasErr(r6, /統制の設定の変更の承認/), JSON.stringify(r6.errors));
  const r7 = pr('統制の設定に触れない', () => write('src/a.js', 'export const a = 5;\n'), { body: BODY() });
  check('統制の設定に触れない PR には承認を求めない', !hasErr(r7, /統制の設定の変更の承認/) && r7.controlApproval?.changed.length === 0, JSON.stringify(r7.errors));
}
{
  // 確認者を置ける体制: 写しの記録を入れた PR の確認者の承認で通る。確認者の承認が無ければ落ちる
  const change = (name) => () => write('.github/workflows/gate-g5.yml', `name: gate-g5\non: pull_request\njobs: { ${name}: {} }\n`);
  const recordPr = (approvers) => ({ number: 9, author: 'suzuki', authorId: UID.suzuki, approvers, commitAuthors: [acct('suzuki')] });
  const none = pr('確認者を置ける体制・写しだけ', change('k1'), { copy: {}, introduced: recordPr([]) });
  check('確認者を置ける体制: 帰属の確認の無い写しは承認に数えない', hasErr(none, /統制の設定の変更の承認.*帰属の確認/), JSON.stringify(none.errors));
  const ok = pr('確認者を置ける体制・写しと確認者', change('k2'), { copy: {}, introduced: recordPr([acct('sato')]) });
  check('確認者を置ける体制: 写しの記録を入れた PR の確認者の承認で通り、記名者本人の操作を求めない', !hasErr(ok, /統制の設定の変更の承認/) && ok.controlApproval?.backing?.how === 'copy' && !ok.controlApproval.backing.selfAttested, JSON.stringify(ok.errors));
}
{
  // 指示資産の変更の承認(標準 第3章 3.11.5)
  // 規則の前の版(既定ブランチの判定のコードが指示資産の承認を持たない)では、指示資産の変更を数えない(遡って欠けにしない)
  const before = pr('規則の前の版で CLAUDE.md を変える', () => write('CLAUDE.md', '# 規約\n'), { body: BODY() });
  check('既定ブランチの判定のコードに指示資産の規則が無い版では、指示資産の変更に承認を求めない', !hasErr(before, /統制の設定の変更の承認/), JSON.stringify(before.errors));
  git('switch', '-q', 'main');
  write('scripts/gate/check-pr.mjs', "export const CONTROL_FILES = ['.github/workflows/**'];\nexport const INSTRUCTION_ASSET_FILES = ['CLAUDE.md'];\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: instruction asset rule');
  // IMPL-0227:ng(指示資産・外部ツールの一覧を変える PR で、AI維持管理者本人の承認が無ければ落ちる)
  const a = pr('CLAUDE.md を変え、承認なし', () => write('CLAUDE.md', '# 規約\n\n- 規則を足す\n'), { body: BODY() });
  check('指示資産(CLAUDE.md)の変更に、承認のレビューが無ければ落ちる', hasErr(a, /統制の設定の変更の承認/) && a.controlApproval?.changed.includes('CLAUDE.md'), JSON.stringify(a.errors));
  const b = pr('スキルを足し、承認なし', () => write('.claude/skills/x/SKILL.md', '---\nname: x\n---\n'), { body: BODY() });
  check('指示資産(.claude/skills/)の追加に、承認のレビューが無ければ落ちる', hasErr(b, /統制の設定の変更の承認/), JSON.stringify(b.errors));
  const c = pr('.mcp.json を足し、承認なし', () => write('.mcp.json', '{ "mcpServers": { "x": { "command": "npx" } } }\n'));
  check('外部ツールの一覧(.mcp.json)の追加に、承認のレビューが無ければ落ちる', hasErr(c, /統制の設定の変更の承認/) && c.controlApproval?.changed.includes('.mcp.json'), JSON.stringify(c.errors));
  // .mcp.json は承認の対象だが、陰性の確認は求めない(突合 X-3)
  const c2 = pr('.mcp.json を足し、承認あり', () => write('.mcp.json', '{ "mcpServers": { "y": { "command": "npx" } } }\n'), { body: BODY(), reviews: [review('suzuki')] });
  check('外部ツールの一覧(.mcp.json)は、承認があれば通り、陰性の確認を求めない', !hasErr(c2, /統制の設定の変更の承認/) && !hasErr(c2, /陰性の確認/), JSON.stringify(c2.errors));
  // IMPL-0227:ok(AI維持管理者本人の承認があれば通り、指示資産だけの変更には陰性の確認を求めない)
  const d = pr('CLAUDE.md を変え、承認あり', () => write('CLAUDE.md', '# 規約\n\n- 規則を足す\n'), { body: BODY(), reviews: [review('suzuki')] });
  check('指示資産の変更に AI維持管理者本人の承認があれば通り、陰性の確認を求めない', !hasErr(d, /統制の設定の変更の承認/) && !hasErr(d, /陰性の確認/), JSON.stringify(d.errors));
  check('controlTouchedOf: 大文字と小文字を変えた指示資産と、下位の .claude/skills/・output-styles/ も数える', JSON.stringify(controlTouchedOf([{ path: 'claude.md' }, { path: 'pkg/.Claude/Skills/x/SKILL.md' }, { path: '.claude/output-styles/a.md' }]).sort()) === JSON.stringify(['.claude/output-styles/a.md', 'claude.md', 'pkg/.Claude/Skills/x/SKILL.md']));
  check('controlTouchedOf: 下位の CLAUDE.md・AGENTS.md を数え、文書の *.md は数えない', JSON.stringify(controlTouchedOf([{ path: 'pkg/CLAUDE.md' }, { path: 'AGENTS.md' }, { path: 'docs/design.md' }]).sort()) === JSON.stringify(['AGENTS.md', 'pkg/CLAUDE.md']));
}
{
  // --require-control-approval を渡さない(gate-g5.yml の pr-rules)ときは、承認を照らさない(PR の側で動く判定は同じ PR で外せるため)
  k++;
  git('switch', '-q', '-C', `pr-${k}`, 'main');
  write('.github/workflows/gate-g5.yml', 'name: gate-g5\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  const r = analyzePr({ root: TMP, base: 'main', pr: { number: 900, title: 'x', body: BODY(NEG), author: 'yamada', authorId: UID.yamada, reviews: [], hostingLookup: { prOfCommit: () => null } } });
  git('switch', '-q', 'main');
  check('PR の側で動く判定(--require-control-approval なし)は承認を照らさない', !r.controlApproval && !hasErr(r, /統制の設定の変更の承認/), JSON.stringify(r.errors));
}

{
  // 2つの照合の範囲の一致(突合 C-4): アダプタの thresholdFiles、process.config.json の閾値の鍵、名前の変更の元を、PR の時点の判定と
  // 出荷の集約(controlTouchedBetween)が同じに数える
  git('switch', '-q', 'main');
  write('adapters/node.json', { thresholdFiles: ['vitest.config.js'] });
  write('vitest.config.js', 'export default {};\n');
  write('scripts/gate/old.mjs', '// old\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: adapter');
  const r = pr('範囲の一致', () => {
    write('vitest.config.js', 'export default { coverage: {} };\n');
    git('mv', 'scripts/gate/old.mjs', 'src/moved.mjs');
    const c = JSON.parse(fs.readFileSync(path.join(TMP, 'process.config.json'), 'utf8'));
    write('process.config.json', { ...c, task: { ...c.task, maxChangedLines: 800 } });
  });
  const between = controlTouchedBetween((a) => {
    try {
      return git(...a);
    } catch {
      return null;
    }
  }, 'main', `pr-${k}`).sort();
  const atPr = [...(r.controlApproval?.changed ?? [])].sort();
  check('範囲: アダプタの閾値・構成の閾値・名前の変更の元を、PR の時点の判定と出荷の集約が同じに数える', JSON.stringify(atPr) === JSON.stringify(between) && ['vitest.config.js', 'scripts/gate/old.mjs', 'process.config.json'].every((f) => between.includes(f)), `${JSON.stringify(atPr)} / ${JSON.stringify(between)}`);
}
{
  // 1名の体制の PR の時点の判定(突合 C-6、実機の確認 F-5): 本文の記名だけでは通さず、本人の意見のレビューで自己申告として通す
  git('switch', '-q', 'main');
  const c = JSON.parse(fs.readFileSync(path.join(TMP, 'process.config.json'), 'utf8'));
  write('process.config.json', { ...c, people: [people[1]], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }] });
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: alone');
  const r1 = pr('1名の体制・本文の記名だけ', () => write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\njobs: { x: {} }\n'), { body: BODY(REMOVED), author: 'suzuki' });
  check('1名の体制: 本文の記名(受け入れた者)だけでは gate-g5-base の承認の検査を通さない', hasErr(r1, /統制の設定の変更の承認/) && hasErr(r1, /本文の記名だけでは数えない/), JSON.stringify(r1.errors));
  const r2 = pr('1名の体制・本人の意見のレビュー', () => write('.github/workflows/gate-g5.yml', 'name: gate-g5\non: pull_request\njobs: { y: {} }\n'), { author: 'suzuki', reviews: [review('suzuki', { state: 'COMMENTED' })] });
  check('1名の体制: 本人のアカウントの意見のレビュー(PR の先頭)で、自己申告として通す', !hasErr(r2, /統制の設定の変更の承認/) && r2.controlApproval?.backing?.selfAttested === true, JSON.stringify(r2.errors));
}

{
  // 1名の体制: 本人の回答の写し(既定ブランチの様式)を、レビューの操作なしで承認として受ける
  const change = (name) => () => write('.github/workflows/gate-g5.yml', `name: gate-g5\non: pull_request\njobs: { ${name}: {} }\n`);
  const ok = pr('1名の体制・本人の回答の写し', change('c1'), { author: 'suzuki', copy: {} });
  check('1名の体制: 本人の回答の写しを自己申告として受け、レビューを求めない', !hasErr(ok, /統制の設定の変更の承認/) && ok.controlApproval?.backing?.how === 'copy' && ok.controlApproval.backing.selfAttested === true, JSON.stringify(ok.errors));
  const ng = pr('1名の体制・形を満たさない写し', change('c2'), { author: 'suzuki', copy: { confirmed: '影響が無いことも確かめた' } });
  check('1名の体制: 形を満たさない写しは承認に数えず、理由を出して落ちる', hasErr(ng, /統制の設定の変更の承認.*回答の原文に含まれない/), JSON.stringify(ng.errors));
}

// ---------------------------------------------------------------- 出荷の証跡の集約(controlApprovalSummary)
{
  const p = (number, { files = ['.github/workflows/gate-g5.yml'], reviews = [], author = 'yamada', parentConfigured = true, before = false } = {}) => ({
    number,
    control: { files, parentConfigured },
    before,
    material: { reviews, head: HEAD, author, authorId: UID[author] ?? null },
  });
  const beforeRuleOf = (x) => x.before;
  // IMPL-0457:ng
  const s = controlApprovalSummary([p(1), p(2, { reviews: [review('suzuki')] }), p(3, { files: [] }), p(4, { before: true }), p(5, { parentConfigured: false })], cfg, { beforeRuleOf });
  check('集約: 統制の設定を変えた変更に承認が無ければ欠落に数える', s.missing.map((x) => x.pr).join() === '1' && s.gaps.length === 1 && /PR #1/.test(s.gaps[0]), JSON.stringify(s.gaps));
  // IMPL-0457:ok
  check('集約: 承認のレビューがある変更は欠落に数えない', s.review === 1 && !s.missing.some((x) => x.pr === 2));
  check('集約: 規定を取り込む前の変更は欠落に数えず、別に数える', s.beforeRule.map((x) => x.pr).join() === '4');
  check('集約: 統制の設定に触れない変更と、マージの前の構成が未設定の変更は数えない', s.changes.length === 3);
  const alone = { configured: true, people: [people[1]], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }] };
  const s2 = controlApprovalSummary([p(7, { author: 'suzuki', reviews: [review('suzuki', { state: 'COMMENTED' })] })], alone);
  check('集約: 1名の体制の自己申告(本人の意見のレビューあり)は欠落に数えず、件数を出す', s2.selfAttested === 1 && !s2.gaps.length, JSON.stringify(s2));
  const s3 = controlApprovalSummary([p(8, { author: 'suzuki' })], alone, { copies: [{ file: 'docs/gates/control-pr8.md', text: copyRecord(HEAD, { number: 8 }) }] });
  check('集約: 本人の回答の写しは欠落に数えず、自己申告と写しの件数に出す', s3.selfAttested === 1 && s3.copy === 1 && !s3.gaps.length, JSON.stringify(s3));
  const s2b = controlApprovalSummary([p(9, { author: 'suzuki' })], alone);
  check('集約: 1名の体制でも、本人の操作の無い変更は欠落に数える', s2b.missing.length === 1 && s2b.gaps.length === 1, JSON.stringify(s2b));
}
{
  const d = controlDirectChanges([{ commit: 'aaaa1111', controlFiles: ['.github/workflows/gate-g5.yml'] }, { commit: 'bbbb2222', controlFiles: [] }, { commit: 'cccc3333' }]);
  check('集約: PR を経ずに統制の設定へ触れたコミットを一覧に出す(承認の照合の対象外。欠落に数えない)', d.length === 1 && d[0].commit === 'aaaa1111' && d[0].files[0] === '.github/workflows/gate-g5.yml', JSON.stringify(d));
}
{
  // 強制層の範囲。否定の形(強制層の外の一覧にだけ当たるものを除く)なので、アダプタが足した閾値のファイルは強制層に残る
  const out = ['CLAUDE.md', 'docs/CLAUDE.md', '.claude/skills/x/SKILL.md', '.claude/rules/r.md', '.github/ai-review/prompt.md'];
  const inn = ['.github/workflows/ci.yml', '.mcp.json', 'scripts/gate/check-pr.mjs', '.claude/settings.json', '.claude/hooks/guard-bash.mjs', 'adapters/node.json', '.githooks/commit-msg', 'CODEOWNERS', 'process.config.json', 'eslint.config.js', 'pyproject.toml'];
  check('強制層の範囲: 指示資産・AI レビューの指示は強制層の外に数える', out.every((f) => outsideEnforcementLayer(f)), out.filter((f) => !outsideEnforcementLayer(f)).join());
  check('強制層の範囲: ワークフロー・外部ツールの一覧(.mcp.json)・検査のスクリプト・権限とフック・アダプタ・構成・閾値のファイルは強制層に数える', inn.every((f) => !outsideEnforcementLayer(f)), inn.filter((f) => outsideEnforcementLayer(f)).join());
}
{
  const alone = { configured: true, people: [people[1]], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }] };
  check('1名の体制の判定: 席の責任者のほかに名簿の人がいなければ、その人を返す', soloMaintainer(alone)?.id === 'p2');
  check('1名の体制の判定: 名簿に別の人がいれば 1 名ではない', soloMaintainer(cfg) === null);
  check('1名の体制の判定: 席の責任者を名簿の人へ対応づけられなければ 1 名とみなさない(2名以上の扱いへ倒す)', soloMaintainer({ ...alone, seats: [{ role: 'ai-maintainer', accountable: '不明 太郎' }] }) === null && soloMaintainer({ people: [people[1]], seats: [] }) === null);
}
{
  // PR を経ない統制の設定の変更(controlDirectSummary)。matchException は、台帳の例外承認の対応づけの代わり(opts.relaxAuthor を見る)
  const WF = '.github/workflows/ci.yml';
  const dc = (commit, files, hash = commit.padEnd(40, '0')) => ({ commit, hash, controlFiles: files });
  const alone = { configured: true, people: [people[1]], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }] };
  const none = () => ({ matched: [], rejected: ['D-001: 承認した者が、作成を指示した者である'] });
  const onlyRelaxed = (d, opts) => (opts.relaxAuthor ? { matched: ['docs/debt-ledger.md D-001'], rejected: [] } : { matched: [], rejected: ['D-001: 承認した者が、作成を指示した者である'] });
  const always = () => ({ matched: ['docs/debt-ledger.md D-002'], rejected: [] });

  // IMPL-1127:ng(違反側。強制層の設定を PR を経ずに変え、例外承認も無いコミットは欠落)
  const s1 = controlDirectSummary([dc('aaaa1111', [WF])], cfg, { matchException: none });
  check('直接のコミット: 強制層の設定を変え、承認も例外も無ければ欠落に数える', s1.missing.join() === 'aaaa1111' && s1.gaps.length === 1 && /コミット aaaa1111/.test(s1.gaps[0]) && /例外/.test(s1.gaps[0]), JSON.stringify(s1));
  check('直接のコミット: 欠落の文は、PR で入れる道と対応づけなかった例外の行の理由を示す', /PR で入れ/.test(s1.gaps[0]) && /D-001: 承認した者が、作成を指示した者である/.test(s1.gaps[0]), s1.gaps[0]);
  // IMPL-1127:ok(適合側。強制層の外だけの変更は欠落にしない)
  const s2 = controlDirectSummary([dc('bbbb2222', ['CLAUDE.md', '.claude/skills/x/SKILL.md', '.github/ai-review/p.md'])], cfg, { matchException: none });
  check('直接のコミット: 強制層の外(指示資産・AI レビューの指示)だけなら欠落に数えず、件数と一覧に残す', s2.gaps.length === 0 && s2.missing.length === 0 && s2.items.length === 1 && s2.items[0].layer === 'guidance', JSON.stringify(s2));
  const s2m = controlDirectSummary([dc('bbbb2223', ['.mcp.json'])], cfg, { matchException: none });
  check('直接のコミット: 外部ツールの一覧(.mcp.json)の変更は承認の無い変更として欠落に数え、文にそのファイルを挙げる', s2m.missing.join() === 'bbbb2223' && s2m.gaps.length === 1 && /\.mcp\.json/.test(s2m.gaps[0]) && s2m.items[0].layer === 'enforcement', JSON.stringify(s2m));
  const s2n = controlDirectSummary([dc('bbbb2224', ['.mcp.json'])], cfg, { matchException: always });
  check('直接のコミット: 外部ツールの一覧の変更も、条件を満たす例外承認が対応づけば欠落に数えない', s2n.gaps.length === 0 && s2n.excepted.length === 1, JSON.stringify(s2n));
  const s3 = controlDirectSummary([dc('cccc3333', ['CLAUDE.md', WF, 'adapters/node.json'])], cfg, { matchException: none });
  check('直接のコミット: 強制層と指示資産を同時に変えたら欠落に数え、文には強制層のファイルだけを挙げる', s3.gaps.length === 1 && /ci\.yml/.test(s3.gaps[0]) && !/CLAUDE\.md/.test(s3.gaps[0]), s3.gaps[0]);
  const s4 = controlDirectSummary([dc('dddd4444', []), dc('eeee5555', undefined)], cfg, { matchException: none });
  check('直接のコミット: 統制の設定に触れないコミットは一覧にも欠落にも出ない', s4.items.length === 0 && s4.gaps.length === 0);
  const s5 = controlDirectSummary([dc('ffff6666', [WF])], cfg, { matchException: always });
  check('直接のコミット: 2名以上でも、条件を満たす例外承認(別の人の承認)が対応づけば欠落に数えず、例外として載せる', s5.gaps.length === 0 && s5.excepted.join() === 'docs/debt-ledger.md D-002' && s5.exceptedSelf === 0 && s5.items[0].disposition === 'exception', JSON.stringify(s5));
  const s6 = controlDirectSummary([dc('aaaa7777', [WF])], cfg, { matchException: onlyRelaxed });
  check('直接のコミット: 2名以上では、承認した者が作成を指示した者と同じ例外を対応づけない(条件4 を掛ける)', s6.gaps.length === 1 && s6.exceptedSelf === 0 && s6.excepted.length === 0, JSON.stringify(s6));
  const s7 = controlDirectSummary([dc('bbbb8888', [WF])], alone, { matchException: onlyRelaxed });
  check('直接のコミット: 1名の体制では、条件4 を外して例外を対応づけ、欠落に数えず、自己申告の内訳として数える', s7.gaps.length === 0 && s7.exceptedSelf === 1 && s7.excepted.length === 1, JSON.stringify(s7));
  const s8 = controlDirectSummary([dc('cccc9999', [WF])], alone, { matchException: none });
  check('直接のコミット: 1名の体制でも、条件1〜3 を満たす例外が無ければ(matchException が対応づけない)欠落に数える', s8.gaps.length === 1 && s8.exceptedSelf === 0 && /本人の承認でよい/.test(s8.gaps[0]), JSON.stringify(s8));
  const s9 = controlDirectSummary([dc('dddd0000', [WF])], alone, { matchException: always });
  check('直接のコミット: 1名の体制でも、条件4 を外さずに対応づいた例外は自己申告の内訳に数えない', s9.gaps.length === 0 && s9.exceptedSelf === 0 && s9.excepted.length === 1, JSON.stringify(s9));
  const s10 = controlDirectSummary([dc('eeee1010', [WF])], cfg, { beforeRuleOf: () => true, matchException: none });
  check('直接のコミット: 規定を取り込む前の変更は欠落に数えず、別に数える', s10.gaps.length === 0 && s10.beforeRule.join() === 'eeee1010' && s10.items[0].disposition === 'before-rule', JSON.stringify(s10));
}
{
  // 規定を取り込んだ境(議長の裁定 J-5、突合 C-2): 基底ブランチの第1親の連鎖で gate-g5-base.yml を初めて足したコミット。日付に依らない
  const T2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-control-boundary-'));
  const g2 = (...a) => execFileSync('git', a, { cwd: T2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const g2n = (a) => {
    try {
      return g2(...a);
    } catch {
      return null;
    }
  };
  const w2 = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(T2, rel)), { recursive: true });
    fs.writeFileSync(path.join(T2, rel), text);
  };
  g2('init', '-q', '-b', 'main');
  g2('config', 'user.email', 't@example.com');
  g2('config', 'user.name', 'tester');
  const commit = (msg, date) => {
    g2('add', '-A');
    execFileSync('git', ['commit', '-q', '-m', msg], { cwd: T2, env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } });
    return g2('rev-parse', 'HEAD').trim();
  };
  w2('a.txt', '1\n');
  const before = commit('before', '2026-09-01T00:00:00Z');
  const none = controlRuleBoundary(g2n, 'HEAD');
  check('境: gate-g5-base.yml を一度も取り込んでいない構成は、すべて規定の前', none.boundary === null && none.beforeRule(before) === true);
  w2(CONTROL_RULE_FILE, 'name: gate-g5-base\n');
  const intro = commit('introduce', '2026-09-02T00:00:00Z');
  w2('a.txt', '2\n');
  // 日付を規定の前へ偽った後のコミット(第1親の連鎖の順で決まり、日付に依らない)
  const after = commit('after-with-old-date', '2020-01-01T00:00:00Z');
  const b = controlRuleBoundary(g2n, 'HEAD');
  check('境: 取り込んだコミット以前は規定の前、後は規定の後(コミットの日付を偽っても後)', b.boundary === intro && b.beforeRule(before) === true && b.beforeRule(intro) === true && b.beforeRule(after) === false, JSON.stringify({ boundary: b.boundary }));
  check('境: 連鎖に無いコミットは規定の後に数える', b.beforeRule('0'.repeat(40)) === false);
  // 適用の開始の前の直接のコミットは欠落に数えず、後は数える(PR と同じ境の関数で決める)
  const dcs = [before, intro, after].map((h, i) => ({ commit: h.slice(0, 8), hash: h, controlFiles: ['.github/workflows/ci.yml'], i }));
  const sum = controlDirectSummary(dcs, cfg, { beforeRuleOf: (d) => b.beforeRule(d.hash) });
  check('直接のコミット: 適用の開始(境)より前のコミットは欠落に数えず、後のコミットは数える', sum.beforeRule.length === 2 && sum.missing.join() === after.slice(0, 8) && sum.gaps.length === 1, JSON.stringify(sum));
  fs.rmSync(T2, { recursive: true, force: true });
}

// ---------------------------------------------------------------- 承認をコア機能のパスにだけ掛ける構成(事業ステージ S1。標準 第8章 軸B)
{
  const SUM = (t) => `挙動要約: ${t}`;
  const people3 = [...people, { id: 'p4', name: '高橋 次郎', accounts: [{ login: 'takahashi', id: 2004 }] }];
  UID.takahashi = 2004;
  const baseCfg = (over = {}) => ({
    configured: true,
    people: people3,
    seats,
    changeLog: [],
    answers: { 'q-criticality': 'cl0', 'q-quality': 'quality-standard' },
    gates: { g6: { state: 'required', params: { scope: 'core-only' } } },
    review: { requiredApprovals: 0, reviewerCount: 1 },
    delegation: { protectedPaths: ['src/core/**'] },
    adapters: { stack: 'node' },
    task: { maxChangedLines: 400, maxChangedFiles: 15 },
    ...over,
  });
  // 構成の判定(承認をパスで掛けるのは、S1・CL0・標準以上の品質・承認者 1 名・必須の承認数 0 のときだけ)
  check('承認をコア機能のパスで掛ける構成の判定: S1 の構成だけが真', approvalByCorePaths(baseCfg()) === true);
  check('S2(範囲を限らない・必須の承認数 1)は偽', approvalByCorePaths(baseCfg({ gates: { g6: { state: 'required', params: {} } }, review: { requiredApprovals: 1, reviewerCount: 1 } })) === false);
  check('必須の承認数が 1 の構成は、範囲が core-only でも偽(現行どおり全 PR に承認数を強制する)', approvalByCorePaths(baseCfg({ review: { requiredApprovals: 1, reviewerCount: 1 } })) === false);
  check('安全重要度が未記入の構成は偽(CL0 とみなさない。緩めない側)', (() => { const c = baseCfg(); delete c.answers['q-criticality']; return approvalByCorePaths(c) === false; })());
  check('CL1 以上は偽', ['cl1', 'cl2', 'cl3'].every((c) => approvalByCorePaths(baseCfg({ answers: { 'q-criticality': c, 'q-quality': 'quality-standard' } })) === false));
  check('規制業・承認者 2 名は偽', approvalByCorePaths(baseCfg({ answers: { 'q-criticality': 'cl0', 'q-quality': 'quality-regulated' } })) === false && approvalByCorePaths(baseCfg({ review: { requiredApprovals: 0, reviewerCount: 2 } })) === false);
  check('G-6 が未達・簡略の構成は偽', approvalByCorePaths(baseCfg({ gates: { g6: { state: 'unmet', params: { scope: 'core-only' } } } })) === false);

  const T3 = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-core-approval-'));
  const g3 = (...args) => execFileSync('git', args, { cwd: T3, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w3 = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(T3, rel)), { recursive: true });
    fs.writeFileSync(path.join(T3, rel), typeof text === 'string' ? text : JSON.stringify(text, null, 2) + '\n');
  };
  g3('init', '-q', '-b', 'main');
  g3('config', 'user.email', 't@example.com');
  g3('config', 'user.name', 'tester');
  g3('config', 'core.autocrlf', 'false');
  w3('src/core/pay.js', 'export const pay = 1;\n');
  w3('src/ui/page.js', 'export const page = 1;\n');
  g3('add', '-A');
  g3('commit', '-q', '-m', 'chore: base');
  let k3 = 0;
  /** 構成を既定ブランチへ置き直し、PR(src/core または src/ui を変える)を判定する */
  function run(config, file, { reviews = [], base = true } = {}) {
    g3('switch', '-q', 'main');
    w3('process.config.json', config);
    g3('add', '-A');
    g3('commit', '-q', '--allow-empty', '-m', `config ${k3}`);
    k3++;
    g3('switch', '-q', '-C', `c-${k3}`, 'main');
    w3(file, `export const v = ${k3};\n`);
    g3('add', '-A');
    g3('commit', '-q', '-m', `change ${k3}`);
    const head = g3('rev-parse', 'HEAD').trim();
    g3('switch', '-q', 'main');
    const prIn = { number: 300 + k3, title: 'feat: x', body: BODY(), author: 'yamada', authorId: UID.yamada, reviews, head, hostingLookup: { prOfCommit: () => null } };
    return analyzePr({ root: T3, base: 'main', pr: prIn, head: `refs/heads/c-${k3}`, requireControlApproval: base });
  }
  const CORE = 'src/core/pay.js';
  const UI = 'src/ui/page.js';
  const approve = (login, text) => ({ ...review(login, { body: SUM(text) }) });
  const sato = approve('sato', '差分を読み、支払いの丸めの分岐を自分で確かめた');
  const takahashi = approve('takahashi', '失効した決済の再試行の画面へ進むことを手元で確かめた');
  const ERR = /コア機能に触れる変更の承認/;

  const ui = run(baseCfg(), UI);
  check('S1: コア機能に触れない PR は、承認が無くても、承認の検査では止まらない', !hasErr(ui, ERR), JSON.stringify(ui.errors));
  check('S1: コア機能に触れない PR は、承認を求めない旨を出す', ui.notices.some((m) => /コア機能に触れない変更のため、取り込む前の承認は求めない/.test(m)), JSON.stringify(ui.notices));
  const core0 = run(baseCfg(), CORE);
  check('S1: コア機能に触れる PR は、承認が無ければ落ちる(承認の数は 1 名)', hasErr(core0, ERR) && /要求 1 名/.test(core0.errors.join()) && /gate-g5-base/.test(core0.errors.join()), JSON.stringify(core0.errors));
  const core1 = run(baseCfg(), CORE, { reviews: [sato] });
  check('S1: コア機能に触れる PR は、作成を指示した者と別の人の承認(挙動要約つき)があれば、承認の後の再実行で通る', !hasErr(core1, ERR), JSON.stringify(core1.errors));
  const coreSelf = run(baseCfg(), CORE, { reviews: [approve('yamada', '自分の変更を自分で確かめた')] });
  check('S1: コア機能に触れる PR は、作成を指示した者本人の承認では通らない', hasErr(coreSelf, ERR), JSON.stringify(coreSelf.errors));
  const coreNoSummary = run(baseCfg(), CORE, { reviews: [review('sato', { body: 'LGTM' })] });
  check('S1: コア機能に触れる PR は、挙動要約の無い承認では通らない', hasErr(coreNoSummary, ERR), JSON.stringify(coreNoSummary.errors));
  const coreWithdrawn = run(baseCfg(), CORE, { reviews: [sato, review('sato', { state: 'CHANGES_REQUESTED', body: '基準 3 / 期限 2026-12-01' })] });
  check('S1: 承認の後に同じ人が変更を要求したら、通らない', hasErr(coreWithdrawn, ERR), JSON.stringify(coreWithdrawn.errors));
  const coreRule = run(baseCfg(), CORE, { base: false });
  check('S1: PR の側で動く判定(--require-control-approval なし)は、承認を合否にしない(警告で出す)', !hasErr(coreRule, ERR) && coreRule.warnings.some((m) => /G-6 の承認者 0 名 \/ 要求 1 名/.test(m)), JSON.stringify([coreRule.errors, coreRule.warnings]));

  // 未宣言のコア機能のパスは、全 PR に承認を求める側へ倒す
  const undeclared = baseCfg();
  delete undeclared.delegation;
  const und = run(undeclared, UI);
  check('S1: コア機能のパスが未宣言なら、コア機能に触れない PR にも承認を求める(落ちる)', hasErr(und, ERR) && /コア機能のパスが未宣言/.test(und.errors.join()), JSON.stringify(und.errors));
  const und2 = run(undeclared, UI, { reviews: [sato] });
  check('S1: コア機能のパスが未宣言でも、承認があれば通る', !hasErr(und2, ERR), JSON.stringify(und2.errors));
  const nw = run(baseCfg({ delegation: { protectedPaths: ['nowhere/**'] } }), UI);
  check('S1: 宣言したパスが追跡中のファイルに 1 件も当たらなければ、未宣言として全 PR に承認を求める', hasErr(nw, ERR), JSON.stringify(nw.errors));

  // 品質「高」: コア機能の承認は 2 名
  const high = baseCfg({ answers: { 'q-criticality': 'cl0', 'q-quality': 'quality-high' }, gates: { g6: { state: 'required', params: { scope: 'core-only', coreReviewerCount: 2 } } } });
  const h1 = run(high, CORE, { reviews: [sato] });
  check('S1・品質「高」: コア機能に触れる PR は、承認 1 名では落ちる(要求 2 名)', hasErr(h1, ERR) && /要求 2 名/.test(h1.errors.join()), JSON.stringify(h1.errors));
  const h2 = run(high, CORE, { reviews: [sato, takahashi] });
  check('S1・品質「高」: コア機能に触れる PR は、承認 2 名で通る', !hasErr(h2, ERR), JSON.stringify(h2.errors));
  const h3 = run(high, UI);
  check('S1・品質「高」: コア機能に触れない PR は、承認を求めない(要求 0 名)', !hasErr(h3, ERR) && h3.approvers.required === 0, JSON.stringify([h3.errors, h3.approvers]));
  const hUnd = { ...high };
  delete hUnd.delegation;
  const h5 = run(hUnd, UI, { reviews: [sato] });
  check('S1・品質「高」: パスが未宣言なら全 PR にコア機能の人数(2 名)を求める', hasErr(h5, ERR) && /要求 2 名/.test(h5.errors.join()), JSON.stringify(h5.errors));

  // S2・CL1 以上・規制業は変えない(この規則を掛けない)
  const s2 = baseCfg({ gates: { g6: { state: 'required', params: {} } }, review: { requiredApprovals: 1, reviewerCount: 1 } });
  const s2r = run(s2, UI);
  check('S2(範囲を限らない): コア機能に触れない PR にも承認の要求(1 名)は掛かったまま。この規則では落とさない', s2r.approvers.required === 1 && !hasErr(s2r, ERR) && s2r.warnings.some((m) => /要求 1 名/.test(m)), JSON.stringify([s2r.errors, s2r.warnings]));
  const cl1 = baseCfg({ answers: { 'q-criticality': 'cl1', 'q-quality': 'quality-standard' }, gates: { g6: { state: 'required', params: {} } }, review: { requiredApprovals: 1, reviewerCount: 1 } });
  const cl1r = run(cl1, UI);
  check('CL1 以上: 全 PR の承認の要求(1 名)は現行どおり', cl1r.approvers.required === 1 && !hasErr(cl1r, ERR), JSON.stringify([cl1r.errors, cl1r.approvers]));
  const cl1Hand = run(baseCfg({ answers: { 'q-criticality': 'cl1', 'q-quality': 'quality-standard' } }), UI);
  check('CL1 以上: 必須の承認数 0 を手で書いても、この規則は掛からず全 PR の承認の要求(1 名)のまま', cl1Hand.approvers.required === 1 && !hasErr(cl1Hand, ERR), JSON.stringify(cl1Hand.approvers));
  const reg = baseCfg({ answers: { 'q-criticality': 'cl0', 'q-quality': 'quality-regulated' }, review: { requiredApprovals: 2, reviewerCount: 2 } });
  const regr = run(reg, UI);
  check('規制業: 全 PR の承認の要求(2 名)は現行どおり', regr.approvers.required === 2 && !hasErr(regr, ERR), JSON.stringify(regr.approvers));
  fs.rmSync(T3, { recursive: true, force: true });
}

// ---------------------------------------------------------------- 効力を持つ記録(台帳の行・層1・D-0 の決定)の写し
{
  const rec = (gate, target, { judge = '鈴木 一郎', result = '通過', answer = 'この例外の理由を読み、期限までに返すと判断した', written = 'この例外の理由を読み、期限までに返すと判断した' } = {}) =>
    ['| 項目 | 値 |', '| --- | --- |', `| ゲート | ${gate} |`, `| 対象 | ${target} |`, `| 判定者 | ${judge} |`, `| 結果 | ${result} |`, '', '## 確認した項目', '', `- ${written}`, '', '## 出所(本人の回答の写し)', '', '質問の文: 例外を承認しますか', `回答の原文: ${answer}`, `対象の版: ${HEAD}`, ''].join('\n');
  const copies = (text, number = 7) => ({ list: () => [{ file: 'docs/gates/copy.md', text }], numberOf: () => number });
  // 記録を入れた PR は、担い手の専用の名義(名簿の外)が開いたもの
  const info = (approvers = [], extra = {}) => ({ number: 7, author: 'crew', authorId: 3000, approvers, commitAuthors: ['crew'], ...extra });
  const signer = people[1];
  const alone = { configured: true, people: [signer], seats: [{ role: 'ai-maintainer', accountable: '鈴木 一郎' }], changeLog: [] };
  const opts = (c, over = {}) => ({ what: '台帳の行', gate: RECORD_COPY_GATES.exception, target: rowTargetOf('D-003'), copies: c, ...over });
  const good = rec('例外承認', 'D-003');

  // IMPL-1144:ok(置けない体制は自己申告、置ける体制は確認者の承認で受け、記名者本人の操作を求めない)
  const a = recordBacking(alone, signer, info(), opts(copies(good)));
  check('効力を持つ記録の写し: 帰属の確認者を置けない体制では、担い手の名義の PR で入っても自己申告として受ける', a.backed && a.how === 'copy' && a.selfAttested, JSON.stringify(a));
  const b = recordBacking(cfg, signer, info([acct('sato')]), opts(copies(good)));
  check('効力を持つ記録の写し: 帰属の確認者を置ける体制では、記録を入れた PR の確認者の承認で受ける', b.backed && b.how === 'copy' && !b.selfAttested, JSON.stringify(b));
  // IMPL-1144:ng(写しが無い・別の PR・別の行・形を満たさない・確認者の承認が無い・本人の変更要求は数えない)
  const none = recordBacking(alone, signer, info(), opts(null));
  check('効力を持つ記録: 写しが無ければ、担い手の名義の PR で入った記録は裏づかない', !none.backed, JSON.stringify(none));
  const later = recordBacking(alone, signer, info(), opts(copies(good, 6)));
  check('効力を持つ記録の写し: 記録と別の PR で入った写しは数えない', !later.backed && /同じ PR/.test(later.why), JSON.stringify(later));
  const otherRow = recordBacking(alone, signer, info(), opts(copies(rec('例外承認', 'D-0031'))));
  check('効力を持つ記録の写し: 対象が別の行の写しは数えない', !otherRow.backed, JSON.stringify(otherRow));
  const broken = recordBacking(alone, signer, info(), opts(copies(rec('例外承認', 'D-003', { written: '回答に無い文' }))));
  check('効力を持つ記録の写し: 形を満たさない写しは数えない', !broken.backed && /回答の原文に含まれない/.test(broken.why), JSON.stringify(broken));
  const notJudge = recordBacking(cfg, signer, info([acct('sato')]), opts(copies(rec('例外承認', 'D-003', { judge: '佐藤 花子' }))));
  check('効力を持つ記録の写し: 判定者が記名者でない写しは数えない', !notJudge.backed, JSON.stringify(notJudge));
  const rejected = recordBacking(alone, signer, info(), opts(copies(rec('例外承認', 'D-003', { result: '差し戻し' }))));
  check('効力を持つ記録の写し: 結果が差し戻しの写しは数えない', !rejected.backed, JSON.stringify(rejected));
  const unconfirmed = recordBacking(cfg, signer, info(), opts(copies(good)));
  check('効力を持つ記録の写し: 帰属の確認者を置ける体制で確認者の承認が無ければ数えない', !unconfirmed.backed && /帰属の確認/.test(unconfirmed.why), JSON.stringify(unconfirmed));
  const changes = recordBacking(alone, signer, info([], { changeRequested: [acct('suzuki')] }), opts(copies(good)));
  check('効力を持つ記録の写し: 記名者本人の変更要求は写しより優先する', !changes.backed && /変更要求/.test(changes.why), JSON.stringify(changes));
  const only = recordBacking(alone, signer, info([], { author: 'suzuki', authorId: UID.suzuki, commitAuthors: ['suzuki'] }), opts(null, { copyOnly: true }));
  check('閾値割れの行(copyOnly): 作成者だけでは裏づけない', !only.backed, JSON.stringify(only));

  // D-0 の決定の記名: 決定の記録と写しを同じ PR で足す
  const entry = { kind: 'change-point', direction: 'loosen', decidedBy: '鈴木 一郎' };
  const run = (files) =>
    decisionRecordFindings({
      git: () => null,
      policyRef: 'main',
      pr: { number: 7, author: 'crew', authorId: 3000, reviews: [], head: HEAD, commitAuthors: ['crew'] },
      baseConfig: { ...alone },
      headConfig: { ...alone, changeLog: [entry] },
      rosterConfig: alone,
      changedFiles: Object.keys(files),
      atHead: (file) => files[file] ?? null,
    });
  const withCopy = run({ 'docs/gates/d0.md': rec('D-0 の決定', 'process.config.json changeLog[0]') });
  check('D-0 の決定の記名: 同じ PR の写しで受ける(自己申告)', withCopy.checked.length === 1 && withCopy.checked[0].backed && withCopy.checked[0].selfAttested, JSON.stringify(withCopy));
  const without = run({});
  check('D-0 の決定の記名: 写しが無ければ担い手の名義の PR は裏づかない', without.errors.length === 1, JSON.stringify(without));
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${n - failures} / ${n} 件が期待どおり`);
process.exit(failures ? 1 : 0);
