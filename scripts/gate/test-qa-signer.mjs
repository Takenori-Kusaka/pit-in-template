// 品質保証の方針(層1。テンプレ11)の記名者を、体制の登録(構成 governance.qaPolicySigner)から読む検査の試験。
//
//   node scripts/gate/test-qa-signer.mjs
//
// 任意の道具の試験(標準の定めではない)。固定すること:
//   - 記名者は文書の氏名ではなく、登録された人から読む。確かめるのは、名簿の人で AI の名義でないこと、事業決裁者と同じ人か、
//     層1 を入れた変更の作成者・承認者にその人のアカウントがあるか。実際にその人が記名したかは、記名の記録の所在の先にあり読まない
//   - 登録が無い層1 は、今の未記入と同じ扱い(無効。確かめたことにしない)。層1 を置かない案件には何も出さない
//   - 旧い様式(記名・記名日の行)は、登録が無ければ旧い行を今の検査で読み、登録があれば登録から確かめる。どちらも直し方を出す
//   - 連署は所在だけを書く。連署者が AI の名義でないかは機械が確かめず、集約の「機械では確かめていない記録」へ出す
//   - 層1 が無効でも、委任の錠・権限者の照合・継続の周期は緩い側へ倒れない
// 人名は架空。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPolicy, checkAuthority, signerDisclosure } from './org-assurance.mjs';
import { policyAttribution, pullInfoOf } from './material-attribution.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : `\n       ${String(detail).slice(0, 700)}`}`);
}

const UID = { yamada: 1001, suzuki: 1002, sato: 1003 };
const acct = (login) => ({ login, id: UID[login] });
const PEOPLE = [
  { id: 'p1', name: '山田 太郎', accounts: [acct('yamada')] },
  { id: 'p2', name: '鈴木 一郎', accounts: [acct('suzuki')] },
  { id: 'p3', name: '佐藤 花子', accounts: [acct('sato')] },
  { id: 'ai1', name: 'Claude', accounts: [] },
];
const SEATS = [
  { role: 'biz-approver', name: '事業決裁者', accountable: '山田 太郎' },
  { role: 'qa-gatekeeper', name: '出荷判定者', accountable: '鈴木 一郎' },
];
const cfg = (gov = {}) => ({ configured: true, people: PEOPLE, seats: SEATS, governance: gov });

// 有効な層1(新しい様式)を、様式から起こす
const tpl = fs.readFileSync(path.join(HERE, '../../templates/11-quality-assurance-policy.md'), 'utf8').replace(/\r\n/g, '\n');
const fill = (t) =>
  t
    .replace('<全社 / 事業部 / 部門の名称。含める開発組織>', '全社')
    .replace('<顧客・社会。受託では発注者を含む>', '顧客')
    .replace(/<有 \/ 連署\(連署者の役職\) \/ 上申先とする>/g, '有')
    .replace(/^(\| 連署 \|).*$/m, '$1 なし |')
    .replace(/^(\| 全社の品質方針との関係 \|).*$/m, '$1 全社の品質マネジメントシステムなし |')
    .replace(/^(\| 権限の委譲の根拠 \|).*$/m, '$1 なし |')
    .replace(/^(\| 組織として品質を保証する対象 \|).*$/m, '$1 S1 以降の製品 |')
    .replace(/^- <例: \[R1未確認\].*$/m, '- [R1未確認] 独立した人の確認を経ていない R1 の変更')
    .replace(/^\| 法令 \| \|/m, '| 法令 | 個人情報保護法 |')
    .replace(/^(\| \(必須\)[^|]*\|)[^|]*\|[^|]*\|/gm, '$1 解除 | 事業決裁者 |')
    .replace(/^(\| (?:出荷判定者の異議を退けた受容の届け先|項目4 の段階を超える受容の届け先|停止の申し立てを退けた解除の届け先) \|) \|/gm, '$1 事業決裁者 |');
const LOC = '決裁システム 申請 QA-2026-001(対象の版 v1.0)';
const NEW = fill(tpl).replace(/^(\| 記名の記録の所在 \|).*$/m, `$1 ${LOC} |`);
const asOld = (t, signer, day = '2026-10-01') => t.replace(/^\| 記名の記録の所在 \|.*$/m, `| 記名(記名者) | ${signer} |\n| 記名日 | ${day} |`);

