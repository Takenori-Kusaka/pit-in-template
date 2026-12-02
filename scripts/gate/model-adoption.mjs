// モデルの導入の記録を読み、標準 第3章 3.12.3 に照らして欠けを出す
// (新しいモデルを開発で使う前に試し、AI運用担当者が記名で決め、決めた日と理由を残す。IMPL-0405)。
//
// 読む記録(AI運用担当者が PR で入れる。構成を変えないため /process-change を経ない):
//   docs/model-adoption.json   { "adoptions": [ 導入の記録 ] }
//
// 機械が確かめるのは記録の欄の有無・記名が人であること・席の責任者との一致・日付の前後だけである。
// 試し方が十分か、差分の中身が妥当かは確かめない(試し方は組織が決める)。

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, isFilledValue, isRealDay, nameProblems } from './config.mjs';

export const MODEL_ADOPTION_FILE = 'docs/model-adoption.json';

const clean = (v) => String(v ?? '').trim();
const norm = (v) => clean(v).normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** 席の責任者の氏名(seats[].accountable は名簿の id か氏名) */
function accountableOf(config, role) {
  const s = (config.seats ?? []).find((x) => x.role === role);
  if (!s?.accountable) return null;
  const p = (config.people ?? []).find((x) => x.id === s.accountable || x.name === s.accountable);
  return p?.name ?? s.accountable;
}
const same = (a, b) => Boolean(norm(a)) && norm(a) === norm(b);
const humanProblems = (config, name) => (isFilledValue(name) ? nameProblems(config, clean(name), { checkRoster: false }) : ['記名がない']);

/** 導入の記録を読み、モデルごとの状態を返す */
export function modelAdoptionState(config, { root = ROOT } = {}) {
  const p = path.join(root, MODEL_ADOPTION_FILE);
  if (!fs.existsSync(p)) return { present: false, adoptions: [], problems: [], notes: [] };
  let j;
  try {
    j = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return { present: true, adoptions: [], problems: [`${MODEL_ADOPTION_FILE} を JSON として読めない(${e.message})`], notes: [] };
  }
  const list = Array.isArray(j?.adoptions) ? j.adoptions : null;
  if (!list) return { present: true, adoptions: [], problems: [`${MODEL_ADOPTION_FILE} に adoptions[] が無い`], notes: [] };
  const ops = accountableOf(config, 'ai-ops');
  const problems = [];
  const notes = [];
  const adoptions = list.map((a) => {
    const model = clean(a?.model) || '(model 未記入)';
    const why = [];
    // 試した材料の所在・試した日・現行モデルとの差分
    const baseline = clean(a?.baseline);
    if (!isFilledValue(baseline)) why.push('試した材料の所在(baseline)が無い');
    else if (!/^[a-z]+:\/\//i.test(baseline) && !fs.existsSync(path.join(root, baseline))) why.push(`試した材料の所在 ${baseline} がリポジトリに無い`);
    if (!isRealDay(a?.evaluatedAt)) why.push('試した日(evaluatedAt)が日付でない');
    if (!isFilledValue(a?.diff)) why.push('現行モデルとの差分の記録(diff)が無い');
    // AI運用担当者の記名、決めた日と理由
    if (!isFilledValue(a?.approvedBy)) why.push('導入を決めた AI運用担当者(approvedBy)が無い');
    else if (humanProblems(config, a.approvedBy).length) why.push(`記名: ${humanProblems(config, a.approvedBy)[0]}`);
    else if (ops && !same(a.approvedBy, ops)) why.push(`記名した "${clean(a.approvedBy)}" が AI運用担当者の席の責任者でない`);
    if (!isRealDay(a?.approvedAt)) why.push('決めた日(approvedAt)が日付でない');
    else if (isRealDay(a?.evaluatedAt) && a.approvedAt < a.evaluatedAt) why.push('決めた日が試した日より前');
    if (!isFilledValue(a?.reason)) why.push('決めた理由(reason)が無い');
    if (!isFilledValue(a?.change)) why.push('差し替えの変更の記録(change: PR の番号かコミット)が無い');
    // AI に採点させたときは、人の採点と比べた結果か、比べていないことを書く
    if (clean(a?.grading) === 'ai') {
      if (!isFilledValue(a?.humanComparison)) why.push('AI に採点させたが、人の採点と比べた結果か、比べていないこと(humanComparison)が無い');
      else if (/^(なし|比べていない|未実施)/.test(clean(a.humanComparison))) notes.push(`${model}: AI の採点を人の採点と比べていない。差分を導入の根拠に数えない`);
    }
    // 結果を見た後に正解を変えたときは、変える前の結果も並べる
    for (const r of Array.isArray(a?.revisedAfterResults) ? a.revisedAfterResults : []) {
      if (!isFilledValue(r?.case) || !isFilledValue(r?.beforeResult)) why.push('結果を見た後に変えた正解(revisedAfterResults[])に事例(case)か変える前の結果(beforeResult)が無い');
    }
    const approved = !why.length;
    if (why.length) problems.push(`導入の記録 ${model}: ${why.join('。')}`);
    return { model, provider: clean(a?.provider) || null, approved, why };
  });
  return { present: true, adoptions, problems, notes };
}
