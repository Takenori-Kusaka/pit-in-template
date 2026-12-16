// 出荷の集約(aggregate-evidence.mjs)が求める周辺の記録の、置き場と作り方の1か所の定義。
// 集約は置き場をここから読み、next.mjs(/pit)は同じ定義から「出荷の前に要る記録のうち未作成のもの」を注記に出す。
// 何が欠落かの判定(中身の検査)は集約が持つ。ここは「在るか」の確認に要る所在だけを持つ。

import { DEFECT_FILE } from './verification-trace.mjs';

export const HANDOVER_FILE = 'docs/handover.md';
export const DEBT_FILE = 'docs/debt-ledger.md';
export const LICENSE_SCAN_FILE = 'evidence/license-scan.json';
export const SEEDED_SCAN_FILE = 'evidence/seeded-error-scan.json';

/** g7: G-7 を省く構成では求めない記録。make: 作る手引き(コマンド、または作る経路) */
export const SHIP_RECORDS = [
  { label: '運用引き継ぎ文書', file: HANDOVER_FILE, g7: true, make: 'cp templates/05-handover.md docs/handover.md' },
  { label: '技術負債台帳', file: DEBT_FILE, g7: true, make: 'cp templates/03-debt-ledger.md docs/debt-ledger.md' },
  { label: '欠陥の台帳', file: DEFECT_FILE, g7: true, make: 'cp templates/defect-ledger.md docs/defect-ledger.md' },
  { label: '知財潔白性の検査記録', file: LICENSE_SCAN_FILE, g7: false, make: 'gate-g5.yml の ip-clearance が作る' },
  { label: '欠陥注入の標識の走査記録', file: SEEDED_SCAN_FILE, g7: false, make: 'node scripts/gate/seeded-error-scan.mjs' },
];

/**
 * 出荷の前に要る記録のうち未作成のものを1行に要約する。要るものが無い・全部揃っていれば null。
 * g7Active: G-7 が有効か。exists: リポジトリの根からの相対の所在が在るか
 */
export function missingShipRecordsNote({ g7Active, exists }) {
  const required = SHIP_RECORDS.filter((r) => !r.g7 || g7Active);
  const missing = required.filter((r) => !exists(r.file));
  if (!missing.length) return null;
  return `出荷の前に要る記録 ${required.length} 件のうち ${missing.length} 件が未作成(止めない): ${missing.map((r) => `${r.label} ${r.file}(${r.make})`).join(' / ')}`;
}
