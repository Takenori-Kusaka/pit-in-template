// 出荷の証跡の集約(aggregate-evidence.mjs)の結線の試験。実物の集約を、使い捨てのリポジトリで動かす(process-compass #448 / 束 B20 の独立の突合 1巡目の所見)。
//
//   node scripts/gate/test-aggregate-wiring.mjs
//
// 単体の試験(test-aggregate-records.mjs など)は判定の論理を守るが、集約から呼ぶ行を消しても通る。ここは「違反の場面で欠落や開示の行が出ること」と
// 「適合の場面で出ないこと」を、実物の集約の出力(evidence/evidence.json の gaps と品質レポート)で固定する。場面は基点のタグへ戻して使い回す。
// GitHub へ問い合わせない。PR は基底ブランチの写し(docs/records/reviews/pr-N.json)と、ローカルの git の履歴で渡す。
import fs from 'node:fs';
import { makeRepo, buildCfg, checker, lineWith, seatsOf } from './e2e-fixture.mjs';
import { METHOD_COLUMNS } from './check-safety-record.mjs';
import { localDay } from './config.mjs';

const { check, finish } = checker();
const FROM = ['--from', 'base', '--to', 'HEAD'];
const agg = (r) => r.runAggregate(FROM);
const hit = (gaps, re) => gaps.filter((g) => re.test(g));
const HOLD = /出荷しません/;
// 変異の確認で場面を絞る(WIRING_ONLY=0738,0498 のように IMPL 番号を並べる)。指定が無ければ全場面を流す
const ONLY = (process.env.WIRING_ONLY ?? '').split(',').filter(Boolean);
const want = (tags) => !ONLY.length || tags.split(' ').some((t) => ONLY.includes(t));

// ---------------------------------------------------------------- IMPL-0738(人の確認の未達は CL1 以上と規制業で出荷を止める。G-3 は開示だけ)
if (want('0738')) {
  const G6 = { gate: 'g6', label: 'G-6 独立レビュー', reason: '作成を指示した本人以外の確認者がいない', howToResolve: ['作成を指示した本人以外の確認者を名簿と席へ置く'] };
  const cl1 = buildCfg({ 'q-criticality': 'cl1' }, { stack: 'node' });
  const r = makeRepo({ config: cl1 });
  const withUnmet = (cfg, list) => ({ ...JSON.parse(JSON.stringify(cfg)), unmet: list });
  const run = (cfg) => {
    r.resetTo('base');
    r.writeConfig(cfg);
    r.commitAll('chore: config');
    return agg(r);
  };
  const a = run(withUnmet(cl1, [G6]));
  check('IMPL-0738:ng 集約: CL1 × G-6 未達は欠落(出荷しません)になり、終了コードが 1', hit(a.gaps, HOLD).some((g) => /G-6 独立レビュー/.test(g)) && a.status === 1, JSON.stringify(a.gaps.filter((g) => /G-6/.test(g))));
  const reg = buildCfg({ 'q-quality': 'quality-regulated' }, { stack: 'node' });
  check('IMPL-0738:ng 集約: CL0 × 規制業 × G-6 未達も欠落', hit(run(withUnmet(reg, [G6])).gaps, HOLD).length === 1);
  const undetermined = buildCfg({ 'q-criticality': 'cl1' }, { stack: 'undetermined' });
  const g3 = run(undetermined);
  check('IMPL-0738:ok 集約: CL1 × G-3 未達は欠落にならず、保証の開示に G-3 の未達が出る', hit(g3.gaps, HOLD).length === 0 && /G-3/.test(lineWith(g3.report, '未達')), lineWith(g3.report, 'G-3').slice(0, 300));
  const hand = run(withUnmet(undetermined, []));
  check('IMPL-0738:ok 集約: 手で unmet: [] と書いても、導き直した G-3 が開示の未達に出る(欠落にはならない)', hit(hand.gaps, HOLD).length === 0 && /G-3/.test(lineWith(hand.report, '未達')), lineWith(hand.report, '未達').slice(0, 300));
  check('IMPL-0738:ok 集約: 手で unmet: [] と書いても、evidence.unmet と「未達のゲート」の表の行に G-3 が残る(R2-05 m01)', Array.isArray(hand.evidence?.unmet) && hand.evidence.unmet.some((u) => u.gate === 'g3') && /^\| G-3[^|]*\|/m.test(hand.report), JSON.stringify(hand.evidence?.unmet?.map((u) => u.gate)));
  const std = run(withUnmet(buildCfg({}, { stack: 'node' }), [G6]));
  check('IMPL-0738:ok 集約: CL0 × 標準 × G-6 未達は欠落にならず、開示に出る', hit(std.gaps, HOLD).length === 0 && /G-6/.test(lineWith(std.report, '未達')));
  // 委託 × 価値責任者を置かない(IMPL-0755)
  const SLA = (cell) => r.read('templates/08-ai-sla.md').replace(/\r\n/g, '\n').replace(/^\| 価値責任者\(発注側が選任した者\) \|[^\n]*$/m, `| 価値責任者(発注側が選任した者) | ${cell} |`);
  const vendor = (over) => buildCfg({ 'q-dev-form': 'vendor', ...over }, { stack: 'node' });
  const runSla = (cfg, cell) => {
    r.resetTo('base');
    r.writeConfig(cfg);
    r.write('docs/ai-sla.md', SLA(cell));
    r.commitAll('chore: sla');
    return agg(r);
  };
  const v1 = runSla(vendor({ 'q-criticality': 'cl1' }), '置かない');
  check('IMPL-0738:ng 集約: CL1 × 委託 × 「置かない」は G-2 の欠落', hit(v1.gaps, HOLD).some((g) => /G-2/.test(g)), JSON.stringify(v1.gaps.filter((g) => /G-2/.test(g))));
  check('IMPL-0738:ng 集約: 規制業 × 委託 × 「置かない」も欠落', hit(runSla(vendor({ 'q-quality': 'quality-regulated' }), '置かない').gaps, HOLD).some((g) => /G-2/.test(g)));
  const v0 = runSla(vendor({}), '置かない');
  check('IMPL-0738:ok 集約: CL0 × 標準 × 委託 × 「置かない」は欠落にならず、開示に G-2 が出る', hit(v0.gaps, HOLD).length === 0 && /G-2/.test(lineWith(v0.report, '未達')));
  r.done();
}


/** 様式 04 を土台にして、欄の値を差し替えた判定記録の本文 */
const form04 = (r, over) => {
  let t = r.read('templates/04-gate-record.md').replace(/\r\n/g, '\n');
  for (const [k, v] of Object.entries(over)) t = t.split('\n').map((l) => (l.startsWith(`| ${k} |`) ? `| ${k} | ${v} |` : l)).join('\n');
  return t;
};

