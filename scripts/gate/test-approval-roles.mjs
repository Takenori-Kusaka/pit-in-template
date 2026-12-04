// 承認する役割の登録(構成 governance.sraApprover / qaPolicySigner)と、安全リスクアセスメント表(テンプレ9)の承認の検査の試験。
//
//   node scripts/gate/test-approval-roles.mjs
//
// 任意の道具の試験(標準の定めではない)。固定すること:
//   - 承認する人は表の氏名ではなく、構成の登録(席か名簿の人)から読む。確かめるのは、登録された人が作成者と別の名簿の人で
//     AI の名義でないこと、承認の記録の所在と承認した版の記入まで。実際にその人が承認したかは読まない
//   - 登録が無いときは未記入と同じ扱い(確かめたことにしない)。旧い様式(承認者・承認日の列)は、登録が無ければ旧い列を今の検査で読み、
//     登録があれば登録から確かめる。どちらも直し方を出す
//   - 登録を付ける・替える・外す変更は、決定者の記名と理由を要する(記名なしで作成者が自分を指す変更を通さない)
//   - 企画書は承認予定者の欄を持たない
// 人名は架空。一時の置き場で試し、GitHub へ問い合わせません。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sealChangeLog, approvalRoleOf, namingProblems, chainProblems } from './config.mjs';
import { buildConfig } from '../init/generate-profile.mjs';
import { sraApprovalCheck } from './cl-judgment.mjs';
import { copyTemplateTree } from './template-copy.mjs';

const SKIP = new Set(['.git', 'node_modules', 'evidence', 'coverage', 'graft']);
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).split('\n').slice(-8).join('\n       ')}`}`);
}
const quiet = (fn) => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

const PEOPLE = [
  { id: 'p0', name: '青木 一郎', accounts: ['aoki'] },
  { id: 'p1', name: '井上 二郎', accounts: ['inoue'] },
  { id: 'p2', name: '上田 三郎', accounts: ['ueda'] },
  { id: 'p3', name: '江藤 四郎', accounts: ['eto'] },
  { id: 'p4', name: '大野 五郎', accounts: ['ono'] },
  { id: 'x', name: '加藤 六郎', external: true, accounts: ['kato'] },
];
const SEATS = Object.entries({ 'value-owner': 'p0', 'tech-lead': 'p4', 'dev-verifier': 'p1', 'independent-reviewer': 'p2', 'qa-gatekeeper': 'p3', 'biz-approver': 'p4' }).map(([role, accountable]) => ({ role, accountable }));
const ANSWERS = {
  'q-quality': 'quality-standard', 'q-criticality': 'cl0', 'q-dev-form': 'inhouse', 'q-existing-gates': 'gates-none', 'q-ai-constraint': 'ai-free',
  'q-team-size': 'size-3-9', 'q-biz-phase': 'mvp', 'q-external-reviewer': 'reviewer-yes',
};
const base = () => quiet(() => buildConfig({ ...ANSWERS }, { generatedAt: '2026-10-01T09:00:00+09:00', d0Version: null, people: PEOPLE, seats: SEATS }).config);
const withGov = (gov, extra = {}) => {
  const c = base();
  return { ...c, ...extra, governance: { ...c.governance, ...gov } };
};

const NEW_HEAD = '| 作成者 | 承認の記録の所在(承認者は作成者と別の自然人) | 承認した版 |\n| --- | --- | --- |';
const OLD_HEAD = '| 作成者 | 承認者(作成者と別の自然人) | 承認日 | 承認した版 |\n| --- | --- | --- | --- |';
const sra = (head, row) => `# AI エージェント安全リスクアセスメント\n\n## 5. 残留リスクの受容\n| Hz | 残留 SR | 受容の理由 | 決裁の記録の所在 |\n| --- | --- | --- | --- |\n\n## 承認\n${head}\n${row}\n`;
const sraNew = (row) => sra(NEW_HEAD, row);
const sraOld = (row) => sra(OLD_HEAD, row);
const LOC = '決裁システム 申請 APPR-2026-001(対象の版 1.0)';

