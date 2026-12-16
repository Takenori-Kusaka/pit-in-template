// D-0 の承認の欄の検査(check-d0)の試験。承認者の氏名と日付の欄を持たない様式で、
// 承認する役割を構成の決定者の席の責任者から読むこと、承認の記録の所在が空なら失敗すること、旧い様式を読むことを確かめる。
// 任意の道具の試験(標準の定めではない)。体制から確かめるのは、誰が承認する役割かまでで、実際に誰が承認したかは読まない
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++;
  else {
    failed++;
    console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

const TEMPLATE = fs.readFileSync(path.join(ROOT, 'templates/00-d0-governance.md'), 'utf8').replace(/\r\n/g, '\n');
const LOC_ROW = /^\| 承認の記録の所在 \|.*\|$/m;

function run({ seats, people, d0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-d0-approval-'));
  try {
    fs.cpSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'process.config.json'), JSON.stringify({ configured: true, seats, people, changeLog: [] }) + '\n');
    fs.writeFileSync(path.join(dir, 'docs/D-0-governance.md'), d0);
    const r = spawnSync(process.execPath, ['scripts/gate/check-d0.mjs'], { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PEOPLE = [
  { id: 'p1', name: '山田 太郎' },
  { id: 'p2', name: '佐藤 花子' },
];
const SEATS = (acc) => [{ role: 'biz-approver', name: '事業決裁者', accountable: acc }];
const FILLED = '| 承認の記録の所在 | 決裁システム 申請 APPR-2026-001(対象の版 1.0) |';
const newForm = (loc) => TEMPLATE.replace(LOC_ROW, loc);
const legacyForm = (approver, extra = '') =>
  TEMPLATE.replace(/^version: .*$/m, (v) => `${v}\napprover: ${approver}\napproved_at: 2026-01-01`)
    .replace(/^last_change_decided_by:.*\n/m, extra)
    .replace(LOC_ROW, '| 承認者 | 旧い様式 |');

// 様式そのものに氏名と日付の欄が無い
check('様式: frontmatter に approver・approved_at が無い', !/^approver:/m.test(TEMPLATE) && !/^approved_at:/m.test(TEMPLATE));
check('様式: 節11 に承認の記録の所在の行があり、承認者・承認日の行が無い', LOC_ROW.test(TEMPLATE) && !/^\| 承認者 \|/m.test(TEMPLATE) && !/^\| 承認日 \|/m.test(TEMPLATE));

// (a) 決定者の席の責任者が空・AI の名義
let r = run({ seats: SEATS(''), people: PEOPLE, d0: newForm(FILLED) });
check('IMPL-1047:ng (a) 決定者の席の責任者が空なら失敗する(仮の文で通らない)', !r.ok && r.out.includes('決定者の席の責任者') && r.out.includes('記入されていません'), r.out);
r = run({ seats: SEATS('Claude'), people: PEOPLE, d0: newForm(FILLED) });
check('IMPL-1047:ng (a) 決定者の席の責任者が AI の名義なら失敗する', !r.ok && r.out.includes('::error::D-0 の承認権限者') && r.out.includes('AI の名義'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm(FILLED) });
check('IMPL-1047:ok (a) 決定者の席の責任者が名簿の人なら、承認する役割の問題を出さない。体制から確かめた範囲の表示が出る', !r.out.includes('記入されていません') && !r.out.includes('::error::D-0 の承認権限者') && r.out.includes('実際に誰が承認したかは'), r.out);
r = run({ seats: SEATS('名簿に無い 人'), people: PEOPLE, d0: newForm(FILLED) });
check('IMPL-1047:ng (a) 決定者の席の責任者が名簿に無い名義なら失敗する', !r.ok && r.out.includes('::error::D-0 の承認権限者') && r.out.includes('名簿'), r.out);

// (b) 承認の記録の所在が空
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm('| 承認の記録の所在 | <組織の決裁の仕組みの記録の所在> |') });
check('IMPL-1047:ng (b) 承認の記録の所在が様式の説明のままなら失敗する', !r.ok && r.out.includes('承認の記録の所在」が空'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm('| 承認の記録の所在 |  |') });
check('IMPL-1047:ng (b) 承認の記録の所在が空欄なら失敗する', !r.ok && r.out.includes('承認の記録の所在」が空'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm(FILLED) });
check('IMPL-1047:ok (b) 承認の記録の所在が記入済みなら、所在の失敗を出さない', !r.out.includes('承認の記録の所在」が空'), r.out);

// (c) 旧い様式(approver・approved_at を持つ)
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: legacyForm('佐藤 花子', 'last_change_decided_by: 山田 太郎\n') });
check('IMPL-1047:ng (c) 旧い様式で approver が席の責任者と違い、last_change_decided_by を持つなら失敗する(従来どおり)', !r.ok && r.out.includes('と一致しません'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: legacyForm('佐藤 花子') });
check('IMPL-1047:ok (c) 旧い様式で approver が席の責任者と違い、last_change_decided_by が無いなら注意にとどめる(従来どおり)', r.out.includes('旧い様式のため注意にとどめています') && !/^.*error.*approver/m.test(r.out), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: legacyForm('山田 太郎') });
check('IMPL-1047:ok (c) 旧い様式で approver が席の責任者と一致し、所在の行が無いなら、失敗にせず直し方を出す', !r.out.includes('承認の記録の所在」が空') && r.out.includes('直し方') && r.out.includes('approver・approved_at の行を削除'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: legacyForm('').replace(/^approved_at: .*$/m, 'approved_at:') });
check('IMPL-1047:ng (c) 旧い様式で approver・approved_at が空なら失敗する(従来どおり)', !r.ok && r.out.includes('approver が空です'), r.out);

// (d) 5 点の外の欄は失敗にしない(project_id・approval_scope の空。表1 の検証の行は記入の案内だけ)
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm(FILLED).replace(/^project_id:.*$/m, 'project_id:').replace(/^approval_scope:.*$/m, 'approval_scope:') });
check('(d) project_id・approval_scope が空でも失敗にしない', !r.out.includes('project_id が空') && !r.out.includes('approval_scope が空'), r.out);
r = run({ seats: SEATS('山田 太郎'), people: PEOPLE, d0: newForm(FILLED) });
check('(d) 表1 の検証の行が未記入なら、失敗にせず記入の案内を出す', r.out.includes('記入の確認が要ります') && !/error.*市場・顧客仮説/.test(r.out), r.out);

console.log(`test-d0-approval: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
