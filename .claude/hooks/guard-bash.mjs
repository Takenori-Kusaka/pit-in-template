// 強制層: ホスティングへの書き込みの操作の遮断(抑止の層)
//
// PreToolUse(Bash と PowerShell の道具)で起動します。AI の担い手が、ホスティング(GitHub)の上で人の名義の操作になりうる次のものを
// 実行するのを拒否します(標準 第3章 3.5.3「人と AI の担い手の名義」の要求事項4):
//   - 変更の承認・レビュー(gh pr review)
//   - 変更のマージ(gh pr merge)。人が構成で AI の担い手のマージを許した場合(.claude/guard.json の performerMerge が true。
//     /process-change の settings.guard.performerMerge)に限り、「gh pr merge <番号> [オプション]」を単独の命令で実行する形だけを通す。
//     その場合も、許可した指定の一覧に無いもの(--admin・--auto・-R/--repo など)、既定ブランチ以外を取り込み先とする PR、統制の設定を変える PR、
//     取り込みが本番への反映を直接起動する構成、確かめられない場合は拒否する(人がマージする)
//   - 書き込みの形の gh api(-X・--method が GET 以外、-f・-F・--field・--raw-field・--input による POST、GraphQL の mutation と、
//     中身を確かめられないファイルから渡す GraphQL の問い合わせ)
//   - 記録用ブランチ records への git push
//   - 認証情報そのものの読み出し(gh auth token、gh auth status --show-token、GH_TOKEN・GITHUB_TOKEN の展開、printenv)
//   - curl・wget などによる GitHub の API への GET 以外の要求
// 区画は ; & && || | 改行 ( ) { } バッククォートと $( で分け、bash -c・sh -c・eval・pwsh -c の中も同じ規則で見ます。
// 名義を共有する構成(担い手が人の認証情報で動く構成)では、これらの操作はホスティングの記録の上で人の操作と区別できません。
//
// これは**抑止の層**であり、名義の分離ではありません。担い手が書いたプログラム・スクリプトから API や git を呼ぶ経路、
// 変数の展開や命令の組み立てによる回避、ブランチ保護の変更を Web の画面で行う経路は止めません。
// 「遮断が0件だから担い手は人の名義で操作していない」とは記録できません。
// 拒否した操作は .claude/denied.log へ残します。guard.enabled に依らず有効です(緩める向きの一時緩和の対象にしない)。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * 命令文を区画の配列にする。区切りは ; & && || | 改行 ( ) { } とバッククォート。引用符の中の区切りは分けない。
 * $( は区切りとして扱い、中の命令を別の区画として見る(二重引用符の中を含む)。厳密なシェルの解釈ではない
 */
export function segmentsOf(command) {
  const out = [];
  let cur = '';
  let q = null;
  let sub = 0; // 二重引用符の中で開いた $( の深さ
  const s = String(command ?? '');
  const flush = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") {
      cur += c;
      if (c === "'") q = null;
      continue;
    }
    if (q === '"') {
      if (c === '$' && s[i + 1] === '(') {
        flush();
        sub++;
        i++;
        continue;
      }
      if (c === ')' && sub > 0) {
        flush();
        sub--;
        continue;
      }
      if (c === '`') {
        flush();
        continue;
      }
      cur += c;
      if (c === '"' && s[i - 1] !== '\\') q = null;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      cur += c;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      flush();
      i++;
      continue;
    }
    if (';&|\n(){}`'.includes(c)) {
      flush();
      continue;
    }
    cur += c;
  }
  flush();
  return out;
}

/** 区画を語に分ける(引用符を外す。閉じていない引用符は、残りを1語とする。厳密なシェルの解釈ではない) */
function wordsOf(seg) {
  const words = [];
  const re = /"((?:\\.|[^"\\])*)"?|'([^']*)'?|(\S+)/g;
  let m;
  while ((m = re.exec(seg))) words.push(m[1] ?? m[2] ?? m[3]);
  return words;
}