// ---------------------------------------------------------------- 判定記録の読み(IMPL-0638 暫定任命の併記)
if (want('0638')) {
  const r = makeRepo({ config: buildCfg({ 'q-criticality': 'cl1' }, { stack: 'node' }) });
  const withD0Row = (row) => {
    const lines = r.read('docs/D-0-governance.md').replace(/\r\n/g, '\n').split('\n');
    const at = lines.findIndex((l) => l.startsWith('| 役割 | 暫定任命の対象'));
    lines[at + 2] = row;
    r.write('docs/D-0-governance.md', lines.join('\n'));
  };
  const g3 = (cosign) => form04(r, { ゲート: 'G-3 技術設計判断', 対象: 'ADR-0001', 判定者: '名簿 己', 判定日時: '2026-11-05 10:00', 結果: '通過', '確認済みの者の併記(任意)': cosign });
  const scene = (cosign) => {
    r.resetTo('base');
    withD0Row('| 技術判断者(Tech Lead) | 責任者 | 2026-10-01〜2026-12-31 | 任命を解く | |');
    r.write('docs/gates/g3-adr-0001.md', g3(cosign));
    r.commitAll('docs: G-3');
    return agg(r);
  };
  const ng = scene('');
  check('IMPL-0638:ng 集約: CL1 × 範囲の中の判定に併記なし(暫定任命の期間)は欠落(出荷しません)', hit(ng.gaps, HOLD).some((g) => /併記/.test(g)), JSON.stringify(ng.gaps.filter((g) => /併記/.test(g))));
  const ok = scene('名簿 甲');
  check('IMPL-0638:ok 集約: 併記があれば欠落にならない', !hit(ok.gaps, HOLD).some((g) => /併記/.test(g)), JSON.stringify(ok.gaps.filter((g) => /併記/.test(g))));
  check('IMPL-0638:ok 集約: 併記のない判定は保証の開示にも出る', /併記/.test(lineWith(ng.report, '暫定任命')), lineWith(ng.report, '暫定任命').slice(0, 200));

  // R2-05 m03: 範囲の外の判定の併記の未達では出荷を止めない(併記の記録は範囲の外。開示には残る)
  r.resetTo('base');
  withD0Row('| 技術判断者(Tech Lead) | 責任者 | 2026-10-01〜2026-12-31 | 任命を解く | |');
  r.write('docs/gates/g3-adr-0001.md', g3(''));
  r.commitAll('docs: G-3 (範囲の外)');
  r.git('tag', '-f', 'mid');
  r.commitAll('chore: after');
  const outside = r.runAggregate(['--from', 'mid', '--to', 'HEAD']);
  check('IMPL-0638:ok 集約: 併記のない判定が範囲の外の記録なら、出荷を止めない(R2-05 m03)', !hit(outside.gaps, HOLD).some((g) => /併記/.test(g)), JSON.stringify(outside.gaps.filter((g) => /併記/.test(g))));
  r.done();
}


// ---------------------------------------------------------------- IMPL-0523(判断記録の再検査)・IMPL-0498(層の合わさり)
if (want('0523')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const ADR = (n, body, extra = '') => `# ADR-${n} 試験\n\n- 状態: 採用\n- 置き換える決定: ${extra || 'なし'}\n\n## 決定\n\n${body}\n`;
  const adrFile = 'context/decisions/0007-test.md';
  const g3Form = (sha, over = {}) => form04(r, { ゲート: 'G-3 技術設計判断', 対象: 'ADR-0007', 判定者: '名簿 己', 判定日時: '2026-11-05 10:00', 結果: '通過', '判定した判断記録(G-3 のみ)': `ADR-0007 / 版: ${sha.slice(0, 8)}`, ...over });
  /** 記録用ブランチ records に様式を置く(orphan のブランチ。main の作業ツリーへ戻る) */
  const onRecords = (files) => {
    r.git('checkout', '-q', '--orphan', 'records');
    r.git('rm', '-rfq', '--ignore-unmatch', '.');
    for (const [f, t] of Object.entries(files)) r.write(f, t);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'records');
    r.git('checkout', '-q', '-f', 'main');
  };
  const adrScene = ({ viaBranch = false, change = null } = {}) => {
    r.resetTo('base');
    r.write(adrFile, ADR('0007', '初版の決定'));
    const sha = r.commitAll('docs: adr 0007');
    if (viaBranch) onRecords({ 'records/gates/g3-adr-0007.md': g3Form(sha) });
    else r.write('docs/gates/g3-adr-0007.md', g3Form(sha));
    r.commitAll('docs: G-3');
    if (change) {
      r.write(adrFile, change === 'state' ? ADR('0007', '初版の決定').replace('状態: 採用', '状態: 非推奨') : ADR('0007', '本文を書き換えた'));
      r.commitAll('docs: adr change');
    }
    return agg(r);
  };
  const MIS = /G-3 で判定した版.*から本文が変わっています/;
  check('IMPL-0523:ng 集約: 基底の様式の通過の後に本文を書き換えると不一致(欠落)', hit(adrScene({ change: 'body' }).gaps, MIS).length === 1);
  const viaBranchNg = adrScene({ viaBranch: true, change: 'body' });
  check('IMPL-0523:ng 集約: 記録用ブランチだけの G-3 の通過の後に本文を書き換えても不一致を検出する', hit(viaBranchNg.gaps, MIS).length === 1, JSON.stringify(viaBranchNg.gaps.filter((g) => /ADR-0007/.test(g))));
  check('IMPL-0523:ok 集約: 状態の行だけの変更は一致(欠落にならない)', hit(adrScene({ change: 'state' }).gaps, MIS).length === 0);
  check('IMPL-0523:ok 集約: 本文を変えなければ一致(記録用ブランチの通過)', hit(adrScene({ viaBranch: true }).gaps, MIS).length === 0);
  // G-3 の無い「置き換える決定」
  const REPL = /「置き換える決定」を持つのに/;
  const replScene = (viaBranch) => {
    r.resetTo('base');
    r.write('context/decisions/0008-new.md', ADR('0008', '置き換える', 'ADR-0007'));
    const sha = r.commitAll('docs: adr 0008');
    if (viaBranch) {
      onRecords({ 'records/gates/g3-adr-0008.md': g3Form(sha, { 対象: 'ADR-0008', '判定した判断記録(G-3 のみ)': `ADR-0008 / 版: ${sha.slice(0, 8)}` }) });
      r.commitAll('chore: nothing');
    }
    return agg(r);
  };
  check('IMPL-0523:ng 集約: G-3 の通過の無い置き換える決定は欠落', hit(replScene(false).gaps, REPL).length === 1);
  check('IMPL-0523:ok 集約: 記録用ブランチの G-3 の通過があれば置き換えは欠落にならない', hit(replScene(true).gaps, REPL).length === 0);
  r.done();
}

