// 検査スクリプトの --help と知らない引数の扱い(usage.mjs)の試験。
//
//   node scripts/gate/test-usage.mjs
//
// 実物の aggregate-evidence・g5-local・next を --help と知らない引数で呼び、検査を始めずに使い方を出して終えることを確かめる。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checker } from './e2e-fixture.mjs';
import { usageGuard } from './usage.mjs';

const { check, finish } = checker();
const dir = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args) => spawnSync(process.execPath, [path.join(dir, script), ...args], { encoding: 'utf8', timeout: 30000 });

for (const s of ['aggregate-evidence.mjs', 'g5-local.mjs', 'next.mjs', 'spec-lint.mjs', 'preflight.mjs']) {
  const r = run(s, ['--help']);
  check(`${s} --help: 使い方を出し、終了コード 0`, r.status === 0 && /node scripts\/gate|使い方|を/.test(r.stdout) && r.stdout.split('\n').length > 1, `${r.status} ${r.stdout.slice(0, 120)}`);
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
// 全部の --helpの --help は、使い方の行だけを出す(経緯の文・Issue 番号・ADR 番号・リポジトリ名を出さない。長くても 20 行)
const callers = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.startsWith('test-') && f !== 'usage.mjs' && fs.readFileSync(path.join(dir, f), 'utf8').includes('usageGuard('));
check('--help を持つスクリプトは 30 本', callers.length === 30, String(callers.length));
for (const s of callers) {
  const r = run(s, ['--help']);
  const lines = r.stdout.trimEnd().split('\n');
  check(`${s} --help: 使い方の行だけ(20 行以内。番号・リポジトリ名なし)`, r.status === 0 && lines.length <= 20 && /node scripts\/gate/.test(r.stdout) && !/#\d+|ADR-\d+|process-compass/.test(r.stdout), `${r.status} ${lines.length}行 ${r.stdout.slice(0, 200)}`);
}
// 記録を書く検査(標識の走査)は、--help と知らない引数で走査も記録の書き込みも始めない
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const scan = path.join(dir, 'seeded-error-scan.mjs');
  for (const [args, want] of [[['--help'], 0], [['--bogus'], 2]]) {
    const r = spawnSync(process.execPath, [scan, ...args], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
    check(`seeded-error-scan ${args[0]}: 終了コード ${want}・記録を書かない`, r.status === want && !fs.existsSync(path.join(tmp, 'evidence')), `${r.status} ${r.stdout.slice(0, 100)}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
finish();