// 登録の読み
check('登録: キーが無ければ未登録(既定の指し先を置かない)', approvalRoleOf(base(), 'sraApprover').registered === false);
check('登録: 席を指せば、その席の責任者が現任者(交代に追従する)', (() => { const r = approvalRoleOf(withGov({ sraApprover: 'tech-lead' }), 'sraApprover'); return r.registered && r.via === 'seat' && r.who === 'p4'; })());
check('登録: 名簿の id を指せば、その人に固定される', (() => { const r = approvalRoleOf(withGov({ qaPolicySigner: 'x' }), 'qaPolicySigner'); return r.registered && r.via === 'person' && r.who === 'x'; })());
check('登録: 席の責任者が未記入なら未登録と同じ', (() => { const c = withGov({ sraApprover: 'tech-lead' }); c.seats = c.seats.map((s) => (s.role === 'tech-lead' ? { ...s, accountable: '' } : s)); return approvalRoleOf(c, 'sraApprover').registered === false; })());
check('登録: 席の ID と名簿の id が衝突すれば指し先を決めず、契約検査が止める', (() => { const c = withGov({ sraApprover: 'tech-lead' }, { people: [...PEOPLE, { id: 'tech-lead', name: '衝突 太郎' }] }); return approvalRoleOf(c, 'sraApprover').problems.length === 1 && namingProblems(c).some((p) => /どちらを指すか決められない/.test(p)); })());
check('登録: 実在しない指し先は契約検査が止める(入口の検査は実在だけ)', namingProblems(withGov({ sraApprover: 'nobody' })).some((p) => /席のロール ID でも人の名簿の id でもない/.test(p)));
check('登録: 席と名簿の人を指せば契約検査は問題を出さない(任命権者を拒む規則は足さない)', namingProblems(withGov({ sraApprover: 'tech-lead', qaPolicySigner: 'x' })).length === 0);