if (want('0498')) {
  // IMPL-0498: 承認の無い下の層(基底が既定ブランチでない)が、既定ブランチへ入った PR の先頭の祖先なら、その PR を確認ありに数えない
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const stack = (xReviews) => {
    r.resetTo('base');
    r.git('checkout', '-q', '-b', 'stack');
    r.write('x.txt', 'x\n');
    r.commitAll('feat: layer x (#1)');
    const mX = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', '-b', 'y');
    r.write('y.txt', 'y\n');
    r.commitAll('feat: y');
    const yHead = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--no-ff', '-m', 'feat: y (#2)', 'y');
    const copy = (n, over) => JSON.stringify({ pr: n, number: n, default_branch: 'main', title: `PR ${n}`, body: '', author: { login: 'acc1', id: 9001 }, reviews: [], ...over });
    r.write('docs/records/reviews/pr-1.json', copy(1, { base: { ref: 'stack' }, head_sha: mX, merge_commit_sha: mX, merged_at: '2026-11-01T00:00:00Z', reviews: xReviews.map((v) => ({ ...v, commit_id: mX, submitted_at: '2026-11-01T00:00:00Z' })) }));
    r.write('docs/records/reviews/pr-2.json', copy(2, { base: { ref: 'main' }, head_sha: yHead, merge_commit_sha: r.git('rev-parse', 'HEAD'), merged_at: '2026-11-02T00:00:00Z' }));
    r.commitAll('docs: copies');
    return agg(r);
  };
  const line = (a) => lineWith(a.report, '承認の無い層');
  const botOnly = [{ id: 11, user: { login: 'github-actions[bot]', id: 41898282, type: 'Bot' }, state: 'APPROVED', author_association: 'MEMBER', body: '承認' }];
  const ng = stack(botOnly);
  check('IMPL-0498:ng 集約: bot だけが承認した層の上の PR は、確認ありに数えない(承認の無い層 1 件・数えなかった PR 1 件)', /承認の無い層 1 件。確認ありに数えなかった PR 1 件/.test(line(ng)), line(ng).slice(0, 300) || ng.out.slice(-300));
  const human = [{ id: 12, user: { login: 'acc2', id: 9002, type: 'User' }, state: 'APPROVED', author_association: 'MEMBER', body: '挙動要約: 層 x の追加を差分で確かめた' }];
  const ok = stack(human);
  check('IMPL-0498:ok 集約: 名簿の別の人が承認した層は、承認の無い層に数えない(0 件)', /承認の無い層 0 件。確認ありに数えなかった PR 0 件/.test(line(ok)), line(ok).slice(0, 300));
  const self = stack([{ id: 13, user: { login: 'acc1', id: 9001, type: 'User' }, state: 'APPROVED', author_association: 'MEMBER', body: '挙動要約: 自分で承認した' }]);
  check('IMPL-0498:ng 集約: 作成者本人だけが承認した層も、承認の無い層に数える', /承認の無い層 1 件/.test(line(self)), line(self).slice(0, 300));
  r.done();
}


// ---------------------------------------------------------------- IMPL-1007・0925・0927・0934(安全関連部の検証の記録。基準7)
if (want('1007 0925 0927 0934')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }), d0Q1: 'はい。制動の制御部を含む' });
  const GOOD_ITEMS = {
    安全関連部の切り分け: '制動の制御部。入出力の境界で切り分けた',
    適用規格と安全度水準: 'ISO 13849-1 / PLr d / 機械の危険源の分析による',
    'AI の利用': 'モデル甲の版 3 / リポジトリの指示ファイル / 段階2 / 担当者乙(段2)',
    独立した評価: '評価者丙 / 段3 / 適合',
  };
  const GOOD_METHOD = ['静的解析', 'HR', '規格X 版Y 表Z', '適用', ''];
  const goodFaults = () => Array.from({ length: 7 }, (_, i) => ['模擬環境(HIL-2)', i === 1 ? '不一致(時間窓なし。早い応答を通す)' : '一致']);
  const render = ({ methods = [GOOD_METHOD], faults = goodFaults() } = {}) => {
    const L = ['# 安全文書', '', '## 安全関連部の検証の記録(適用: 例)', '', '| 項目 | 記入 |', '| --- | --- |'];
    for (const [k, v] of Object.entries(GOOD_ITEMS)) L.push(`| ${k} | ${v} |`);
    L.push('| 適用した手法 | 下の手法の表 |', '| 故障挿入の結果 | 下の表 |', '');
    L.push(`| ${METHOD_COLUMNS.join(' | ')} |`, '| --- | --- | --- | --- | --- |');
    for (const m of methods) L.push(`| ${m.join(' | ')} |`);
    L.push('', '| # | 故障挿入の試験項目 | 挿入した環境 | 結果と期待との一致 |', '| --- | --- | --- | --- |');
    faults.forEach((f, i) => L.push(`| ${i + 1} | 項目${i + 1} | ${f[0]} | ${f[1]} |`));
    L.push('', '## 記入時の注意', '');
    return L.join('\n');
  };
  const faultsWith = (n, env, result) => {
    const f = goodFaults();
    f[n - 1] = [env ?? f[n - 1][0], result ?? f[n - 1][1]];
    return f;
  };
  const LEDGER_OF = (kind) => [
    '# 技術負債台帳', '', '| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    `| D-5 | ${kind} | 基準7 | 試験項目2 を省く | 時間 | なし | 2099-12-31 まで。回収責任者 名簿 丙 | 未返却 | 名簿 乙 | 名簿 戊 |`, '',
  ].join('\n');
  const LEDGER = LEDGER_OF('負債');
  const scene = (text, ledger = null) => {
    r.resetTo('base');
    if (text !== null) r.write('docs/safety-risk-assessment.md', text);
    if (ledger) r.write('docs/debt-ledger.md', ledger);
    r.commitAll('docs: safety');
    return agg(r);
  };
  const B7 = /安全関連部の検証の記録\(基準7\)/;
  const none = scene(null);
  check('IMPL-1007:ng 集約: Q1「はい」で検証の記録が無ければ基準7 の欠落になり、終了コードが 1', hit(none.gaps, B7).length >= 1 && none.status === 1, JSON.stringify(none.gaps.filter((g) => /基準7/.test(g))));
  const good = scene(render());
  check('IMPL-1007:ok 集約: 記入済みの記録なら基準7 の欠落は出ない', hit(good.gaps, B7).length === 0, JSON.stringify(good.gaps.filter((g) => /基準7/.test(g))));
  check('IMPL-0925:ng 集約: 挿入した環境が模擬環境(TBD)なら基準7 の欠落', hit(scene(render({ faults: faultsWith(1, '模擬環境(TBD)') })).gaps, /試験項目1.*挿入した環境/).length === 1);
  check('IMPL-0927:ng 集約: 項目2 の結果が区分「負債」の行の ID を指す例外承認なら基準7 の欠落(承認者・期限が整っていても区分「例外」に無い)', hit(scene(render({ faults: faultsWith(2, null, '例外承認: D-5') }), LEDGER).gaps, /区分「例外」に無い/).length === 1);
  check('IMPL-0927:ok 集約: 区分「例外」の行の ID を指す例外承認(承認者が名簿の人)なら基準7 の欠落は出ない', hit(scene(render({ faults: faultsWith(2, null, '例外承認: D-5') }), LEDGER_OF('例外')).gaps, B7).length === 0);
  check('IMPL-0934:ng 集約: 手法の表の手法の名が空欄なら基準7 の欠落', hit(scene(render({ methods: [['', 'HR', '規格X 版Y 表Z', '適用', '']] })).gaps, B7).length >= 1);
  r.done();
}