const WRITE_METHODS = /^(POST|PUT|PATCH|DELETE)$/i;
const API_HOST = /(^|[/.@])api\.github\.com\b|\/graphql\b|\/api\/v3\b/i;
// 前置きの語(実行するプログラムの前に置かれ、それ自体は命令でないもの)
const PREFIX_WORDS = new Set(['command', 'exec', 'env', 'sudo', 'nohup', 'time', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'nice', 'stdbuf', 'ionice']);
const TOKEN_NAMES = /^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/;
const TOKEN_VARS = /(?:\$\{?(?:env:)?|\b(?:Get-Item|gi|Get-Content|gc|cat|type|Get-ChildItem|gci|ls|dir)\s+(?:-\S+\s+)*["']?env:[\\/]?)(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\b/i;

/** 区画の先頭の前置き・環境変数の代入を読み飛ばし、[命令の名, 残りの語] を返す */
function commandOf(w) {
  let i = 0;
  while (i < w.length) {
    const x = w[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(x) || PREFIX_WORDS.has(x)) {
      i++;
      continue;
    }
    // PowerShell の変数への代入($x = gh …)
    if (/^\$[\w:]+$/.test(x) && w[i + 1] === '=') {
      i += 2;
      continue;
    }
    if (x === 'timeout') {
      i++;
      while (i < w.length && w[i].startsWith('-')) i++;
      i++; // 時間
      continue;
    }
    if (x === 'xargs') {
      i++;
      while (i < w.length && w[i].startsWith('-')) i += /^-(n|L|P|I|d|E|s)$/.test(w[i]) ? 2 : 1;
      continue;
    }
    break;
  }
  // Windows の路の区切り(\)と大文字小文字の違いも同じ命令と読む(GH.exe・C:\\bin\\gh.exe)
  const name = path.basename(String(w[i] ?? '').replace(/\\/g, '/')).replace(/\.exe$/i, '');
  return [/^(gh|git|curl|wget|bash|sh)$/i.test(name) ? name.toLowerCase() : name, w.slice(i + 1)];
}

/** gh の引数から、フラグ(-R x / --repo x など)を除いた語の並びを返す */
function ghWords(rest) {
  const out = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a === '-R' || a === '--repo' || a === '--hostname') {
      k++;
      continue;
    }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

/**
 * 命令文が、ホスティングへの書き込みの操作か認証情報の読み出しを含めば理由の文を、含まなければ null を返す。
 * 区画ごとに見る。1つでも当たれば拒否する
 */
export function hostingWriteOf(command, { performerMerge = false } = {}) {
  const text = String(command ?? '');
  if (performerMerge === true && mergeTargetOf(text) !== null) return null;
  const what = checkCommand(text, 0);
  if (what && performerMerge === true && what.startsWith('gh pr merge')) {
    return `${what}。許した構成で通すのは「gh pr merge <番号> [オプション]」を単独の命令で実行する形だけ(指定はマージの方式・件名・本文・--delete-branch・--match-head-commit などに限る。--admin・--auto・-R・--repo、$ や \\ を含む値、パイプやリダイレクトの 2>&1、ほかの命令との連結は通さない)`;
  }
  return what;
}

// 許した構成で通す gh pr merge の指定(許可リスト。一覧に無い指定は拒否する)。値を取らないものと、値を取るもの
const MERGE_BOOL_LONG = new Set(['--merge', '--squash', '--rebase', '--delete-branch']);
const MERGE_VALUE_LONG = new Set(['--body', '--body-file', '--subject', '--author-email', '--match-head-commit']);
const MERGE_BOOL_SHORT = 'dmrs';
const MERGE_VALUE_SHORT = 'bFtA';

/**
 * 単独の命令を、シェルが渡す引数の並びに分ける。シェルごとに読み方が分かれる書き方(引用の外の $・\・展開の記号、
 * 二重引用符の中の $・\・バッククォート、全角の引用符、閉じていない引用符)を含むものは null
 */
function strictWordsOf(text) {
  if (/[\u2018-\u201F]/.test(text)) return null;
  const words = [];
  let cur = null;
  let q = null;
  for (const c of text) {
    if (q) {
      if (c === q) q = null;
      else if (q === '"' && '$\\`'.includes(c)) return null;
      else cur += c;
      continue;
    }
    if (c === ' ' || c === '\t') {
      if (cur !== null) words.push(cur);
      cur = null;
      continue;
    }
    if ('$\\`<>*?[]{}(),;&|\r\n'.includes(c) || (cur === null && '#@~'.includes(c))) return null;
    if (c === '"' || c === "'") {
      q = c;
      cur ??= '';
      continue;
    }
    cur = (cur ?? '') + c;
  }
  if (q) return null;
  if (cur !== null) words.push(cur);
  return words;
}

/**
 * 許した構成で通してよい形のマージなら PR の番号を、そうでなければ null を返す。
 * 通すのは、命令の全体が「gh pr merge <番号> [オプション]」の1区画だけの形。前置き・環境変数の代入・別のシェル・連結を含む形は通さない
 * (確かめた作業ディレクトリ・ブランチ・リポジトリと、実際にマージするものがずれないようにするため)。
 * オプションは gh の読み方(--指定=値、短い指定の束ね、値を続けて書く形)で分け、許可リストに無いものがあれば通さない
 */
export function mergeTargetOf(command) {
  const text = String(command ?? '').trim();
  const segs = segmentsOf(text);
  if (segs.length !== 1 || segs[0] !== text || TOKEN_VARS.test(text)) return null;
  const w = strictWordsOf(text);
  if (!w || !/^gh(\.exe)?$/i.test(w[0] ?? '') || w[1] !== 'pr' || w[2] !== 'merge') return null;
  const positional = [];
  for (let k = 3; k < w.length; k++) {
    const a = w[k];
    if (!a.startsWith('-')) {
      positional.push(a);
    } else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq < 0 ? a : a.slice(0, eq);
      if (MERGE_VALUE_LONG.has(name)) {
        if (eq < 0 && ++k >= w.length) return null;
      } else if (!MERGE_BOOL_LONG.has(a)) return null;
    } else {
      if (a.length < 2) return null;
      for (let j = 1; j < a.length; j++) {
        if (MERGE_BOOL_SHORT.includes(a[j])) continue;
        if (!MERGE_VALUE_SHORT.includes(a[j])) return null;
        // 値を取る指定の後ろの文字は、その値。無ければ次の語が値
        if (j === a.length - 1 && ++k >= w.length) return null;
        break;
      }
    }
  }
  return positional.length === 1 && /^[0-9]+$/.test(positional[0]) ? positional[0] : null;
}

/**
 * 通してよい形のマージについて、PR の中身と構成を確かめる。拒否の理由の文を返し、通すなら null を返す。
 * 確かめられない場合は拒否する(安全側)。見るもの: 取り込み先が既定ブランチか、変更のファイルが統制の設定に当たるか、
 * 取り込みが本番への反映を直接起動する workflow があるか。判定記録・協働の確定・必須の検査の通過は読まない(手順と常駐の規則による)。
 * 統制の設定を変える PR は、承認の記録の有無を読まずに拒否する(承認のレビュー・本人の回答の写しのどちらも、このフックは確かめない)
 */
export async function mergeBlockOf(number, { root = ROOT, cwd = root, run } = {}) {
  const deadline = Date.now() + 10_000; // フックの上限(15秒)より前に、拒否して終える
  const gh =
    run ??
    ((args) => execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.max(1, deadline - Date.now()), maxBuffer: 16 * 1024 * 1024 }));
  try {
    const { THRESHOLD_FILES, controlTouchedOf, splitThresholdGlobs, deployWorkflowsOf } = await import('../../scripts/gate/check-pr.mjs');
    const pr = JSON.parse(gh(['pr', 'view', number, '--json', 'baseRefName,changedFiles']));
    const def = JSON.parse(gh(['repo', 'view', '--json', 'defaultBranchRef']))?.defaultBranchRef?.name;
    if (!def || !pr.baseRefName) return `gh pr merge ${number}(取り込み先か既定ブランチを読めない)`;
    if (pr.baseRefName !== def) return `gh pr merge ${number}(取り込み先 ${pr.baseRefName} が既定ブランチ ${def} でない)`;
    const listed = gh(['api', `repos/{owner}/{repo}/pulls/${number}/files`, '--paginate', '--jq', '.[] | "F\\t" + .filename, "P\\t" + (.previous_filename // empty)']);
    const rows = String(listed).split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
    const count = rows.filter((r) => r[0] === 'F').length;
    if (!count || count !== pr.changedFiles) return `gh pr merge ${number}(変更のファイルの一覧を全件は読めない)`;
    let extra = [];
    const readJson = (f) => (fs.existsSync(path.join(root, f)) ? JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')) : null);
    const stack = readJson('process.config.json')?.adapters?.stack;
    if (stack) {
      const { plain, keyed } = splitThresholdGlobs(readJson(`adapters/${stack}.json`)?.thresholdFiles ?? []);
      // 依存と設定を兼ねるファイル(ファイル#表)は、表の中身を比べず、ファイルの変更を統制の設定の変更に数える(厳しい側)
      extra = [...plain, ...keyed.map((k) => k.file)];
    }
    const files = rows.map((r) => ({ path: r[1] }));
    const control = controlTouchedOf(files, [...THRESHOLD_FILES, ...extra, 'process.config.json']);
    if (control.length) return `gh pr merge ${number}(統制の設定を変える PR: ${control.slice(0, 3).join(', ')}${control.length > 3 ? ` ほか ${control.length - 3} 件` : ''}。人がマージする)`;
    const dir = path.join(root, '.github/workflows');
    const workflows = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => `.github/workflows/${f}`) : [];
    const deploy = deployWorkflowsOf(workflows, (f) => fs.readFileSync(path.join(root, f), 'utf8'));
    if (deploy.length) return `gh pr merge ${number}(取り込みが本番への反映を直接起動する構成: ${deploy.join(', ')})`;
    return null;
  } catch {
    return `gh pr merge ${number}(PR の内容を確かめられない)`;
  }
}

