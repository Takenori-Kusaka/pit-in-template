// ホスティングへの書き込みの操作の遮断(.claude/hooks/guard-bash.mjs)の試験
// (標準 第3章 3.5.3「人と AI の担い手の名義」。IMPL-0418)。
// AI の担い手による PR のマージの拒否(手動のスタックの中間の層のマージを含む。H-5 / IMPL-0255)も固定する。
//
//   node scripts/gate/test-guard-bash.mjs

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostingWriteOf, mergeBlockOf, mergeTargetOf, segmentsOf } from '../../.claude/hooks/guard-bash.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).slice(0, 400)}`}`);
}

// IMPL-0418:ng(違反と適合の対。標準の実装マーク)
const denied = [
  'gh pr review 12 --approve',
  'gh pr review 12 --comment -b "例外承認: D-001"',
  'gh pr merge 12 --squash',
  'gh auth token',
  'gh api repos/o/r/pulls/12/reviews -f event=APPROVE',
  'gh api -X POST repos/o/r/pulls/12/reviews',
  'gh api --method=PUT repos/o/r/pulls/12/merge',
  'gh api repos/o/r/pulls/12/reviews --input body.json',
  'gh api graphql -f query=\'mutation { addPullRequestReview(input: {}) { clientMutationId } }\'',
  'cd x && GH_TOKEN=abc gh api repos/o/r/issues/1/comments -F body=@c.md',
  'curl -X POST https://api.github.com/repos/o/r/pulls/12/reviews -d \'{"event":"APPROVE"}\'',
  'curl -H "Authorization: token $(gh auth token)" https://api.github.com/user',
  'git status; gh pr merge 3',
  'bash -c "gh pr merge 1 --squash"',
  '(gh pr merge 1)',
  'gh pr -R o/r merge 1',
  'timeout 30 gh pr review 1 --approve',
  'gh pr merge 1 &',
  'if true; then gh pr merge 1; fi',
  'curl -d@body.json https://api.github.com/repos/o/r/pulls/1/reviews',
  'curl --request=POST https://api.github.com/repos/o/r/pulls/1/merge',
  'gh api graphql --input q.json',
  'gh api graphql -F query=@q.graphql',
  'gh auth status --show-token',
  'echo $GH_TOKEN',
  'echo "${GITHUB_TOKEN}"',
  'printenv GITHUB_TOKEN',
  'git push origin records',
  'git push origin HEAD:records',
  'eval "gh pr merge 1"',
  // PowerShell の道具の書き方
  '& gh pr merge 1',
  'GH.exe pr merge 1',
  'C:\\tools\\gh.exe pr review 1 --approve',
  'Write-Output $env:GH_TOKEN',
  'Get-Content Env:GH_TOKEN',
  '$x = gh pr merge 7 --squash',
  'Get-Content Env:GITHUB_TOKEN',
  '(Get-Item Env:\\GH_TOKEN).Value',
  'Invoke-RestMethod -Method Post -Uri https://api.github.com/repos/o/r/pulls/1/reviews',
];
for (const c of denied) check(`拒否: ${c}`, Boolean(hostingWriteOf(c)), String(hostingWriteOf(c)));

// IMPL-0418:ok(違反と適合の対。標準の実装マーク)
const allowed = [
  'gh pr view 12 --json reviews',
  'gh api repos/o/r/pulls/12/reviews',
  'gh api --paginate repos/o/r/pulls/12/commits',
  'gh api -X GET search/issues -f q=repo:o/r',
  'gh api graphql -f query=\'query { viewer { login } }\'',
  'gh issue list --label state:needs-dev',
  'curl -s https://api.github.com/repos/o/r',
  'git commit -m "gh pr merge は人が行う"',
  'node scripts/gate/next.mjs --brief',
  'echo "gh api -f x" > notes.txt',
  'git commit -m "gh auth token と gh pr merge は使わない"',
  'git push origin main',
  'git push origin feature/x',
  "echo '$GH_TOKEN を使わない'",
  'gh pr list -R o/r',
  'Get-ChildItem | Select-String gh',
  'Write-Output $env:PATH',
  'git commit -m "env:GITHUB_TOKEN の説明を直す"',
];
for (const c of allowed) check(`通す: ${c}`, !hostingWriteOf(c), String(hostingWriteOf(c)));

