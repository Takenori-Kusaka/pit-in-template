// 到達の見込みの算定(next.mjs の reachForecast。任意の道具)の試験。GitHub へ問い合わせません。リポジトリの状態を変えません。
//   node scripts/gate/test-reach-forecast-record.mjs

import { DEFAULT_DONE_CONDITION } from './brief-estimates.mjs';
import { completionThroughput, reachForecast } from './next.mjs';

let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'NG  '} ${name}${ok || !detail ? '' : ' ' + String(detail)}`);
}

// ---- 到達の見込みの算定(純粋関数。任意の道具。GitHub を読む部分は確かめていない) ----
{
  const D = DEFAULT_DONE_CONDITION;
  const thr = (counts) => ({ computable: true, n: counts.length, min: Math.min(...counts), max: Math.max(...counts), periods: counts.map((c) => ({ completed: c })) });
  const ngCond = completionThroughput({ doneCondition: '別の文', units: [], today: '2026-11-18', periodDays: 14, windowMonths: 2 });
  check('完了の条件が既定の文と違う案件(完了スループットの集計 で算定できない)は、算定できない組', reachForecast({ throughput: ngCond, remainingUnits: 5, remainingPeriods: 9 }).klass === '算定できない');
  check('窓の中の単位期間が 3 つに満たなければ算定できない', reachForecast({ throughput: thr([2, 3]), remainingUnits: 5, remainingPeriods: 9 }).klass === '算定できない');
  check('入力の無い組(比べる残りの期間なし)は算定できない。端は出す', (() => { const r = reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: 8 }); return r.klass === '算定できない' && r.slow === 4 && r.fast === 2; })());
  check('未完了の SC-M の個数を読めなければ算定できない', reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: null, remainingPeriods: 5 }).klass === '算定できない');
  check('未完了の SC-M が 0 件(SC-M なし)は対象外', reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: 0, remainingPeriods: 5 }).klass === '対象外');
  // 未完了 8 件、スループット 最小 2・最大 4 → 遅い側 4 期・速い側 2 期
  check('甲: 遅い側の端でも残りに収まる(残り 4 期)', reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: 8, remainingPeriods: 4 }).klass === '甲');
  check('乙: 遅い側は超え、速い側は収まる(残り 3 期)', reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: 8, remainingPeriods: 3 }).klass === '乙');
  check('丙: 速い側でも残りを超える(残り 1 期)', reachForecast({ throughput: thr([2, 3, 4]), remainingUnits: 8, remainingPeriods: 1 }).klass === '丙');
  check('完了 0 の期がある窓は遅い側が果てしなく、甲にならない(乙。速い側は収まる)', (() => { const r = reachForecast({ throughput: thr([0, 3, 4]), remainingUnits: 8, remainingPeriods: 3 }); return r.klass === '乙' && r.slow === null; })());
  check('全期が完了 0 なら丙', reachForecast({ throughput: thr([0, 0, 0]), remainingUnits: 8, remainingPeriods: 99 }).klass === '丙');
}
console.log('');
if (failures) {
  console.error(`test-reach-forecast-record: ${failures}/${checks} 件が失敗`);
  process.exit(1);
}
console.log(`test-reach-forecast-record: ${checks} 件すべて通過`);