// (a) 承認者に作成者と同じ人を登録 → 拒否
{
  const r = sraApprovalCheck(withGov({ sraApprover: 'p0' }), sraNew(`| 青木 一郎 | ${LOC} | 1.0 |`));
  check('(a) 承認者の登録が作成者と同じ人なら拒否し、1〜2 名の体制での出口を示す', r.problems.some((x) => /作成者と同じ人/.test(x) && /外部の確認者を人の名簿へ足し/.test(x)), JSON.stringify(r.problems));
  const s = sraApprovalCheck(withGov({ sraApprover: 'tech-lead' }), sraNew(`| 大野 五郎 | ${LOC} | 1.0 |`));
  check('(a) 席を指していても、その席の責任者が作成者と同じなら拒否する', s.problems.some((x) => /作成者と同じ人/.test(x)), JSON.stringify(s.problems));
}
// (b) 指し先が実在しない・AI の名義の人 → 拒否
{
  const row = `| 青木 一郎 | ${LOC} | 1.0 |`;
  const r = sraApprovalCheck(withGov({ sraApprover: 'nobody' }), sraNew(row));
  check('(b) 指し先が実在しなければ、承認者を読めない(未登録と同じ)', r.problems.some((x) => /承認者を、体制から読めません/.test(x)), JSON.stringify(r.problems));
  const ai = withGov({ sraApprover: 'c1' }, { people: [...PEOPLE, { id: 'c1', name: 'Claude' }] });
  const a = sraApprovalCheck(ai, sraNew(row));
  check('(b) 登録された人が AI の名義なら拒否する', a.problems.some((x) => /AI の名義を受け付けない/.test(x)), JSON.stringify(a.problems));
  const out = withGov({ sraApprover: 'tech-lead' });
  out.seats = out.seats.map((s) => (s.role === 'tech-lead' ? { ...s, accountable: '名簿に無い 人' } : s));
  const o = sraApprovalCheck(out, sraNew(row));
  check('(b) 席の責任者が名簿に無い名義なら拒否する', o.problems.some((x) => /人の名簿/.test(x)), JSON.stringify(o.problems));
}
// 適合の対: 登録された人が作成者と別の名簿の人で、所在と版が記入されていれば通る。確かめた範囲を 1 行出す
{
  const r = sraApprovalCheck(withGov({ sraApprover: 'tech-lead' }), sraNew(`| 青木 一郎 | ${LOC} | 1.0 |`));
  check('適合: 登録された承認者が作成者と別の名簿の人なら問題なし。確かめた範囲と、読んでいないことを 1 行出す', r.problems.length === 0 && r.notices.length === 1 && /体制の登録/.test(r.notices[0]) && /承認したかは/.test(r.notices[0]) && /G-1 の判定者/.test(r.notices[0]), JSON.stringify(r));
  const x = sraApprovalCheck(withGov({ sraApprover: 'x' }), sraNew(`| 青木 一郎 | ${LOC} | 1.0 |`));
  check('適合: 外部の確認者を名簿の id で指しても通る', x.problems.length === 0, JSON.stringify(x.problems));
}
// (c) 登録なし・評価書が要る案件 → 今の未記入と同じ(失敗の扱いは呼び出し側。G-1 の前は失敗)
{
  const r = sraApprovalCheck(base(), sraNew(`| 青木 一郎 | ${LOC} | 1.0 |`));
  check('(c) 登録が無ければ、承認者を確かめたことにせず、直し方を出す', r.problems.length === 1 && /承認者を、体制から読めません/.test(r.problems[0]) && /\/process-change/.test(r.problems[0]) && r.notices.length === 0, JSON.stringify(r));
}
// (e) 所在が空・様式の初期の文のまま → 未記入
{
  const c = withGov({ sraApprover: 'tech-lead' });
  const empty = sraApprovalCheck(c, sraNew('| 青木 一郎 | | 1.0 |'));
  check('(e) 承認の記録の所在が空なら未記入', empty.problems.some((x) => /承認の記録の所在が未記入/.test(x)), JSON.stringify(empty.problems));
  const initial = sraApprovalCheck(c, sraNew('| 青木 一郎 | <組織の決裁の仕組みの記録の所在> | 1.0 |'));
  check('(e) 所在が様式の説明のままなら未記入', initial.problems.some((x) => /承認の記録の所在が未記入/.test(x)), JSON.stringify(initial.problems));
  const tpl = fs.readFileSync(path.join(ROOT, 'templates/09-safety-risk-assessment.md'), 'utf8');
  const t = sraApprovalCheck(c, tpl);
  check('(e) 様式のままの表は「承認」の欄が未記入', t.format === 'new' && t.problems.some((x) => /「承認」の欄が未記入/.test(x)), JSON.stringify(t));
  const noVer = sraApprovalCheck(c, sraNew(`| 青木 一郎 | ${LOC} | |`));
  check('(e) 承認した版が空なら未記入', noVer.problems.some((x) => /承認した版が未記入/.test(x)), JSON.stringify(noVer.problems));
}
// (f) 旧い様式・登録なし → 旧い欄を今の検査で読む + 直し方 1 行
{
  const same = sraApprovalCheck(base(), sraOld('| 青木 一郎 | 青木 一郎 | 2026-10-01 | 1.0 |'));
  check('(f) 旧い様式・登録なし: 承認者が作成者と同じ氏名なら今と同じく拒否のまま', same.format === 'old' && same.problems.some((x) => /作成者と同じ人/.test(x)), JSON.stringify(same));
  const ai = sraApprovalCheck(base(), sraOld('| 青木 一郎 | Claude | 2026-10-01 | 1.0 |'));
  check('(f) 旧い様式・登録なし: AI の名義の承認者は今と同じく拒否', ai.problems.some((x) => /AI の名義を受け付けない/.test(x)), JSON.stringify(ai.problems));
  const ok = sraApprovalCheck(base(), sraOld('| 青木 一郎 | 大野 五郎 | 2026-10-01 | 1.0 |'));
  check('(f) 旧い様式・登録なし: 別の名簿の人なら今と同じく通り、直し方を 1 行(注意)で出す', ok.problems.length === 0 && ok.notices.length === 1 && /旧い様式/.test(ok.notices[0]) && /process-change/.test(ok.notices[0]), JSON.stringify(ok));
  const date = sraApprovalCheck(base(), sraOld('| 青木 一郎 | 大野 五郎 | 10月1日 | |'));
  check('(f) 旧い様式・登録なし: 承認日の書き方と版の空欄を今と同じく問題にする', date.problems.some((x) => /承認日/.test(x)) && date.problems.some((x) => /承認した版が未記入/.test(x)), JSON.stringify(date.problems));
}
// (g) 旧い様式・登録あり → 登録から確かめる(旧い欄は読まない)
{
  const c = withGov({ sraApprover: 'tech-lead' });
  const r = sraApprovalCheck(c, sraOld('| 青木 一郎 | Claude | 10月1日 | 1.0 |'));
  // 登録があるとき、承認の記録の所在の記入を要する。旧い様式には所在の列が無いので、所在が未記入の扱い(旧い欄が記入済みでも通らない)
  check('(g) 旧い様式・登録あり: 旧い欄が記入済みでも、所在の列が無ければ未記入の扱いで止まり、旧い欄を所在へ書き換える直し方を出す', r.problems.length === 1 && /「承認の記録の所在」の列がありません/.test(r.problems[0]) && /書き換えてください/.test(r.problems[0]), JSON.stringify(r));
  check('(g) 旧い様式・登録あり: 旧い欄の AI の名義・不正な日付は読まない(その理由では失敗しない)', !r.problems.some((x) => /AI の名義を受け付けない|YYYY-MM-DD/.test(x)), JSON.stringify(r.problems));
  const s = sraApprovalCheck(withGov({ sraApprover: 'p0' }), sraOld('| 青木 一郎 | 大野 五郎 | 2026-10-01 | 1.0 |'));
  check('(g) 旧い様式・登録あり: 旧い欄が別人でも、登録された人が作成者と同じなら拒否する', s.problems.some((x) => /作成者と同じ人/.test(x)), JSON.stringify(s.problems));
}