// ---------------------------------------------------------------- ・0612・0669(第7章の行使。項目7)
if (want('0628 0612 0669')) {
  const NAMES = (i) => `名簿 ${'甲乙丙丁戊己'[i]}`;
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }), userName: NAMES(1) });
  const LEDGER = (rows) => `# 技術負債台帳\n\n| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`;
  const ROW = (id, target, approver, due = '2026-12-31 まで。回収責任者 ' + NAMES(2)) => `| ${id} | 例外 | ${target} | ファストトラック(短縮: G-6) 急ぎ | 障害 | 再発 | ${due} | 未返却 | ${NAMES(1)} | ${approver} |`;
  const scene = ({ approver, due }) => {
    r.resetTo('base');
    r.write('src/payments/pay.js', 'export const v = 1;\n');
    r.commitAll('fix: payments\n\nRisk: R3\nVerification: 手元で試験を実行し、通過を確かめた');
    const hash = r.git('rev-parse', 'HEAD').slice(0, 8);
    r.write('docs/debt-ledger.md', LEDGER([ROW('D-10', `コミット ${hash}`, approver, due)]));
    r.commitAll('docs: ledger');
    return agg(r);
  };
  // 本文に無い理由で、集約は例外の行を欠落にしない・保証の開示に出さない(承認権限の一時制限の枠は本標準が定めない)
  const any = scene({ approver: NAMES(1), due: '2026-12-31 まで' });
  check('ok 集約: 承認した者が事業決裁者でなくても、返却の目安に回収責任者が無くても、例外の行を本文に無い理由で欠落にしない', !any.gaps.some((g) => /D-10/.test(g) && /(B-2|7\.9|制限された状態)/.test(g)), JSON.stringify(any.gaps.filter((g) => /D-10/.test(g))));
  check('ok 集約: 保証の開示に、承認権限の一時制限・例外の枠(7.9)の行を出さない', !/7\.9|承認権限の一時制限|例外の枠/.test(any.report), lineWith(any.report, '7.9'));
  const ok = scene({ approver: NAMES(4) });
  check('IMPL-0612:ok 集約: 印のある行の回収完了率の指標が項目7 に出る', /回収完了率/.test(lineWith(ok.report, 'ファストトラック')), lineWith(ok.report, 'ファストトラック').slice(0, 300));
  r.done();
}