// 様式の前提(この試験の起点が有効な層1 であること)
{
  const p = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW });
  check('起点: 新しい様式 × 登録あり(名簿の人)は有効。氏名・日付の行は読まない', p.valid && p.format === 'new' && p.signerFrom === 'registry' && p.signer === 'p2' && p.signedAt === null && p.label === 'v1.0', JSON.stringify(p.problems));
  check('起点: 様式に氏名・日付の行が無い', !/^\| 記名(\(記名者\))? \|/m.test(tpl) && !/^\| 記名日 \|/m.test(tpl) && /^\| 記名の記録の所在 \|/m.test(tpl));
}

// (a) 記名者に AI の名義の人・実在しない指し先 → 層1 無効
{
  const ai = readPolicy(cfg({ qaPolicySigner: 'ai1' }), { text: NEW });
  check('(a) 記名者に AI の名義の人を登録 → 層1 は無効', !ai.valid && ai.problems.some((x) => /AI/.test(x)), JSON.stringify(ai.problems));
  const ghost = readPolicy(cfg({ qaPolicySigner: 'nobody' }), { text: NEW });
  check('(a) 実在しない指し先 → 層1 は無効。記名者を読めず、直し方を出す', !ghost.valid && ghost.signer === null && ghost.problems.some((x) => /governance\.qaPolicySigner/.test(x) && /\/process-change/.test(x)), JSON.stringify(ghost.problems));
  const roster = readPolicy({ ...cfg({ qaPolicySigner: 'p2' }), people: [] }, { text: NEW });
  check('(a) 名簿に居ない人(名簿が空)→ 層1 は無効(今は名簿に無くても有効だった中間の状態が消える)', !roster.valid, JSON.stringify(roster.problems));
}

// (b) 登録なし・層1 あり → 今の未記入と同じ(無効。帰属も確かめられない)
{
  const p = readPolicy(cfg(), { text: NEW });
  check('(b) 登録なし・層1 あり(新しい様式)→ 無効。記名者を体制から読めない旨と直し方', !p.valid && p.signer === null && p.problems.some((x) => /体制から読めません/.test(x) && /出荷は止まりません/.test(x)), JSON.stringify(p.problems));
  const att = policyAttribution(cfg(), p, {});
  check('(b) 登録なしの層1 は帰属を確かめられない(成立条件1 を満たさない側)', att && att.backed === false, JSON.stringify(att));
  const au = { ...p, attribution: att };
  const r = checkAuthority(cfg(), au, /停止の申し立ての解除/, '山田 太郎');
  check('(b) 帰属を確かめられない層1 は、項目4 を使わず事業決裁者の席の責任者へ戻す(緩い側へ倒れない)', r.notes.some((n) => /帰属を確かめられない層1/.test(n)) && r.role === '事業決裁者', JSON.stringify(r));
  const seat = readPolicy({ ...cfg({ qaPolicySigner: 'qa-gatekeeper' }), seats: [{ role: 'qa-gatekeeper', name: '出荷判定者', accountable: '' }, SEATS[0]] }, { text: NEW });
  check('(b) 席を指して責任者が未記入 → 未登録と同じ(無効)', !seat.valid && seat.problems.some((x) => /責任者が未記入/.test(x)), JSON.stringify(seat.problems));
}

// (c) 登録なし・層1 なし → 何も出ない
{
  const p = readPolicy(cfg(), { text: null });
  check('(c) 登録なし・層1 なし → 記名者の問い・直し方・注意を出さない', !p.present && p.notices.length === 0 && !p.problems.some((x) => /記名/.test(x)) && p.cosignUnchecked === false, JSON.stringify(p.problems));
}

// (d) 記名者が事業決裁者と同じ人 → 今と同じく開示(無効にはしない)
{
  const p = readPolicy(cfg({ qaPolicySigner: 'p1' }), { text: NEW });
  check('(d) 記名者(名簿の人)が事業決裁者の席の責任者と同じ → 有効のまま signerIsBizApprover(開示へ出る)', p.valid && p.signerIsBizApprover === true, JSON.stringify(p.problems));
  const s = readPolicy(cfg({ qaPolicySigner: 'biz-approver' }), { text: NEW });
  check('(d) 席(事業決裁者)を指す登録も同じ人 → 開示へ出る', s.valid && s.signerIsBizApprover === true);
  const other = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW });
  check('(d) 別の人なら開示に出ない', other.signerIsBizApprover === false);
}

