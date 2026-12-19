// 隔離が効いていないことの表示(isolation-notice.mjs)の試験。隔離が経路を拒むことは、ここでは確かめない。
//
//   node scripts/gate/test-isolation-notice.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolationGap, noticeOutput, sandboxEnabled } from './isolation-notice.mjs';
import { mergeHookRegistration } from './config.mjs';
import { usageGuard } from './usage.mjs';
usageGuard(import.meta.url);

let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).slice(0, 400)}`}`);
}

const all = () => true;
const without = (x) => (n) => n !== x;
const wsl2 = '6.6.87.1-microsoft-standard-WSL2';
check('WSL2 で道具があれば出さない', isolationGap({ platform: 'linux', release: wsl2, enabled: true, canRun: all }) === null);
check('macOS では出さない', isolationGap({ platform: 'darwin', enabled: true, canRun: () => false }) === null);
check('ネイティブの Windows では出す', /Windows/.test(isolationGap({ platform: 'win32', enabled: true, canRun: all })));
check('WSL1 では出す', /WSL1/.test(isolationGap({ platform: 'linux', release: '4.4.0-19041-Microsoft', enabled: true, canRun: all })));
for (const t of ['bwrap', 'socat']) check(`Linux で ${t} が動かなければ出す`, isolationGap({ platform: 'linux', release: '6.8.0', enabled: true, canRun: without(t) })?.includes(t));
check('設定が有効でなければ、どの基盤でも出す', ['linux', 'darwin', 'win32'].every((platform) => /sandbox\.enabled/.test(isolationGap({ platform, release: wsl2, enabled: false, canRun: all }))));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-'));
fs.mkdirSync(path.join(dir, '.claude'));
check('設定が無ければ有効と読まない', sandboxEnabled(dir) === false);
fs.writeFileSync(path.join(dir, '.claude/settings.json'), '{"sandbox":{"enabled":true}}');
check('版管理下の設定を読む', sandboxEnabled(dir) === true);
fs.writeFileSync(path.join(dir, '.claude/settings.local.json'), '{"sandbox":{"enabled":false}}');
check('各自の設定で外していれば、そちらを読む', sandboxEnabled(dir) === false);
fs.rmSync(dir, { recursive: true, force: true });

const out = noticeOutput('理由');
check('利用者の画面と担い手の文脈の両方へ出す', out.systemMessage.startsWith('隔離は効いていない') && out.hookSpecificOutput.additionalContext === out.systemMessage && out.hookSpecificOutput.hookEventName === 'SessionStart');

// 旧い版の登録(Bash だけの照合子)を持つ採用者は、二重に足さずに照合子を広げる
const old = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node .claude/hooks/guard-bash.mjs', timeout: 15 }] }] } };
const groups = mergeHookRegistration(old).hooks.PreToolUse.filter((g) => JSON.stringify(g).includes('guard-bash.mjs'));
check('旧い登録の照合子を、PowerShell を含む形へ広げる(登録は 1 つのまま)', groups.length === 1 && groups[0].matcher === 'Bash|PowerShell', JSON.stringify(groups));

console.log(failures ? `\n隔離の表示の試験: ${checks} 件のうち ${failures} 件が期待と一致しません` : `\n隔離の表示の試験: ${checks} 件が期待と一致しました`);
process.exit(failures ? 1 : 0);
