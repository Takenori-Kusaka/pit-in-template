// 既定ブランチへの push の契機の形(push-trigger.mjs)と、/pit の既定ブランチの読み方を試験する
// (標準 第3章 3.13.5、第5章 準拠テンプレート「既存のリポジトリへの持ち込み」)。
//
//   node scripts/gate/test-push-trigger.mjs
//
// 確かめること:
//   - テンプレートの実物(gate-g5.yml・gate-g5-push.yml ほか)が形の約束を満たす
//   - 写しへ入れた変異を検出する(gate-g5.yml へ push を戻す・workflow_call を外す、gate-g5-push.yml を消す・絞りを外す・
//     タグを足す・条件を ref_name にする・呼び先を変える・ジョブの名や ID を gate-g5 にする・名を式にする、
//     呼び出し側のジョブへ secrets: inherit を足す・最上位へ concurrency を足す、
//     ほかのワークフローへ名が gate-g5 のジョブを足す、gate-g5.yml の pull_request を外す、字下げが 0 のコメント行や
//     「jobs: # x」の後へジョブ gate-g5 を足す)。ブロック形の branches の列(- '**')は正当な構成として通す
//   - next.mjs の既定ブランチの読み方が、既定ブランチが trunk のリポジトリで trunk を返す
// GitHub 上の振る舞い(skipped の呼び出し側のジョブの check run の名など)は確かめない(EV-0245。実機の観測は
// process-compass research/362-deliberation/)。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './config.mjs';
import { pushTriggerProblems, readWorkflows, G5_WORKFLOW_FILE, PUSH_WORKFLOW_FILE } from './push-trigger.mjs';
import { defaultBranchOf } from './next.mjs';
import { readPathsFile, deriveReadSet, touchedReadSet, decide } from './self-test-scope.mjs';