// (e) 帰属: 登録された人のアカウントが、層1 を入れた変更の作成者・承認者にあるか
{
  const HEAD = 'a'.repeat(40);
  const pol = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW });
  const pull = (approver) => pullInfoOf({ number: 7, author: acct('yamada'), head: HEAD, reviews: [{ user: acct(approver), state: 'APPROVED', commit_id: HEAD }] });
  const ng = policyAttribution(cfg({ qaPolicySigner: 'p2' }), pol, { pull: pull('sato') });
  check('(e) 登録された人(鈴木)のアカウントが作成者にも承認者にも無い → 帰属を確かめられない(今と同じ)', ng && !ng.backed && /鈴木 一郎/.test(ng.why), JSON.stringify(ng));
  const ok = policyAttribution(cfg({ qaPolicySigner: 'p2' }), pol, { pull: pull('suzuki') });
  check('(e) 登録された人が PR の先頭を承認 → 裏づける', ok?.backed === true, JSON.stringify(ok));
  const seatPol = readPolicy(cfg({ qaPolicySigner: 'qa-gatekeeper' }), { text: NEW });
  const okSeat = policyAttribution(cfg({ qaPolicySigner: 'qa-gatekeeper' }), seatPol, { pull: pull('suzuki') });
  check('(e) 席を指す登録は、席の責任者の名義で裏づける', okSeat?.backed === true && okSeat.signer === '鈴木 一郎', JSON.stringify(okSeat));
}

// (f) 所在が空・初期の文 → 未記入(形の条件は足さない)
{
  const c = cfg({ qaPolicySigner: 'p2' });
  const blank = readPolicy(c, { text: NEW.replace(/^(\| 記名の記録の所在 \|).*$/m, '$1  |') });
  check('(f) 記名の記録の所在が空 → 未記入で無効', !blank.valid && blank.problems.some((x) => /記名の記録の所在が未記入/.test(x)), JSON.stringify(blank.problems));
  const init = readPolicy(c, { text: NEW.replace(/^(\| 記名の記録の所在 \|).*$/m, `$1 ${tpl.match(/^\| 記名の記録の所在 \| (.*) \|$/m)[1]} |`) });
  check('(f) 様式の初期の文のまま → 未記入で無効', !init.valid && init.problems.some((x) => /記名の記録の所在が未記入/.test(x)));
  const odd = readPolicy(c, { text: NEW.replace(/^(\| 記名の記録の所在 \|).*$/m, '$1 承認済み |') });
  check('(f) 形の条件は足さない: 関係のない文でも記入があれば通る(機械が確かめない範囲)', odd.valid === true);
}

// (g) 旧い様式 × 登録なし → 旧い行を今の検査で読み、直し方 1 行
{
  const c = cfg();
  const old = readPolicy(c, { text: asOld(NEW, '鈴木 一郎'), today: '2026-12-04' });
  check('(g) 旧い様式 × 登録なし → 旧い行(記名・記名日)を今のとおり読んで有効、直し方を 1 行', old.valid && old.format === 'old' && old.signerFrom === 'document' && old.signer === '鈴木 一郎' && old.signedAt === '2026-10-01' && old.notices.length === 1 && /旧い様式/.test(old.notices[0]), JSON.stringify([old.problems, old.notices]));
  check('(g) 旧い様式の版の表示は今と同じ(記名日を含む)', /記名日 2026-10-01/.test(old.label), old.label);
  const aiOld = readPolicy(c, { text: asOld(NEW, 'Claude'), today: '2026-12-04' });
  check('(g) 旧い様式の AI の名義の記名は今と同じく無効', !aiOld.valid && aiOld.problems.some((x) => /AI/.test(x)));
  const badDay = readPolicy(c, { text: asOld(NEW, '鈴木 一郎', '2027-01-01'), today: '2026-12-04' });
  check('(g) 旧い様式の記名日が判定の日より後なら今と同じく無効', !badDay.valid && badDay.problems.some((x) => /判定の日/.test(x)));
}

