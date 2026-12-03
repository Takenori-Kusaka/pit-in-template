// 判定記録の読み取り(出荷の証跡の集約。process-compass #355 / 束 B20)。純関数である。git も gh も呼ばない。
//   IMPL-0638 暫定任命の期間中の判定の併記(第3章 3.4.1)。併記を置けない判定は未達として表示する
//

const nf = (s) => String(s ?? '').normalize('NFKC');

/** 表の行「| 欄 | 値 |」の値を返す。欄名は前方一致。無ければ null */
function cellOf(text, key) {
  const m = String(text ?? '').match(new RegExp(`^\\|\\s*\\**${key}[^|]*\\**\\s*\\|\\s*(.*?)\\s*\\|\\s*$`, 'm'));
  return m ? m[1].trim() : null;
}

/** 表の行「| 欄 | 値 |」の値を返す。欄名は完全一致(前置きの語が同じ別の欄に当たらない)。無ければ null */
function exactCellOf(text, key) {
  const m = String(text ?? '').match(new RegExp(`^\\|\\s*\\**${key}\\**\\s*\\|\\s*(.*?)\\s*\\|\\s*$`, 'm'));
  return m ? m[1].trim() : null;
}

const rowsOfTable = (lines, from) => {
  const rows = [];
  let i = from;
  while (i < lines.length && !lines[i].trim().startsWith('|')) i++;
  for (; i < lines.length && lines[i].trim().startsWith('|'); i++) {
    const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^[-: ]*$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1);
};

/**
 * D-0 節9 の「暫定任命の期間」の表を読む。期間は「YYYY-MM-DD〜YYYY-MM-DD」。読めない行は unreadable に行の役割を入れる。
 * 空の行と様式の例(< で始まる)は読み飛ばす。
 */
export function provisionalPeriods(d0Text) {
  const lines = String(d0Text ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => /暫定任命の期間/.test(l) && !l.trim().startsWith('|'));
  const rows = [];
  const unreadable = [];
  if (at < 0) return { rows, unreadable };
  for (const c of rowsOfTable(lines, at + 1)) {
    const [role, subject, period] = [nf(c[0]), nf(c[1]), nf(c[2])];
    if (!role || role.startsWith('<')) continue;
    const m = period.match(/(\d{4}-\d{2}-\d{2})\s*(?:〜|~|から|--?)\s*(\d{4}-\d{2}-\d{2})/);
    if (!m || m[1] > m[2]) {
      unreadable.push(role);
      continue;
    }
    rows.push({ role, subject, from: m[1], to: m[2] });
  }
  return { rows, unreadable };
}

/** D-0 節9 の代行者の表から、役割ごとの代行者(後継候補)の名を返す */
function deputiesOf(d0Text, role) {
  const lines = String(d0Text ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => /^\|\s*役割\s*\|\s*代行者/.test(l));
  if (at < 0) return [];
  const out = [];
  for (const c of rowsOfTable(lines, at)) {
    if (nf(c[0]) === role && c[1] && !c[1].startsWith('<')) out.push(...nf(c[1]).split(/[、,/・]/).map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

/**
 * 暫定任命の期間中の判定の併記(第3章 3.4.1。IMPL-0638)。
 *   records: [{ file, gate, judge, judgedAt, coSign }](coSign は判定記録の「確認済みの者の併記」)
 *   resolve(name) → 名簿の人の識別子 / null。isAi(name) → AI の名義か。holderOf(role) → 席の責任者の識別子 / null
 *   roleOfGate(gate) → その判定を担う席の名の候補(D-0 の役割の欄と比べる)
 * 対象: 期間の行の役割の席を担うゲートの判定で、判定日が期間内、判定者が期間の行の対象(責任者なら席の責任者、代理者なら代行者の欄の者)。
 * G-6 は対象にしない(第3章「席の責任者でない確認者の力量」が別の扱いを定める)。
 * 併記が無い・名簿の人でない・AI の名義・判定者本人の判定は unmet。期間か対象の人を読めない行は unconfirmed(未達にしない)。
 */
export function provisionalGaps({ d0Text, records, resolve, isAi, holderOf, roleOfGate }) {
  const { rows, unreadable } = provisionalPeriods(d0Text);
  const unmet = [];
  const unconfirmed = unreadable.map((r) => `${r}: 暫定任命の期間が日付として読めない`);
  let checked = 0;
  for (const row of rows) {
    const subjects = /代理者/.test(row.subject)
      ? deputiesOf(d0Text, row.role).map((n) => resolve(n)).filter(Boolean)
      : [holderOf(row.role)].filter(Boolean);
    if (!subjects.length) {
      unconfirmed.push(`${row.role}: 暫定任命の対象の人を特定できない`);
      continue;
    }
    for (const r of records ?? []) {
      if (/G-?6/.test(nf(r.gate))) continue;
      if (!roleOfGate(nf(r.gate)).includes(row.role)) continue;
      const day = nf(r.judgedAt).slice(0, 10);
      if (!(day >= row.from && day <= row.to)) continue;
      const judgeId = resolve(r.judge);
      if (!judgeId || !subjects.includes(judgeId)) continue;
      checked += 1;
      const co = nf(r.coSign).trim();
      let why = null;
      if (!co || co.startsWith('<') || /^(なし|無し|-|—|該当なし)/.test(co)) why = '確認済みの者の併記が無い';
      else if (isAi(co)) why = '併記が AI の名義';
      else if (!resolve(co)) why = '併記が名簿の人でない';
      else if (resolve(co) === judgeId) why = '併記が判定者本人';
      if (why) unmet.push({ file: r.file, role: row.role, why, inRange: r.inRange !== false });
    }
  }
  return { unmet, unconfirmed, checked };
}

/** 未達の表示の文(項目1)。CL1 以上と規制業は範囲の中の未達で出荷を止める(IMPL-0738) */
export function provisionalUnmetText(res) {
  if (!res.unmet.length && !res.unconfirmed.length && !res.checked) return null;
  const head = `暫定任命の期間中の判定(第3章 3.4.1): 対象 ${res.checked} 件のうち未達 ${res.unmet.length} 件(CL1 以上と規制業は、出荷の範囲の中の未達で出荷を止める)`;
  const list = res.unmet.map((u) => `${u.file}(${u.role}: ${u.why})`).join('、');
  const un = res.unconfirmed.length ? `。確認できない: ${res.unconfirmed.join(' / ')}` : '';
  return `${head}${list ? `: ${list}` : ''}${un}`;
}

/** 出荷を止める併記の未達(IMPL-0738)。出荷の範囲の中の判定だけを、集約の欠落へ渡す形にする */
export function cosignShipEntries(unmet) {
  return (unmet ?? []).filter((u) => u.inRange).map((u) => ({
    gate: 'provisional-cosign',
    label: `暫定任命の判定の併記(${u.file})`,
    reason: `${u.role}: ${u.why}`,
    howToResolve: ['確認済みの者の併記を置いた判定記録を起こし直す(第3章 3.4.1)'],
  }));
}
