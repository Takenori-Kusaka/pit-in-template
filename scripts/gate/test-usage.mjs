// 検査スクリプトの --help と知らない引数の扱い(usage.mjs)の試験。
//
//   node scripts/gate/test-usage.mjs
//
// 実物の aggregate-evidence・g5-local・next を --help と知らない引数で呼び、検査を始めずに使い方を出して終えることを確かめる。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checker } from './e2e-fixture.mjs';
import { usageGuard } from './usage.mjs';

const { check, finish } = checker();
const dir = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args) => spawnSync(process.execPath, [path.join(dir, script), ...args], { encoding: 'utf8', timeout: 30000 });

for (const s of ['aggregate-evidence.mjs', 'g5-local.mjs', 'next.mjs', 'spec-lint.mjs', 'preflight.mjs']) {
  const r = run(s, ['--help']);
  check(`${s} --help: 使い方を出し、終了コード 0`, r.status === 0 && /node scripts\/gate|使い方|を/.test(r.stdout) && r.stdout.split('\n').length > 3, `${r.status} ${r.stdout.slice(0, 120)}`);
}
for (const s of ['aggregate-evidence.mjs', 'g5-local.mjs', 'next.mjs']) {
  const r = run(s, ['--bogus']);
  check(`${s}: 知らない引数は使い方を添えて終了コード 2(検査を始めない)`, r.status === 2 && /知らない引数: --bogus/.test(r.stdout) && /受け付ける引数/.test(r.stdout), `${r.status} ${r.stdout.slice(0, 120)}`);
}
// 受け付ける引数と、引数の値は止めない
let code = null;
usageGuard(import.meta.url, { known: ['--from', '--to'], args: ['--from', 'v1', '--to', 'HEAD'], entry: fileURLToPath(import.meta.url), exit: (c) => { code = c; } });
check('既知の引数と値は止めない', code === null);
usageGuard(import.meta.url, { known: ['--from'], args: ['--x'], entry: 'other.mjs', exit: (c) => { code = c; } });
check('実行したスクリプト以外では何もしない', code === null);
finish();