// ---------------------------------------------------------------- 開示の行(IMPL-0739・0683・R1-15)
if (want('0739 0683')) {
  const r = makeRepo({ config: buildCfg({ 'q-biz-phase': 'mvp' }, { stack: 'node' }) });
  // 投資・予算・中止の欄(標準 第7章 7.7)は、判定記録に無くても記載の欠落にしない(ステージ移行ゲート・棚卸し・ステージの途中の判定)
  for (const [i, gate] of ['ステージ移行ゲート', '棚卸し', '会議体の判定(ステージの途中)'].entries()) {
    r.write(`docs/gates/inv-${i}.md`, form04(r, { ゲート: gate, 対象: '案件全体', 判定者: '名簿 丁', 判定日時: '2026-10-01 10:00' }));
  }
  r.commitAll('docs: inventory');
  const invest = agg(r);
  check('ステージ移行ゲート・棚卸し・途中の判定の記録に、見積りと実績の差・到達の見込み・AI の利用の評価の節が無くても、記載の欠落にしない', !invest.gaps.some((g) => /見積りと実績の差|到達の見込み|AI の利用の評価|上積み|回目/.test(g)), JSON.stringify(invest.gaps.filter((g) => /見積り|到達|AI の利用|上積み|回目/.test(g))));
  r.resetTo('base');
  const none = agg(r);
  // IMPL-0739: G-6 未達のまま入った R2 の変更の件数(止めない)
  r.resetTo('base');
  r.write('a.js', 'export const a = 1;\n');
  r.commitAll('fix: a\n\nRisk: R2\nVerification: 手元で試験を実行し、通過を確かめた');
  const r2 = agg(r);
  check('IMPL-0739:ng 集約: G-6 未達の R2 の変更があれば件数 1 件が項目3 に出る', /G-6 未達のまま入った R2[^\n]*: 1 件/.test(r2.report), lineWith(r2.report, 'G-6 未達のまま入った R2').slice(0, 300));
  check('IMPL-0739:ok 集約: 該当の変更が無い出荷でも行は出て 0 件になる', /G-6 未達のまま入った R2[^\n]*: 0 件/.test(none.report), lineWith(none.report, 'G-6 未達のまま入った R2').slice(0, 300));
  // IMPL-0683: 暫定のライセンスの許可と期限が出る(期限の内の許可)
  const lic = buildCfg({ 'q-biz-phase': 'mvp' }, { stack: 'node' });
  lic.ci = { ...(lic.ci ?? {}), provisionalLicenses: [{ license: 'GPL-3.0-only', expires: '2099-12-31', approvedBy: '名簿 戊', reason: '評価のために一時的に使う' }] };
  r.resetTo('base');
  r.writeConfig(lic);
  r.commitAll('chore: provisional license');
  const pl = agg(r);
  check('IMPL-0683:ok 集約: 暫定のライセンスの許可と期限が項目5 に出る', /GPL-3\.0-only\(期限 2099-12-31/.test(pl.report), (pl.report.match(/[^\n]*GPL-3[^\n]*/) ?? [''])[0].slice(0, 200));
  check('IMPL-0683:ng 集約: 許可の無い構成では暫定のライセンスの行は出ない', !/GPL-3\.0-only\(期限/.test(none.report));
  // R1-15: 品質レポートの基準7 の行
  check('R1-15:ok 集約: 基準7 の行は「内容の妥当性は機械では確かめていない」と書く(2列目と3列目が食い違わない)', /7\. 安全適合性の検証記録[^\n]*\| 内容の妥当性は機械では確かめていない/.test(none.report), lineWith(none.report, '7. 安全適合性').slice(0, 300));
  r.done();
}

// ---------------------------------------------------------------- IMPL-0743・1019(実行の記録の集計)
if (want('0743')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const SHA = 'a'.repeat(64);
  const ai = (name, trailers = '') => {
    r.write(name, `${name}\n`);
    r.git('add', name);
    r.git('commit', '-q', '-m', `feat: ${name}\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>${trailers ? `\n${trailers}` : ''}`);
    return r.git('rev-parse', 'HEAD').slice(0, 10);
  };
  r.resetTo('base');
  // 導入前(.githooks/commit-msg を入れる前)の履歴を作る
  r.git('checkout', '-q', '--orphan', 'hist');
  r.git('rm', '-q', '--cached', '.githooks/commit-msg');
  r.git('commit', '-q', '-m', 'chore: root');
  const root = r.git('rev-parse', 'HEAD');
  const pre = ai('pre.txt');
  r.git('add', '.githooks/commit-msg');
  r.git('commit', '-q', '-m', 'chore: introduce hook');
  const noTrailer = ai('nt.txt');
  const unknown = ai('un.txt', 'Agent-Run: r1\nAgent-Assets: unknown(no-run-record)');
  const clean = ai('cl.txt', `Agent-Run: r2\nAgent-Assets: sha256:${SHA}; base=${'b'.repeat(40)}; assets=clean; user-scope=unrecorded`);
  const a = r.runAggregate(['--from', root, '--to', 'HEAD']);
  const ex = lineWith(a.report, '監査の抽出から外す対象');
  check('IMPL-0743:ng 集約: 導入後のトレーラなしと unknown が外す対象に出る', ex.includes(noTrailer) && ex.includes(unknown), ex.slice(0, 300) || a.out.slice(-300));
  check('IMPL-0743:ng 集約: 導入前のコミットは外す対象に混ざらない', !ex.includes(pre), ex.slice(0, 300));
  check('IMPL-0743:ok 集約: 版を特定できるコミットは外す対象に出ない', !ex.includes(clean), ex.slice(0, 300));
  const line = lineWith(a.report, 'AI の印のあるコミットの指示資産の版');
  check('IMPL-0743:ok 集約: 区分の件数(特定できる 1 件、トレーラなし 1 件、記録なし・読めない 1 件)が出る', /版を特定できる 1 件/.test(line) && /トレーラなし 1 件/.test(line) && /記録なし・読めない 1 件/.test(line), line.slice(0, 400));
  r.resetTo('base');
  r.done();
}
if (want('1019')) {
  // IMPL-1019: 実行の記録(.claude/agent-runs/<id>.json)が JSON として読めても値が不正なら、unknown(unreadable-run-record)
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const val = (rec) => {
    r.write('.claude/agent-runs/run1.json', JSON.stringify(rec));
    return r.node('scripts/gate/agent-run-record.mjs', ['assets', 'run1']).out.trim();
  };
  check('IMPL-1019:ng 値が不正な記録(digest が 64 桁の 16 進でない)は unknown(unreadable-run-record)', val({ runId: 'run1', base: 'x', digest: 'zzz', assets: 'clean' }) === 'unknown(unreadable-run-record)');
  check('IMPL-1019:ng assets の値が不正な記録も unknown(unreadable-run-record)', val({ runId: 'run1', base: 'x', digest: 'a'.repeat(64), assets: 'weird' }) === 'unknown(unreadable-run-record)');
  check('IMPL-1019:ok 正しい記録は要約値つきの値を返す', /^sha256:[0-9a-f]{64}; base=x; assets=(clean|dirty)/.test(val({ runId: 'run1', base: 'x', digest: 'a'.repeat(64), assets: 'clean' })));
  r.done();
}


// IMPL-0523 の宣言行の経路(F-03): G-3 の通過を、PR の宣言行のレビュー(`G-3: 通過`)で受けた判断記録
if (want('0523')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const ADR = (body, st = '採用') => `# ADR-0007 試験\n\n- 状態: ${st}\n- 置き換える決定: なし\n\n## 決定\n\n${body}\n`;
  const scene = (c2text, reviewOnC1) => {
    r.resetTo('base');
    r.write('context/decisions/0007-test.md', ADR('初版'));
    const c1 = r.commitAll('docs: adr 0007 draft');
    r.write('context/decisions/0007-test.md', c2text);
    const c2 = r.commitAll('docs: adr 0007 (#3)');
    const copy = {
      pr: 3, number: 3, default_branch: 'main', title: 'adr', body: '', author: { login: 'acc1', id: 9001 }, base: { ref: 'main' }, head_sha: c2, merge_commit_sha: c2, merged_at: '2026-11-02T00:00:00Z',
      reviews: [{ id: 21, user: { login: 'acc5', id: 9005, type: 'User' }, state: 'COMMENTED', author_association: 'MEMBER', body: 'G-3: 通過\n\nADR-0007 を確認した', commit_id: reviewOnC1 ? c1 : c2, submitted_at: '2026-11-01T00:00:00Z' }],
    };
    r.write('docs/records/reviews/pr-3.json', JSON.stringify(copy));
    r.commitAll('docs: copy');
    return agg(r);
  };
  const MIS = /G-3 で判定した版.*から本文が変わっています/;
  const ng = scene(ADR('書き換え'), true);
  check('IMPL-0523:ng 集約(宣言行): レビューした版の後に PR の中で本文を変えると不一致(欠落)。版は宣言行のレビューの commit_id', hit(ng.gaps, MIS).length === 1 && /不一致 1/.test(lineWith(ng.report, '判断記録の再検査')), JSON.stringify(ng.gaps.filter((g) => /ADR-0007/.test(g))));
  const okState = scene(ADR('初版', '非推奨'), true);
  check('IMPL-0523:ok 集約(宣言行): 状態の行だけの変更は一致', hit(okState.gaps, MIS).length === 0 && /一致 1 \/ 不一致 0/.test(lineWith(okState.report, '判断記録の再検査')));
  // R2-05 m04: 席の責任者でない者の宣言行のレビューは、判定として数えない
  const asOther = (login, id) => {
    r.resetTo('base');
    r.write('context/decisions/0007-test.md', ADR('初版'));
    const c1 = r.commitAll('docs: adr 0007 (#3)');
    r.write('docs/records/reviews/pr-3.json', JSON.stringify({ pr: 3, number: 3, default_branch: 'main', title: 'adr', body: '', author: { login: 'acc1', id: 9001 }, base: { ref: 'main' }, head_sha: c1, merge_commit_sha: c1, merged_at: '2026-11-02T00:00:00Z', reviews: [{ id: 22, user: { login, id, type: 'User' }, state: 'COMMENTED', author_association: 'MEMBER', body: 'G-3: 通過\n\nADR-0007 を確認した', commit_id: c1,submitted_at: '2026-11-01T00:00:00Z' }] }));
    r.commitAll('docs: copy');
    return agg(r);
  };
  const seat = asOther('acc5', 9005);
  const notSeat = asOther('acc2', 9002);
  const cnt = (a) => a.evidence?.assurance?.records?.inRange?.judgements;
  check('IMPL-0523:ok 集約(宣言行): 席の責任者(技術判断者)本人の G-3 は範囲の判定に 1 件数える', cnt(seat) === 1 && (seat.evidence?.assurance?.records?.g24?.notJudge ?? []).length === 0, JSON.stringify(seat.evidence?.assurance?.records?.inRange));
  check('IMPL-0523:ng 集約(宣言行): 席の責任者でない名簿の人の G-3 は範囲の判定に数えず、判定者でないと出す(R2-05 m04)', cnt(notSeat) === 0 && (notSeat.evidence?.assurance?.records?.g24?.notJudge ?? []).length === 1, JSON.stringify(notSeat.evidence?.assurance?.records?.inRange));
  const okHead = scene(ADR('書き換え'), false);
  check('IMPL-0523:ok 集約(宣言行): マージ時の head のレビューなら版はマージコミットで、一致', hit(okHead.gaps, MIS).length === 0 && /一致 1 \/ 不一致 0/.test(lineWith(okHead.report, '判断記録の再検査')));
  r.done();
}

// ---------------------------------------------------------------- IMPL-0612(ファストトラックの指標は範囲の変更に絞る。R2-05 m07)
if (want('0612')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const HEAD = '# 技術負債台帳\n\n| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
  r.resetTo('base');
  r.write('src/a.js', 'export const a = 1;\n');
  r.commitAll('fix: a\n\nRisk: R2\nVerification: 手元で試験を実行し、通過を確かめた');
  const hash = r.git('rev-parse', 'HEAD').slice(0, 8);
  const row = (id, target) => `| ${id} | 例外 | ${target} | ファストトラック(短縮: G-6) 急ぎ | 障害 | 再発 | 2026-12-31 まで。回収責任者 名簿 丙 | 未返却 | 名簿 乙 | 名簿 戊 |\n`;
  r.write('docs/debt-ledger.md', HEAD + row('D-10', `コミット ${hash}`) + row('D-11', 'PR #901') + row('D-12', 'PR #902'));
  r.commitAll('docs: ledger');
  const a = agg(r);
  check('IMPL-0612:ng 集約: 印のある 3 行のうち範囲の変更へ対応づくのは 1 行で、残り 2 行は範囲へ対応づかない行に数える', /印のある行 3 件\(うち範囲の変更へ対応づく 1 件 \/ 範囲へ対応づかない行 2 件/.test(lineWith(a.report, 'ファストトラック(7.4)の指標')), lineWith(a.report, 'ファストトラック(7.4)の指標').slice(0, 300));
  r.done();
}

// ---------------------------------------------------------------- IMPL-1008(類似検知の延長。指示者本人の延長は成立しない。R2-02・R2-05 の m06)
if (want('1008')) {
  const AUTHOR = '名簿 甲';
  const OTHER = '名簿 戊';
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }), userName: AUTHOR });
  const HEAD = '# 技術負債台帳\n\n| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
  const GAP = /類似検知 D-095/;
  // 直接のコミット(PR を経ない)を対象とする類似検知を、approver が延長する
  const scene = (approver, via = 'commit') => {
    r.resetTo('base');
    r.write('src/a.js', 'export const a = 1;\n');
    r.commitAll('fix: a\n\nRisk: R2\nVerification: 手元で試験を実行し、通過を確かめた');
    const hash = r.git('rev-parse', 'HEAD').slice(0, 8);
    const target = via === 'commit' ? `コミット ${hash}` : 'PR #95';
    r.write('docs/debt-ledger.md', `${HEAD}| D-095 | 類似検知 | ${target} | 類似の疑い | 当該の変更単位で処理できない | 不具合 | 2026-11-01 | 未返却 | ${OTHER} | — |\n| D-096 | 例外 | D-095 | 類似検知の延長 | 処理に日数が要る | 不具合 | 2026-12-31 | 未返却 | ${OTHER} | ${approver} |\n`);
    r.commitAll('docs: ledger');
    return agg(r);
  };
  const self = scene(AUTHOR);
  check('IMPL-1008:ng 集約: コミットの作者本人が承認した延長は成立せず、類似検知が欠落になる(R2-02)', hit(self.gaps, GAP).length === 1 && !/指示者と照合できない延長/.test(self.report), JSON.stringify(self.gaps.filter((g) => /D-095/.test(g))) + lineWith(self.report, '照合できない').slice(0, 200));
  const other = scene(OTHER);
  check('IMPL-1008:ok 集約: コミットの作者でも開発者の席でもない別の人が承認した延長は成立し、欠落にならない(R2-02)', hit(other.gaps, GAP).length === 0 && !/指示者と照合できない延長/.test(other.report), JSON.stringify(other.gaps.filter((g) => /D-095/.test(g))) + lineWith(other.report, '照合できない').slice(0, 200));
  r.done();
}

