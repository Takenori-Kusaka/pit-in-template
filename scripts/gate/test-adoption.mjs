// 既存のリポジトリへの持ち込みの試験(標準 第1章 1.10.1・1.10.3。process-compass #315 / ADR-0085)。
//
//   node scripts/gate/test-adoption.mjs
//
// 固定する決定:
//   - 適用の開始の境は、既定ブランチの第1親の連鎖の上で configured が true になった最初のコミット。併合した別の履歴の中の
//     configured: true のコミットを境にしない(品質保証 V-4。先に旧い探し方で再現し、そのうえで直した探し方を確かめる)
//   - 開始より前の履歴は出所を問わず要求事項の対象外で、件数だけを開示する。開始の後に併合した共通の祖先の無い履歴は数える
//   - 事前点検(preflight.mjs)は、止める項目(雛形の所有者・フックの登録の欠け・CLAUDE.md の常駐の規則の欠け・既定ブランチの名・
//     gate-g5.yml の欠け・資産の一覧の欠け)と告げる項目を分ける。共通の祖先の無い履歴の併合とカバレッジの測定の穴は止めない(一覧へ載せる)
//   - 資産の一覧は、点検が検出した資産をすべて載せ、扱いを4つの値で書き、人が記名で確定する
//   - 初期化は事前点検の結果を changeLog[0] へ書く。無い構成は注記し、欠落に数えない。--dry-run も止める項目があれば構成を出さない
//   - フックの登録の欠けと @OWNER の残りは、契約検査でも失敗にする
//   - 構成の形式の版(formatVersion)。知らない版は契約検査が拒否する。移行(種別 migrate)は値を変えず、要約値を記録し直さない
//   - 取り込んだ準拠テンプレートの記録(template.commit と強制層の要約値)。不一致は表示だけで、合否に使わない。記録し直すのは
//     種別 intake(記名の自然人の決定)だけで、取り直す直前の乖離と知識ベースの版の前後を道具が書く
// GitHub へ問い合わせません。リポジトリの状態を変えません。構成が設定済みのリポジトリでは省きます。

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, findInitCommit, sealChangeLog, FORMAT_VERSION, hookRegistrationProblems, mergeHookRegistration, templateDrift } from './config.mjs';
import { RULES_BEGIN as PF_BEGIN, RULES_END as PF_END, TEMPLATE_WORKFLOWS, TEMPLATE_TOP, TEMPLATE_INSTRUCTION_FILES, TEMPLATE_CODEOWNERS_PATTERNS, preflight } from './preflight.mjs';
import { buildConfig, RULES_BEGIN, RULES_END } from '../init/generate-profile.mjs';
import { correctionGaps, correctionGapNote, needsPlatformNumbers, readMissedTypes } from './adoption-trial.mjs';
import { copyTemplateTree } from './template-copy.mjs';

const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'process.config.json'), 'utf8'));
if (own.configured !== false) {
  console.log('持ち込みの試験: 構成が設定済みのため省きます(テンプレートの初期の状態でだけ実行します)');
  process.exit(0);
}

const SKIP = new Set(['.git', 'node_modules', 'evidence', 'coverage', 'graft']);
let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).split('\n').slice(-10).join('\n       ')}`}`);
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

const COMMON = { 'q-quality': 'quality-standard', 'q-criticality': 'cl0', 'q-dev-form': 'inhouse', 'q-existing-gates': 'gates-none', 'q-ai-constraint': 'ai-free', 'q-biz-phase': 'growth' };
const PEOPLE = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: `名簿 ${'甲乙丙丁戊己'[i]}`, accounts: [`acc${i}`] }));
const seatsOf = (map) => Object.entries(map).map(([role, accountable]) => ({ role, accountable }));
const SEATS3 = seatsOf({ 'value-owner': 'p0', 'tech-lead': 'p5', 'dev-verifier': 'p1', 'independent-reviewer': 'p2', 'qa-gatekeeper': 'p3', 'biz-approver': 'p4' });
const build = (answers, opts = {}) => quiet(() => buildConfig({ ...COMMON, ...answers }, { generatedAt: '2026-10-13T09:00:00+09:00', d0Version: null, ...opts }).config);
const sealed = (c) => sealChangeLog(JSON.parse(JSON.stringify(c)));
const base = build({ 'q-team-size': 'size-3-9', 'q-external-reviewer': 'reviewer-yes' }, { people: PEOPLE, seats: SEATS3 });
const contractErrors = (out) => out.split('\n').filter((l) => /::error::/.test(l) && !/アダプタ none/.test(l));

function workspace({ keepOwner = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-adoption-'));
  copyTemplateTree(dir, { skip: SKIP });
  if (!keepOwner) {
    const co = path.join(dir, '.github/CODEOWNERS');
    fs.writeFileSync(co, fs.readFileSync(co, 'utf8').replace(/@OWNER\b/g, '@tester'));
  }
  const env = { ...process.env, GITHUB_BASE_REF: '', GITHUB_REPOSITORY: '', GH_TOKEN: '', GITHUB_TOKEN: '' };
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...(git.dateEnv ?? {}) } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'tester');
  git('config', 'core.autocrlf', 'false');
  const node = (script, ...a) => {
    const r = spawnSync(process.execPath, [script, ...a], { cwd: dir, encoding: 'utf8', env });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const writeJson = (rel, v) => write(rel, JSON.stringify(v, null, 2) + '\n');
  const readJson = (rel) => JSON.parse(read(rel));
  const commit = (msg) => {
    git('add', '-A');
    git('commit', '-q', '-m', msg);
    return git('rev-parse', 'HEAD').trim();
  };
  const done = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, git, node, write, read, writeJson, readJson, commit, done };
}

// ---------------------------------------------------------------- 定数がテンプレートと一致する
{
  check('事前点検の生成区間の目印が、初期化の目印と一致する', PF_BEGIN === RULES_BEGIN && PF_END === RULES_END);
  const wf = fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).sort();
  check('事前点検が知るテンプレートのワークフローが、テンプレートの .github/workflows と一致する', JSON.stringify(wf) === JSON.stringify([...TEMPLATE_WORKFLOWS].sort()), JSON.stringify(wf));
  const top = [...new Set(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).map((f) => f.split('/')[0]))];
  const outside = top.filter((t) => !TEMPLATE_TOP.includes(t));
  check('テンプレートの直下の配置が、事前点検の配置の一覧に収まる', outside.length === 0, outside.join(', '));
  const instr = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => /(^|\/)(CLAUDE\.md|AGENTS\.md|CLAUDE\.local\.md)$/.test(f)).sort();
  check('事前点検が除くテンプレートの指示ファイルが、テンプレートの git ls-files と一致する', JSON.stringify(instr) === JSON.stringify([...TEMPLATE_INSTRUCTION_FILES].sort()), JSON.stringify(instr));
  const coPatterns = fs.readFileSync(path.join(ROOT, '.github/CODEOWNERS'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)[0]);
  check('事前点検が知るテンプレートの CODEOWNERS のパスの並びが、テンプレートの .github/CODEOWNERS と一致する', JSON.stringify(coPatterns) === JSON.stringify(TEMPLATE_CODEOWNERS_PATTERNS), JSON.stringify(coPatterns));
}

