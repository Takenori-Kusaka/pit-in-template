// 実環境の統制の確認(env-check)の4値と確認の項目の試験(標準 附属書I I.11 要件⑦)。
//
//   node scripts/gate/test-env-check.mjs
//
// 固定する決定:
//   - 結果は 確認済み / 不一致 / 未確認(理由: 権限不足で読めない・実行していない 等)/ 対象外 の4値。対象外を確認済みに数えない
//   - 読めた空の一覧(効いているルールセットが無い)は不一致、読めなかった場合は未確認で区別する
//   - G-6 が無効の構成(ルールセットの指定なし)でも、必須チェック gate-g5 の適用を確かめる(checks-only の穴を塞ぐ)
//   - 旧来のブランチ保護との重なり、効いている CODEOWNERS と codeowners/errors、ルールセットのバイパスの主体を読む
//   - 旧い形の記録(確かめる項目なしを確認済みとして書いた記録)は、確認済みにも対象外にも読み替えない
//   - 配備の統制を狭める措置の事実(Workflow permissions の既定・Actions による PR の承認・Environment の配備の参照の限定)を読む。
//     読めなければ未確認で通過にしない。G-8 の適合の判定には使わない
//   - Environment の項目は、タグの作成の限定と Environment の外の委任のトークン(名前だけ)を読み、一覧をページ送りで読む。
//     判定は構造の値(evidence.findings)で照合する。突合 X-6 の変異 M5〜M8 を落とす場面を置く
// 本物の GitHub へ問い合わせません。PATH の先頭に模擬の gh を置き、固定の応答を返します。

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sealChangeLog } from './config.mjs';
import { readEnvCheck, ENV_CHECK_FILE } from './org-assurance.mjs';
import { buildConfig } from '../init/generate-profile.mjs';
import { copyTemplateTree } from './template-copy.mjs';

const SKIP = new Set(['.git', 'node_modules', 'evidence', 'coverage']);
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
// G-6 が有効でルールセット team の構成と、1〜2名でルールセットの指定が無い(G-6 が無効)構成
const TEAM = build({ 'q-team-size': 'size-3-9', 'q-external-reviewer': 'reviewer-yes' }, { people: PEOPLE, seats: SEATS3 });
const SOLO = build({ 'q-team-size': 'size-1-2', 'q-external-reviewer': 'reviewer-no' });

// 模擬の gh。引数を空白でつないだ文字列を鍵に、固定の応答を返す。鍵に無い呼び出しは 404
const BIN = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-fake-gh-'));
fs.writeFileSync(
  path.join(BIN, 'gh'),
  `#!${process.execPath}
const fs = require('node:fs');
const map = JSON.parse(fs.readFileSync(process.env.FAKE_GH_MAP, 'utf8'));
const key = process.argv.slice(2).join(' ');
const r = map[key] ?? { code: 1, stderr: 'gh: Not Found (HTTP 404)' };
if (r.stdout !== undefined) process.stdout.write(typeof r.stdout === 'string' ? r.stdout : JSON.stringify(r.stdout));
if (r.stderr) process.stderr.write(r.stderr + '\\n');
process.exit(r.code ?? 0);
`,
  { mode: 0o755 }
);

const R = 'o/r';
const RULES_TEAM = [
  { type: 'required_status_checks', ruleset_id: 11, parameters: { required_status_checks: [{ context: 'gate-g5' }] } },
  { type: 'pull_request', ruleset_id: 11, parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: true, require_last_push_approval: true, require_code_owner_review: false } },
];
const RULES_CHECKS = [{ type: 'required_status_checks', ruleset_id: 12, parameters: { required_status_checks: [{ context: 'gate-g5' }] } }];
// ページ送りの1頁目の鍵(env-check は per_page=100 で読み、total_count と件数を突き合わせる)
const P = (api, page = 1) => `api ${api}${api.includes('?') ? '&' : '?'}per_page=100&page=${page}`;
// Environment の判定の構造の値(説明の文ではなく値で照合する)
const kinds = (item) => (item?.evidence?.findings ?? []).map((f) => `${f.environment ?? '-'}:${f.kind}`).sort();
function ghMap(over = {}) {
  return {
    [`repo view --repo ${R} --json nameWithOwner,url`]: { stdout: { nameWithOwner: R, url: `https://github.com/${R}` } },
    [`repo view --repo ${R} --json defaultBranchRef`]: { stdout: { defaultBranchRef: { name: 'main' } } },
    [`api repos/${R}/rules/branches/main`]: { stdout: RULES_TEAM },
    [`api repos/${R}/branches/main/protection`]: { code: 1, stderr: 'gh: Branch not protected (HTTP 404)' },
    [`api repos/${R}/contents/.github/CODEOWNERS?ref=main`]: { stdout: { sha: 'a'.repeat(40), content: Buffer.from('* @tester\n').toString('base64') } },
    [`api repos/${R}/codeowners/errors?ref=main`]: { stdout: { errors: [] } },
    [`api repos/${R}/rulesets/11`]: { stdout: { id: 11, bypass_actors: [] } },
    [`api repos/${R}/rulesets/12`]: { stdout: { id: 12, bypass_actors: [] } },
    [`pr list --repo ${R} --state merged --limit 1 --json number`]: { stdout: [{ number: 5 }] },
    [`api repos/${R}/pulls/5/reviews`]: { stdout: [{ id: 99, user: { login: 'acc2' }, state: 'APPROVED', submitted_at: '2026-10-01T00:00:00Z' }] },
    // 既定ブランチへの push の実行は gate-g5-push.yml。主の経路で通ることを確かめるため、
    // 成果物の模擬は push の実行(77)にだけ持たせ、後退の経路(gate-g5 の実行 88)には持たせない
    [`run list --repo ${R} --workflow gate-g5-push.yml --status success --limit 1 --json databaseId,url,createdAt`]: { stdout: [{ databaseId: 77, url: `https://github.com/${R}/actions/runs/77`, createdAt: '2026-10-01T00:00:00Z' }] },
    [`run list --repo ${R} --workflow gate-g5 --status success --limit 1 --json databaseId,url,createdAt`]: { stdout: [{ databaseId: 88, url: `https://github.com/${R}/actions/runs/88`, createdAt: '2026-09-30T00:00:00Z' }] },
    [`api repos/${R}/actions/runs/77/artifacts`]: { stdout: { artifacts: [{ id: 1, name: 'license-scan' }, { id: 2, name: 'test-results' }] } },
    [`api repos/${R}/actions/permissions/workflow`]: { stdout: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false } },
    [P(`repos/${R}/environments`)]: { stdout: { total_count: 1, environments: [{ id: 501, name: 'delegated-merge', can_admins_bypass: false, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }] } },
    [P(`repos/${R}/environments/delegated-merge/deployment-branch-policies`)]: { stdout: { total_count: 1, branch_policies: [{ id: 9, name: 'main', type: 'branch' }] } },
    [P(`repos/${R}/actions/secrets`)]: { stdout: { total_count: 1, secrets: [{ name: 'OTHER_SECRET' }] } },
    [P(`repos/${R}/actions/variables`)]: { stdout: { total_count: 1, variables: [{ name: 'DELEGATED_MERGE_ENABLED', value: 'true' }] } },
    [P(`repos/${R}/rulesets?targets=tag&includes_parents=true`)]: { stdout: [{ id: 21, target: 'tag' }] },
    [`api repos/${R}/rulesets/21?includes_parents=true`]: { stdout: { id: 21, target: 'tag', enforcement: 'active', bypass_actors: [], conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } }, rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }] } },
    '--version': { stdout: 'gh version 2.60.0 (2026-01-01)\n' },
    ...over,
  };
}