// (h) 旧い様式 × 登録あり → 登録から確かめる(旧い行は読まない)
{
  const c = cfg({ qaPolicySigner: 'p2' });
  const p = readPolicy(c, { text: asOld(NEW, 'Claude', '2099-01-01'), today: '2026-12-04' });
  // 登録があるとき、記名の記録の所在の記入を要する。旧い様式には所在の行が無いので、所在が未記入の扱い(旧い行が記入済みでも無効)
  check('(h) 旧い様式 × 登録あり → 所在の行が無いので所在が未記入の扱いで無効。旧い行(AI の名義・日付)は読まず、書き換える直し方を出す', !p.valid && p.signer === 'p2' && p.signerFrom === 'registry' && p.problems.some((x) => /記名の記録の所在の行がありません/.test(x) && /書き換えてください/.test(x)) && !p.problems.some((x) => /AI の名義|日付|判定の日/.test(x)), JSON.stringify([p.problems, p.notices]));
  const ai = readPolicy(cfg({ qaPolicySigner: 'ai1' }), { text: asOld(NEW, '鈴木 一郎'), today: '2026-12-04' });
  check('(h) 旧い行が別人でも、登録が AI の名義なら無効', !ai.valid && ai.problems.some((x) => /AI/.test(x)));
}

// (i) 連署: 所在だけ。AI の名義は見分けられず、「機械では確かめていない」へ載せる
{
  const c = cfg({ qaPolicySigner: 'p2' });
  const withCosign = (v) => NEW.replace(/^(\| 記名者の権限\(ア\)[^|]*\|).*$/m, '$1 連署(副社長) |').replace(/^(\| 連署 \|).*$/m, `$1 ${v} |`);
  const p = readPolicy(c, { text: withCosign('決裁システム 申請 QA-2026-002') });
  check('(i) 連署で権限を補う層1 は有効のまま cosignUnchecked(名は下げず、確かめていない記録へ)', p.valid && p.cosignUnchecked === true, JSON.stringify(p.problems));
  const ai = readPolicy(c, { text: withCosign('Claude') });
  check('(i) 連署の名義が AI でも機械は見分けられない(有効のまま。確かめていない側へ載る)', ai.valid && ai.cosignUnchecked === true);
  const none = readPolicy(c, { text: withCosign('なし') });
  check('(i) 連署で補うのに連署の所在が無ければ無効', !none.valid && none.problems.some((x) => /連署の記録の所在が無い/.test(x)), JSON.stringify(none.problems));
  const plain = readPolicy(c, { text: NEW });
  check('(i) 連署を使わない層1 には出さない', plain.cosignUnchecked === false);
  const src = fs.readFileSync(path.join(HERE, 'aggregate-evidence.mjs'), 'utf8');
  check('(i) 集約が cosignUnchecked を「機械では確かめていない記録」(recordUnverifiable)へ載せる配線', /recPolicy\.cosignUnchecked\) recordUnverifiable\.push/.test(src));
}

// (j) 層1 が無効のとき、錠・周期・権限者の照合が緩い側へ倒れない
{
  const LOCKED = (t) => t.replace(/^(\| \(必須\)AI の利用の拡大[^|]*\|)[^|]*\|/m, '$1 認めない |');
  const reg = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: LOCKED(NEW) });
  const unreg = readPolicy(cfg(), { text: LOCKED(NEW) });
  check('(j) 登録なしで層1 が無効でも、委任の錠は外れない(有効のときと同じ)', reg.delegationLock.locked === true && unreg.valid === false && unreg.delegationLock.locked === true, JSON.stringify(unreg.delegationLock));
  check('(j) 登録なしでも継続の周期(自律の引き下げの入力)は同じに読む', JSON.stringify(reg.cycle) === JSON.stringify(unreg.cycle));
  check('(j) 項目4 の行は同じに読む(権限者の照合は帰属で事業決裁者へ戻る側にだけ倒れる)', JSON.stringify(reg.authority) === JSON.stringify(unreg.authority));
}