let failures = 0;
let n = 0;
const check = (name, ok, detail = '') => {
  n++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok ? '' : `\n       ${detail}`}`);
};

// 写しは LF に揃える(Windows の作業ツリーの CRLF で変異の置換が空振りしないため)
const real = Object.fromEntries(Object.entries(readWorkflows(ROOT)).map(([k, v]) => [k, v.replace(/\r\n/g, '\n')]));
const g5 = real[G5_WORKFLOW_FILE];
const push = real[PUSH_WORKFLOW_FILE];
// IMPL-0485:ok
check('テンプレートの実物: push の契機の形の約束を満たす', pushTriggerProblems(real).length === 0, pushTriggerProblems(real).join(' / '));
check('試験の前提: gate-g5.yml と gate-g5-push.yml を読めた', typeof g5 === 'string' && typeof push === 'string');

const withFiles = (patch) => {
  const f = { ...real, ...patch };
  for (const [k, v] of Object.entries(f)) if (v === null) delete f[k];
  return f;
};
const sub = (text, a, b) => {
  if (!text.includes(a)) throw new Error(`変異の置換元が無い: ${a}`);
  return text.replace(a, b);
};
const mutants = [
  ['gate-g5.yml へ push(branches: [main])を戻す', { [G5_WORKFLOW_FILE]: sub(g5, '  workflow_call:', '  push:\n    branches: [main]\n  workflow_call:') }, /gate-g5\.yml が push を契機に持つ/],
  ['gate-g5.yml の workflow_call を外す', { [G5_WORKFLOW_FILE]: sub(g5, '  workflow_call:\n', '').replace('  workflow_call:\r\n', '') }, /workflow_call を持たない/],
  ['gate-g5-push.yml を消す', { [PUSH_WORKFLOW_FILE]: null }, /gate-g5-push\.yml が無い/],
  ['push の絞りを外す(タグでも起動する)', { [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", '') }, /branches: \['\*\*'\] でない/],
  ['push の絞りを main に固定する', { [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", '    branches: [main]') }, /branches: \['\*\*'\] でない/],
  ['push にタグの絞りを足す', { [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", "    branches: ['**']\n    tags: ['v*']") }, /branches のほかの絞り/],
  ['push のほかの契機を足す(workflow_dispatch)', { [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", "    branches: ['**']\n  workflow_dispatch:") }, /push のほかの契機/],
  ['条件を ref_name で書く', { [PUSH_WORKFLOW_FILE]: sub(push, "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)", 'github.ref_name == github.event.repository.default_branch') }, /ジョブの条件が/],
  ['条件を外す', { [PUSH_WORKFLOW_FILE]: sub(push, "    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)\n", '').replace("    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)\r\n", '') }, /ジョブの条件が/],
  ['呼び先を変える', { [PUSH_WORKFLOW_FILE]: sub(push, 'uses: ./.github/workflows/gate-g5.yml', 'uses: ./.github/workflows/other.yml') }, /gate-g5\.yml を呼ばない/],
  ['呼び出し側のジョブの名を gate-g5 にする', { [PUSH_WORKFLOW_FILE]: sub(push, '    name: default-push', '    name: gate-g5') }, /必須チェックの名 gate-g5 を持つ/],
  ['呼び出し側のジョブの ID を gate-g5 にする', { [PUSH_WORKFLOW_FILE]: sub(push, '  default-push:', '  gate-g5:') }, /必須チェックの名 gate-g5 を持つ/],
  ['呼び出し側のジョブの名を式にする', { [PUSH_WORKFLOW_FILE]: sub(push, '    name: default-push', "    name: ${{ github.event_name == 'push' && 'default-push' || 'gate-g5' }}") }, /名が default-push でない|必須チェックの名 gate-g5/],
  ['呼び出し側のジョブへ secrets: inherit を足す', { [PUSH_WORKFLOW_FILE]: sub(push, '    uses: ./.github/workflows/gate-g5.yml', '    uses: ./.github/workflows/gate-g5.yml\n    secrets: inherit') }, /ジョブ default-push に name・if・uses のほかの鍵がある\(secrets/],
  ['最上位へ concurrency を足す', { [PUSH_WORKFLOW_FILE]: sub(push, '\npermissions:', '\nconcurrency:\n  group: gate-g5-push\n  cancel-in-progress: true\n\npermissions:') }, /最上位に name・on・permissions・jobs のほかの鍵がある\(concurrency/],
  ['gate-g5.yml の pull_request を外す', { [G5_WORKFLOW_FILE]: sub(g5, '  pull_request:\n', '  merge_group:\n') }, /pull_request を契機に持たない/],
  // 迂回の写し(作り直しの確認 Z-1): 字下げが 0 のコメント行と、行末にコメントのある jobs: の後のジョブも読む
  ['gate-g5-push.yml の末尾のコメント行の後に、条件なしのジョブ gate-g5 を足す', { [PUSH_WORKFLOW_FILE]: `${push.replace(/\n*$/, '\n')}# --- 追加 ---\n  gate-g5:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n` }, /gate-g5-push\.yml のジョブ gate-g5\(名 なし\)が必須チェックの名 gate-g5 を持つ/],
  ['ほかのワークフローの jobs: # x の後に、ジョブ gate-g5 を足す', { '.github/workflows/extra2.yml': 'name: extra2\non:\n  push:\njobs: # x\n  gate-g5:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n' }, /extra2\.yml のジョブ gate-g5/],
  ['ほかのワークフローへ名が gate-g5 のジョブを足す', { '.github/workflows/extra.yml': 'name: extra\non:\n  push:\njobs:\n  check:\n    name: gate-g5\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n' }, /extra\.yml のジョブ check/],
  ['gate-g5.yml の集約以外のジョブの名を gate-g5 にする', { [G5_WORKFLOW_FILE]: sub(g5, '    name: gate-contract', '    name: gate-g5') }, /gate-g5\.yml のジョブ contract/],
];
for (const [name, patch, re] of mutants) {
  let probs;
  try {
    probs = pushTriggerProblems(withFiles(patch));
  } catch (e) {
    check(`変異: ${name}`, false, String(e.message));
    continue;
  }
  // IMPL-0485:ng
  check(`変異: ${name} を検出する`, probs.some((p) => re.test(p)), probs.join(' / ') || '検出なし');
}

