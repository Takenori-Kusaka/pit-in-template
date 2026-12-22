// 自己試験が使う、作業ツリーの複製の補助(`test-` で始めないので試験としては走らない。D-1)。
//
// 自己試験は、道具(scripts/・.github/・templates/ ほか)を一時の置き場へ写し、初期化し直したり、集約を動かしたりする。
// 採用者のリポジトリで流すとき、作業ツリーをそのまま写すと、採用者の状態が試験の前提を壊す:
//   - 採用者の `process.config.json`(configured: true)が入り、「未設定のテンプレートから初期化する」前提が崩れる
//   - 採用者の製品のコード(go.mod・cmd/ など)が入り、初期化が「宣言していないスタック」で止まる
// そこで、写すときに次の2つだけを採用者の状態から外す(除外式。それ以外は従来どおり写す):
//   1. 製品のコード(stack-coverage.mjs の stackOfFile・isProductCandidate が製品のコードと数えるファイル)と、初期化が足す開発の基盤のファイル
//   2. `process.config.json` は、道具が持つ未設定の既定(fixtures/process.config.default.json)に置き換える
//   3. 採用者の記録(記録の置き場 docs/・specs/・context/ の下で、テンプレートが配るファイルでないもの。機能仕様・企画書・
//      D-0・判断記録・調査記録など)。試験は自分で要る記録を書いてから動かすので、採用者の記録が混ざると件数と判定が変わる
//      (例: 仕様が 3 件ある採用者では test-spec-recheck の未確認の件数が合わない。process-compass #496)
// 除外式のままにする理由: 足し忘れた置き場の検査が、緑のまま欠ける向き(fail-open)へ倒れない。
// 既定の構成の正本は、テンプレート自身の `process.config.json`(未設定)。同期は test-template-copy.mjs が確かめる。
//
// GitHub へ問い合わせません。リポジトリの状態を変えません。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT } from './config.mjs';
import { scaffoldStack } from '../init/generate-profile.mjs';
import { isProductCandidate, stackOfFile, STACK_EXCLUSIONS_FILE } from './stack-coverage.mjs';
import { TEMPLATE_TOP } from './preflight.mjs';

/** 複製しない置き場(従来の各試験の SKIP と同じ) */
export const COPY_SKIP = new Set(['.git', 'node_modules', 'evidence', 'coverage']);

/** 道具が持つ未設定の既定の構成の置き場 */
export const DEFAULT_CONFIG_FILE = path.join(ROOT, 'scripts/gate/fixtures/process.config.default.json');

/**
 * 初期化が開発の基盤として足すファイル(.secretlintrc.json・tests/README.md ほか)。scaffoldStack を空の置き場で
 * 動かして導く(一覧を手で持たない)。採用者の作業ツリーでは、これらが「既存の統制の資産」として事前点検に数えられ、
 * 初期化し直す試験が止まる
 */
export function scaffoldFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-scaffold-'));
  const names = new Set();
  try {
    for (const stack of ['node', 'python', 'python-poetry', 'python-uv', 'go', 'none', 'undetermined']) {
      for (const rel of scaffoldStack(stack, dir).created) names.add(rel);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return names;
}

/** 記録の置き場(採用者が成果物と記録を置く)。この下は、テンプレートが配るファイルだけを写す */
export const RECORD_ROOTS = ['docs', 'specs', 'context'];

/**
 * 記録の置き場の下で、テンプレートが配るファイル(テンプレートのリポジトリで git ls-files docs specs context が出すもの)。
 * テンプレートが記録の置き場へファイルを足したら、ここへ足す(足し忘れると、そのファイルは試験の複製に入らない)
 */
export const TEMPLATE_RECORD_FILES = new Set([
  'context/_archive/README.md',
  'context/decisions/README.md',
  'context/glossary.md',
  'context/projects/README.md',
  'context/standards/review-checklist.md',
  'docs/README.md',
  'docs/gates/.gitkeep',
  'docs/template-update.md',
  'specs/README.md',
]);

/**
 * 採用者の記録か(複製から外す)。次のどちらか:
 *   - 記録の置き場の下で、テンプレートが配るファイルでないもの
 *   - 最上位が、テンプレートの配置(preflight.mjs の TEMPLATE_TOP)に無いもの(例: 採用者が置いた NOTICE)。
 *     事前点検が「テンプレートの配置の外のファイル」として既存の資産に数えるため、初期化し直す試験が止まる
 */
export function isAdopterRecordFile(rel) {
  return isInRecordRoot(rel) || isOutsideTemplateTop(rel);
}

/** 記録の置き場の下で、テンプレートが配るファイルでないもの */
function isInRecordRoot(rel) {
  const p = rel.replace(/\\/g, '/');
  return RECORD_ROOTS.includes(p.split('/')[0]) && p.includes('/') && !TEMPLATE_RECORD_FILES.has(p);
}

/**
 * 最上位が、テンプレートの配置に無いもの。採用者の除外の一覧(.github/stack-exclusions.json)も同じ扱いにする:
 * テンプレートは配らず、記名が採用者の名簿の人なので、試験が作る名簿では「名簿にない」として契約検査が失敗する
 */
function isOutsideTemplateTop(rel) {
  const p = rel.replace(/\\/g, '/');
  return p === STACK_EXCLUSIONS_FILE || !TEMPLATE_TOP.includes(p.split('/')[0]);
}

/** 採用者の製品のコードか(複製から外す) */
export function isAdopterProductFile(rel) {
  const p = rel.replace(/\\/g, '/');
  return stackOfFile(p) !== null && isProductCandidate(p);
}

/**
 * 作業ツリー(from。既定は ROOT)を dir へ写す。
 *   skip   最上位で写さない名の集合(既定は COPY_SKIP。試験が追加の除外を持つときに渡す)
 *   戻り値  { skippedProduct: 外した製品のコードの相対パス }
 */
export function copyTemplateTree(dir, { from = ROOT, skip = COPY_SKIP } = {}) {
  const skippedProduct = [];
  const skippedRecords = [];
  const scaffold = scaffoldFiles();
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && skip.has(e.name)) continue;
      if (e.isDirectory()) {
        walk(r);
      } else if (isInRecordRoot(r)) {
        // 記録の置き場の下は、製品のコードの判定より先に見る(調査記録に付けたスクリプトなどを、製品のコードに数えない)
        skippedRecords.push(r);
      } else if (isAdopterProductFile(r) || scaffold.has(r)) {
        skippedProduct.push(r);
      } else if (isOutsideTemplateTop(r)) {
        skippedRecords.push(r);
      } else {
        fs.mkdirSync(path.join(dir, rel), { recursive: true });
        fs.cpSync(path.join(from, r), path.join(dir, r));
      }
    }
  };
  walk('');
  fs.writeFileSync(path.join(dir, 'process.config.json'), fs.readFileSync(DEFAULT_CONFIG_FILE, 'utf8'));
  return { skippedProduct, skippedRecords };
}