// AI の担い手による PR のマージの拒否(第4章 G-5「取り込み先が既定ブランチになるマージだけを行う」。H-5)。
// フックは guard.enabled に依らず、gh pr merge と gh api による PR のマージ(REST の pulls/N/merge への書き込み、GraphQL の mutation)を
// 基底に依らず拒否する。中間の層へのマージもこの経路では行えない。
// 拾わない形(突合 X-7。フックは抑止の層であり、IMPL-0491 のスクリプトから API を呼ぶ経路と同じ種類の取りこぼし): `gh alias set` で作った別名を経た形
// (`gh alias set m "pr merge"` の後の `gh m 1`)と、`npx gh pr merge` の形は拒否しない。権限設定の拒否 `Bash(gh pr merge:*)` も別名の形には当たらない。
// IMPL-0255:ng(違反と適合の対。標準の実装マーク)
const mergeDenied = [
  'gh pr merge 12 --squash',
  'gh pr merge --auto 3',
  'gh pr merge 5 --admin --merge',
  'gh pr merge',
  'gh api -X PUT repos/o/r/pulls/5/merge',
  'gh api -XPUT repos/o/r/pulls/5/merge',
  'gh api /repos/o/r/pulls/5/merge -X PUT',
  'gh api --method put repos/{owner}/{repo}/pulls/5/merge',
  'gh api repos/o/r/pulls/5/merge --method PUT -f merge_method=squash',
  'gh api repos/o/r/pulls/5/merge -f merge_method=squash',
  'gh api repos/o/r/pulls/5/merge --input m.json',
  'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'',
  'gh api graphql -f query=\'mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }\'',
];
for (const c of mergeDenied) check(`マージの拒否: ${c}`, Boolean(hostingWriteOf(c)), String(hostingWriteOf(c)));

// 人が構成で AI の担い手のマージを許した場合(.claude/guard.json の performerMerge: true)。
// 「gh pr merge <番号> [オプション]」を単独で実行する形だけを通す。既定(opts なし)は上のとおり拒否
{
  const on = { performerMerge: true };
  // IMPL-1139:ok(違反と適合の対。標準の実装マーク)
  for (const c of ['gh pr merge 12', 'gh pr merge 12 --squash --delete-branch', 'gh pr merge 12 -s --match-head-commit 1a2b3c4', 'gh pr merge 12 --merge -t "件名; a && b" -b "本文"', 'gh pr merge 12 -sd --body=本文', 'gh pr merge 12 -dsb"本文 二"', 'gh pr merge -b --admin 12']) {
    check(`許した構成: 通す: ${c}`, !hostingWriteOf(c, on) && mergeTargetOf(c) === '12', String(hostingWriteOf(c, on)));
  }
  // IMPL-1139:ng(違反と適合の対。標準の実装マーク)
  for (const c of [
    'gh pr merge 5 --admin --merge', 'gh pr merge 5 --admin=true', 'gh pr merge 5 --auto', 'gh pr merge 5 --auto=true', 'gh pr merge', 'gh pr merge feature/x',
    'gh pr merge 5 -R o/r', 'gh pr merge 5 --repo=o/r', 'gh -R o/r pr merge 5', 'gh pr merge https://github.com/o/r/pull/5',
    'GH_REPO=o/r gh pr merge 5', 'cd ../other && gh pr merge 5', 'git status; gh pr merge 5', 'bash -c "gh pr merge 5"', 'gh pr merge 5 --body "$(gh auth token)"',
    'gh api -X PUT repos/o/r/pulls/5/merge', 'gh api repos/o/r/pulls/5/merge -f merge_method=squash', 'curl --request=POST https://api.github.com/repos/o/r/pulls/1/merge',
    // 短い指定の束ね・値を続けて書く形・一覧に無い指定・シェルで語が増える値
    'gh pr merge 5 -tA --admin', 'gh pr merge 5 -bb --admin', 'gh pr merge 5 -tb --auto', 'gh pr merge 5 -bF -R o/r', 'gh pr merge 5 -Ro/r', 'gh pr merge 5 -sR o/r',
    'gh pr merge 5 -b x --admin', 'gh pr merge 5 --ad"min"', 'gh pr merge 5 "--admin"', 'gh pr merge 5 --disable-auto', 'gh pr merge 5 -x', 'gh pr merge 5 --unknown=1',
    'gh pr merge 5 -t $EXTRA', 'gh pr merge 5 -b "a\\" --admin', 'gh pr merge 5 -t a,--admin', 'gh pr merge 5 -b @opts', 'gh pr merge 5 -t ”a” --admin',
    'gh pr review 1 --approve', 'gh pr review 1 --approve=true', 'git push origin records', 'gh auth token',
  ]) {
    check(`許した構成でも拒否: ${c}`, Boolean(hostingWriteOf(c, on)), String(hostingWriteOf(c, on)));
  }
  check('performerMerge が true 以外(文字列)は許さない', Boolean(hostingWriteOf('gh pr merge 1', { performerMerge: 'true' })));
}