// ---------------------------------------------------------------- IMPL-1116(理解の空白の行の判断の欠けは、G-7 を省く構成でも記載の欠落になる)
if (want('1116')) {
  const base = buildCfg({}, { stack: 'node' });
  const g7Off = { ...JSON.parse(JSON.stringify(base)), gates: { ...base.gates, g7: { state: 'omitted' } } };
  const HEAD = ['# 技術負債台帳', '', '| ID | 区分 | 対象 | 内容 | 受容した理由 | 顕在化の兆候 | 返却の目安 | 状態 | 記録者 | 承認した者 |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', ''].join('\n');
  const GAP = /技術負債台帳の D-300\(理解の空白\)/;
  const r = makeRepo({ config: g7Off });
  const scene = (row) => {
    r.resetTo('base');
    r.writeConfig(g7Off);
    r.write('docs/debt-ledger.md', HEAD + row);
    r.commitAll('docs: ledger');
    return agg(r);
  };
  const ng = scene('| D-300 | 負債 | 理解の空白: 決済の再試行 | 読み切れずに承認した | | | | 未返却 | 名簿 乙 | — |\n');
  check('IMPL-1116:ng 集約: G-7 を省く構成でも、見立て・受容した理由・返却の目安の無い理解の空白の行は記載の欠落になる', hit(ng.gaps, GAP).length === 1 && ng.status === 1, JSON.stringify(ng.gaps.filter((g) => /D-300/.test(g))));
  const ok = scene('| D-300 | 負債 | 理解の空白: 決済の再試行 | 読み切れずに承認した | 期限までに説明できる人がいない | 再試行の不具合の顧客の指摘 | 2027-01-31 まで | 未返却 | 名簿 乙 | — |\n');
  check('IMPL-1116:ok 集約: G-7 を省く構成でも、見立てと判断がそろった行は欠落にならない', hit(ok.gaps, GAP).length === 0, JSON.stringify(ok.gaps.filter((g) => /D-300/.test(g))));
  r.done();
}

