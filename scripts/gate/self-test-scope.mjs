// 自己試験(gate-g5.yml の contract ジョブの中の scripts/gate/test-*.mjs)を、PR で走らせる変更を決める。
//
// 既定で走らせるのは次の 2 つに限る(製品だけの変更では走らせない)。
//   1. テンプレートの更新を取り込む変更(構成の template の記録が変わる。種別 intake の記録が足される)
//   2. 自己試験が読むファイルに触れる変更(集合は self-test-paths.json。試験のソースから洗い出す)
// push・手動の起動・ワークフロー呼び出し(PR でない契機)は、これまでどおり常に走らせる。
// 構成の selfTest.run が "always" なら、PR でも毎回走らせる(適用の開始の前に選ぶ)。
//
// 失う見込み(確かめていない): 製品だけの変更では、検査の部品の壊れ(環境の違い・依存の更新)の発見が、
// 次に統制のファイルに触れるか更新を取り込む時まで遅れる。
//
// 使い方:
//   node scripts/gate/self-test-scope.mjs           PR の変更を見て、GITHUB_OUTPUT へ selftest=true|false を書く(CI)
//   node scripts/gate/self-test-scope.mjs --write   試験のソースから集合を洗い出し、self-test-paths.json を書き直す
//
// 洗い出し(deriveReadSet): 試験(test-*.mjs)と、そこから相対の import でたどれる全モジュール(config.mjs など、
// 間接の読みを含む)の文字列から、リポジトリ直下の名で始まるパスを集め、直下の単位へ寄せる。
// 直下がディレクトリなら <名>/** 、ファイルならそのファイル。docs・specs は採用先の記録の置き場で、試験は写すだけで
// 中身を照らさないので、試験でないモジュールが名指しするファイルだけを入れる(置き場全体は入れない)。
// 確かめないこと: 実行時に組み立てるパス(静的な接頭辞より先)と、作業ツリーの複製が写すだけのファイル。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT, matchGlob } from './config.mjs';

export const PATHS_FILE = 'scripts/gate/self-test-paths.json';
/** 採用先の記録の置き場。置き場全体は読みに数えず、試験でないモジュールが名指しするファイルだけを数える */
export const RECORD_DIRS = ['docs', 'specs'];
const SKIP_TOP = new Set(['.git', 'node_modules', 'evidence', 'coverage']);

const lf = (t) => String(t ?? '').replace(/\r\n/g, '\n');
const posix = (p) => p.replace(/\\/g, '/');

/** 試験のソースと、そこから相対の import でたどれるモジュール(絶対パス → 試験か)。直接と間接の読みの両方を拾うため */
export function sourcesOf(root = ROOT) {
  const dir = path.join(root, 'scripts/gate');
  const out = new Map();
  const queue = fs.readdirSync(dir).filter((f) => /^test-.*\.mjs$/.test(f)).map((f) => [path.join(dir, f), true]);
  while (queue.length) {
    const [file, isTest] = queue.shift();
    if (out.has(file)) continue;
    if (!fs.existsSync(file)) continue;
    out.set(file, isTest);
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from\s+|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const next = path.resolve(path.dirname(file), m[1]);
      if (/\.(mjs|js)$/.test(next)) queue.push([next, false]);
    }
  }
  return out;
}

const LITERAL = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const PATHLIKE = /^\.?[A-Za-z0-9_][\w.-]*(?:\/[\w.*-]*)*\/?$/;