// ---------------------------------------------------------------- 適用の開始の境(V-4 の再現と直し)
{
  const w = workspace();
  w.commit('chore: template');
  w.writeJson('process.config.json', sealed(base));
  const initHash = w.commit('chore: init');
  // 共通の祖先の無い別の履歴。開始より古い日付で configured: true の構成を持つ
  w.git('checkout', '-q', '--orphan', 'other');
  w.git('rm', '-rqf', '.');
  const other = sealed(build({ 'q-team-size': 'size-3-9', 'q-external-reviewer': 'reviewer-yes' }, { people: PEOPLE, seats: SEATS3, generatedAt: '2020-01-01T09:00:00+09:00' }));
  w.writeJson('process.config.json', other);
  w.write('src/other.js', 'export const other = 1;\n');
  w.git.dateEnv = { GIT_AUTHOR_DATE: '2020-01-01T09:00:00+09:00', GIT_COMMITTER_DATE: '2020-01-01T09:00:00+09:00' };
  const otherHash = w.commit('feat: 別の履歴');
  w.git.dateEnv = null;
  w.git('checkout', '-q', 'main');
  // 開始の後に、別の履歴を併合する(構成は併合した側の内容を採る)
  w.git('merge', '-q', '--allow-unrelated-histories', '-X', 'theirs', '--no-edit', 'other');
  const mergeHash = w.git('rev-parse', 'HEAD').trim();
  // 再現: 旧い探し方(全履歴を歩く git log --reverse)は、併合した別の履歴のコミットを境にする
  const oldFind = () => {
    for (const h of w.git('log', '--reverse', '--format=%H', '--', 'process.config.json').split('\n').filter(Boolean)) {
      try {
        if (JSON.parse(w.git('show', `${h}:process.config.json`)).configured === true) return h;
      } catch {
        // 読めない版は飛ばす
      }
    }
    return null;
  };
  const old = oldFind();
  check('V-4 の再現: 旧い探し方は、併合した別の履歴の configured: true のコミットを適用の開始にする', old === otherHash, `旧い探し方の結果 ${old} / 別の履歴 ${otherHash} / 本来の開始 ${initHash}`);
  // IMPL-0313:ok(適合の入力: 既定ブランチの第1親の連鎖の上の、最初の configured: true のコミット)
  check('適用の開始は、既定ブランチの第1親の連鎖の上の最初の configured: true のコミット', findInitCommit(w.dir)?.hash === initHash, `${findInitCommit(w.dir)?.hash} / ${initHash}`);
  // IMPL-0313:ng(違反の入力: 併合した別の履歴の中の configured: true のコミットを境にしない)
  check('併合した別の履歴の中のコミットを、適用の開始にしない', findInitCommit(w.dir)?.hash !== otherHash && findInitCommit(w.dir)?.hash !== mergeHash);
  const a = w.node('scripts/gate/aggregate-evidence.mjs');
  const errs = a.out.split('\n').filter((l) => /::error::/.test(l));
  // IMPL-0318:ng(違反の入力: 開始の後に併合した共通の祖先の無い履歴の、記録の無い製品の変更。免除しない)
  check('開始の後に併合した共通の祖先の無い履歴の製品の変更は、記録の欠落として数える', errs.some((l) => l.includes(`コミット ${otherHash.slice(0, 8)}`)), errs.join('\n') || a.out.slice(-1500));
  const ev = w.readJson('evidence/evidence.json');
  // IMPL-0318:ok(適合の入力: 開始より前の履歴は、出所を問わず件数だけ。内訳の区別をしない)
  check('開始より前の履歴は件数だけを開示し、出所の内訳を持たない', ev.preInit?.commits === 1 && ev.preInit?.outOfScope === true && Object.keys(ev.preInit).sort().join(',') === 'commits,initCommit,outOfScope', JSON.stringify(ev.preInit));
  w.done();
}
{
  // 開始のコミットがマージ(初期化を枝で行い、--no-ff で入れた)なら、枝の側の開始より前のコミットを開始の後に数えない
  const w = workspace();
  w.commit('chore: template');
  w.git('checkout', '-q', '-b', 'init-branch');
  w.write('src/a.js', 'export const a = 1;\n');
  w.commit('feat: 枝の上の開始より前の変更');
  w.writeJson('process.config.json', sealed(base));
  w.commit('chore: init(枝)');
  w.git('checkout', '-q', 'main');
  w.git('merge', '-q', '--no-ff', '--no-edit', 'init-branch');
  const mergeHash = w.git('rev-parse', 'HEAD').trim();
  check('初期化を --no-ff で入れた場合、開始は第1親の連鎖の上のマージのコミット', findInitCommit(w.dir)?.hash === mergeHash);
  w.node('scripts/gate/aggregate-evidence.mjs');
  const ev = w.readJson('evidence/evidence.json');
  check('開始のマージの第2親の側(枝の開始より前のコミット)も、開始より前として数える', ev.preInit?.commits === 3, JSON.stringify(ev.preInit));
  w.done();
}