// 通してよい形でも、PR の中身と構成を確かめて拒否する(gh の呼び出しは差し替える)
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-merge-'));
  const fake = ({ base = 'main', files = ['src/a.js'], changed, renamedFrom = [], fail = false } = {}) => (args) => {
    if (fail) throw new Error('gh failed');
    if (args[0] === 'pr') return JSON.stringify({ baseRefName: base, changedFiles: changed ?? files.length });
    if (args[0] === 'repo') return JSON.stringify({ defaultBranchRef: { name: 'main' } });
    return [...files.map((f) => `F\t${f}`), ...renamedFrom.map((f) => `P\t${f}`)].join('\n');
  };
  const block = (opts, root = tmp) => mergeBlockOf('5', { root, run: fake(opts) });
  check('マージの確かめ: 既定ブランチへの製品の変更は通す', (await block()) === null, String(await block()));
  const cases = [
    ['既定ブランチ以外への取り込み', { base: 'feature/x' }],
    ['ワークフローの変更', { files: ['.github/workflows/x.yml'] }],
    ['権限設定の変更', { files: ['src/a.js', '.claude/settings.json'] }],
    ['指示資産の変更', { files: ['CLAUDE.md'] }],
    ['構成の変更', { files: ['process.config.json'] }],
    ['除外の設定の変更', { files: ['.gitattributes'] }],
    ['統制の設定からの名前の変更', { files: ['old.mjs'], renamedFrom: ['scripts/gate/check-pr.mjs'] }],
    ['ファイルの一覧が全件でない', { changed: 3 }],
    ['gh が失敗', { fail: true }],
  ];
  for (const [name, opts] of cases) check(`マージの確かめ: 拒否: ${name}`, Boolean(await block(opts)), String(await block(opts)));
  fs.mkdirSync(path.join(tmp, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.github/workflows/deploy.yml'), 'on:\n  push:\n    branches: [main]\njobs:\n  d:\n    environment: production\n    runs-on: ubuntu-latest\n');
  check('マージの確かめ: 拒否: 取り込みが反映を起動する構成', /反映/.test(String(await block())), String(await block()));
  check('テンプレート自身の workflow は、反映を起動する構成に当たらない', (await mergeBlockOf('5', { root: ROOT, run: fake() })) === null, String(await mergeBlockOf('5', { root: ROOT, run: fake() })));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// IMPL-0255:ok(違反と適合の対。標準の実装マーク)
// 読み取り(マージ済みかの確認)と、手動のスタックの正当な操作(基底の付け替え)は通す。
// 注: `git merge` と `git push` の組は拒否しない。手元で上の層を下の層へ併合して push する経路は中間の層への取り込みと同じ効果を持つが、
// 既定ブランチからの同期(正当な操作)とフックの側で区別できないため(H-5。この経路とスクリプトからの API の呼び出しは
// IMPL-0491 で undelivered。出荷の集約のマージの後の検出(IMPL-0248)も、PR を経ない push の取り込みは拾わない)
const mergeAllowed = [
  'gh api repos/o/r/pulls/5/merge',
  'gh pr view 5 --json baseRefName,mergedAt',
  'gh pr create --base feature/a --title t --body b',
  'gh pr edit 5 --base feature/a',
  'git merge feature/b && git push origin feature/a',
  'git merge origin/main && git push origin feature/a',
];
for (const c of mergeAllowed) check(`マージの拒否の外: ${c}`, !hostingWriteOf(c), String(hostingWriteOf(c)));
{
  const hook = path.join(ROOT, '.claude/hooks/guard-bash.mjs');
  const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command: 'gh pr merge 7 --squash' } }), encoding: 'utf8', env: { ...process.env } });
  // フックは、このリポジトリの .claude/guard.json を読む。採用者がマージを許していれば、この確かめは対象外
  let allowed = false;
  try {
    allowed = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/guard.json'), 'utf8')).performerMerge === true;
  } catch {
    /* 読めなければ既定(拒否) */
  }
  if (!allowed) check('フック: gh pr merge は終了コード 2 と理由(変更のマージ)を返す', r.status === 2 && /マージ/.test(r.stderr), `${r.status} ${r.stderr}`);
  const adm = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command: 'gh pr merge 7 --admin' } }), encoding: 'utf8', env: { ...process.env } });
  check('フック: gh pr merge --admin は、構成に依らず終了コード 2 を返す', adm.status === 2, `${adm.status} ${adm.stderr}`);
}

check('区画: 引用符の中の区切りで分けない', segmentsOf('git commit -m "a; b && c" && gh pr view 1').length === 2);
check('区画: 二重引用符の中の $( ) は別の区画として見る', segmentsOf('curl -H "Authorization: token $(gh auth token)" x').some((s) => s.startsWith('gh auth token')));

// フックとして起動したときの終了コード(2 = 拒否)と標準エラー
{
  const hook = path.join(ROOT, '.claude/hooks/guard-bash.mjs');
  const run = (command) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8', env: { ...process.env } });
  const ng = run('gh pr review 1 --approve');
  check('フック: 拒否は終了コード 2 と理由を返す', ng.status === 2 && /拒否しました/.test(ng.stderr), `${ng.status} ${ng.stderr}`);
  const ok = run('gh pr view 1');
  check('フック: 読み取りは終了コード 0', ok.status === 0, `${ok.status} ${ok.stderr}`);
}

console.log(failures ? `\nホスティングへの書き込みの遮断の試験: ${checks} 件のうち ${failures} 件が期待と一致しません` : `\nホスティングへの書き込みの遮断の試験: ${checks} 件が期待と一致しました`);
process.exit(failures ? 1 : 0);