// ---------------------------------------------------------------- IMPL-0763・0930(構成に閾値が無いことの注意が、出荷の集約の報告へ出る。束 B28 の突合 M-6・L-5)
if (want('0763 0930')) {
  const ROW = /^\| 段 mutation の閾値\(構成の ci\.mutationThreshold\) \|/m;
  const base = buildCfg({}, { stack: 'node' });
  const r = makeRepo({ config: base });
  const run = (cfg) => {
    r.resetTo('base');
    r.writeConfig(cfg);
    r.commitAll('chore: config');
    return agg(r);
  };
  const withCi = (cfg, patch) => ({ ...JSON.parse(JSON.stringify(cfg)), ci: { ...cfg.ci, ...patch } });
  const { mutationThreshold: _x, ...ciNo } = base.ci ?? {};
  const none = run({ ...base, ci: ciNo });
  check('IMPL-0930:ng 集約: 構成に閾値が無ければ、報告に「閾値なしで通過」の注意の行が出る', ROW.test(none.report) && /閾値なしで通過/.test(lineWith(none.report, '段 mutation の閾値')), lineWith(none.report, '段 mutation').slice(0, 300));
  const has = run(withCi(base, { mutationThreshold: 80 }));
  check('IMPL-0930:ok 集約: 構成に閾値(80)があれば、その行は出ない', !ROW.test(has.report));
  const cl3cfg = buildCfg({ 'q-criticality': 'cl3' }, { stack: 'node' });
  const { mutationThreshold: _y, ...ciNo3 } = cl3cfg.ci ?? {};
  const cl3 = run({ ...cl3cfg, ci: ciNo3 });
  check('IMPL-0763:ng 集約: 案件の条件(CL3)で閾値が無ければ、「通過」ではなく「段と契約検査が失敗にします」と出る', ROW.test(cl3.report) && /段と契約検査が失敗にします/.test(lineWith(cl3.report, '段 mutation の閾値')) && !/閾値なしで通過/.test(lineWith(cl3.report, '段 mutation の閾値')), lineWith(cl3.report, '段 mutation').slice(0, 300));
  r.done();
}