// 組み合わせの全部(登録 有/無 × 様式 新/旧/混在 × 所在 記入/空 × 旧い欄 記入/空)。どの組み合わせでも、
// 「登録なし・氏名なし・所在なし」と「登録あり・所在なし」は通らない(承認の記録が何も無いまま通らない)
{
  const MIX_HEAD = '| 作成者 | 承認者(作成者と別の自然人) | 承認日 | 承認の記録の所在 | 承認した版 |\n| --- | --- | --- | --- | --- |';
  const cases = [];
  for (const reg of [true, false]) {
    const cfg = reg ? withGov({ sraApprover: 'tech-lead' }) : base();
    // 新しい様式(旧い列なし)
    for (const loc of [true, false]) cases.push({ reg, fmt: '新', loc, old: null, cfg, text: sraNew(`| 青木 一郎 | ${loc ? LOC : ''} | 1.0 |`), pass: reg && loc });
    // 旧い様式(所在の列なし)
    for (const old of [true, false]) cases.push({ reg, fmt: '旧', loc: null, old, cfg, text: sraOld(old ? '| 青木 一郎 | 大野 五郎 | 2026-10-01 | 1.0 |' : '| 青木 一郎 | | | 1.0 |'), pass: !reg && old });
    // 混在(所在の列と旧い列の両方)
    for (const loc of [true, false]) for (const old of [true, false]) {
      cases.push({ reg, fmt: '混在', loc, old, cfg, text: sra(MIX_HEAD, `| 青木 一郎 | ${old ? '大野 五郎' : ''} | ${old ? '2026-10-01' : ''} | ${loc ? LOC : ''} | 1.0 |`), pass: reg && loc });
    }
  }
  for (const k of cases) {
    const r = sraApprovalCheck(k.cfg, k.text);
    const name = `組み合わせ: 登録${k.reg ? '有' : '無'} × 様式${k.fmt} × 所在${k.loc === null ? '(列なし)' : k.loc ? '記入' : '空'} × 旧い欄${k.old === null ? '(列なし)' : k.old ? '記入' : '空'} → ${k.pass ? '通る' : '止まる'}`;
    check(name, (r.problems.length === 0) === k.pass, JSON.stringify(r));
  }
  // 不変条件を、組み合わせの結果から直接確かめる
  const bad = cases.filter((k) => (!k.reg && !k.old && !k.loc) || (k.reg && !k.loc)).filter((k) => sraApprovalCheck(k.cfg, k.text).problems.length === 0);
  check('不変条件: 登録なし・氏名なし・所在なし、登録あり・所在なし は、新旧のどの組み合わせでも通らない', bad.length === 0, bad.map((k) => k.fmt).join(','));
  const mixed = sraApprovalCheck(withGov({ sraApprover: 'tech-lead' }), sra(MIX_HEAD, `| 青木 一郎 | Claude | 10月1日 | ${LOC} | 1.0 |`));
  check('混在 × 登録あり × 所在記入: 旧い欄の AI の名義・日付を読まずに通り、消すよう 1 行出す', mixed.problems.length === 0 && mixed.notices.some((x) => /旧い列/.test(x)), JSON.stringify(mixed));
}