function checkCommand(command, depth) {
  if (depth > 3) return null;
  // 認証情報の変数の展開(単一引用符の中は展開されないため除く)
  if (TOKEN_VARS.test(command.replace(/'[^']*'/g, ''))) return '認証情報の変数(GH_TOKEN・GITHUB_TOKEN)の読み出し';
  for (const seg of segmentsOf(command)) {
    const [head, rest] = commandOf(wordsOf(seg));
    // 別のシェルへ渡した命令文(bash -c "..."・eval "...")は、中を同じ規則で見る
    if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(head)) {
      const k = rest.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (k >= 0 && rest[k + 1]) {
        const r = checkCommand(rest[k + 1], depth + 1);
        if (r) return r;
      }
      continue;
    }
    if (/^(pwsh|powershell)$/i.test(head)) {
      const k = rest.findIndex((a) => /^-(c|command)$/i.test(a));
      if (k >= 0 && rest[k + 1]) {
        const r = checkCommand(rest.slice(k + 1).join(' '), depth + 1);
        if (r) return r;
      }
      continue;
    }
    if (head === 'eval') {
      const r = checkCommand(rest.join(' '), depth + 1);
      if (r) return r;
      continue;
    }
    if (head === 'printenv' && rest.some((a) => TOKEN_NAMES.test(a))) return 'printenv による認証情報の読み出し';
    if (head === 'git' && rest[0] === 'push' && rest.slice(1).some((a) => /(^|:)(refs\/heads\/)?records$/.test(a))) return 'git push による記録用ブランチ records への書き込み';
    if (head === 'gh') {
      const [sub, sub2] = ghWords(rest);
      if (sub === 'pr' && (sub2 === 'review' || sub2 === 'merge')) return `gh pr ${sub2}(変更の${sub2 === 'review' ? 'レビュー・承認' : 'マージ'})`;
      if (sub === 'auth' && sub2 === 'token') return 'gh auth token(認証情報そのものの読み出し)';
      if (sub === 'auth' && rest.includes('--show-token')) return 'gh auth の --show-token(認証情報そのものの読み出し)';
      if (sub === 'api') {
        const args = rest.slice(rest.indexOf('api') + 1);
        let method = null;
        for (let k = 0; k < args.length; k++) {
          const a = args[k];
          if (a === '-X' || a === '--method') method = String(args[k + 1] ?? '');
          else if (/^--method=/.test(a)) method = a.slice('--method='.length);
          else if (/^-X./.test(a)) method = a.slice(2).replace(/^=/, '');
        }
        if (method && WRITE_METHODS.test(method)) return `gh api の ${method.toUpperCase()}(ホスティングへの書き込み)`;
        const FIELD = /^(-f|-F|--field|--raw-field|--input)$/;
        const FIELD_ATTACHED = /^(-f|-F|--field=|--raw-field=|--input=)./;
        const hasField = args.some((a) => FIELD.test(a) || FIELD_ATTACHED.test(a));
        const fieldValues = args.filter((a, k) => FIELD_ATTACHED.test(a) || FIELD.test(args[k - 1] ?? ''));
        if (args.includes('graphql')) {
          if (/\bmutation\b/i.test(seg)) return 'gh api graphql の mutation(ホスティングへの書き込み)';
          // 問い合わせをファイルから渡す形(--input・query=@file)は、中身を確かめられないため拒否する
          if (args.some((a) => a === '--input' || /^--input=/.test(a)) || fieldValues.some((a) => /=@/.test(a))) return 'gh api graphql の問い合わせをファイルから渡す形(mutation かを確かめられない)';
          continue;
        }
        if (hasField && !(method && /^GET$/i.test(method))) return 'gh api の -f・-F・--input(既定で POST になる。ホスティングへの書き込み)';
      }
      continue;
    }
    if (['curl', 'wget', 'http', 'https', 'xh'].includes(head) && rest.some((a) => API_HOST.test(a))) {
      const writes = rest.some(
        (a, k) =>
          ((a === '-X' || a === '--request' || a === '--method') && WRITE_METHODS.test(String(rest[k + 1] ?? ''))) ||
          /^(-X|--request=|--method=)(POST|PUT|PATCH|DELETE)$/i.test(a) ||
          /^(-d|-F|-T)./.test(a) ||
          /^(-d|--data|--data-raw|--data-binary|--data-urlencode|--json|-F|--form|-T|--upload-file|--post-data|--post-file)(=|$)/.test(a)
      );
      if (writes) return `${head} による GitHub の API への書き込み`;
    }
    if (/^(Invoke-RestMethod|Invoke-WebRequest|irm|iwr)$/i.test(head) && API_HOST.test(seg) && /-Method\s+(Post|Put|Patch|Delete)\b/i.test(seg)) return `${head} による GitHub の API への書き込み`;
  }
  return null;
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

async function main() {
  let input;
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    process.exit(0);
  }
  const command = input?.tool_input?.command;
  if (typeof command !== 'string' || !command.trim()) process.exit(0);
  let denyLog = '.claude/denied.log';
  let performerMerge = false;
  try {
    const guard = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/guard.json'), 'utf8'));
    denyLog = guard.denyLog ?? denyLog;
    performerMerge = guard.performerMerge === true;
  } catch {
    /* guard.json が無くても遮断は続ける(マージも拒否する) */
  }
  let what = hostingWriteOf(command, { performerMerge });
  if (!what && performerMerge) {
    const number = mergeTargetOf(command);
    if (number !== null) what = await mergeBlockOf(number, { cwd: typeof input.cwd === 'string' ? input.cwd : ROOT });
  }
  if (!what) process.exit(0);
  try {
    fs.appendFileSync(path.join(ROOT, denyLog), `${new Date().toISOString()}\thosting-write\t${what}\n`);
  } catch {
    /* 記録に失敗しても遮断は続ける */
  }
  console.error(
    `[強制層] ${what} を拒否しました。\n\n` +
      'AI の担い手は、ホスティングの上で承認・レビュー・記録用ブランチへの push・書き込みの操作と、認証情報の読み出しをしません。' +
      'マージは、人が構成で許した場合(/process-change の settings.guard.performerMerge)に限り、条件を満たすものを行います。' +
      '人の認証情報で動く構成では、これらの操作はホスティングの記録の上で人の操作と区別できないためです(標準 第3章 3.5.3、CLAUDE.md の常駐の規則)。' +
      '人へ引き渡してください(受信箱のラベル)。読み取りの gh api(GET)は使えます'
  );
  process.exit(2);
}

// フックとして起動されたときだけ標準入力を読む(テストからは import できる)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 失敗は拒否に倒す(終了コード 2)
  main().catch((e) => {
    console.error(`[強制層] 確かめに失敗したため拒否しました: ${e?.message ?? e}`);
    process.exit(2);
  });
}