// ---------------------------------------------------------------- 会社の決裁の仕組みの記録の所在の参照(判定記録の置き場にあるが、様式の欄を持たないファイル)
if (want('ref')) {
  const cfg = buildCfg({ 'q-criticality': 'cl1' }, { stack: 'node' });
  const ref = (g) => `# 決裁の仕組みの記録の所在\n\n| 項目 | 値 |\n| --- | --- |\n${g ? '| ゲート | G-7 出荷判定 |\n' : ''}| 記録の所在 | 会社の決裁システム 申請 APP-2026-0042 |\n| 申請の種別 | 出荷判定 |\n| 対象の版 | v1.0.0 |\n`;
  const form = '# ゲート判定記録\n\n| 項目 | 値 |\n| --- | --- |\n| ゲート | G-7 出荷判定 |\n| 対象 | v1.0.0 |\n| 判定者 | 名簿 戊 |\n| 判定日時 | 2026-11-04 10:00 |\n| 結果 | 通過 |\n| 確定の形態 | 人確定 |\n';
  const NONE = /ゲート判定記録\(docs\/gates\/、承認レビューの写し、記録用ブランチの様式\)が1件もありません/;
  const REF = /所在の参照 1 件/;
  const r = makeRepo({ config: cfg });
  const run = (file, text) => {
    r.resetTo('base');
    if (file) r.write(file, text);
    r.commitAll('docs: x');
    return agg(r);
  };
  const none = run(null, '');
  const outside = run('docs/records/ref.md', ref(true));
  const a1 = run('docs/gates/ref.md', ref(false));
  const a2 = run('docs/gates/ref.md', ref(true));
  check('参照: 何も無いとき、欠落が出て、参照の件数は出ない', hit(none.gaps, NONE).length === 1 && !REF.test(none.report) && /判定記録は何も無い/.test(none.report));
  check('参照: 参照だけが置き場にあるとき(ゲート欄なし)、合否は参照を置き場の外に置いたときと同じ(欠落の数が同じ)', a1.gaps.length === outside.gaps.length && a1.status === outside.status, `${a1.gaps.length} / ${outside.gaps.length}`);
  check('参照: 参照だけが置き場にあるとき(ゲート欄 G-7)も同じ。G-7 の判定記録に数えない', a2.gaps.length === outside.gaps.length && a2.status === outside.status && !/G-7 出荷判定 [1-9]/.test(a2.report), `${a2.gaps.length} / ${outside.gaps.length}`);
  check('参照: 参照だけのとき、「記録が 1 件も無い」の欠落が消えず、所在の参照の件数が併せて出る', hit(a1.gaps, NONE).length === 1 && hit(a1.gaps, REF).length === 1 && REF.test(lineWith(a1.report, 'ゲート判定記録: 当該出荷の範囲で追加')));
  check('参照: 参照だけのとき、「追加 1 件」「記名が自己申告の記録」に数えない', /当該出荷の範囲で追加 0 件/.test(a1.report) && !/ref\.md\(判定者の記名が無い/.test(a1.report));
  const c = run('docs/gates/g7.md', form);
  check('参照: 様式の判定記録があるとき、様式の判定記録 1 件として数え、参照の文は出ない', /当該出荷の範囲で追加 1 件/.test(c.report) && hit(c.gaps, NONE).length === 0 && !REF.test(c.report));
  const judgeOnly = run('docs/gates/x.md', '# 崩れた記録\n\n| 項目 | 値 |\n| --- | --- |\n| ゲート | G-7 出荷判定 |\n| 判定者 | 名簿 戊 |\n');
  check('参照: 欄を 1 つでも持つファイル(判定者だけ)は、今までどおり様式の判定記録に数える', /当該出荷の範囲で追加 1 件/.test(judgeOnly.report) && hit(judgeOnly.gaps, NONE).length === 0 && !REF.test(judgeOnly.report));
  const broken = run('docs/gates/x.md', '# 崩れた記録\n\nゲート: G-7 出荷判定\n判定者: 名簿 戊\n結果: 通過\n');
  check('参照: 欄が 1 つも読めないほど崩れた記録は、所在の参照の側に出る(記録が無い側へ倒れる。欠落が出る)', hit(broken.gaps, NONE).length === 1 && hit(broken.gaps, REF).length === 1 && broken.gaps.length === none.gaps.length);
  const added = run('docs/gates/ref.md', ref(true) + '| 判定者 | 名簿 戊 |\n| 結果 | 通過 |\n');
  check('参照: 参照に判定者と結果の欄を書き足したファイルは、様式の判定記録として数える(開示する残る点)', /当該出荷の範囲で追加 1 件/.test(added.report) && hit(added.gaps, NONE).length === 0);
  // 欄の名だけで中身が空のファイルと、様式をそのまま写したファイルは、記録に数えず、所在の参照か未記入の様式の側に出す
  const emptyForm = run('docs/gates/e.md', '# 判定記録\n\n| 項目 | 値 |\n| --- | --- |\n| ゲート | G-7 出荷判定 |\n| 判定者 | |\n| 結果 | |\n| 確定の形態 | |\n');
  check('参照: 判定者・結果・確定の形態の欄の名だけで中身が空のファイルは、様式の判定記録に数えず、欠落が残る', /当該出荷の範囲で追加 0 件/.test(emptyForm.report) && hit(emptyForm.gaps, NONE).length === 1 && hit(emptyForm.gaps, REF).length === 1 && emptyForm.gaps.length === none.gaps.length);
  const tplCopy = run('docs/gates/t.md', fs.readFileSync(new URL('../../templates/04-gate-record.md', import.meta.url), 'utf8'));
  check('参照: 様式 04 をそのまま写したファイルは、様式の判定記録に数えず、欠落が残る', /当該出荷の範囲で追加 0 件/.test(tplCopy.report) && hit(tplCopy.gaps, NONE).length === 1 && hit(tplCopy.gaps, REF).length === 1 && tplCopy.gaps.length === none.gaps.length);
  const resultOnly = run('docs/gates/x.md', '# 記録\n\n| 項目 | 値 |\n| --- | --- |\n| ゲート | G-7 出荷判定 |\n| 判定者 | |\n| 結果 | 通過 |\n| 確定の形態 | |\n');
  check('参照: 結果だけに中身があるファイルは、今までどおり様式の判定記録に数える', /当該出荷の範囲で追加 1 件/.test(resultOnly.report) && hit(resultOnly.gaps, NONE).length === 0);
  const bold = run('docs/gates/b.md', form.replace(/^\| (ゲート|対象|判定者|判定日時|結果|確定の形態) \|/gm, '| **$1** |'));
  check('参照: 欄の名を太字で書いた記録は、様式の判定記録 1 件に数え、所在の参照に出さない', /当該出荷の範囲で追加 1 件/.test(bold.report) && hit(bold.gaps, NONE).length === 0 && !REF.test(bold.report));
  r.done();
}

// ---------------------------------------------------------------- G-4 の判定記録が記録用ブランチにだけある(出荷の PR より前)
if (want('g4records')) {
  const r = makeRepo({ config: buildCfg({}, { stack: 'node' }) });
  const g4Form = (over = {}) => form04(r, { ゲート: 'G-4 機能仕様承認', 対象: 'F-001 / 1a2b3c4', 判定者: '名簿 甲', 判定日時: '2026-11-05 10:00', 結果: '通過', 確定の形態: '人確定', ...over });
  const onRecords = (files) => {
    r.git('checkout', '-q', '--orphan', 'records');
    r.git('rm', '-rfq', '--ignore-unmatch', '.');
    for (const [f, t] of Object.entries(files)) r.write(f, t);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'records');
    r.git('checkout', '-q', '-f', 'main');
  };
  const SPEC = /仕様 F-001: .*機能仕様承認\(G-4\)の判定記録/;
  const scene = (form) => {
    r.resetTo('base');
    r.write('src/a.txt', 'a\n');
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'feat: a\n\nSpec: F-001 / Task-1');
    if (form) onRecords({ 'records/gates/g4-f-001.md': form });
    return agg(r);
  };
  check('G-4 記録用ブランチ:ng 通過の記録が無ければ、仕様の G-4 の欠落', hit(scene(null).gaps, SPEC).length === 1);
  const ok = scene(g4Form());
  check('G-4 記録用ブランチ:ok 記録用ブランチにだけある G-4 の通過(判定者が名簿の人)は、基底への複製前でも欠落にならない', hit(ok.gaps, SPEC).length === 0, JSON.stringify(ok.gaps.filter((g) => /F-001/.test(g))));
  check('G-4 記録用ブランチ:ng 判定者が名簿にいない記録は数えない(基底の写しと同じ強さ)', hit(scene(g4Form({ 判定者: '名簿にいない人' })).gaps, SPEC).length === 1);
  check('G-4 記録用ブランチ:ng 結果が差し戻しなら数えない', hit(scene(g4Form({ 結果: '差し戻し' })).gaps, SPEC).length === 1);
  check('G-4 記録用ブランチ:ng 判定者が AI の名義の通過の記録は数えない', hit(scene(g4Form({ 判定者: 'Claude Code' })).gaps, SPEC).length === 1);
  scene(null);
  onRecords({ 'records/gates/g4-f-001.md': g4Form(), 'records/gates/g4-f-001-later.md': g4Form({ 判定者: 'Claude Code', 判定日時: '2026-11-06 10:00', 結果: '差し戻し' }) });
  check('G-4 記録用ブランチ:ok 判定者が AI の名義の後の差し戻しは、名簿の人の通過を打ち消さない', hit(agg(r).gaps, SPEC).length === 0);
  r.done();
}

finish();