/** 試験とそのモジュールが読むファイルの集合(直下の単位)。topLevel は直下の名の一覧(採用先の製品の置き場を混ぜないため、テンプレートの一覧を渡す) */
export function deriveReadSet(root = ROOT, topLevel = null) {
  const tops = new Map();
  for (const n of topLevel ?? fs.readdirSync(root)) {
    if (SKIP_TOP.has(n)) continue;
    const abs = path.join(root, n);
    if (fs.existsSync(abs)) tops.set(n, fs.statSync(abs).isDirectory());
  }
  const set = new Set();
  for (const [file, isTest] of sourcesOf(root)) {
    const text = lf(fs.readFileSync(file, 'utf8'));
    for (const m of text.matchAll(LITERAL)) {
      let s = m[2];
      if (m[1] === '`') s = s.split('${')[0];
      s = posix(s).replace(/^\.\//, '');
      if (!PATHLIKE.test(s)) continue;
      const top = s.split('/')[0];
      if (!tops.has(top)) continue;
      if (!tops.get(top)) set.add(top);
      else if (RECORD_DIRS.includes(top)) {
        if (!isTest && /^[^/]+(?:\/[^/]+)*\/[^/]*\.[A-Za-z0-9]+$/.test(s) && !s.includes('*')) set.add(s);
      } else set.add(`${top}/**`);
    }
  }
  return [...set].sort();
}

/** self-test-paths.json を読む({ topLevel, paths }) */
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
 * 走らせるか。event は github.event_name、changed は PR の変更のファイル、base・head は構成。
 * PR でない契機は常に走らせる。構成の selfTest.run が "always" なら毎回走らせる。
 */
export function decide({ event, changed = [], base = null, head = null, paths = [] }) {
  if (event !== 'pull_request') return { run: true, reason: `PR でない契機(${event || '不明'})は、常に自己試験を走らせます` };
  if (head?.selfTest?.run === 'always') return { run: true, reason: '構成の selfTest.run が always のため、毎回走らせます' };
  if (intakeChanged(base, head)) return { run: true, reason: 'テンプレートの更新の取り込み(構成の template の記録の変更)です' };
  // 判定の集合と判定のコードに触れる変更は、集合の中身に依らず常に走らせる(集合を空にして自己試験を外す経路を塞ぐ)
  const judge = changed.map(posix).filter((f) => f === PATHS_FILE || f === 'scripts/gate/self-test-scope.mjs');
  const hit = [...judge, ...touchedReadSet(changed, paths)];
  if (hit.length) return { run: true, reason: `自己試験が読むファイルに触れています(${hit.slice(0, 5).join(', ')}${hit.length > 5 ? ` ほか ${hit.length - 5} 件` : ''})` };
  return { run: false, reason: '製品だけの変更のため、自己試験を飛ばします(更新の取り込みと、自己試験が読むファイルの変更では走ります。構成の selfTest.run を always にすると毎回走ります)' };
}

function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--write')) {
    const topLevel = fs.readdirSync(ROOT).filter((n) => !SKIP_TOP.has(n)).sort();
    const paths = deriveReadSet(ROOT, topLevel);
    const note = '自己試験が読むファイルの集合。試験(scripts/gate/test-*.mjs)のソースから self-test-scope.mjs が洗い出す。手で書かない: node scripts/gate/self-test-scope.mjs --write。照合は test-push-trigger.mjs';
    fs.writeFileSync(path.join(ROOT, PATHS_FILE), `${JSON.stringify({ note, topLevel, paths }, null, 2)}\n`);
    console.log(`${PATHS_FILE} を書きました(${paths.length} 件)`);
    return;
  }
  const event = process.env.EVENT ?? process.env.GITHUB_EVENT_NAME ?? '';
  const baseRef = process.env.BASE_REF ?? '';
  let result;
  try {
    const { paths } = readPathsFile();
    let head = null;
    try { head = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8')); } catch { /* 読めなければ既定 */ }
    let changed = [];
    let base = null;
    if (event === 'pull_request') {
      const diff = git(['diff', '--name-only', `origin/${baseRef}`, 'HEAD']);
      if (diff === null) throw new Error(`基底 origin/${baseRef} との差分を取れません`);
      changed = diff.split('\n').filter(Boolean);
      const b = git(['show', `origin/${baseRef}:process.config.json`]);
      try { base = b ? JSON.parse(b) : null; } catch { base = null; }
    }
    result = decide({ event, changed, base, head, paths });
  } catch (e) {
    result = { run: true, reason: `変更の範囲を決められないため、自己試験を走らせます(${e.message})` };
  }
  console.log(`::notice::自己試験: ${result.run ? '実行' : '省略'}。${result.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `selftest=${result.run}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