// 正当な構成(作り直しの確認 Z-4): ブロック形の branches の列(- '**')は、流れ形の ['**'] と同じものとして通す
{
  const block = withFiles({ [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", "    branches:\n      - '**'") });
  check("正当な構成: push の絞りをブロック形の列(- '**')で書いても不備にしない", pushTriggerProblems(block).length === 0, pushTriggerProblems(block).join(' / '));
  const blockMain = withFiles({ [PUSH_WORKFLOW_FILE]: sub(push, "    branches: ['**']", '    branches:\n      - main') });
  check('変異: ブロック形の列で絞りを main に固定する を検出する', pushTriggerProblems(blockMain).some((p) => /branches: \['\*\*'\] でない/.test(p)), pushTriggerProblems(blockMain).join(' / ') || '検出なし');
}

// 自己試験を走らせる変更の絞り(K-03): 絞りは契機の paths でなくステップの if で行い、試験の読みを集合が覆う
{
  const paths = withFiles({ [G5_WORKFLOW_FILE]: sub(g5, '    types: [opened,', '    paths: [src/**]\n    types: [opened,') });
  check('変異: pull_request へ paths を足す を検出する', pushTriggerProblems(paths).some((p) => /paths・paths-ignore で絞っている/.test(p)), pushTriggerProblems(paths).join(' / ') || '検出なし');
  const runs = [...g5.matchAll(/^( {6}- (?:if: (.*)\n {8})?run: node scripts\/gate\/(test-[\w-]+\.mjs))$/gm)].filter((m) => m[3] !== 'test-results.mjs');
  check('自己試験の各ステップが、判定のステップの出力で走るか決まる', runs.length > 50 && runs.every((m) => m[2] === "steps.scope.outputs.selftest == 'true'"), `${runs.length} 件`);
  const saved = readPathsFile(ROOT);
  const derived = deriveReadSet(ROOT, saved.topLevel);
  check('自己試験が読むファイルの集合が、試験のソースからの洗い出しと一致する(直すには node scripts/gate/self-test-scope.mjs --write)', JSON.stringify(derived) === JSON.stringify(saved.paths), `差: ${derived.filter((x) => !saved.paths.includes(x)).concat(saved.paths.filter((x) => !derived.includes(x))).join(', ')}`);
  check('集合は、統制のファイル(ワークフロー・ルールセット・フック・検査・アダプタ・構成)を覆う', ['.github/workflows/gate-g5.yml', '.github/rulesets/team.json', '.claude/hooks/guard-bash.mjs', 'scripts/gate/config.mjs', 'adapters/node.json', 'process.config.json', 'CLAUDE.md'].every((f) => touchedReadSet([f], saved.paths).length === 1));
  check('製品のコードだけの変更は、集合に当たらない', touchedReadSet(['src/app.js', 'tests/app.test.js', 'specs/F-001-x.md'], saved.paths).length === 0);
  const d = (o) => decide({ paths: saved.paths, event: 'pull_request', changed: [], ...o }).run;
  check('判定の集合と判定のコードに触れる変更は、集合が空でも走らせる', decide({ paths: [], event: 'pull_request', changed: ['scripts/gate/self-test-paths.json'] }).run === true && decide({ paths: [], event: 'pull_request', changed: ['scripts/gate/self-test-scope.mjs'] }).run === true && decide({ paths: [], event: 'pull_request', changed: ['src/app.js'] }).run === false);
  check('絞り: 製品だけの PR は飛ばし、集合に触れる PR・取り込みの PR・push・構成の always は走らせる', d({ changed: ['src/a.js'] }) === false && d({ changed: ['scripts/gate/x.mjs'] }) === true && d({ base: { template: { commit: 'a' } }, head: { template: { commit: 'b' } } }) === true && d({ event: 'push' }) === true && d({ head: { selfTest: { run: 'always' } } }) === true);
}

// next.mjs の既定ブランチの読み方(一時のリポジトリ。既定ブランチが trunk で、origin の HEAD を持つ)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-push-trigger-'));
try {
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = path.join(TMP, 'origin.git');
  const work = path.join(TMP, 'work');
  fs.mkdirSync(work);
  g(work, 'init', '-q', '-b', 'trunk');
  g(work, 'config', 'user.email', 't@example.invalid');
  g(work, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-qm', 'init');
  g(TMP, 'init', '-q', '--bare', '-b', 'trunk', origin);
  g(work, 'remote', 'add', 'origin', origin);
  g(work, 'push', '-q', 'origin', 'trunk');
  g(work, 'remote', 'set-head', 'origin', 'trunk');
  g(work, 'checkout', '-q', '-b', 'feature/F-001-task-1');
  const gitIn = (dir) => (args) => {
    try {
      return g(dir, ...args);
    } catch {
      return null;
    }
  };
  // /pit の既定ブランチの読み方は規定を運ばない欠陥の修正のため、実装マークを付けない(implementation.md)
  check('/pit: 既定ブランチが trunk(origin の HEAD)なら trunk を読む', defaultBranchOf(gitIn(work)) === 'trunk', String(defaultBranchOf(gitIn(work))));
  g(work, 'branch', '-q', '-D', 'trunk');
  check('/pit: 手元に trunk が無ければ origin/trunk を読む', defaultBranchOf(gitIn(work)) === 'origin/trunk', String(defaultBranchOf(gitIn(work))));
  // origin の HEAD を持たず、手元に main が無いリポジトリでは null(従来どおり。作業ブランチを既定ブランチとみなさない)
  g(work, 'remote', 'set-head', 'origin', '--delete');
  check('/pit: origin の HEAD も main・master も無ければ既定ブランチを読まない(作業ブランチを既定ブランチとみなさない)', defaultBranchOf(gitIn(work)) === null, String(defaultBranchOf(gitIn(work))));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${n - failures}/${n} 件 通過`);
process.exit(failures ? 1 : 0);
