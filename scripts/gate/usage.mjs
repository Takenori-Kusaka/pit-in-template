// 検査スクリプトの `--help` と、知らない引数の扱い(利用者が直接呼ぶ scripts/gate のもの用の小さな関数)。
//
// 使い方(スクリプトの先頭の import の直後に 1 行): usageGuard(import.meta.url, { known: ['--from', '--to'] })
//   --help / -h   スクリプトの先頭のコメント(使い方)を出して終了コード 0 で終える。検査は始めない
//   known を渡した場合、その一覧に無い `-` で始まる引数は、知らない引数として使い方を添えて終了コード 2 で終える
//   known を渡さない場合は --help だけを受け、ほかの引数は従来どおり各スクリプトが読む
// 他のスクリプトから import されたときは何もしない(実行したスクリプト自身だけが対象)。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** スクリプトの先頭の連続したコメント行(使い方)。shebang は除く */
export function usageText(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('#!')) continue;
    if (!line.startsWith('//')) break;
    out.push(line.replace(/^\/\/ ?/, ''));
  }
  return out.join('\n').trimEnd() || `使い方の記載がありません(${path.basename(file)})`;
}

/** 引数を調べ、--help か知らない引数なら使い方を出して終える。args は試験用 */
export function usageGuard(metaUrl, { known = null, args = process.argv.slice(2), entry = process.argv[1], exit = (c) => process.exit(c) } = {}) {
  const file = fileURLToPath(metaUrl);
  if (!entry || path.resolve(entry) !== file) return;
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usageText(file));
    exit(0);
    return;
  }
  if (!known) return;
  const unknown = args.filter((a) => a.startsWith('-') && !known.includes(a));
  if (unknown.length) {
    console.log(`知らない引数: ${unknown.join(' ')}\n\n${usageText(file)}\n\n受け付ける引数: ${known.join(' ')}`);
    exit(2);
  }
}
