// 自己試験(gate-g5.yml の contract ジョブの中の scripts/gate/test-*.mjs)を走らせる変更を決める。
//
// 自己試験が確かめるのは検査の部品であり、採用者の変更ではない(判定基準を実装する検査ではない)。既定で走らせるのは次の 2 つに限る。
//   1. テンプレートの更新を取り込む変更(構成の template の記録が変わる。種別 intake の記録が足される)
//   2. 検査の部品そのもの(スクリプト・アダプタ・ワークフロー・フック)に触れる変更(集合は self-test-paths.json)
// 記録・仕様・構成・指示資産だけの変更では走らせない。PR と、PR でない push(直前のコミットとの差分)で同じ規則を使う。
// 手動の起動と、変更の範囲を決められない場合は走らせる。構成の selfTest.run が "always" なら毎回走らせる(適用の開始の前に選ぶ)。
//
// 失う見込み(確かめていない): 検査の部品に触れない変更が続く間は、部品の壊れ(環境の違い・依存の更新・構成との食い違い)の
// 発見が、次に部品に触れるか更新を取り込む時まで遅れる。
//
// 使い方:
//   node scripts/gate/self-test-scope.mjs   変更を見て、GITHUB_OUTPUT へ selftest=true|false を書く(CI)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT, matchGlob } from './config.mjs';

export const PATHS_FILE = 'scripts/gate/self-test-paths.json';

const posix = (p) => p.replace(/\\/g, '/');

/** self-test-paths.json を読む({ note, paths }) */
export function readPathsFile(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, PATHS_FILE), 'utf8'));
}

/** 変更したファイルのうち、集合に当たるもの */
export function touchedReadSet(changed, paths) {
  return changed.map(posix).filter((f) => paths.some((g) => matchGlob(g, f)));
}

/** 構成の template の記録が変わった、または変化点の記録に種別 intake が足された(テンプレートの更新の取り込み) */
export function intakeChanged(base, head) {
  const tpl = (c) => JSON.stringify(c?.template ?? null);
  const intakes = (c) => (Array.isArray(c?.changeLog) ? c.changeLog.filter((e) => e?.kind === 'intake').length : 0);
  return tpl(base) !== tpl(head) || intakes(head) > intakes(base);
}

/**
 * 走らせるか。event は github.event_name、changed は変更のファイル(範囲を決められなければ null)、base・head は構成。
 * pull_request と push だけを絞る。ほかの契機は走らせる。構成の selfTest.run が "always" なら毎回走らせる。
 */
export function decide({ event, changed = [], base = null, head = null, paths = [] }) {
  if (event !== 'pull_request' && event !== 'push') return { run: true, reason: `変更を持たない契機(${event || '不明'})は、自己試験を走らせます` };
  if (changed === null) return { run: true, reason: '変更の範囲を決められないため、自己試験を走らせます' };
  if (head?.selfTest?.run === 'always') return { run: true, reason: '構成の selfTest.run が always のため、毎回走らせます' };
  if (intakeChanged(base, head)) return { run: true, reason: 'テンプレートの更新の取り込み(構成の template の記録の変更)です' };
  // 判定の集合と判定のコードに触れる変更は、集合の中身に依らず常に走らせる(集合を空にして自己試験を外す経路を塞ぐ)
  const judge = changed.map(posix).filter((f) => f === PATHS_FILE || f === 'scripts/gate/self-test-scope.mjs');
  const hit = [...judge, ...touchedReadSet(changed, paths)];
  if (hit.length) return { run: true, reason: `検査の部品に触れています(${hit.slice(0, 5).join(', ')}${hit.length > 5 ? ` ほか ${hit.length - 5} 件` : ''})` };
  return { run: false, reason: '検査の部品に触れない変更のため、自己試験を飛ばします(更新の取り込みと検査の部品の変更では走ります。構成の selfTest.run を always にすると毎回走ります)' };
}

function git(args, cwd = ROOT) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

const jsonOrNull = (t) => {
  try { return t ? JSON.parse(t) : null; } catch { return null; }
};

/** 手元の実行(g5-local)の絞り。base が無ければ origin の既定ブランチとの分かれ目から、作業ツリーの変更と未追跡のファイルまでを見る */
export function decideLocal(base = null, root = ROOT) {
  const ref = base ?? git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], root)?.trim();
  const from = ref ? git(['merge-base', ref, 'HEAD'], root)?.trim() : null;
  const diff = from ? git(['diff', '--name-only', from], root) : null;
  const untracked = git(['ls-files', '--others', '--exclude-standard'], root);
  const changed = diff === null || untracked === null ? null : `${diff}${untracked}`.split('\n').filter(Boolean);
  const head = jsonOrNull(fs.readFileSync(path.join(root, 'process.config.json'), 'utf8'));
  return decide({ event: 'pull_request', changed, base: from ? jsonOrNull(git(['show', `${from}:process.config.json`], root)) : null, head, paths: readPathsFile(root).paths });
}

function main() {
  const event = process.env.EVENT ?? process.env.GITHUB_EVENT_NAME ?? '';
  const before = process.env.BEFORE ?? '';
  let result;
  try {
    const { paths } = readPathsFile();
    const head = jsonOrNull(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
    // PR は基底ブランチと、push は直前のコミットと比べる。ブランチの作成の push は、比べる相手が無い
    const from = event === 'pull_request' ? `origin/${process.env.BASE_REF ?? ''}` : event === 'push' && before && !/^0+$/.test(before) ? before : null;
    const diff = from ? git(['diff', '--name-only', from, 'HEAD']) : null;
    const base = from ? jsonOrNull(git(['show', `${from}:process.config.json`])) : null;
    result = decide({ event, changed: diff === null ? null : diff.split('\n').filter(Boolean), base, head, paths });
  } catch (e) {
    result = { run: true, reason: `変更の範囲を決められないため、自己試験を走らせます(${e.message})` };
  }
  console.log(`::notice::自己試験: ${result.run ? '実行' : '省略'}。${result.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `selftest=${result.run}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