function workspace(config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pit-in-envcheck-'));
  copyTemplateTree(dir, { skip: SKIP });
  const co = path.join(dir, '.github/CODEOWNERS');
  fs.writeFileSync(co, fs.readFileSync(co, 'utf8').replace(/@OWNER\b/g, '@tester'));
  fs.writeFileSync(path.join(dir, 'process.config.json'), JSON.stringify(sealed(config), null, 2) + '\n');
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'tester');
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: init');
  const mapFile = path.join(BIN, `map-${path.basename(dir)}.json`);
  const run = (map, extra = []) => {
    fs.writeFileSync(mapFile, JSON.stringify(map));
    const r = spawnSync(process.execPath, ['scripts/gate/adoption-trial.mjs', 'env-check', '--by', '名簿 丙', '--repo', R, ...extra], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_GH_MAP: mapFile, GITHUB_REPOSITORY: '', GH_TOKEN: '', GITHUB_TOKEN: '' },
    });
    let record = null;
    try {
      record = JSON.parse(fs.readFileSync(path.join(dir, ENV_CHECK_FILE), 'utf8'));
    } catch {
      record = null;
    }
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, record, items: record?.items ?? {} };
  };
  return { dir, git, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

if (process.platform === 'win32') {
  console.log('env-check の試験: 模擬の gh を PATH へ置く方法が Windows では異なるため省きます');
  process.exit(0);
}

{
  const w = workspace(TEAM);
  const ok = w.run(ghMap());
  check('すべての応答が構成と一致すれば、9項目が確認済みで終了コード 0', ok.code === 0 && Object.values(ok.items).length === 9 && Object.values(ok.items).every((i) => i.status === 'confirmed'), ok.out);
  check('旧来のブランチ保護が無い(404 Branch not protected)は、重なりなしとして確認済み', ok.items.classicProtection?.status === 'confirmed' && ok.items.classicProtection?.evidence?.protected === false, JSON.stringify(ok.items.classicProtection));
  check('効いている CODEOWNERS の所在と blob の sha を記録する', ok.items.codeowners?.evidence?.path === '.github/CODEOWNERS' && ok.items.codeowners?.evidence?.blobSha === 'a'.repeat(40), JSON.stringify(ok.items.codeowners));
  check('必須チェックの発行元(integration_id)を確かめていないことを記録に書く', /integration_id/.test(ok.record?.integrationId ?? ''), JSON.stringify(ok.record?.integrationId));

  // 基底から読む判定(gate-g5-base)の3値。全体の成否には入れない
  {
    const wfKey = `api repos/${R}/contents/.github/workflows/gate-g5-base.yml?ref=main`;
    const wfText = fs.readFileSync(path.join(ROOT, '.github/workflows/gate-g5-base.yml'), 'utf8');
    const wfBody = { sha: 'b'.repeat(40), content: Buffer.from(wfText).toString('base64') };
    const rulesBase = [{ ...RULES_TEAM[0], parameters: { required_status_checks: [{ context: 'gate-g5' }, { context: 'gate-g5-base' }] } }, RULES_TEAM[1]];
    // IMPL-0458:ok
    const sat = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: rulesBase }, [wfKey]: { stdout: wfBody } }));
    check('基底から読む判定: ワークフローが pull_request_target で既定ブランチにあり、gate-g5-base が必須なら「満たす」', sat.record?.baseJudge?.status === 'satisfied' && sat.code === 0, JSON.stringify(sat.record?.baseJudge));
    // IMPL-0458:ng
    check('基底から読む判定: 必須チェックに gate-g5-base が無く、ワークフローも無ければ「満たさない」(未達。全体の成否は変えない)', ok.record?.baseJudge?.status === 'unsatisfied' && /gate-g5-base/.test(ok.record?.baseJudge?.detail ?? '') && ok.code === 0, JSON.stringify(ok.record?.baseJudge));
    const noReq = w.run(ghMap({ [wfKey]: { stdout: wfBody } }));
    check('基底から読む判定: ワークフローがあっても必須チェックに無ければ「満たさない」', noReq.record?.baseJudge?.status === 'unsatisfied' && /必須チェックに gate-g5-base が無い/.test(noReq.record?.baseJudge?.detail ?? ''), JSON.stringify(noReq.record?.baseJudge));
    const prSide = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: rulesBase }, [wfKey]: { stdout: { ...wfBody, content: Buffer.from('on:\n  pull_request:\n').toString('base64') } } }));
    check('基底から読む判定: ワークフローが pull_request で動くなら「満たさない」', prSide.record?.baseJudge?.status === 'unsatisfied' && /pull_request_target/.test(prSide.record?.baseJudge?.detail ?? ''), JSON.stringify(prSide.record?.baseJudge));
    const headCo = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: rulesBase }, [wfKey]: { stdout: { ...wfBody, content: Buffer.from(wfText.replace('ref: ${{ github.event.repository.default_branch }}', 'ref: ${{ github.event.pull_request.head.sha }}')).toString('base64') } } }));
    check('基底から読む判定: 定義が PR の先頭を checkout するなら「満たさない」(中身を読む。突合 C-9)', headCo.record?.baseJudge?.status === 'unsatisfied' && /定義に不備/.test(headCo.record?.baseJudge?.detail ?? ''), JSON.stringify(headCo.record?.baseJudge));
    const unread = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' }, [wfKey]: { stdout: wfBody } }));
    check('基底から読む判定: 規則を読めなければ「確かめていない」', unread.record?.baseJudge?.status === 'unconfirmed', JSON.stringify(unread.record?.baseJudge));
    // 公開リポジトリの既定の遮断では、実行が startup_failure になる
    const runKey = (wf) => `run list --repo ${R} --workflow ${wf} --limit 1 --json databaseId,conclusion,status,url,createdAt`;
    const runOf = (conclusion) => ({ stdout: [{ databaseId: 91, conclusion, status: 'completed', url: `https://github.com/${R}/actions/runs/91`, createdAt: '2026-12-03T00:00:00Z' }] });
    const blocked = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: rulesBase }, [wfKey]: { stdout: wfBody }, [runKey('gate-g5-base.yml')]: runOf('startup_failure') }));
    check('基底から読む判定: 直近の実行が startup_failure なら「満たさない」とし、遮断を原因の候補として出す', blocked.record?.baseJudge?.status === 'unsatisfied' && /startup_failure/.test(blocked.record?.baseJudge?.detail ?? '') && /pull_request_target を遮断/.test(blocked.record?.baseJudge?.detail ?? ''), JSON.stringify(blocked.record?.baseJudge));
    const ran = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: rulesBase }, [wfKey]: { stdout: wfBody }, [runKey('gate-g5-base.yml')]: runOf('success') }));
    check('基底から読む判定: 直近の実行が成功なら「満たす」', ran.record?.baseJudge?.status === 'satisfied', JSON.stringify(ran.record?.baseJudge));
    const copy = w.run(ghMap({ [`api repos/${R}/actions/workflows/record-copy.yml`]: { stdout: { id: 7, state: 'active' } }, [runKey('record-copy.yml')]: runOf('startup_failure') }));
    check('record-copy.yml の直近の実行が startup_failure なら不一致で、遮断を原因の候補として出す', copy.record?.findings?.recordCopy?.status === 'mismatch' && /pull_request_target を遮断/.test(copy.record?.findings?.recordCopy?.detail ?? ''), JSON.stringify(copy.record?.findings?.recordCopy));
    const legacy = { ...sat.record };
    delete legacy.baseJudge;
    fs.writeFileSync(path.join(w.dir, ENV_CHECK_FILE), JSON.stringify(legacy, null, 2) + '\n');
    const rd = readEnvCheck(sealed(TEAM), { root: w.dir });
    check('基底から読む判定: 項目の無い旧い記録は「確かめていない」として読む', rd.baseJudge?.status === 'unconfirmed' && /2026-11-05 より前の env-check/.test(rd.baseJudge?.detail ?? ''), JSON.stringify(rd.baseJudge));
  }

  // N-6: pull_request の規則が複数のルールセットから重なって返るとき、実効は厳しい方。最初の規則だけを読んで偽の不一致にしない
  {
    const loose = { type: 'pull_request', ruleset_id: 10, parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: false, require_last_push_approval: false, require_code_owner_review: false } };
    // IMPL-0316:ok(適合: 先の規則が緩く、後の規則が厳しい重なり。実効は有効なので確認済み)
    const overlap = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [loose, ...RULES_TEAM] } }));
    check('重なった pull_request の規則は、厳しい方で判定する(先の規則が緩くても確認済み)', overlap.items.ruleset?.status === 'confirmed', JSON.stringify(overlap.items.ruleset));
    // IMPL-0316:ng(違反: どの規則も緩い重なりは、不一致のまま)
    const allLoose = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [loose, { ...loose, ruleset_id: 13 }, RULES_TEAM[0]] } }));
    check('重なったどの pull_request の規則も緩ければ、不一致', allLoose.items.ruleset?.status === 'mismatch' && /dismiss_stale_reviews_on_push/.test(allLoose.items.ruleset?.detail ?? ''), JSON.stringify(allLoose.items.ruleset));
  }

  // IMPL-0316:ng(違反の入力: 読めた空の一覧。読めなかった場合と区別して不一致にする)
  const empty = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [] } }));
  check('読めた空のルールセットの一覧は「不一致」(未確認でない)', empty.items.ruleset?.status === 'mismatch' && empty.code === 1 && /直接の push/.test(empty.items.ruleset?.detail ?? ''), JSON.stringify(empty.items.ruleset));
  check('効いているルールセットが無ければ、バイパスの主体は対象外(確認済みに数えない)', empty.items.bypass?.status === 'notApplicable', JSON.stringify(empty.items.bypass));
  // IMPL-0316:ok(適合の入力: 権限不足で読めない場合は、理由つきの未確認)
  const denied = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' } }));
  check('権限不足で読めないルールセットは「未確認(権限不足で読めない)」', denied.items.ruleset?.status === 'unconfirmed' && denied.items.ruleset?.reason === 'permission' && /権限不足で読めない/.test(denied.out), JSON.stringify(denied.items.ruleset));
  // D-3:ng(違反の入力: Free の private のプランの制約による 403。権限を上げても直らないため、権限不足と分ける)
  const PLAN_MSG = 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)';
  const plan = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { code: 1, stderr: PLAN_MSG } }));
  check('プランの制約による 403(Upgrade to GitHub Pro or make this repository public)は「未確認(プランの制約で使えない)」で、権限不足と分ける', plan.items.ruleset?.status === 'unconfirmed' && plan.items.ruleset?.reason === 'plan' && /プランの制約で使えない/.test(plan.out) && !/権限不足で読めない/.test(plan.items.ruleset?.detail ?? ''), JSON.stringify(plan.items.ruleset));
  // D-3:ok(適合の入力: 状態コードが 403 でない・文言が違う応答は、プランの制約に読み替えない)
  const planNo403 = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { code: 1, stderr: 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 404)' } }));
  check('同じ文言でも HTTP 403 でなければプランの制約にしない(unreadable のまま)', planNo403.items.ruleset?.reason === 'unreadable', JSON.stringify(planNo403.items.ruleset));
  const perm403 = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { code: 1, stderr: 'gh: Must have admin rights to Repository. (HTTP 403)' } }));
  check('文言が違う 403 は、従来どおり権限不足(permission)に戻る(権限を直すべき採用者を、プランの制約と読み誤らせない)', perm403.items.ruleset?.reason === 'permission', JSON.stringify(perm403.items.ruleset));
  // D-14:ng(違反の入力: 未知のオプション --dry-run。黙って無視して記録を書かない)
  const wu = workspace(TEAM);
  const unk = wu.run(ghMap(), ['--dry-run']);
  wu.done();
  check('未知のオプション(--dry-run)は終了コード 2 で拒み、記録を書かない', unk.code === 2 && /未知のオプション --dry-run/.test(unk.out) && unk.record === null, JSON.stringify({ code: unk.code, out: unk.out.slice(0, 120), record: unk.record !== null }));
  const mock = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: '' } }));
  check('出力の無い gh(模擬)は「未確認(読めない)」で、権限不足と区別する', mock.items.ruleset?.status === 'unconfirmed' && mock.items.ruleset?.reason === 'unreadable', JSON.stringify(mock.items.ruleset));

  // バイパスの主体
  const bypass = w.run(ghMap({ [`api repos/${R}/rulesets/11`]: { stdout: { id: 11, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] } } }));
  // IMPL-0317:ng(違反の入力: バイパスの主体があるルールセット)
  check('バイパスの主体があれば「不一致」として主体を列挙する', bypass.items.bypass?.status === 'mismatch' && /RepositoryRole#5/.test(bypass.items.bypass?.detail ?? ''), JSON.stringify(bypass.items.bypass));
  const noAdmin = w.run(ghMap({ [`api repos/${R}/rulesets/11`]: { stdout: { id: 11 } } }));
  // IMPL-0317:ok(適合の入力: bypass_actors を返さない応答は、権限不足の未確認。確認済みにしない)
  check('bypass_actors を返さない応答(admin でない)は「未確認(権限不足で読めない)」', noAdmin.items.bypass?.status === 'unconfirmed' && noAdmin.items.bypass?.reason === 'permission', JSON.stringify(noAdmin.items.bypass));

  // 旧来のブランチ保護・CODEOWNERS
  const classic = w.run(ghMap({ [`api repos/${R}/branches/main/protection`]: { stdout: { url: `https://api.github.com/repos/${R}/branches/main/protection`, required_status_checks: { contexts: ['build'] }, enforce_admins: { enabled: false } } } }));
  check('旧来のブランチ保護があれば、重なりの内容を記録に書く', classic.items.classicProtection?.status === 'confirmed' && classic.items.classicProtection?.evidence?.protected === true && /build/.test(classic.items.classicProtection?.detail ?? ''), JSON.stringify(classic.items.classicProtection));
  // 旧来のブランチ保護だけで gate-g5 と承認の規則を効かせている構成
  const classicOnlyBody = (enforce) => ({ url: `https://api.github.com/repos/${R}/branches/main/protection`, required_status_checks: { contexts: ['gate-g5'] }, required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_last_push_approval: true }, enforce_admins: { enabled: enforce } });
  const classicOnly = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [] }, [`api repos/${R}/branches/main/protection`]: { stdout: classicOnlyBody(true) } }));
  check('旧来のブランチ保護だけで gate-g5 と承認の規則が効き、管理者にも適用されていれば、ルールセットの項目は確認済み', classicOnly.items.ruleset?.status === 'confirmed' && /旧来のブランチ保護/.test(classicOnly.items.ruleset?.detail ?? '') && classicOnly.items.bypass?.status === 'notApplicable', JSON.stringify([classicOnly.items.ruleset, classicOnly.items.bypass]));
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: classic');
  const classicRead = readEnvCheck(TEAM, { root: w.dir });
  check('旧来のブランチ保護だけの記録を読む側も、ルールセットとバイパスの主体を受け入れる', classicRead.items.find((i) => i.id === 'ruleset')?.status === 'confirmed' && classicRead.items.find((i) => i.id === 'bypass')?.status === 'notApplicable', classicRead.summary);
  const classicNoAdmin = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [] }, [`api repos/${R}/branches/main/protection`]: { stdout: classicOnlyBody(false) } }));
  check('旧来のブランチ保護が管理者に適用されなければ、旧来の保護を数えず「不一致」', classicNoAdmin.items.ruleset?.status === 'mismatch' && /enforce_admins/.test(classicNoAdmin.items.ruleset?.detail ?? ''), JSON.stringify(classicNoAdmin.items.ruleset));
  const coErr = w.run(ghMap({ [`api repos/${R}/codeowners/errors?ref=main`]: { stdout: { errors: [{ line: 3, kind: 'Unknown owner' }] } } }));
  check('codeowners/errors に誤りがあれば「不一致」', coErr.items.codeowners?.status === 'mismatch' && /Unknown owner/.test(coErr.items.codeowners?.detail ?? ''), JSON.stringify(coErr.items.codeowners));
  const noCo = w.run(ghMap({ [`api repos/${R}/contents/.github/CODEOWNERS?ref=main`]: { code: 1, stderr: 'gh: Not Found (HTTP 404)' } }));
  check('CODEOWNERS が無く、構成がコードオーナーの承認を要しなければ「対象外」', noCo.items.codeowners?.status === 'notApplicable' && noCo.code === 0, JSON.stringify(noCo.items.codeowners));

  // 配備の統制を狭める措置の事実
  // IMPL-0351:ok(適合の入力: 既定 read・承認不可・Environment を既定ブランチに限る応答は、事実として確認済み。読めた値を識別として残す)
  check('Workflow permissions の既定 read・Actions の承認不可・Environment の既定ブランチへの限定を確認済みとし、読めた値を記録する', ok.items.workflowPermissions?.status === 'confirmed' && ok.items.workflowPermissions?.evidence?.defaultWorkflowPermissions === 'read' && ok.items.actionsApproval?.status === 'confirmed' && ok.items.environments?.status === 'confirmed' && /G-8 の適合の判定には使わない/.test(ok.items.environments?.detail ?? '') && /管理者の迂回 不可/.test(ok.items.environments?.detail ?? ''), JSON.stringify([ok.items.workflowPermissions, ok.items.actionsApproval, ok.items.environments]));
  // IMPL-0351:ng(違反の入力: 権限不足で読めない応答。未確認(権限不足)とし、通過にしない)
  const permDenied = w.run(ghMap({ [`api repos/${R}/actions/permissions/workflow`]: { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' } }));
  check('Actions の権限の応答が 403 なら、2項目とも未確認(権限不足で読めない)で、終了コード 1(通過にしない)', permDenied.items.workflowPermissions?.status === 'unconfirmed' && permDenied.items.workflowPermissions?.reason === 'permission' && permDenied.items.actionsApproval?.status === 'unconfirmed' && permDenied.code === 1, JSON.stringify([permDenied.items.workflowPermissions, permDenied.items.actionsApproval]));
  const envDenied = w.run(ghMap({ [P(`repos/${R}/environments`)]: { code: 1, stderr: 'gh: Must have admin rights to Repository. (HTTP 403)' } }));
  check('Environment の一覧が読めなければ未確認(権限不足で読めない)で、通過にしない', envDenied.items.environments?.status === 'unconfirmed' && envDenied.items.environments?.reason === 'permission' && envDenied.code === 1, JSON.stringify(envDenied.items.environments));
  const odd = w.run(ghMap({ [`api repos/${R}/actions/permissions/workflow`]: { stdout: { enabled: true } } }));
  check('応答に既定の権限の欄が無ければ未確認(読めない)で、確認済みにしない', odd.items.workflowPermissions?.status === 'unconfirmed' && odd.items.actionsApproval?.status === 'unconfirmed', JSON.stringify([odd.items.workflowPermissions, odd.items.actionsApproval]));
  const loose = w.run(ghMap({
    [`api repos/${R}/actions/permissions/workflow`]: { stdout: { default_workflow_permissions: 'write', can_approve_pull_request_reviews: true } },
    [P(`repos/${R}/environments`)]: { stdout: { total_count: 2, environments: [{ id: 501, name: 'delegated-merge', deployment_branch_policy: null }, { id: 502, name: 'production', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }] } },
    [P(`repos/${R}/environments/production/deployment-branch-policies`)]: { stdout: { total_count: 2, branch_policies: [{ id: 1, name: 'main', type: 'branch' }, { id: 2, name: 'feature/*', type: 'branch' }] } },
  }));
  check('既定 write・Actions の承認可・参照の限定の無い Environment・既定ブランチ以外へ開く Environment は「不一致」として、判定を構造の値に残す', loose.items.workflowPermissions?.status === 'mismatch' && loose.items.actionsApproval?.status === 'mismatch' && loose.items.environments?.status === 'mismatch' && kinds(loose.items.environments).join(',') === 'delegated-merge:noPolicy,production:otherBranch', JSON.stringify([loose.items.workflowPermissions, loose.items.actionsApproval, loose.items.environments]));
  // 突合 X-6 の変異 M7: delegated-merge の行を外し、feature/* の規則だけで不一致になることを、構造の値と判定の文で確かめる
  const branchOnly = w.run(ghMap({
    [P(`repos/${R}/environments`)]: { stdout: { total_count: 1, environments: [{ id: 502, name: 'production', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }] } },
    [P(`repos/${R}/environments/production/deployment-branch-policies`)]: { stdout: { total_count: 2, branch_policies: [{ id: 1, name: 'main', type: 'branch' }, { id: 2, name: 'feature/*', type: 'branch' }] } },
  }));
  const bo = branchOnly.items.environments;
  check('既定ブランチ以外のブランチ feature/* に開く規則だけで「不一致」(M7)', bo?.status === 'mismatch' && kinds(bo).join(',') === 'production:otherBranch' && JSON.stringify(bo?.evidence?.findings?.[0]?.value) === '["feature/*"]' && /以外のブランチ feature\/\* に開いている/.test(bo?.detail ?? ''), JSON.stringify(bo));
  // M6: protected_branches が true の Environment
  const protectedAll = w.run(ghMap({ [P(`repos/${R}/environments`)]: { stdout: { total_count: 1, environments: [{ id: 504, name: 'delegated-merge', deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }] } } }));
  check('保護されたブランチの全部に開く Environment(protected_branches: true)は「不一致」(M6)', protectedAll.items.environments?.status === 'mismatch' && kinds(protectedAll.items.environments).join(',') === 'delegated-merge:protectedBranches', JSON.stringify(protectedAll.items.environments));
  // M8: 選んだブランチとタグが空
  const emptyPol = w.run(ghMap({ [P(`repos/${R}/environments/delegated-merge/deployment-branch-policies`)]: { stdout: { total_count: 0, branch_policies: [] } } }));
  check('選んだブランチとタグが空の Environment は「不一致」(M8)', emptyPol.items.environments?.status === 'mismatch' && kinds(emptyPol.items.environments).join(',') === 'delegated-merge:emptyPolicies', JSON.stringify(emptyPol.items.environments));

  // タグの規則(突合 X-5): パターンとタグの作成の限定を読む
  const tagEnv = (pattern) => ({
    [P(`repos/${R}/environments`)]: { stdout: { total_count: 1, environments: [{ id: 503, name: 'production', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }] } },
    [P(`repos/${R}/environments/production/deployment-branch-policies`)]: { stdout: { total_count: 2, branch_policies: [{ id: 1, name: 'main', type: 'branch' }, { id: 2, name: pattern, type: 'tag' }] } },
  });
  const tags = w.run(ghMap(tagEnv('v*')));
  check('既定ブランチとリリースのタグに限り、タグの作成を迂回なしのルールセットで限っていれば確認済み(タグのルールセットの id を記録する)', tags.items.environments?.status === 'confirmed' && JSON.stringify(tags.items.environments?.evidence?.tagRulesetIds) === '[21]', JSON.stringify(tags.items.environments));
  const tagAny = w.run(ghMap(tagEnv('*')));
  check('任意のタグ * に開く Environment は「不一致」', tagAny.items.environments?.status === 'mismatch' && kinds(tagAny.items.environments).join(',') === 'production:tagWildcard', JSON.stringify(tagAny.items.environments));
  const tagNoRs = w.run(ghMap({ ...tagEnv('v*'), [P(`repos/${R}/rulesets?targets=tag&includes_parents=true`)]: { stdout: [] } }));
  check('タグの作成を限るルールセットが無ければ「不一致」', tagNoRs.items.environments?.status === 'mismatch' && kinds(tagNoRs.items.environments).join(',') === 'production:tagCreationUnrestricted', JSON.stringify(tagNoRs.items.environments));
  const tagBypass = w.run(ghMap({ ...tagEnv('v*'), [`api repos/${R}/rulesets/21?includes_parents=true`]: { stdout: { id: 21, target: 'tag', enforcement: 'active', bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }], conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } }, rules: [{ type: 'creation' }] } } }));
  check('タグのルールセットに迂回の主体があれば、作成を限っていないとして「不一致」', tagBypass.items.environments?.status === 'mismatch' && kinds(tagBypass.items.environments).join(',') === 'production:tagCreationUnrestricted', JSON.stringify(tagBypass.items.environments));
  const tagNoCreate = w.run(ghMap({ ...tagEnv('v*'), [`api repos/${R}/rulesets/21?includes_parents=true`]: { stdout: { id: 21, target: 'tag', enforcement: 'active', bypass_actors: [], conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } }, rules: [{ type: 'deletion' }] } } }));
  check('タグのルールセットに作成の規則が無ければ「不一致」', tagNoCreate.items.environments?.status === 'mismatch' && kinds(tagNoCreate.items.environments).join(',') === 'production:tagCreationUnrestricted', JSON.stringify(tagNoCreate.items.environments));
  const tagDenied = w.run(ghMap({ ...tagEnv('v*'), [P(`repos/${R}/rulesets?targets=tag&includes_parents=true`)]: { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' } }));
  check('タグのルールセットを読めなければ未確認(権限不足で読めない)', tagDenied.items.environments?.status === 'unconfirmed' && tagDenied.items.environments?.reason === 'permission' && tagDenied.code === 1, JSON.stringify(tagDenied.items.environments));

  // 委任のトークンを Environment の外に置いた構成(突合 X-7)。名前だけを読み、値は読まない
  const noEnv = w.run(ghMap({ [P(`repos/${R}/environments`)]: { stdout: { total_count: 0, environments: [] } } }));
  check('Environment が無く、委任のトークンが Environment の外にも無ければ「対象外」(確認済みに数えない)', noEnv.items.environments?.status === 'notApplicable' && noEnv.code === 0 && JSON.stringify(noEnv.items.environments?.evidence?.credentialScopes) === '["repository-secrets","repository-variables"]', JSON.stringify(noEnv.items.environments));
  const repoToken = w.run(ghMap({ [P(`repos/${R}/environments`)]: { stdout: { total_count: 0, environments: [] } }, [P(`repos/${R}/actions/secrets`)]: { stdout: { total_count: 1, secrets: [{ name: 'DELEGATED_MERGE_TOKEN' }] } } }));
  check('Environment が無くても、リポジトリの秘密情報に DELEGATED_MERGE_TOKEN があれば「不一致」', repoToken.items.environments?.status === 'mismatch' && kinds(repoToken.items.environments).join(',') === '-:delegatedTokenOutside' && JSON.stringify(repoToken.items.environments?.evidence?.delegatedTokenOutside) === '["repository-secrets:DELEGATED_MERGE_TOKEN"]' && repoToken.code === 1, JSON.stringify(repoToken.items.environments));
  const varToken = w.run(ghMap({ [P(`repos/${R}/actions/variables`)]: { stdout: { total_count: 1, variables: [{ name: 'DELEGATED_MERGE_TOKEN', value: 'value-must-not-be-recorded' }] } } }));
  check('Environment があっても、リポジトリの変数に DELEGATED_MERGE_TOKEN があれば「不一致」', varToken.items.environments?.status === 'mismatch' && kinds(varToken.items.environments).join(',') === '-:delegatedTokenOutside', JSON.stringify(varToken.items.environments));
  check('秘密情報と変数は名前だけを記録し、値を記録に書かない', !JSON.stringify(varToken.record ?? {}).includes('value-must-not-be-recorded'), JSON.stringify(varToken.items.environments?.evidence));
  const secretDenied = w.run(ghMap({ [P(`repos/${R}/environments`)]: { stdout: { total_count: 0, environments: [] } }, [P(`repos/${R}/actions/secrets`)]: { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)' } }));
  check('Environment が無く、リポジトリの秘密情報の名前を読めなければ、対象外にせず未確認(権限不足で読めない)', secretDenied.items.environments?.status === 'unconfirmed' && secretDenied.items.environments?.reason === 'permission' && secretDenied.code === 1, JSON.stringify(secretDenied.items.environments));

  // ページ送り(突合 X-13): 31件目以降を読まずに判定しない
  const page1 = { total_count: 101, environments: Array.from({ length: 100 }, (_, i) => ({ id: 600 + i, name: `e${i}`, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } })) };
  const pageMap = { [P(`repos/${R}/environments`)]: { stdout: page1 } };
  for (let i = 0; i < 100; i++) pageMap[P(`repos/${R}/environments/e${i}/deployment-branch-policies`)] = { stdout: { total_count: 1, branch_policies: [{ id: 1, name: 'main', type: 'branch' }] } };
  const truncated = w.run(ghMap({ ...pageMap, [P(`repos/${R}/environments`, 2)]: { stdout: { total_count: 101, environments: [] } } }));
  check('2頁目が空で、読めた件数が total_count と合わなければ未確認(確認済みにしない)', truncated.items.environments?.status === 'unconfirmed' && /total_count 101/.test(truncated.items.environments?.detail ?? ''), JSON.stringify(truncated.items.environments).slice(0, 400));
  const missingPage = w.run(ghMap(pageMap));
  check('2頁目を読めなければ未確認(1頁目の100件だけで確認済みにしない)', missingPage.items.environments?.status === 'unconfirmed', JSON.stringify(missingPage.items.environments).slice(0, 400));
  const paged = w.run(ghMap({ ...pageMap, [P(`repos/${R}/environments`, 2)]: { stdout: { total_count: 101, environments: [{ id: 999, name: 'late', deployment_branch_policy: null }] } } }));
  check('2頁目の Environment も判定に入れる(101件目の限定の無い Environment で「不一致」)', paged.items.environments?.status === 'mismatch' && kinds(paged.items.environments).join(',') === 'late:noPolicy', JSON.stringify(paged.items.environments?.evidence?.findings));

  // 記録を読む側: 対象外は確認済みに数えない。旧い形の記録は未確認に倒す
  w.run(ghMap());
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: env-check');
  const env = readEnvCheck(TEAM, { root: w.dir });
  check('記録を読む側も、9項目が確認済みなら全体を確認済みとする', env.confirmed === true && env.counts?.confirmed === 9, env.summary);
  const p = path.join(w.dir, ENV_CHECK_FILE);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8'));
  // 突合 X-6 の変異 M5: 識別の鍵(environmentIds)を欠く確認済みの Environment の記録は、読む側が未確認に倒す
  const noIds = JSON.parse(JSON.stringify(rec));
  delete noIds.items.environments.evidence.environmentIds;
  fs.writeFileSync(p, JSON.stringify(noIds, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 識別なし');
  const m5 = readEnvCheck(TEAM, { root: w.dir });
  const m5Item = m5.items.find((i) => i.id === 'environments');
  check('environmentIds を欠く確認済みの Environment の記録は、未確認に倒し全体を確認済みにしない(M5)', m5.confirmed === false && m5Item?.status === 'unconfirmed', JSON.stringify(m5Item));
  // 判定の構造の値(findings)が空でない確認済みの記録も、未確認に倒す(説明の文ではなく値で確かめる)
  const withFinding = JSON.parse(JSON.stringify(rec));
  withFinding.items.environments.evidence.findings = [{ environment: 'production', kind: 'otherBranch', value: ['feature/*'] }];
  fs.writeFileSync(p, JSON.stringify(withFinding, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: findings');
  const wf = readEnvCheck(TEAM, { root: w.dir });
  check('判定の値 findings が空でない確認済みの Environment の記録は、未確認に倒す', wf.confirmed === false && wf.items.find((i) => i.id === 'environments')?.status === 'unconfirmed', JSON.stringify(wf.items.find((i) => i.id === 'environments')));
  // 対象外の記録で、秘密情報と変数の名前を読んでいない(credentialScopes が無い)ものは受け入れない(突合 X-7)
  const naNoScopes = JSON.parse(JSON.stringify(rec));
  naNoScopes.items.environments = { status: 'notApplicable', detail: 'Environment が無い', evidence: { environmentNames: [], environmentIds: [] } };
  fs.writeFileSync(p, JSON.stringify(naNoScopes, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 名前を読まない対象外');
  const nns = readEnvCheck(TEAM, { root: w.dir });
  check('秘密情報と変数の名前を読んでいない Environment の対象外は、受け入れない', nns.confirmed === false && nns.items.find((i) => i.id === 'environments')?.reason === 'na-not-allowed', JSON.stringify(nns.items.find((i) => i.id === 'environments')));
  fs.writeFileSync(p, JSON.stringify(rec, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 戻す');
  rec.items.ruleset = { status: 'confirmed', notApplicable: true, detail: '構成がブランチ保護を要しない。確かめる項目なし' };
  fs.writeFileSync(p, JSON.stringify(rec, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 旧い形');
  const legacy = readEnvCheck(TEAM, { root: w.dir });
  // IMPL-0315:ng(違反の入力: 確かめる項目なしを確認済みとして書いた旧い形の記録)
  check('旧い形の記録(確認済み+対象外)は、未確認(旧い形の記録)に倒し、全体を確認済みにしない', legacy.confirmed === false && legacy.items.find((i) => i.id === 'ruleset')?.reason === 'legacy', legacy.summary);
  rec.items.codeowners = { status: 'notApplicable', detail: 'CODEOWNERS が無い' };
  rec.items.ruleset = JSON.parse(JSON.stringify(env.record.items.ruleset));
  fs.writeFileSync(p, JSON.stringify(rec, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 対象外');
  const na = readEnvCheck(TEAM, { root: w.dir });
  // IMPL-0315:ok(適合の入力: 対象外は対象外として表示し、確認済みの件数に数えない)
  check('対象外の項目は「対象外」と表示し、確認済みの件数に数えない', na.confirmed === true && na.counts?.notApplicable === 1 && na.counts?.confirmed === 8 && /対象外 1 項目/.test(na.summary), na.summary);
  // 偽装の記録: 対象外にできない項目を notApplicable と書き、ship-evidence だけを確認済みにした手書きの記録
  const forged = JSON.parse(JSON.stringify(env.record));
  for (const id of ['ruleset', 'classicProtection', 'codeowners', 'bypass', 'prReviews', 'workflowPermissions', 'actionsApproval', 'environments']) forged.items[id] = { status: 'notApplicable', detail: '手で書いた対象外' };
  fs.writeFileSync(p, JSON.stringify(forged, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: 偽装');
  const fake = readEnvCheck(TEAM, { root: w.dir });
  const refused = fake.items.filter((i) => i.reason === 'na-not-allowed').map((i) => i.id);
  // IMPL-0315:ng(違反の入力: 対象外にできない項目を対象外と書き、対象外を重ねて全体を確認済みにしようとする記録)
  check('対象外にできない項目の対象外は未確認(対象外にできない項目)に倒し、全体を確認済みにしない', fake.confirmed === false && ['ruleset', 'classicProtection', 'bypass', 'prReviews', 'workflowPermissions', 'actionsApproval', 'environments'].every((id) => refused.includes(id)) && !refused.includes('codeowners'), JSON.stringify({ refused, summary: fake.summary }));
  const regulated = readEnvCheck({ ...TEAM, ruleset: 'regulated' }, { root: w.dir });
  check('コードオーナーの承認を要する構成では、CODEOWNERS の対象外も受け入れない', regulated.items.find((i) => i.id === 'codeowners')?.reason === 'na-not-allowed', JSON.stringify(regulated.items.find((i) => i.id === 'codeowners')));
  // 記録の時点の G-6 の状態が現在の構成と違えば、確認し直す
  fs.writeFileSync(p, JSON.stringify({ ...env.record, config: { ...env.record.config, g6: 'disabled' } }, null, 2) + '\n');
  w.git('add', '-A');
  w.git('commit', '-q', '-m', 'docs: g6');
  const g6 = readEnvCheck(TEAM, { root: w.dir });
  check('記録の時点の G-6 の状態が現在の構成と違えば、全体を確認済みにしない', g6.confirmed === false && g6.problems.some((x) => /G-6/.test(x)), JSON.stringify(g6.problems));
  w.done();
}

{
  // G-6 が無効の構成(ルールセットの指定なし)。1〜2名の既定の checks-only は必須チェックを置かず、直接の push を許す。
  // PR を必須にする checks-only-pr を置いたときは、必須チェック gate-g5 を確かめる。どちらを置いたかを表示する
  const w = workspace(SOLO);
  const OPEN = [{ type: 'non_fast_forward', ruleset_id: 12 }, { type: 'deletion', ruleset_id: 12 }];
  const open = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: OPEN } }));
  check('1〜2名の既定(必須チェックなし)は確認済みで、直接の push を許す構成を置いたと出し、取り込みの前の G-5 を通らないことを示す', open.items.ruleset?.status === 'confirmed' && /直接の push を許す構成\(checks-only\)/.test(open.items.ruleset?.detail ?? '') && /5.6.2/.test(open.items.ruleset?.detail ?? ''), JSON.stringify(open.items.ruleset));
  const prOk = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [...RULES_CHECKS, ...OPEN, { type: 'pull_request', ruleset_id: 12, parameters: { required_approving_review_count: 0 } }] } }));
  // IMPL-0314:ok(適合の入力: PR を必須にする構成で、gate-g5 が必須チェックとして効いている)
  check('PR を必須にする構成を置き、gate-g5 が必須チェックとして効いていれば確認済みで、その旨を出す', prOk.items.ruleset?.status === 'confirmed' && /gate-g5/.test(prOk.items.ruleset?.detail ?? '') && /PR を必須にする構成\(checks-only-pr\)/.test(prOk.items.ruleset?.detail ?? ''), JSON.stringify(prOk.items.ruleset));
  const none = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [{ type: 'pull_request', ruleset_id: 12, parameters: { required_approving_review_count: 0 } }] } }));
  // IMPL-0314:ng(違反の入力: PR の規則を置きながら、gate-g5 が必須チェックに無い)
  check('PR の規則を置いて gate-g5 が必須チェックに無ければ「不一致」', none.items.ruleset?.status === 'mismatch' && /gate-g5/.test(none.items.ruleset?.detail ?? ''), JSON.stringify(none.items.ruleset));
  const oldChecks = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [...RULES_CHECKS, ...OPEN] } }));
  check('旧い checks-only(必須チェックあり・PR の規則なし)は、直接の push が必須チェックで拒まれると出す', oldChecks.items.ruleset?.status === 'confirmed' && /旧い checks-only/.test(oldChecks.items.ruleset?.detail ?? '') && !/直接の push を許す構成/.test(oldChecks.items.ruleset?.detail ?? ''), JSON.stringify(oldChecks.items.ruleset));
  const noNff = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: [{ type: 'deletion', ruleset_id: 12 }] } }));
  check('強制 push の禁止が無ければ「不一致」', noNff.items.ruleset?.status === 'mismatch' && /non_fast_forward/.test(noNff.items.ruleset?.detail ?? ''), JSON.stringify(noNff.items.ruleset));
  const withPr = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: RULES_TEAM } }));
  check('pull_request の規則を含む応答では、直接の push の欠けを出さない', !/直接の push/.test(withPr.items.ruleset?.detail ?? ''), JSON.stringify(withPr.items.ruleset));
  w.done();
}