// 組み合わせの全部(登録 有/無 × 様式 新/旧/混在 × 所在 記入/空 × 旧い行 記入/空)。
// どの組み合わせでも、「登録なし・記名なし・所在なし」と「登録あり・所在なし」は有効にならない
{
  const OLDROWS = (signer, day) => `| 記名(記名者) | ${signer} |\n| 記名日 | ${day} |`;
  const cases = [];
  for (const reg of [true, false]) {
    const c = reg ? cfg({ qaPolicySigner: 'p2' }) : cfg();
    for (const loc of [true, false]) cases.push({ reg, fmt: '新', loc, old: null, c, text: loc ? NEW : NEW.replace(/^\| 記名の記録の所在 \|.*$/m, '| 記名の記録の所在 | |'), valid: reg && loc });
    for (const old of [true, false]) cases.push({ reg, fmt: '旧', loc: null, old, c, text: NEW.replace(/^\| 記名の記録の所在 \|.*$/m, old ? OLDROWS('鈴木 一郎', '2026-10-01') : OLDROWS('', '')), valid: !reg && old });
    for (const loc of [true, false]) for (const old of [true, false]) {
      const t = NEW.replace(/^\| 記名の記録の所在 \|.*$/m, `| 記名の記録の所在 | ${loc ? LOC : ''} |\n${old ? OLDROWS('鈴木 一郎', '2026-10-01') : OLDROWS('', '')}`);
      cases.push({ reg, fmt: '混在', loc, old, c, text: t, valid: reg && loc });
    }
  }
  for (const k of cases) {
    const p = readPolicy(k.c, { text: k.text, today: '2026-12-04' });
    check(`組み合わせ: 登録${k.reg ? '有' : '無'} × 様式${k.fmt} × 所在${k.loc === null ? '(行なし)' : k.loc ? '記入' : '空'} × 旧い行${k.old === null ? '(行なし)' : k.old ? '記入' : '空'} → ${k.valid ? '有効' : '無効'}`, p.valid === k.valid, JSON.stringify(p.problems));
  }
  const bad = cases.filter((k) => (!k.reg && !k.old && !k.loc) || (k.reg && !k.loc)).filter((k) => readPolicy(k.c, { text: k.text, today: '2026-12-04' }).valid);
  check('不変条件: 登録なし・記名なし・所在なし、登録あり・所在なし は、新旧のどの組み合わせでも有効にならない', bad.length === 0, bad.map((k) => k.fmt).join(','));
  const same = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW.replace(/^(\| 記名の記録の所在 \|.*)$/m, `$1\n${OLDROWS('Claude', '2099-01-01')}`), today: '2026-12-04' });
  check('混在 × 登録あり × 所在記入: 旧い行(AI の名義・未来の日付)を読まずに有効で、消すよう 1 行出す', same.valid && same.notices.some((x) => /旧い行/.test(x)), JSON.stringify([same.problems, same.notices]));
  // 連署: 連署の記録の所在が空なら、連署で権限を補ったことにならない(権限が補われない扱い=無効)
  const noLoc = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW.replace(/^(\| 記名者の権限\(ア\)[^|]*\|).*$/m, '$1 連署(副社長) |').replace(/^(\| 連署 \|).*$/m, '$1 |') });
  check('連署: 連署で権限を補うのに連署の記録の所在が空なら、補っていない扱い(無効)', !noLoc.valid && noLoc.problems.some((x) => /連署の記録の所在が無い/.test(x)), JSON.stringify(noLoc.problems));
}

// F3: 「記名者は体制の登録から確かめた」は、確かめたときだけ出す
{
  const ok = readPolicy(cfg({ qaPolicySigner: 'p2' }), { text: NEW });
  const none = readPolicy(cfg(), { text: NEW });
  const ai = readPolicy(cfg({ qaPolicySigner: 'ai1' }), { text: NEW });
  const ghost = readPolicy(cfg({ qaPolicySigner: 'nobody' }), { text: NEW });
  check('F3: 登録を確かめたとき(別の名簿の人)だけ signerVerified', ok.signerVerified === true && none.signerVerified === false && ai.signerVerified === false && ghost.signerVerified === false, JSON.stringify([ok.signerVerified, none.signerVerified, ai.signerVerified, ghost.signerVerified]));
  check('F3: 確かめたときの表示は「確かめた」', /体制の登録から確かめた/.test(signerDisclosure(ok)) && !/確かめていない/.test(signerDisclosure(ok)));
  for (const [n, p] of [['登録なし', none], ['AI の名義の登録', ai], ['実在しない指し先', ghost]]) check(`F3: ${n}の表示は「確かめた」と出さず「確かめていない」と出す`, /体制の登録から確かめていない/.test(signerDisclosure(p)) && !/登録から確かめた/.test(signerDisclosure(p)), signerDisclosure(p));
  const src = fs.readFileSync(path.join(HERE, 'aggregate-evidence.mjs'), 'utf8');
  check('F3: 保証の開示(集約)の同じ表示も signerVerified を条件にする(確かめていないときは「確かめていない」)', /signerVerified \? '。記名者は体制の登録から確かめた/.test(src) && /'。記名者は体制の登録から確かめていない/.test(src));
}

console.log(`\n品質方針の記名者(体制の登録)の試験: ${total - failures}/${total} 件が通りました`);
if (failures) {
  console.error(`${failures} 件が失敗しました`);
  process.exit(1);
}