// check-g1 の出力(一時の置き場)と (d)(h)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-approval-roles-'));
try {
  copyTemplateTree(dir, { skip: SKIP });
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'tester');
  git('config', 'core.autocrlf', 'false');
  git('config', 'gc.auto', '0');
  git('config', 'maintenance.auto', 'false');
  const env = { ...process.env, GITHUB_BASE_REF: '', GITHUB_REPOSITORY: '', GH_TOKEN: '', GITHUB_TOKEN: '' };
  const cfgPath = path.join(dir, 'process.config.json');
  const run = (script, args = []) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env });
    return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'templates/00-d0-governance.md'), path.join(dir, 'docs/D-0-governance.md'));
  const write = (cfg) => fs.writeFileSync(cfgPath, JSON.stringify(sealChangeLog(cfg), null, 2) + '\n');
  write(base());
  const BRIEF = fs.readFileSync(path.join(dir, 'templates/06-project-brief.md'), 'utf8');
  fs.writeFileSync(path.join(dir, 'docs/project-brief.md'), BRIEF);
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: init');

  // 企画書は承認予定者の欄を持たない(様式に無い欄を必須にしない)
  let r = run('scripts/gate/check-g1.mjs');
  check('企画書: 様式(templates/06)に frontmatter が無くても、frontmatter の欠落を失敗にしない', !/frontmatter/.test(r.out), r.out);
  check('企画書: frontmatter の approver が無くても、approver を欠落として出さない', !/approver/.test(r.out), r.out);

  // (d) 登録なし・評価書が要らない案件(表を置かない) → 承認の検査は何も出ない
  check('(d) 表を置かない案件には、承認者の問いも未達の表示も出さない', !/安全リスクアセスメント表/.test(r.out) && !/承認者/.test(r.out), r.out);

  // 表を置く案件: 登録なしは失敗、登録ありは確かめた範囲の行
  fs.writeFileSync(path.join(dir, 'docs/safety-risk-assessment.md'), sraNew(`| 青木 一郎 | ${LOC} | 1.0 |`));
  r = run('scripts/gate/check-g1.mjs');
  check('(c) 表を置いて登録が無ければ、G-1 の前は失敗とし、承認者を体制から読めない旨と直し方を出す', r.status !== 0 && /承認者を、体制から読めません/.test(r.out), r.out);
  check('順序: 承認日は順序の検査に使わず、確認できない日付として出す', /確認できない日付があります[^\n]*安全リスクアセスメント表の承認日/.test(r.out), r.out);
  write(withGov({ sraApprover: 'tech-lead' }));
  r = run('scripts/gate/check-g1.mjs');
  check('登録あり: 承認の問題を出さず、確かめた範囲を 1 行出す', !/承認者を、体制から読めません/.test(r.out) && /承認者は体制の登録/.test(r.out) && /承認したかは/.test(r.out), r.out);

  // (h) 指し先を替える変更は、記名なしで通らない(作成者が自分を指す変更を含む)
  write(base());
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: 登録なしの構成');
  const change = (gov, who) => {
    fs.writeFileSync(path.join(dir, 'change.json'), JSON.stringify({ kind: 'accountable', summary: '承認者を登録', governance: gov, ...(who ? { decidedBy: who, reason: '承認する人を決めた' } : {}) }));
    return run('scripts/init/generate-profile.mjs', ['--change', 'change.json']);
  };
  const before = fs.readFileSync(cfgPath, 'utf8');
  r = change({ sraApprover: 'p0' });
  check('(h) 記名なしで承認者の登録(作成者になりうる人)を付ける変更は通らず、構成を書き換えない', r.status !== 0 && /記名/.test(r.out) && fs.readFileSync(cfgPath, 'utf8') === before, r.out);
  r = change({ sraApprover: 'nobody' }, '大野 五郎');
  check('入口: 実在しない指し先は、記名があっても拒否する', r.status !== 0 && /席のロール ID/.test(r.out) && fs.readFileSync(cfgPath, 'utf8') === before, r.out);
  r = change({ sraApprover: 'tech-lead' }, '大野 五郎');
  const after = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  check('入口: 決定者の記名つきなら、席を指す登録を受け付け、構成と変化点の履歴に残る', r.status === 0 && after.governance?.sraApprover === 'tech-lead' && JSON.stringify(after.changeLog.at(-1)).includes('承認する役割'), r.out + JSON.stringify(after.changeLog?.at(-1)));
  const d0 = fs.readFileSync(path.join(dir, 'docs/D-0-governance.md'), 'utf8');
  check('D-0: 登録された役割は体制図の生成区間に書き出される', /承認する役割の登録/.test(d0) && /安全リスクアセスメント表を承認する人/.test(d0) && !/品質保証の方針に記名する人/.test(d0), d0.slice(0, 200));
  // 手で構成の governance を書き換える(変化点の記録を足さない)と、変化点の連鎖が一致しない。2 つの登録も、構成の要約値に含まれる
  {
    const hand = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    check('手の書き換え: 登録を記録なしで書き換えていない構成は、連鎖が一致する', chainProblems(hand).problems.length === 0, JSON.stringify(chainProblems(hand)));
    hand.governance = { ...hand.governance, sraApprover: 'p0' };
    check('手の書き換え: 承認者の登録を変化点の記録なしで書き換えると、連鎖の不一致として検出される', chainProblems(hand).problems.length > 0, JSON.stringify(chainProblems(hand)));
  }
  r = change({ sraApprover: null }, '大野 五郎');
  check('入口: 登録を外す(null)にも記名を要し、記名つきなら外せる', r.status === 0 && !JSON.parse(fs.readFileSync(cfgPath, 'utf8')).governance?.sraApprover, r.out);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} 件失敗` : '\n全て通過');
process.exit(failures ? 1 : 0);