{
  // AI の担い手の名義の照合(標準 第3章 3.5.3 要求事項5。IMPL-0421)。この環境の gh が認証したアカウント
  // (gh api user)を名簿と名義の申告に照合し、確かめた日時と結果を所見として記録へ書く。確認済みの判定(9項目・終了コード)に入れない
  const people = PEOPLE.map((p, i) => ({ ...p, accounts: [{ login: `acc${i}`, id: 100 + i }] }));
  const cfg = build({ 'q-team-size': 'size-3-9', 'q-external-reviewer': 'reviewer-yes' }, { people, seats: SEATS3 });
  const dev = cfg.seats.find((s) => s.role === 'dev-verifier');
  dev.performer = { model: 'm-1', instructions: 'v1', permissions: 'p' };
  dev.performerAccount = { kind: 'dedicated', account: { login: 'agent-acct', id: 9001 } };
  const w = workspace(cfg);
  // --seat を省いた照合は、席ごとの判定に使わない
  const noSeat = w.run(ghMap({ 'api user': { stdout: { login: 'acc1', id: 101 } } }));
  check('名義の照合: --seat を省くと、どの席の環境かを指定していない所見だけを出し、席ごとの照合を記録しない', noSeat.record?.performerAccount?.status === 'notSpecified' && !Object.keys(noSeat.record?.performerAccountBySeat ?? {}).length, JSON.stringify(noSeat.record?.performerAccount));
  const human = w.run(ghMap({ 'api user': { stdout: { login: 'acc1', id: 101 } } }), ['--seat', 'dev-verifier']);
  const pa = human.record?.performerAccount;
  // IMPL-0421:ng(違反と適合の対。標準の実装マーク)
  check('名義の照合: 認証したアカウントが名簿の人で、専用と申告した担い手の環境なら「一致しない」所見を記録する', pa?.status === 'mismatch' && pa.account?.id === 101 && /名簿 乙/.test(pa.detail) && /所見 AI の担い手の名義の照合/.test(human.out), JSON.stringify(pa));
  check('名義の照合: 確かめた日時と、照合が実行した環境と時点に限ることを記録と出力に書く', Boolean(pa?.checkedAt) && /実行した環境/.test(pa?.scope ?? '') && /実行した環境/.test(human.out));
  check('名義の照合: 席ごとの最後の照合を記録に残す(述べられる名・G-6 の印・帰属の確認が読む)', human.record?.performerAccountBySeat?.['dev-verifier']?.person?.id === 'p1', JSON.stringify(human.record?.performerAccountBySeat));
  const agent = w.run(ghMap({ 'api user': { stdout: { login: 'agent-acct', id: 9001 } } }), ['--seat', 'dev-verifier']);
  // IMPL-0421:ok(違反と適合の対。標準の実装マーク)
  check('名義の照合: 認証したアカウントが専用と申告したアカウントなら確認済み', agent.record?.performerAccount?.status === 'confirmed', JSON.stringify(agent.record?.performerAccount));
  check('名義の照合は所見であり、9項目の確認済みの判定と終了コードを変えない', human.code === agent.code && Object.keys(human.items).length === 9, `${human.code} / ${agent.code}`);
  const unread = w.run(ghMap(), ['--seat', 'dev-verifier']);
  check('名義の照合: gh api user を読めなければ未確認', unread.record?.performerAccount?.status === 'unconfirmed', JSON.stringify(unread.record?.performerAccount));
  w.done();
}

{
  // G-6 有効で pull_request が無い: 不一致で、理由と直接の push の欠けの両方を詳細に出す
  const w = workspace(TEAM);
  const g6 = w.run(ghMap({ [`api repos/${R}/rules/branches/main`]: { stdout: RULES_CHECKS } }));
  check('G-6 有効・pull_request なしは「不一致」で、理由と直接の push の欠けの両方を詳細に出す', g6.items.ruleset?.status === 'mismatch' && /pull_request の規則が無い/.test(g6.items.ruleset?.detail ?? '') && /直接の push/.test(g6.items.ruleset?.detail ?? ''), JSON.stringify(g6.items.ruleset));
  w.done();
}

fs.rmSync(BIN, { recursive: true, force: true });
console.log('');
if (failures) {
  console.log(`env-check の試験: ${failures} 件が期待と一致しません`);
  process.exit(1);
}
console.log(`env-check の試験: ${checks} 件が期待と一致しました`);