// ---------------------------------------------------------------- 事前点検
{
  const w = workspace({ keepOwner: true });
  w.commit('chore: template');
  const ids = (r) => r.stops.map((s) => s.id);
  let r = preflight(w.dir);
  // IMPL-0320:ng(違反の入力: 雛形の所有者が残ったまま。黙って統制が外れる状態の2つ目)
  check('雛形の所有者 @OWNER が残れば、事前点検が止める', ids(r).some((i) => /owner/i.test(i)), JSON.stringify(r.stops));
  const co = path.join(w.dir, '.github/CODEOWNERS');
  fs.writeFileSync(co, fs.readFileSync(co, 'utf8').replace(/@OWNER\b/g, '@tester'));
  w.commit('chore: 所有者');
  r = preflight(w.dir);
  check('テンプレートから作り所有者を置き換えたリポジトリでは、止める項目が無い', r.stops.length === 0 && !r.needInventory, JSON.stringify(r.stops));

  // 強制層のワークフロー gate-g5.yml の欠け → 止める(#315 突合 X-15)
  const g5 = w.read('.github/workflows/gate-g5.yml');
  fs.rmSync(path.join(w.dir, '.github/workflows/gate-g5.yml'));
  r = preflight(w.dir);
  check('テンプレートのワークフロー gate-g5.yml が無ければ、事前点検が止める', r.stops.some((s) => s.id === 'gate-g5-workflow'), JSON.stringify(r.stops));
  w.write('.github/workflows/gate-g5.yml', g5);

  // フックの登録の欠け → 止める。--merge-hooks で既存の登録を残して併合する
  const settings = w.readJson('.claude/settings.json');
  const custom = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  w.writeJson('.claude/settings.json', { ...settings, hooks: { PreToolUse: [custom] } });
  r = preflight(w.dir);
  check('既存の .claude/settings.json にテンプレートのフックの登録が無ければ、事前点検が止める', r.stops.some((s) => /settings\.json/.test(s.place) || /フック/.test(s.text)), JSON.stringify(r.stops));
  // 構成が未設定の契約検査は早く終わるため、ここでは関数で確かめる。契約検査の入口を通す場面は、設定済みの構成の節にある
  check('フックの登録の欠けを、登録の検査が問題にする', hookRegistrationProblems(w.readJson('.claude/settings.json')).problems.length > 0);
  const m = w.node('scripts/init/generate-profile.mjs', '--merge-hooks');
  const merged = w.readJson('.claude/settings.json');
  // IMPL-0320:ok(適合の入力: テンプレートの登録を併合した設定。既存の登録は残る)
  check('--merge-hooks は、既存の登録を残してテンプレートのフックを足す', m.ok && hookRegistrationProblems(merged).problems.length === 0 && JSON.stringify(merged.hooks.PreToolUse).includes('echo mine'), m.out);
  check('併合は冪等(2回目で登録が増えない)', JSON.stringify(mergeHookRegistration(merged)) === JSON.stringify(merged));
  w.commit('chore: フック');

  // CLAUDE.md の常駐の規則の欠け → 止める
  const claude = w.read('CLAUDE.md');
  w.write('CLAUDE.md', `# 既存の規約\n\n${RULES_BEGIN}\n${RULES_END}\n`);
  r = preflight(w.dir);
  check('CLAUDE.md にテンプレートの常駐の規則が欠ければ、事前点検が止める', r.stops.some((s) => s.place === 'CLAUDE.md'), JSON.stringify(r.stops));
  w.write('CLAUDE.md', claude);

  // 既存の資産 → 一覧が無ければ止める。下書き → 記名 → 通る
  w.write('AGENTS.md', '# 既存のエージェントの指示\n\nテストは pytest で書く。\n');
  w.write('.github/workflows/build.yml', 'name: build\non: [push]\njobs: {}\n');
  w.write('src/app.py', 'print(1)\n');
  w.commit('feat: 既存の資産');
  r = preflight(w.dir);
  check('既存の資産があり一覧が無ければ、事前点検が止める', r.needInventory && r.stops.some((s) => s.place === 'docs/adoption-inventory.md'), JSON.stringify(r.stops));
  check('独自の AGENTS.md・既存のワークフロー・既存の製品のコードを資産として告げる', ['agents-md', 'workflow', 'history'].every((id) => r.assets.some((a) => a.id === id)), JSON.stringify(r.assets.map((a) => a.id)));
  check('テンプレートの CODEOWNERS の所有者を置き換えただけのものは、資産に数えない', !r.assets.some((a) => a.id === 'codeowners'), JSON.stringify(r.assets.map((a) => a.id)));
  check('カバレッジの測定の穴は、止めずに告げる', !r.stops.some((s) => /カバレッジ/.test(s.place)));
  const draft = w.node('scripts/gate/preflight.mjs', '--draft').out;
  check('下書きは、扱いと確定した者の欄を空けて出す(AI は埋めない)', /<氏名>/.test(draft) && /\|  \|  \|$/m.test(draft), draft);
  const fill = (text, disposition, signer = '名簿 己') =>
    text
      .replace('<氏名>', signer)
      .replace('<YYYY-MM-DD>', '2026-10-24')
      .replace(/^(\| (?!資産 |---)[^|]+\| [^|]+\| [^|]+\| ) \|  \|$/gm, `$1${disposition} | 既存の資産 |`);
  w.write('docs/adoption-inventory.md', fill(draft, '取り込む', 'Claude'));
  r = preflight(w.dir);
  check('一覧の確定した者が AI の名義なら止める', r.stops.some((s) => /確定した者/.test(s.text)), JSON.stringify(r.stops));
  w.write('docs/adoption-inventory.md', fill(draft, '直す'));
  r = preflight(w.dir);
  check('扱いが4つの値(取り込む・置き換える・残して並存する・対象外とする)に無ければ止める', r.stops.some((s) => /扱い/.test(s.text)), JSON.stringify(r.stops));
  const signed = fill(draft, '残して並存する');
  w.write('docs/adoption-inventory.md', signed.split('\n').filter((l) => !l.includes('`AGENTS.md`')).join('\n'));
  r = preflight(w.dir);
  // IMPL-0319:ng(違反の入力: 点検が検出した資産が、資産の一覧に載っていない)
  check('点検が検出した資産が一覧に無ければ止める', r.stops.some((s) => /AGENTS\.md/.test(s.text)), JSON.stringify(r.stops));
  w.write('docs/adoption-inventory.md', signed);
  r = preflight(w.dir);
  // IMPL-0319:ok(適合の入力: 検出した資産をすべて載せ、人が記名で扱いを確定した一覧)
  check('検出した資産をすべて載せ、人が記名で扱いを確定した一覧なら、止める項目が無い', r.stops.length === 0, JSON.stringify(r.stops));

  // 入れ子の指示ファイル: テンプレート自身のファイルだけを除く(#315 突合 X-14)。製品の scripts/CLAUDE.md を見落とさない
  w.write('scripts/CLAUDE.md', '# 製品のスクリプトの指示\n');
  r = preflight(w.dir);
  check('製品の scripts/CLAUDE.md を入れ子の指示ファイルとして告げ、一覧に無ければ止める', r.assets.some((a) => a.place === 'scripts/CLAUDE.md') && r.stops.some((s) => s.place === 'scripts/CLAUDE.md'), JSON.stringify(r.assets.map((a) => a.place)));
  fs.rmSync(path.join(w.dir, 'scripts/CLAUDE.md'));
  // 既存の CODEOWNERS(テンプレートとパスの並びが違う)は、資産「コードオーナーの定め」として告げる
  const coText = w.read('.github/CODEOWNERS');
  w.write('.github/CODEOWNERS', `${coText}\n/src/ @team-app\n`);
  r = preflight(w.dir);
  check('既存の CODEOWNERS(パスの並びがテンプレートと違う)は、資産として告げ、一覧に無ければ止める', r.assets.some((a) => a.id === 'codeowners') && r.stops.some((s) => s.place === '.github/CODEOWNERS'), JSON.stringify(r.assets.map((a) => a.id)));
  w.write('.github/CODEOWNERS', coText);

  // 既定ブランチの名・共通の祖先の無い履歴
  // 既定ブランチの名では止めない。push の契機の形(旧版の gate-g5.yml・gate-g5-push.yml の欠け)で止める(process-compass #362 / ADR-0123)
  w.git('branch', '-m', 'main', 'trunk');
  r = preflight(w.dir);
  check('既定ブランチが trunk でも、push の契機の形がテンプレートどおりなら止めない', !r.stops.some((s) => s.id === 'push-trigger' || s.id === 'default-branch') && r.facts.defaultBranch?.name === 'trunk', JSON.stringify(r.stops));
  {
    const g5 = w.read('.github/workflows/gate-g5.yml');
    w.write('.github/workflows/gate-g5.yml', g5.replace(/^  workflow_call:\r?\n/m, '  push:\n    branches: [main]\n'));
    r = preflight(w.dir);
    check('旧版の gate-g5.yml(push の契機を main に固定し、workflow_call が無い)を持ち込むと止める', r.stops.some((s) => s.id === 'push-trigger' && /push を契機に持つ/.test(s.text) && /workflow_call/.test(s.text)), JSON.stringify(r.stops));
    w.write('.github/workflows/gate-g5.yml', g5);
    const push = w.read('.github/workflows/gate-g5-push.yml');
    fs.rmSync(path.join(w.dir, '.github/workflows/gate-g5-push.yml'));
    r = preflight(w.dir);
    check('gate-g5-push.yml が無ければ止める', r.stops.some((s) => s.id === 'push-trigger' && /gate-g5-push\.yml が無い/.test(s.text)), JSON.stringify(r.stops));
    w.write('.github/workflows/gate-g5-push.yml', push);
  }
  w.git('branch', '-m', 'trunk', 'main');
  w.git('checkout', '-q', '--orphan', 'other');
  w.git('rm', '-rqf', '.');
  w.write('x.txt', 'x\n');
  w.commit('chore: 別の根');
  w.git('checkout', '-q', '-f', 'main');
  w.git('merge', '-q', '--allow-unrelated-histories', '--no-edit', 'other');
  r = preflight(w.dir);
  // #315 突合 X-4: 止めずに、主系列の根でない根のコミットを一覧へ載せることを求める
  const rootRow = r.assets.find((a) => a.id === 'unrelated-histories');
  check('共通の祖先の無い履歴の併合は止めず、根のコミットを資産として告げる', !r.stops.some((s) => s.id === 'unrelated-histories') && Boolean(rootRow) && /定め1/.test(rootRow?.text ?? ''), JSON.stringify(r.assets.map((a) => a.id)));
  check('併合した別の履歴が一覧に無ければ、一覧の照合が止める', r.stops.some((s) => s.place === rootRow?.place), JSON.stringify(r.stops));
  const invLines = signed.split('\n');
  const lastRow = invLines.map((l) => /^\|/.test(l)).lastIndexOf(true);
  invLines.splice(lastRow + 1, 0, `| 併合した別の履歴 | \`${rootRow?.place}\` | 古い併合 | 対象外とする | 開始より前の履歴 |`);
  w.write('docs/adoption-inventory.md', invLines.join('\n'));
  r = preflight(w.dir);
  check('併合した別の履歴を一覧へ載せて扱いを確定すれば、止める項目が無い', r.stops.length === 0, JSON.stringify(r.stops));
  w.done();
}

