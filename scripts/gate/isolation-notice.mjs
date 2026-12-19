// 実行基盤の隔離が効かない端末で、セッションの始まりに「隔離は効いていない」と毎回出す(標準 第5章 5.8.6 要求事項3)。
//
//   node scripts/gate/isolation-notice.mjs    SessionStart のフック。効いていないと分かるときだけ、利用者と文脈へ出す
//
// 権限設定の sandbox は、使えない端末では黙って外れる(道具の既定。sandbox.failIfUnavailable を true にした構成は起動しない)。
// 見るのは、基盤の種類・要る道具の有無・設定の値・入れ物(bwrap)が 1 回動くことだけで、隔離が経路を拒むことは確かめない。
// **何も出ないことを、隔離が効いている根拠にしない**。止める検査ではない(フックの失敗で作業を止めない。常に 0 で終わる)。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 隔離が効いていない理由の文。効いていないと言えなければ null(純関数) */
export function isolationGap({ platform, release = '', enabled, canRun }) {
  if (enabled !== true) return '権限設定の sandbox.enabled が true でない';
  if (platform === 'win32') return 'ネイティブの Windows では隔離が働かない。隔離を使うには WSL2 で動かす';
  if (platform === 'darwin') return null;
  if (platform !== 'linux') return `この基盤(${platform})では隔離が働かない`;
  if (/microsoft/i.test(release) && !/wsl2|microsoft-standard/i.test(release)) return 'WSL1 では隔離が働かない。WSL2 へ移す';
  if (!canRun('socat')) return 'socat が無い(Linux と WSL2 の隔離には bubblewrap と socat が要る)';
  if (!canRun('bwrap')) return 'bubblewrap(bwrap)が無いか、この端末では動かない';
  return null;
}

/** 版管理下の設定より、各自の settings.local.json を優先して sandbox.enabled を読む。利用者・管理用の設定は見ない */
export function sandboxEnabled(root = ROOT) {
  for (const f of ['.claude/settings.local.json', '.claude/settings.json']) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).sandbox?.enabled;
      if (typeof v === 'boolean') return v;
    } catch {
      // 無い・読めないファイルは次へ
    }
  }
  return false;
}

const PROBES = { socat: ['-V'], bwrap: ['--ro-bind', '/', '/', '--unshare-net', 'true'] };
const runs = (name) => spawnSync(name, PROBES[name], { stdio: 'ignore', timeout: 3000 }).status === 0;

/** フックの出力。利用者の画面(systemMessage)と、担い手の文脈の両方へ同じ事実を出す */
export function noticeOutput(gap) {
  const text =
    `隔離は効いていない: ${gap}。シェルの命令は、作業場所の外への書き込みと外への通信を止められずに動く。` +
    '「実行時に拒否する」の定めを満たさない構成なので、この端末の作業について本標準への適合を主張しない。';
  return { systemMessage: text, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const gap = isolationGap({ platform: process.platform, release: os.release(), enabled: sandboxEnabled(), canRun: runs });
    if (gap) console.log(JSON.stringify(noticeOutput(gap)));
  } catch {
    // 表示の失敗で作業を止めない
  }
}
