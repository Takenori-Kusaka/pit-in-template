// 出荷の集約(aggregate-evidence.mjs)が求める周辺の記録の、置き場と作り方の1か所の定義。
// 集約は置き場と求める条件をここから読み、next.mjs(/pit)は同じ定義から「出荷の前に手元で作る記録の未作成」を注記に出す。
// 何が欠落かの判定(中身の検査)は集約が持つ。ここは「在るか」の確認に要る所在だけを持つ。

import { DEFECT_FILE } from './verification-trace.mjs';

export const HANDOVER_FILE = 'docs/handover.md';
export const DEBT_FILE = 'docs/debt-ledger.md';
export const LICENSE_SCAN_FILE = 'evidence/license-scan.json';
export const SEEDED_SCAN_FILE = 'evidence/seeded-error-scan.json';

/**
 * 出荷の集約が G-7 の状態から求める条件(集約もここから読む)。
 * notOmitted: G-7 を省かない構成(未達も含む)で求める。active: G-7 が有効(required・simplified)で求める
 */
export const g7NotOmitted = (state) => state !== 'omitted';
export const g7Active = (state) => ['required', 'simplified'].includes(state);

/** when: 求める条件。make: 作る手引き。知財の検査記録・標識の走査記録は出荷の経路(CI)が作るので、手元の未作成には数えない */
export const SHIP_RECORDS = [
  { label: '運用引き継ぎ文書', file: HANDOVER_FILE, when: g7NotOmitted, make: 'cp templates/05-handover.md docs/handover.md' },
  { label: '技術負債台帳', file: DEBT_FILE, when: g7NotOmitted, make: 'cp templates/03-debt-ledger.md docs/debt-ledger.md' },
  { label: '欠陥の台帳', file: DEFECT_FILE, when: g7Active, make: 'cp templates/defect-ledger.md docs/defect-ledger.md' },
];

/**
 * 出荷の前に要る記録の未作成と、集約が欠落に数える D-0 節7 の有事の決定者の空欄を1行に要約する。何も無ければ null。
 * g7State: 構成の G-7 の状態。exists: リポジトリの根からの相対の所在が在るか。
 * emergencyMissing: continuityState(...).emergencyMissing(集約と同じ関数・同じ条件。D-0 が無いときは空)
 */
export function missingShipRecordsNote({ g7State, exists, emergencyMissing = [] }) {
  const required = SHIP_RECORDS.filter((r) => r.when(g7State));
  const missing = required.filter((r) => !exists(r.file));
  const parts = [];
  if (missing.length) {
    parts.push(`手元で作る記録 ${required.length} 件のうち ${missing.length} 件が未作成(止めない。知財・標識の走査記録は出荷の経路で作られる。手元で作るなら標識の走査は集約と同じ --from・--to を付ける): ${missing.map((r) => `${r.label} ${r.file}(${r.make})`).join(' / ')}`);
  }
  if (emergencyMissing.length) {
    parts.push(`D-0 節7 の有事の決定者の空欄 ${emergencyMissing.length} 欄(check-d0 は警告。集約は欠落にする): ${emergencyMissing.slice(0, 3).join(' / ')}${emergencyMissing.length > 3 ? ' ほか' : ''}`);
  }
  return parts.length ? `出荷の前に${parts.join('。出荷の前に')}` : null;
}