// ---------------------------------------------------------------- 契約検査・形式の版・移行・取り込んだテンプレートの記録
{
  const w = workspace();
  w.commit('chore: template');
  const legacy = JSON.parse(JSON.stringify(base));
  delete legacy.formatVersion;
  w.writeJson('process.config.json', sealed(legacy));
  w.commit('chore: init(形式の版の欄の無い旧い構成)');
  let v = w.node('scripts/gate/verify-gate-contract.mjs');
  check('形式の版の欄の無い構成は失敗にせず、移行を注記する', !contractErrors(v.out).length && /形式の版は 0/.test(v.out), contractErrors(v.out).join('\n') || v.out.slice(-800));
  check('取り込んだテンプレートの記録の無い構成は、注記する', /取り込んだ準拠テンプレートの記録/.test(v.out), v.out.slice(-800));
  // #315 突合 X-2: 初期化を経ずに置いた構成(事前点検の結果の記録が無い)は、注記し、失敗にも欠落にもしない
  // IMPL-0327:ng(違反の入力: 初期化を経ずに置いた構成。適用の開始の記録に事前点検の結果が無い)
  check('事前点検の結果の記録が無い構成は、注記し、失敗にも欠落にもしない', !contractErrors(v.out).length && /事前点検の結果.*欠落には数えません/.test(v.out), v.out.slice(-800));

  const change = (obj) => {
    w.writeJson('change.json', obj);
    const r = w.node('scripts/init/generate-profile.mjs', '--change', 'change.json');
    fs.rmSync(path.join(w.dir, 'change.json'), { force: true });
    return r;
  };
  const before = w.readJson('process.config.json');
  const bad = change({ kind: 'migrate', summary: '移行', settings: { task: { maxChangedLines: 900 } } });
  // IMPL-0322:ng(違反の入力: 移行の入力に値の変更を書く)
  check('移行は値を変える指定を受け付けない', !bad.ok, bad.out);
  const migCommit = change({ kind: 'migrate', summary: '移行', templateCommit: 'abcdef1' });
  check('移行は templateCommit を受け付けない(取り込んだテンプレートの記録は種別 intake で書く)', !migCommit.ok && /intake/.test(migCommit.out), migCommit.out);
  const mig = change({ kind: 'migrate', summary: '形式の版を移す' });
  const after = w.readJson('process.config.json');
  const strip = (c) => {
    const x = JSON.parse(JSON.stringify(c));
    for (const k of ['formatVersion', 'schemaVersion', 'template', 'changeLog']) delete x[k];
    return JSON.stringify(x);
  };
  // IMPL-0322:ok(適合の入力: 移行の前後で、ゲートの状態・席・閾値の値が同じ)
  check('移行(種別 migrate)は、形式の版を現行にし、値を変えない', mig.ok && after.formatVersion === FORMAT_VERSION && strip(after) === strip(before), mig.out);
  check('移行は、変化点の記録に移行元と移行先の版を残す', after.changeLog.at(-1).kind === 'migrate' && after.changeLog.at(-1).migrate?.from === 0 && after.changeLog.at(-1).migrate?.to === FORMAT_VERSION, JSON.stringify(after.changeLog.at(-1)));
  check('移行は、取り込んだテンプレートの記録(要約値)を書かない', after.template === undefined && JSON.stringify(after.changeLog.at(-1).migrate) === JSON.stringify({ from: 0, to: FORMAT_VERSION }), JSON.stringify(after.template ?? null));
  const migHash = w.commit('chore: migrate');

  // 取り込み(種別 intake): 記名の自然人の決定を要する。要約値を記録し直し、乖離と知識ベースの版の前後を道具が書く(#315 突合 X-6・X-18)
  const noSign = change({ kind: 'intake', summary: '取り込み', templateCommit: 'abcdef1' });
  const aiSign = change({ kind: 'intake', summary: '取り込み', templateCommit: 'abcdef1', decidedBy: 'Claude', reason: '更新' });
  check('取り込みは、記名(decidedBy)と理由が無ければ、または AI の名義なら受け付けない', !noSign.ok && !aiSign.ok && w.readJson('process.config.json').template === undefined, `${noSign.out}\n${aiSign.out}`);
  // #317 突合 X-5: 権限設定を初めて記録する取り込みは、テンプレートの既定との差(許可の追加など)を記録に出す
  {
    const sp = path.join(w.dir, '.claude/settings.json');
    const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
    st.permissions = { ...(st.permissions ?? {}), allow: [...(st.permissions?.allow ?? []), 'Bash(rm -rf:*)'] };
    fs.writeFileSync(sp, JSON.stringify(st, null, 2) + '\n');
  }
  const intake = change({ kind: 'intake', summary: 'テンプレートの取り込み', templateCommit: 'abcdef1', decidedBy: '名簿 己', reason: '#315 の更新を取り込む' });
  const taken = w.readJson('process.config.json');
  const e1 = taken.changeLog.at(-1);
  check('取り込みは、取り込んだテンプレートのコミットと強制層の要約値を道具が書く', intake.ok && taken.template?.commit === 'abcdef1' && Object.keys(taken.template?.digests ?? {}).length > 10 && e1.kind === 'intake' && e1.decidedBy === '名簿 己', intake.out);
  check('取り込みの要約値は、権限設定と遮断の定義を含む', ['.claude/settings.json', '.claude/guard.json'].every((k) => k in (taken.template?.digests ?? {})), Object.keys(taken.template?.digests ?? {}).join(','));
  {
    const fr = e1.intake?.firstRecord ?? [];
    const sf = fr.find((f) => f.path === '.claude/settings.json');
    check('権限設定を初めて記録する取り込みは、テンプレートの既定との差(許可)を記録と出力に出す', sf && !sf.matchesTemplate && sf.notes.some((n) => n.includes('Bash(rm -rf:*)')) && /初めて記録する/.test(intake.out), JSON.stringify(fr));
    check('取り込みの差の注記は合否に使わない(取り込みは通る)', intake.ok, intake.out);
  }
  check('要約値の範囲は、スキル(.claude/skills/**)を含む', Object.keys(taken.template?.digests ?? {}).some((k) => k.startsWith('.claude/skills/')), Object.keys(taken.template?.digests ?? {}).slice(0, 5).join(','));
  check('取り込みは、知識ベースの生成元の前後(従う作業中の版の切り替え)を記録に書く', 'kbCommitBefore' in (e1.intake ?? {}) && e1.intake.kbCommitAfter === taken.template.kbCommit, JSON.stringify(e1.intake));
  check('取り込みの値は変えない', strip(taken) === strip(before), intake.out);
  w.commit('chore: intake');
  // 強制層を変え、同じ変更で記録を取り直す: 取り直す直前の乖離を記録し、基底との比較で取り直したパスを注記する
  fs.appendFileSync(path.join(w.dir, 'scripts/gate/next.mjs'), '\n// 弱める変更の模擬\n');
  const base2 = w.git('rev-parse', 'HEAD').trim();
  const again = change({ kind: 'intake', summary: '取り直し', decidedBy: '名簿 己', reason: '模擬' });
  const e2 = w.readJson('process.config.json').changeLog.at(-1);
  check('取り直す直前の乖離(変わったパス)を、取り込みの記録に道具が書く', again.ok && e2.intake?.drift?.changed?.includes('scripts/gate/next.mjs') && e2.result === 'changed', JSON.stringify(e2.intake?.drift));
  w.commit('chore: 取り直し');
  v = w.node('scripts/gate/verify-gate-contract.mjs', '--base', base2);
  check('基底と比べ、記録の上で要約値を取り直したパスを注記する', /取り直したパス: [^\n]*scripts\/gate\/next\.mjs/.test(v.out), v.out.slice(-1200));
  w.git('reset', '-q', '--hard', 'HEAD~1');
  w.git('checkout', '-q', '--', '.');
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // 適合の入力: 記録の直後の強制層のファイル。要約値が一致する
  check('移行の後、契約検査が不整合を出さず、要約値が一致すると注記する', !contractErrors(v.out).length && /一致しています/.test(v.out), contractErrors(v.out).join('\n') || v.out.slice(-800));

  // 不一致は表示だけ
  fs.appendFileSync(path.join(w.dir, 'scripts/gate/next.mjs'), '\n// 採用者の手の変更\n');
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // 違反の入力: 記録の後に変えた強制層のファイル。注記に出し、合否には使わない
  check('強制層のファイルが記録と一致しなければ注記するが、失敗にしない', !contractErrors(v.out).length && /scripts\/gate\/next\.mjs/.test(v.out) && /証明ではありません/.test(v.out), contractErrors(v.out).join('\n') || v.out.slice(-800));
  w.git('checkout', '-q', '--', 'scripts/gate/next.mjs');

  // 知らない版
  const future = w.readJson('process.config.json');
  w.writeJson('process.config.json', { ...future, formatVersion: FORMAT_VERSION + 1 });
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // IMPL-0321:ng(違反の入力: 知らない形式の版の構成)
  check('知らない形式の版(既知より大きい formatVersion)の構成は、契約検査が失敗にする', contractErrors(v.out).some((l) => /formatVersion/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', { ...future, schemaVersion: 99 });
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  check('知らない schemaVersion の構成も、契約検査が失敗にする', contractErrors(v.out).some((l) => /schemaVersion/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', future);
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // IMPL-0321:ok(適合の入力: 現行の形式の版の構成)
  check('現行の形式の版の構成は、版の欄で失敗にしない', !contractErrors(v.out).some((l) => /formatVersion|schemaVersion/.test(l)), contractErrors(v.out).join('\n'));
  // IMPL-0771:ng(違反の入力: 知識ベースの gates に無いゲートのキーを足した構成)
  for (const extra of ['g-extra', 'g9']) {
    w.writeJson('process.config.json', { ...future, gates: { ...future.gates, [extra]: { ...future.gates.g4, label: 'G-9' } } });
    v = w.node('scripts/gate/verify-gate-contract.mjs');
    check(`差し戻し基準を持たないゲート(キー ${extra})を足した構成は、契約検査が失敗にする`, contractErrors(v.out).some((l) => new RegExp(`${extra}: 知識ベースの gates に無い`).test(l)), v.out.slice(-800));
  }
  w.writeJson('process.config.json', future);
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // IMPL-0771:ok(適合の入力: 知識ベースのゲートだけの構成)
  check('知識ベースのゲートだけの構成は、ゲートのキーで失敗にしない', !contractErrors(v.out).some((l) => /知識ベースの gates に無い/.test(l)) && Object.keys(future.gates).length >= 8, contractErrors(v.out).join('\n'));

  // 契約検査: フックの登録の欠けと @OWNER
  const settings = w.read('.claude/settings.json');
  const s = JSON.parse(settings);
  delete s.hooks;
  w.writeJson('.claude/settings.json', s);
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // IMPL-0320:ng(違反の入力: 5.8.5 の禁止事項3 の遮断のフックが登録されていない設定。契約検査の入口を通す)
  check('フックの登録が欠けた設定済みのリポジトリは、契約検査が失敗にする', contractErrors(v.out).some((l) => /merge-hooks/.test(l)), v.out.slice(-800));
  w.write('.claude/settings.json', settings);
  const co = w.read('.github/CODEOWNERS');
  w.write('.github/CODEOWNERS', `${co}\n/docs/ @OWNER\n`);
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  check('雛形の所有者 @OWNER が残った設定済みのリポジトリは、契約検査が失敗にする', contractErrors(v.out).some((l) => /@OWNER/.test(l)), v.out.slice(-800));
  w.write('.github/CODEOWNERS', co);
  w.done();
}
{
  // IMPL-0772:外した項目を宣言せずに運用しない。規則による導出より弱いゲートの状態に、unmet[] か deviations[] の宣言を要する
  const w = workspace();
  w.commit('chore: template');
  const weakErrors = (out) => contractErrors(out).filter((l) => /規則による導出は/.test(l));
  const withG = (key, patch, extra = {}) => {
    const c = JSON.parse(JSON.stringify(base));
    c.gates[key] = { ...c.gates[key], ...patch };
    return sealed({ ...c, ...extra });
  };
  w.writeJson('process.config.json', sealed(base));
  w.commit('chore: init');
  let v = w.node('scripts/gate/verify-gate-contract.mjs');
  // IMPL-0772:ok(導出どおりの構成)
  check('導出どおりのゲートの状態は、宣言が無くても通る(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  w.writeJson('process.config.json', withG('g2', { state: 'simplified' }));
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  // 以降の ng は、基底(HEAD)の構成と比べて「この変更が弱めた」ものを失敗にする(取り込んだ知識ベースの更新で導出が強くなっただけの差は表示にとどめる。ADR-0088 決定4)
  const vs = () => w.node('scripts/gate/verify-gate-contract.mjs', '--base', 'HEAD');
  const noteOf = (out) => /gates.g2 の状態は "simplified" で、取り込んだ知識ベースの導出は "required"/.test(out);
  w.writeJson('process.config.json', withG('g2', { state: 'simplified' }));
  v = vs();
  // IMPL-0772:ng(導出 required・基底 required・構成 simplified・宣言なし。この変更が弱めた)
  check('基底から、導出 required のゲートを宣言なしで simplified に弱めた変更は、契約検査が失敗にする(IMPL-0772)', weakErrors(v.out).some((l) => /gates.g2/.test(l)), v.out.slice(-800));
  check('その失敗の文言は、宣言の無い逸脱として基底から弱めた変更だと示し、未達として記録する書き方(state を unmet)を案内する(IMPL-0772)', weakErrors(v.out).some((l) => /この変更が基底の状態から弱めています/.test(l) && /state を unmet/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', withG('g2', { state: 'omitted' }));
  v = vs();
  check('基底から、導出 required のゲートを宣言なしで omitted に弱めた変更は、契約検査が失敗にする(IMPL-0772)', weakErrors(v.out).some((l) => /gates.g2/.test(l)), v.out.slice(-800));
  w.writeJson(
    'process.config.json',
    withG('g2', { state: 'simplified' }, { deviations: [{ gate: 'g2', reason: '試験', resolveWhen: '2027-01', compensation: ['試験の代償措置'] }] })
  );
  v = vs();
  // IMPL-0772:ok(同じ弱めに deviations の記録あり)
  check('同じ弱めに deviations[] の記録があれば、この検査では失敗にしない(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  w.writeJson('process.config.json', withG('g3', { state: 'required' }));
  v = vs();
  // IMPL-0772:ok(導出と同じ状態。強い向きの差は rank の比較で通る)
  check('導出と同じ状態(g3 を required のまま)は、宣言が無くても通る(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  // IMPL-0772:ok(強い向き。導出 simplified・構成 required は問わない)
  {
    const strong = build({ 'q-team-size': 'size-1-2', 'q-external-reviewer': 'reviewer-no', 'q-biz-phase': 'poc' });
    const strongCfg = JSON.parse(JSON.stringify(strong));
    const derivedG1 = strongCfg.gates.g1.state;
    strongCfg.gates.g1.state = 'required';
    w.writeJson('process.config.json', sealed(strongCfg));
    v = vs();
    check('導出が simplified のゲートを required で運用する構成(強い向き)は、宣言が無くても失敗にしない(IMPL-0772)', derivedG1 === 'simplified' && !weakErrors(v.out).length, `${derivedG1} ${weakErrors(v.out).join('\n')}`);
  }
  // 未適用の厳格化だけ(基底も同じ状態。知識ベースの更新で導出が強くなった形)は、失敗にしないで表示する
  w.writeJson('process.config.json', withG('g2', { state: 'simplified' }));
  w.commit('chore: simplified in base');
  v = vs();
  // IMPL-0772:ok(未適用の厳格化だけ → 失敗しない。同じ表示に寄せる)
  check('基底と同じ状態の差(未適用の厳格化だけ)は、契約検査が失敗にしない(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  check('その差は未適用の厳格化として表示にとどめる(原因を取り違えない)(IMPL-0772)', noteOf(v.out) && /未適用の厳格化/.test(v.out), v.out.slice(-800));
  const noBase = w.node('scripts/gate/verify-gate-contract.mjs');
  check('基底を読めない実行(--base なし)は、状態の差を表示にとどめ、失敗にしない(IMPL-0772)', !weakErrors(noBase.out).length && noteOf(noBase.out), noBase.out.slice(-800));
  // 高-2:基底と比べていないのに、比べた文(基底から弱めた変更ではない)を出さない
  check(
    '基底を読めない実行の注記は「基底を読めず、弱めたかどうかを確かめていない」と出し、基底と同じだとは言わない(IMPL-0772)',
    /基底を読めず、この変更が弱めたかどうかを確かめていません/.test(noBase.out) && !/基底と状態も宣言の有無も同じ/.test(noBase.out),
    noBase.out.slice(-800)
  );
  check('基底を読んで同じと確かめた実行の注記は「基底と状態も宣言の有無も同じ」と出す(IMPL-0772)', /基底と状態も宣言の有無も同じ/.test(v.out) && !/基底を読めず/.test(v.out), v.out.slice(-800));
  // 両方: 未適用の厳格化(g2。基底も simplified)と、この変更の弱め(g3 required → simplified)。弱めの分(g3)だけ失敗にする
  {
    const both = JSON.parse(JSON.stringify(base));
    both.gates.g2 = { ...both.gates.g2, state: 'simplified' };
    both.gates.g3 = { ...both.gates.g3, state: 'simplified' };
    w.writeJson('process.config.json', sealed(both));
  }
  v = vs();
  check('未適用の厳格化(g2)と宣言の無い弱め(g3)が同居する構成は、弱めの分(g3)だけ失敗にする(IMPL-0772)', weakErrors(v.out).some((l) => /gates.g3/.test(l)) && !weakErrors(v.out).some((l) => /gates.g2/.test(l)), v.out.slice(-800));
  // 高-1(2巡目):状態が基底と同じでも、基底にあった宣言を外す変更は失敗にする(宣言だけを外す)
  const dev = [{ gate: 'g2', reason: '試験', resolveWhen: '2027-01', compensation: ['試験の代償措置'] }];
  w.writeJson('process.config.json', withG('g2', { state: 'simplified' }, { deviations: dev }));
  w.commit('chore: simplified with deviation in base');
  v = vs();
  // IMPL-0772:ok(基底も simplified + deviations[]。変更なし)
  check('基底と同じ(状態・宣言)の組(simplified + deviations[])は、失敗にしない(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  w.writeJson('process.config.json', withG('g2', { state: 'simplified' }));
  v = vs();
  // IMPL-0772:ng(基底の宣言だけを外す)
  check(
    '基底で deviations[] つきの simplified から、状態を変えずに宣言だけを外した変更は、契約検査が失敗にする(IMPL-0772)',
    weakErrors(v.out).some((l) => /gates.g2/.test(l) && /基底にあった宣言/.test(l)) && !noteOf(v.out),
    v.out.slice(-800)
  );
  // 高-1(2巡目):基底の未達(unmet + unmet[])を、宣言なしの省略(omitted)へ移す変更
  w.writeJson('process.config.json', withG('g2', { state: 'unmet' }, { unmet: [{ gate: 'g2', label: 'G-2', reason: '試験', reviewSourcing: '外部の確認者' }] }));
  w.commit('chore: unmet in base');
  v = vs();
  check('基底と同じ未達(unmet + unmet[])は、この検査では失敗にしない(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  w.writeJson('process.config.json', withG('g2', { state: 'omitted' }));
  v = vs();
  // IMPL-0772:ng(基底の未達を宣言なしの省略へ移す)
  check('基底の未達(unmet)を、宣言なしの省略(omitted)へ移した変更は、契約検査が失敗にする(IMPL-0772)', weakErrors(v.out).some((l) => /gates.g2/.test(l)) && !noteOf(v.out), v.out.slice(-800));
  // 弱めて宣言を付ける(基底の宣言を、状態を移したうえで付け直す)は通る
  w.writeJson('process.config.json', withG('g2', { state: 'omitted' }, { deviations: dev }));
  v = vs();
  check('基底の未達を省略へ移し、deviations[] の宣言を付けた変更は通る(IMPL-0772)', !weakErrors(v.out).length, weakErrors(v.out).join('\n'));
  w.done();
}
{
  // IMPL-0834・IMPL-0664:契約検査は、基底の構成に既にあった4点目の欠け・同一のパターンを注記にとどめ、新しく足す・変える登録の欠けだけを失敗にする。
  // 委任の停止(autonomy.mjs)は別に働く(test-check-delegation)
  const w = workspace();
  w.commit('chore: template');
  const catErrors = (out) => contractErrors(out).filter((l) => /標準変更カタログ/.test(l));
  const filled = { detection: { rejectionRate: '集計: scripts/a', reworkRate: '集計: scripts/b' }, rollback: '取り消し: scripts/rollback', tests: '既存のテスト: tests/a' };
  const enf = { selfCorrection: '強制: ci/loop', aiReviewRound: '強制: ci/round' };
  const withTypes = (types, extra = {}) => {
    const c = JSON.parse(JSON.stringify(base));
    c.delegation = { ...(c.delegation ?? {}), changeTypes: types, ...extra };
    return sealed(c);
  };
  const t = (id, basis) => ({ id, registeredBy: '佐藤', registeredAt: '2026-01-05', basis });
  const noEnf = (id) => t(id, { ...filled });
  w.writeJson('process.config.json', withTypes([noEnf('旧い種別')]));
  w.commit('chore: base with a type lacking the 4th point');
  const vs = () => w.node('scripts/gate/verify-gate-contract.mjs', '--base', 'HEAD');
  let v = vs();
  // IMPL-0834:ok(基底に既にある4点目の欠け → 注記)
  check('基底の構成に既にある4点目の欠けは、契約検査が失敗にせず注記にする(IMPL-0834)', !catErrors(v.out).length && /標準変更カタログ.*旧い種別.*基底の構成に既にある欠け/.test(v.out), v.out.slice(-800));
  w.writeJson('process.config.json', withTypes([noEnf('旧い種別'), noEnf('新しい種別')]));
  v = vs();
  // IMPL-0834:ng(新しく足した種別の4点目の欠け)
  check('新しく足した種別の4点目の欠けは、契約検査が失敗にする(IMPL-0834)', catErrors(v.out).some((l) => /新しい種別/.test(l) && /enforcement/.test(l)) && !catErrors(v.out).some((l) => /旧い種別/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', withTypes([t('旧い種別', { ...filled, enforcement: enf })]));
  v = vs();
  check('4点目を記録した登録は、失敗にも注記にもならない(IMPL-0834)', !catErrors(v.out).length && !/基底の構成に既にある欠け/.test(v.out), v.out.slice(-800));
  const noBase = w.node('scripts/gate/verify-gate-contract.mjs');
  w.writeJson('process.config.json', withTypes([noEnf('旧い種別')]));
  const nb = w.node('scripts/gate/verify-gate-contract.mjs');
  check(
    '基底を読めない実行(--base なし)は、4点目の欠けを注記にとどめ、「基底を読めず、確かめていない」と出す(IMPL-0834。基底に既にあるとは言わない)',
    !catErrors(nb.out).length && /標準変更カタログ.*基底を読めず.*確かめていません/.test(nb.out) && !/基底の構成に既にある欠けで/.test(nb.out) && noBase.out !== undefined,
    nb.out.slice(-800)
  );
  // 中-1(2巡目):基底で4点目が欠けたままの登録の内容(登録者・登録日など)を書き換える変更は「変える」に当たり、失敗にする
  w.writeJson('process.config.json', withTypes([{ ...noEnf('旧い種別'), registeredBy: '鈴木', registeredAt: '2026-02-01' }]));
  v = vs();
  check('基底で4点目が欠けたままの登録の内容を書き換える変更(登録者・登録日)は、欠けが基底にもあっても失敗にする(IMPL-0834)', catErrors(v.out).some((l) => /旧い種別/.test(l) && /enforcement/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', withTypes([t('旧い種別', { ...filled, tests: '既存のテスト: tests/changed' })]));
  v = vs();
  check('基底で4点目が欠けたままの登録の他の欄(tests)を書き換える変更も、失敗にする(IMPL-0834)', catErrors(v.out).some((l) => /旧い種別/.test(l) && /enforcement/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', withTypes([noEnf('旧い種別')]));
  // 3点(detection など)の欠けは、4点目と混ざっても注記に回さない
  const old3 = t('旧い種別', { rollback: '取り消し: scripts/rollback', tests: '既存のテスト: tests/a' });
  w.writeJson('process.config.json', withTypes([old3]));
  w.commit('chore: base with a type lacking detection');
  v = vs();
  check('4点目以外の欠け(検知条件)は、基底にあっても失敗にする(従来どおり)(IMPL-0834)', catErrors(v.out).some((l) => /detection/.test(l)), v.out.slice(-800));
  // IMPL-0664:同一のパターン
  const floor = { rules: [{ floor: 'R1', paths: ['src/i18n/**'] }] };
  const rule = (extra = {}) => ({ id: 'DR-1', changeType: '旧い種別', paths: ['src/i18n/**'], ...extra });
  const full = t('旧い種別', { ...filled, enforcement: enf });
  const mkc = (rules) => {
    const c = JSON.parse(JSON.stringify(base));
    c.delegation = { ...(c.delegation ?? {}), changeTypes: [full], rules };
    c.riskFloor = floor;
    return sealed(c);
  };
  w.writeJson('process.config.json', mkc([rule()]));
  w.commit('chore: base with an overlapping pattern');
  v = vs();
  // IMPL-0664:ok(基底に既にある同一 → 注記)
  check('基底の構成に既にある同一のパターンは、契約検査が失敗にせず注記にする(IMPL-0664)', !catErrors(v.out).length && /R1・R2 の規則.*基底の構成に既にある欠け/.test(v.out), v.out.slice(-800));
  w.writeJson('process.config.json', mkc([rule(), { ...rule(), id: 'DR-2', paths: ['docs/**'] }]));
  const nf = JSON.parse(fs.readFileSync(path.join(w.dir, 'process.config.json'), 'utf8'));
  nf.riskFloor = { rules: [{ floor: 'R2', paths: ['src/i18n/**', 'docs/**'] }] };
  w.writeJson('process.config.json', sealed(nf));
  v = vs();
  // IMPL-0664:ng(新しく足した同一のパターン)
  check('新しく足した同一のパターン(基底に無い)は、契約検査が失敗にする(IMPL-0664)', catErrors(v.out).some((l) => l.includes('docs/**') && /同一/.test(l)), v.out.slice(-800));
  // IMPL-0664 低-2:規則の excludePaths に同じ文字列があれば、同一に数えない
  const ex = JSON.parse(JSON.stringify(nf));
  ex.delegation.rules = [{ ...rule(), excludePaths: ['src/i18n/**'] }];
  ex.riskFloor = floor;
  w.writeJson('process.config.json', sealed(ex));
  v = w.node('scripts/gate/verify-gate-contract.mjs');
  check('規則の excludePaths に同じ文字列があるパターンは、同一に数えない(IMPL-0664)', !catErrors(v.out).length && !/基底の構成に既にある欠け/.test(v.out), v.out.slice(-800));
  // 中-1(2巡目)・低-1:基底に既にある同一のパターンでも、その種別を指す規則の内容を書き換えれば失敗にする。基底を読めない実行は「確かめていない」と出す
  w.writeJson('process.config.json', mkc([rule({ id: 'DR-9' })]));
  v = vs();
  check('基底に既にある同一のパターンでも、その種別を指す委任の規則の内容を書き換えた変更は、失敗にする(IMPL-0664)', catErrors(v.out).some((l) => l.includes('src/i18n') && /同一/.test(l)), v.out.slice(-800));
  w.writeJson('process.config.json', mkc([rule()]));
  const nb2 = w.node('scripts/gate/verify-gate-contract.mjs');
  check('基底を読めない実行(--base なし)は、同一のパターンを注記にとどめ、「基底を読めず、確かめていない」と出す(IMPL-0664)', !catErrors(nb2.out).length && /R1・R2 の規則.*基底を読めず.*確かめていません/.test(nb2.out), nb2.out.slice(-800));
  w.done();
}
{
  // 初期化: --template-commit の書式と、取り込んだテンプレートの記録
  const w = workspace();
  w.commit('chore: template');
  const answers = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-answers-')), 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ ...COMMON, 'q-team-size': 'size-1-2', 'q-external-reviewer': 'reviewer-no' }));
  const badCommit = w.node('scripts/init/generate-profile.mjs', '--answers', answers, '--stack', 'none', '--template-commit', 'main');
  check('初期化の --template-commit は、コミットの識別でなければ拒否する', !badCommit.ok && w.readJson('process.config.json').configured === false, badCommit.out);
  const init = w.node('scripts/init/generate-profile.mjs', '--answers', answers, '--stack', 'none', '--template-commit', '0123456789abcdef0123456789abcdef01234567');
  const c = w.readJson('process.config.json');
  check('初期化は、形式の版と取り込んだテンプレートの記録を書く', init.ok && c.formatVersion === FORMAT_VERSION && c.template?.commit === '0123456789abcdef0123456789abcdef01234567', init.out);
  // #315 突合 X-2: 初期化は、事前点検の結果を適用の開始の記録(changeLog[0])へ道具が書く
  // IMPL-0327:ok(適合の入力: 初期化を経た構成。適用の開始の記録に事前点検の結果がある)
  check('初期化は、事前点検の結果(止める項目 0 件・資産の件数)を changeLog[0] へ書く', c.changeLog?.[0]?.preflight?.stops === 0 && c.changeLog[0].preflight.assets === 0, JSON.stringify(c.changeLog?.[0]?.preflight));
  // process-compass #317 / ADR-0087 決定2: 要約値は権限設定と遮断の定義を含み、初期化はテーラリングした後の内容で記録する
  const enf = ['.claude/settings.json', '.claude/guard.json'];
  check('要約値の範囲は、権限設定(.claude/settings.json)と遮断の定義(.claude/guard.json)を含む', enf.every((k) => k in (c.template?.digests ?? {})), Object.keys(c.template?.digests ?? {}).slice(0, 5).join(','));
  const d0 = templateDrift(c, w.dir);
  check('初期化の直後は、権限設定と遮断の定義に乖離を出さない(書いた内容で記録する)', d0 && !d0.changed.some((p) => enf.includes(p)) && !d0.added.some((p) => enf.includes(p)), JSON.stringify(d0));
  const sp = path.join(w.dir, '.claude/settings.json');
  const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
  st.permissions.deny = st.permissions.deny.filter((r) => r !== 'Bash(gh pr merge:*)');
  fs.writeFileSync(sp, JSON.stringify(st, null, 2) + '\n');
  const d1 = templateDrift(c, w.dir);
  check('権限設定の遮断を外すと、強制層の要約値の乖離として出る', d1?.changed.includes('.claude/settings.json'), JSON.stringify(d1));
  w.done();
}
{
  // #315 突合 X-2: --dry-run でも、止める項目があれば構成を出さずに非0で終える
  const w = workspace({ keepOwner: true });
  w.commit('chore: template');
  const answers = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-answers-')), 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ ...COMMON, 'q-team-size': 'size-1-2', 'q-external-reviewer': 'reviewer-no' }));
  const dry = w.node('scripts/init/generate-profile.mjs', '--answers', answers, '--stack', 'none', '--dry-run');
  check('--dry-run でも、止める項目があれば構成の JSON を出さずに非0で終える', !dry.ok && !/"configured": true/.test(dry.out) && /止める/.test(dry.out), dry.out.slice(-800));
  fs.rmSync(path.dirname(answers), { recursive: true, force: true });
  fs.rmSync(path.dirname(answers), { recursive: true, force: true });
  w.done();
}

// ---- IMPL-0497 是正の記録の欠けの検出(欠陥の台帳の節「是正の記録」に、起点に対応する行があるか) ----
{
  const ledger = (rows) => `# 欠陥の台帳\n\n## 是正の記録(標準 第4章 G-5「是正の起動」)\n\n| 日付 | 起点 | 対象(見逃した類型と注入の記録、または検知した変更の PR・コミット) | 問い |\n| --- | --- | --- | --- |\n${rows.map((t) => `| 2026-11-19 | 統制の弱化の検知 | ${t} | 書いた |`).join('\n')}\n\n## 引き下げの点検の記録\n`;
  const ng = correctionGaps({ ledgerText: ledger([]), platformNumbers: [12] });
  check('IMPL-0497:ng 起点 #12 に対応する行が無いと、欠けとして出る', ng.ledger === 'ok' && ng.gaps.length === 1 && ng.gaps[0].kind === 'needs-platform' && ng.gaps[0].ref === 12, JSON.stringify(ng));
  check('IMPL-0497:ok 対象が「PR #12」の行があれば欠けない', correctionGaps({ ledgerText: ledger(['PR #12 の変更']), platformNumbers: [12] }).gaps.length === 0);
  check('IMPL-0497:ok URL の形(/issues/12・/pull/12)も対応に数える', correctionGaps({ ledgerText: ledger(['https://github.com/o/r/pull/12']), platformNumbers: [12], repo: 'o/r' }).gaps.length === 0 && correctionGaps({ ledgerText: ledger(['https://github.com/o/r/issues/12']), platformNumbers: [12], repo: 'o/r' }).gaps.length === 0 && correctionGaps({ ledgerText: ledger(['PR /pull/12']), platformNumbers: [12] }).gaps.length === 0);
  check('IMPL-0497:ng 番号の境界を見る: #123 や /pull/123 の行は #12 に当たらない(逆に #12 の行は #123 に当たらない)', correctionGaps({ ledgerText: ledger(['PR #123', 'https://github.com/o/r/pull/123']), platformNumbers: [12], repo: 'o/r' }).gaps.length === 1 && correctionGaps({ ledgerText: ledger(['PR #12']), platformNumbers: [123] }).gaps.length === 1);
  check('IMPL-0497:ng 見逃した類型の名を含む行が無ければ欠けとして出る。ok 含む行があれば欠けない', correctionGaps({ ledgerText: ledger(['別の類型 x']), missedTypes: ['境界値'] }).gaps[0]?.kind === 'missed-type' && correctionGaps({ ledgerText: ledger(['境界値(注入の記録)']), missedTypes: ['境界値'] }).gaps.length === 0);
  check('IMPL-0497:ng 台帳が無い・節が無いときは全部の起点が欠けで、その旨が分かる', correctionGaps({ ledgerText: null, platformNumbers: [1] }).ledger === 'none' && correctionGaps({ ledgerText: '# x\n', platformNumbers: [1] }).ledger === 'no-section' && correctionGaps({ ledgerText: null, platformNumbers: [1] }).gaps.length === 1);
  check('IMPL-0497:ok 番号を書かずに言葉で指した行は対応に数えない(一覧に出る側に倒れる)', correctionGaps({ ledgerText: ledger(['先月の権限の変更の件']), platformNumbers: [12] }).gaps.length === 1);
  // 独立の突合(1巡目)高-1 の再現: 部分一致・別のリポジトリ・英数字の続く番号は対応に数えない
  check('IMPL-0497:ng 類型の名は区切りで囲まれた一致に限る(「境界」は「境界値分析」の行に当たらない)', correctionGaps({ ledgerText: ledger(['境界値分析']), missedTypes: ['境界'] }).gaps.length === 1 && correctionGaps({ ledgerText: ledger(['境界(注入の記録)']), missedTypes: ['境界'] }).gaps.length === 0 && correctionGaps({ ledgerText: ledger(['境界 と 認可']), missedTypes: ['境界'] }).gaps.length === 0);
  check('IMPL-0497:ng 別のリポジトリの URL(/pull/12)は #12 に当たらない。repo が分からないときは URL を数えない', correctionGaps({ ledgerText: ledger(['https://github.com/other/repo/pull/12']), platformNumbers: [12], repo: 'o/r' }).gaps.length === 1 && correctionGaps({ ledgerText: ledger(['https://github.com/o/r/pull/12']), platformNumbers: [12] }).gaps.length === 1 && correctionGaps({ ledgerText: ledger(['https://github.com/o/r/pull/12']), platformNumbers: [12], repo: '{owner}/{repo}' }).gaps.length === 1);
  check('IMPL-0497:ng 別のリポジトリの短い参照(other/repo#12)と URL の断片(…/issues/3#12)は #12 に当たる扱いにしない。ok 直前が空白・括弧の #12 は数える', correctionGaps({ ledgerText: ledger(['other/repo#12', 'https://github.com/other/repo/issues/3#12', 'a-#12', 'x_#12']), platformNumbers: [12] }).gaps.length === 1 && correctionGaps({ ledgerText: ledger(['(#12)']), platformNumbers: [12] }).gaps.length === 0 && correctionGaps({ ledgerText: ledger(['PR #12']), platformNumbers: [12] }).gaps.length === 0);
  check('IMPL-0497:ng #12a のように英数字が続く番号は #12 に当たらない', correctionGaps({ ledgerText: ledger(['PR #12a', '#12_x']), platformNumbers: [12] }).gaps.length === 1);
  check('IMPL-0497 限界の固定(直したらこの試験を反転する): 別の起点(#15)の行が「#12 と同じ類型」と書けば #12 は覆われる(行の中身を読まないため。note に書いた限界)', correctionGaps({ ledgerText: ledger(['#15(#12 と同じ類型)']), platformNumbers: [12, 15] }).gaps.length === 0);
  // GitHub の読み出しは差し替える(試験は網に出ない)
  const events = [{ event: 'labeled', label: { name: 'state:needs-platform' }, issue: { number: 12 } }, { event: 'labeled', label: { name: 'state:in-progress' }, issue: { number: 13 } }, { event: 'unlabeled', label: { name: 'state:needs-platform' }, issue: { number: 14 } }, { event: 'labeled', label: { name: 'state:needs-platform' }, issue: { number: 12 } }];
  const fakeGh = (args) => (args.some((a) => /issues\/events/.test(a)) ? JSON.stringify([events]) : '[]');
  check('IMPL-0497:ok events から state:needs-platform を付けた履歴のある番号だけを重複なく読む', JSON.stringify(needsPlatformNumbers(fakeGh, 'o/r')) === '[12]');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impl0497-'));
  fs.mkdirSync(path.join(dir, 'docs/adoption-trial'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/adoption-trial/injection-result.json'), JSON.stringify({ layers: { human: { blind: true, missedTypes: ['境界値'] }, ai: { blind: false, missedTypes: ['参考値の類型'] } } }));
  check('IMPL-0497:ok 見逃した類型は目隠しを確かめられた層だけから読む', JSON.stringify(readMissedTypes(dir)) === '["境界値"]');
  const n1 = correctionGapNote({ root: dir, gh: fakeGh, repo: 'o/r', seatText: '品質保証の担当' });
  check('IMPL-0497:ng 台帳が無いと、番号と類型の両方の欠けが注記に出る(行の中身は確かめないと書く)', /#12/.test(n1) && /境界値/.test(n1) && /行の中身は確かめない/.test(n1), n1);
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/defect-ledger.md'), ledger(['PR #12', '境界値(注入の記録)']));
  check('IMPL-0497:ok 対応する行がそろえば注記は出ない', correctionGapNote({ root: dir, gh: fakeGh, repo: 'o/r' }) === null);
  const off = correctionGapNote({ root: dir, gh: null });
  check('IMPL-0497:ok --offline で GitHub を読まないときは、読んだ範囲(注入の記録)だけで判定し、欠けが無ければ出さない', off === null);
  fs.writeFileSync(path.join(dir, 'docs/defect-ledger.md'), ledger(['PR #12']));
  check('IMPL-0497:ng --offline では、欠けがあれば GitHub の履歴を読んでいないことを添える', /--offline のため読んでいない/.test(correctionGapNote({ root: dir, gh: null })));
  const boom = correctionGapNote({ root: dir, gh: () => { throw new Error('gh 失敗'); }, seatText: 'x' });
  check('IMPL-0497:ng GitHub を読めないときは、0 件と読み違えさせず、読めないことを文に出す', /読めない/.test(boom), boom);
  fs.rmSync(dir, { recursive: true, force: true });
}

// IMPL-0497 の入口: /pit(next.mjs)を一時の置き場で --offline で通す。関数を直接呼ぶ試験では、注記を出す結線(computeNext)を外しても通る
// (独立の突合 1 巡目 高-2)。GitHub の履歴の読み出し(gh)は差し替えられないので、この入口の試験は注入の記録の起点だけを通す
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impl0497-entry-'));
  try {
    fs.cpSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true, filter: (src) => !/[\\/]fixtures([\\/]|$)/.test(src) });
    fs.writeFileSync(path.join(dir, 'process.config.json'), JSON.stringify({
      configured: true,
      gates: { g2: { state: 'required', label: 'G-2 要件合意' } },
      roles: [{ id: 'value-owner', name: '価値責任者', gatesOwned: ['g2'] }, { id: 'qa-gatekeeper', name: '品質保証の担当', gatesOwned: ['g7'] }],
      seats: [{ role: 'value-owner', accountable: 'p1' }],
      people: [],
    }, null, 2));
    fs.mkdirSync(path.join(dir, 'docs/adoption-trial'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/adoption-trial/injection-result.json'), JSON.stringify({ layers: { human: { blind: true, missedTypes: ['境界値'] } } }));
    const env = { ...process.env, GITHUB_BASE_REF: '', GITHUB_REPOSITORY: '', GH_TOKEN: '', GITHUB_TOKEN: '', GIT_CEILING_DIRECTORIES: path.dirname(dir) };
    const pit = () => { const r = spawnSync(process.execPath, ['scripts/gate/next.mjs', '--offline'], { cwd: dir, encoding: 'utf8', env }); return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; };
    let r = pit();
    check('IMPL-0497:ng 入口: 欠陥の台帳が無く注入の記録に見逃した類型があると、/pit(next.mjs)の注記に「是正の記録の欠け」と類型の名が出る', r.status === 0 && /是正の記録の欠け 1 件/.test(r.out) && /境界値/.test(r.out), r.out);
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/defect-ledger.md'), '# 欠陥の台帳\n\n## 是正の記録(標準 第4章 G-5「是正の起動」)\n\n| 日付 | 起点 | 対象 | 問い |\n| --- | --- | --- | --- |\n| 2026-11-19 | 注入 | 境界値(注入の記録) | 書いた |\n\n## 引き下げの点検の記録\n');
    r = pit();
    check('IMPL-0497:ok 入口: 対応する行がそろえば、/pit の注記に「是正の記録の欠け」は出ない', r.status === 0 && !/是正の記録の欠け/.test(r.out), r.out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 規模の基準値: 構成に残る null と task.assurance は読まず、既定値へ戻して表示する(黙って無視しない)
{
  const logs = [];
  const log = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let cfg;
  try {
    cfg = buildConfig({ ...COMMON, 'q-team-size': 'size-3-9', 'q-external-reviewer': 'reviewer-yes' }, { generatedAt: '2026-10-13T09:00:00+09:00', d0Version: null, people: PEOPLE, seats: SEATS3, maxChangedLines: null, maxChangedFiles: 20, assurance: { level: 'L2', basis: 'docs/a.md', declaredBy: '試験', declaredAt: '2026-10-01', reviewAt: '2099-01-01' } }).config;
  } finally {
    console.log = log;
  }
  const out = logs.join('\n');
  check(
    '規模の基準値: 構成に残る null と task.assurance は読まず、既定値へ戻して表示する。正の整数はそのまま引き継ぐ',
    cfg.task.maxChangedLines === 400 && cfg.task.maxChangedFiles === 20 && cfg.task.assurance === undefined && /task.maxChangedLines.*読まず、既定値/.test(out) && /task.assurance.*引き継ぎません/.test(out),
    out
  );
}

console.log('');
if (failures) {
  console.log(`持ち込みの試験: ${failures} 件が期待と一致しません`);
  process.exit(1);
}
console.log(`持ち込みの試験: ${checks} 件が期待と一致しました`);
