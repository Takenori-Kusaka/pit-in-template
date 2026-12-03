// 意見の応答の揃いの確認の見本(IMPL-0214)と、意見を聞く担当の導出(IMPL-0217)。
//
// この検査は実装の例である。ほかの方法で確かめてもかまわない。標準 3.10 が求めるのは、意見を聞く担当(この見本では「必須応答の者」と呼ぶ)の記名の応答が揃うまで判定へ進まないこと、R1 の応答が揃うまで進まないこと、AI の名義を応答に数えないことだけである。
// 期間の長さ・判定資料の形・通知の時点は標準の定めではなく、この見本は持たない。会社の決まりがあればそれに従う。
//
// 運び手は Issue の様式 .github/ISSUE_TEMPLATE/pre-review.yml で起票した Issue である。ラベルには頼らず、様式の欄の見出しで上程を見つける。
// 機械が決めるのは、記録と上程の結び付け・欄の有無・応答の宣言行の揃いだけである。内容の確定・意見の採否・措置(代理の指名)・判定へ進めてよいかは人が行う。AI の担い手のコメントは、意見にも応答にも数えない。
// 止める検査は下位命令 responded が持ち、既定で必須にしない(必須にするかは採用者がブランチ保護で決める)。
//
//   - 対象 種別が B-1〜B-4 と工程ゲートの Issue を対象にし、標準変更を外す
//   - 0217 判定資料の所在が PR を指すとき、その変更ファイルに当たる CODEOWNERS の行の所有者を、意見を聞く担当として導出し、検査の出力に出す。
//          ロール・依存関係・設定の種別などから導く担当は導出しない(人が確かめる)
//   - 0214 下位命令 responded: 判定の記録(docs/gates/*.md)を基底ブランチへ入れる PR で、結べた上程の応答の宣言行の揃いを確かめる。R1 の上程は指名レビュアの全員、
//          意見を聞く担当を導出できる上程は担当の全員。上程と結べない PR は失敗にせず「確かめていない」。応答の中身とブランチ保護の回避は確かめない
//
// 日付・時刻は引数で渡し、時計を読まない。GitHub への読み取りは差し替えられる(fetchIssues など)。この道具は GitHub へ書かない。
//
// 使い方: node scripts/gate/pre-review.mjs responded --pr N [--offset-minutes 540]
//   環境変数: GITHUB_REPOSITORY, GH_TOKEN

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, loadConfig, aiAccountCheck, dedicatedSeatOf, CODEOWNERS_PLACES } from './config.mjs';
import { dayOf, isRealDate, DEFAULT_OFFSET_MINUTES } from './business-days.mjs';
import { ghCli, json } from './review-queue.mjs';
import { parseCodeowners, codeownersMatch } from './roster-ids.mjs';

/** Issue の様式の欄の見出し(pre-review.yml の label と一致させる) */
export const FIELDS = {
  kind: '種別',
  gate: '工程ゲート',
  risk: 'リスク区分',
  author: '起案者',
  reviewers: '指名レビュア',
  material: '判定資料の所在',
};

const norm = (s) => String(s ?? '').normalize('NFKC').trim();

/** Issue の様式で起票された本文(### 見出し + 値)を欄ごとに読む。「_No response_」は空 */
export function parseIssueForm(body) {
  const out = {};
  const parts = String(body ?? '').replace(/\r\n/g, '\n').split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const label = norm(nl < 0 ? part : part.slice(0, nl));
    const value = nl < 0 ? '' : part.slice(nl + 1).trim();
    out[label] = /^_?No response_?$/i.test(value) ? '' : value;
  }
  return out;
}

/** 様式で起票された上程の本文か。ラベルに頼らず、様式の必須の欄の見出し(種別・指名レビュア)の有無で見る */
export function isProposalForm(body) {
  const f = parseIssueForm(body);
  return FIELDS.kind in f && FIELDS.reviewers in f;
}

/** 記名(@login)を読む。電子メールの `@ドメイン` と、チームの `@組織/名前` は login に数えない */
const rawLoginTokens = (text) => [...String(text ?? '').matchAll(/(?<![A-Za-z0-9._%+-])@([A-Za-z0-9_-]+)(?![A-Za-z0-9_-]|\/)/g)].map((m) => m[1]);
/** GitHub の login は英数字とハイフンだけ(先頭は英数字、39 文字まで)。成り立たない綴り(`bob_x` など)は login と読まない */
const isLogin = (t) => /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(t);
const loginsOf = (text) => rawLoginTokens(text).filter(isLogin);
const badLoginsOf = (text) => rawLoginTokens(text).filter((t) => !isLogin(t));

/** 起票者の GitHub 上の関係のうち、機械が対象にするもの(公開リポジトリで外部の者の起票を対象にしない) */
export const TRUSTED_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const uniq = (list) => [...new Map(list.map((l) => [l.toLowerCase(), l])).values()];

/**
 * 意見を集める上程の対象の選び方(IMPL-0571)。
 * 戻り値: { target: 'proposal'|'gate'|null, reason }。標準変更(3.7.4)は対象外。読めない種別は対象にせず理由に書く
 */
export function targetOf(fields) {
  const kind = norm(fields[FIELDS.kind]);
  if (/^B-[1-4](\D|$)/.test(kind)) return { target: 'proposal', reason: null };
  if (kind.startsWith('工程ゲート')) return { target: 'gate', reason: null };
  if (kind.startsWith('標準変更')) return { target: null, reason: '標準変更(3.7.4)は事前承認済みの経路のため、意見を集める見本の対象にしない' };
  return { target: null, reason: `種別「${kind || '(空)'}」を読めない(B-1〜B-4・工程ゲート・標準変更のいずれか)` };
}

/** リスク区分の欄から R1〜R3 を読む。読めなければ null */
export function riskOf(fields) {
  const m = /^R([1-3])/.exec(norm(fields[FIELDS.risk]));
  return m ? `R${m[1]}` : null;
}

/** 担い手(AI)のアカウントか。bot・AI を示す語・専用と申告した担い手のアカウントのいずれか */
export function isAiActor(config, c) {
  if (aiAccountCheck(config ?? {}, c.login ?? '', Boolean(c.bot)).reason) return true;
  return Boolean(dedicatedSeatOf(config ?? {}, { login: c.login, id: c.userId ?? null }));
}

const OPINION_LABELS = ['賛否', '理由', '代替案または充足条件'];

/** 意見のコメントか(欄の見出し「賛否:」の行がある)。欄の値を読む。値は見出しから次の見出しの前まで */
export function parseOpinion(body) {
  const text = String(body ?? '').replace(/\r\n/g, '\n');
  if (!/^\s*賛否\s*[:：]/m.test(text)) return null;
  const out = {};
  const re = new RegExp(`^\\s*(${OPINION_LABELS.join('|')})\\s*[:：]`, 'gm');
  const hits = [...text.matchAll(re)];
  hits.forEach((m, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].index : text.length;
    out[m[1]] = text.slice(m.index + m[0].length, end).trim();
  });
  return { stance: out['賛否'] ?? '', reason: out['理由'] ?? '', alt: out['代替案または充足条件'] ?? '' };
}

/** 起案者の応答の宣言行 `応答: <意見のコメントの URL>` が結ぶ意見のコメントの id  の集合 */
export function respondedIds(comments, author, config) {
  const ids = new Set();
  for (const c of comments) {
    if (!author || c.login?.toLowerCase() !== author.toLowerCase() || isAiActor(config, c)) continue;
    for (const m of String(c.body ?? '').matchAll(/^\s*応答\s*[:：]\s*(\S+)/gm)) {
      const id = /issuecomment-(\d+)/.exec(m[1]);
      if (id) ids.add(Number(id[1]));
    }
  }
  return ids;
}

/** 判定資料の所在が指す PR の番号(`.../pull/N` の URL か `PR #N`)。指していなければ null */
export function materialPrOf(text, repo = null) {
  return prRefOf(text, repo).number;
}

/** 所在の PR の読み。{ number, foreign }。スキームの有無に依らず owner/repo を照らす(スキームの無い github.com/o/r/pull/N も同じ)。URL の owner/repo が repo と違えば number は null で foreign に URL を入れる(repo を渡さないときは照らさない) */
export function prRefOf(text, repo = null) {
  const t = norm(text);
  const u = /(?:https?:\/\/)?(?:[^/\s]+\/)?([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?!\d)/i.exec(t);
  if (u) {
    if (repo && `${u[1]}/${u[2]}`.toLowerCase() !== String(repo).toLowerCase()) return { number: null, foreign: u[0] };
    return { number: Number(u[3]), foreign: null };
  }
  const m = /\/pull\/(\d+)(?!\d)/.exec(t) ?? /(?:^|[^A-Za-z])PR\s*#\s*(\d+)(?!\d)/i.exec(t);
  return { number: m ? Number(m[1]) : null, foreign: null };
}

/**
 * 変更ファイルに当たる CODEOWNERS の行の所有者(IMPL-0217)。GitHub と同じく、ファイルごとに最後に当たった行の所有者を使う。
 * logins: 個人の login(重複なし)、teams: チーム(個人に解決できない)、emails: 電子メールの所有者(個人の login に解決できない)、
 * unowned: どの行にも当たらないファイルと、最後に当たった行に所有者がないファイル(GitHub では所有者なし)
 */
export function requiredOwners(codeownersText, files) {
  const rows = parseCodeowners(codeownersText);
  const logins = new Map();
  const teams = new Set();
  const unowned = [];
  const emails = new Set();
  for (const f of files ?? []) {
    const hit = rows.filter((r) => codeownersMatch(r.pattern, f)).at(-1);
    if (!hit || !hit.owners.length) {
      unowned.push(f);
      continue;
    }
    for (const o of hit.owners) {
      const m = /^@([^/\s]+)(\/.+)?$/.exec(o);
      if (!m) {
        if (/^[^@\s]+@[^@\s]+$/.test(o)) emails.add(o);
        continue;
      }
      if (m[2]) teams.add(o);
      else if (isLogin(m[1]) && !/^OWNER$/i.test(m[1])) logins.set(m[1].toLowerCase(), m[1]);
    }
  }
  return { logins: [...logins.values()], teams: [...teams], emails: [...emails], unowned };
}

/** Issue 1件の上程の状態を読む(純関数) */
export function readProposal(issue, { config, repo = null }) {
  const fields = parseIssueForm(issue.body);
  const t = targetOf(fields);
  const risk = riskOf(fields);
  const out = { number: issue.number, fields, ...t, risk, problems: [], cautions: [] };
  const ref = prRefOf(fields[FIELDS.material], repo);
  out.materialPr = ref.number;
  if (!t.target) return out;
  if (issue.association !== undefined && !TRUSTED_ASSOCIATIONS.includes(issue.association)) {
    return { ...out, target: null, reason: `起票者の関係(${issue.association || '不明'})が OWNER・MEMBER・COLLABORATOR ではないため、対象にしない(外部の者の起票を上程に数えない)` };
  }
  if (ref.foreign) out.cautions.push(`判定資料の所在が別のリポジトリの PR(${ref.foreign})を指すため、変更ファイルを読まず、必須応答を導出しない(別のリポジトリの同じ番号の PR と取り違えない)`);
  if (!risk) out.problems.push('リスク区分を読めない(R1〜R3)');
  if (t.target === 'gate' && !/^G-[1-8]$/.test(norm(fields[FIELDS.gate]))) out.problems.push('工程ゲートの欄を読めない(G-1〜G-8)');
  for (const f of [FIELDS.author, FIELDS.reviewers]) {
    const bad = badLoginsOf(fields[f]);
    if (bad.length) out.cautions.push(`${f}の欄に login として成り立たない綴り(${bad.map((b) => '@' + b).join('・')})がある(login は英数字とハイフンだけ)。読まずに外す`);
  }
  out.author = loginsOf(fields[FIELDS.author])[0] ?? null;
  if (!out.author) out.problems.push('起案者を読めない(欄に @login を書く)');
  const named = uniq(loginsOf(fields[FIELDS.reviewers]));
  out.aiReviewers = named.filter((l) => isAiActor(config, { login: l }));
  out.reviewers = named.filter((l) => !out.aiReviewers.includes(l));
  if (!out.reviewers.length) out.problems.push('指名レビュアを読めない(@login)');
  const humans = (issue.comments ?? []).filter((c) => !isAiActor(config, c));
  out.opinions = humans
    .map((c) => ({ c, op: parseOpinion(c.body) }))
    .filter((x) => x.op && x.c.login?.toLowerCase() !== out.author?.toLowerCase())
    .map((x) => ({ id: x.c.id, login: x.c.login, at: x.c.at, ...x.op }));
  out.answeredIds = respondedIds(humans, out.author, config);
  return out;
}

const mention = (l) => `@${l}`;

/** 上程のゲートの語。工程ゲートは欄の G-n、B-1〜B-4 は B-n。読めなければ null */
export function gateTokenOf(p) {
  if (p.target === 'gate') {
    const g = norm(p.fields[FIELDS.gate]);
    return /^G-[1-8]$/.test(g) ? g : null;
  }
  const m = /^(B-[1-4])(\D|$)/.exec(norm(p.fields[FIELDS.kind]));
  return m ? m[1] : null;
}

/** 必須応答(CODEOWNERS の行の所有者。起案者と AI の名義を除く)。導出できなければ { logins: null, why } */
export function requiredLoginsOf(p, { prFiles = {}, codeownersText = null, config }) {
  if (!p.materialPr) return { logins: null, why: '判定資料の所在が PR を指さない' };
  const files = prFiles?.[p.materialPr];
  if (!Array.isArray(files)) return { logins: null, why: `PR #${p.materialPr} の変更ファイルを読めない` };
  if (codeownersText === null || codeownersText === undefined) return { logins: null, why: 'CODEOWNERS が既定ブランチに無い' };
  const own = requiredOwners(codeownersText, files);
  const authorKey = p.author?.toLowerCase();
  return { logins: own.logins.filter((l) => l.toLowerCase() !== authorKey && !isAiActor(config, { login: l })), own, files, why: null };
}

/** 応答した者(賛否の欄が書かれた意見のある者。AI の担い手を除く)の login(小文字)。cutoffDay を渡すと、その日までの意見に限る */
export function respondedUpTo(p, cutoffDay = null, offsetMinutes = DEFAULT_OFFSET_MINUTES) {
  return new Set(
    p.opinions
      .filter((o) => o.stance && (cutoffDay === null || (dayOf(o.at, offsetMinutes) ?? '9999') <= cutoffDay))
      .map((o) => o.login.toLowerCase()),
  );
}

// ---- 判定の記録と上程の結び付け(IMPL-0214) ----

/**
 * 判定の記録(様式 04 の冒頭の表)を読む。{ gate, target, day, time }。読めない欄は null。
 * ゲートは G-1〜G-8・SG・B-1〜B-4 の語、対象は欄の文字列、判定日時は YYYY-MM-DD(HH:MM)で、実在する日付に限る
 */
export function parseGateRecord(text) {
  const rows = {};
  for (const line of String(text ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = /^\|\s*([^|]+?)\s*\|\s*(.*?)\s*\|\s*$/.exec(line);
    if (m && !(norm(m[1]) in rows)) rows[norm(m[1])] = norm(m[2]);
  }
  const gate = /^(G-[1-8]|SG|B-[1-4])(?![0-9A-Za-z])/.exec(rows['ゲート'] ?? '')?.[1] ?? null;
  const when = /^(\d{4}-\d{2}-\d{2})(?:[ T]+(\d{2}:\d{2}))?/.exec(rows['判定日時'] ?? '');
  const day = when && isRealDate(when[1]) ? when[1] : null;
  return { gate, target: rows['対象'] ?? null, day, time: day ? (when[2] ?? null) : null };
}

/**
 * 判定の記録を上程に結ぶ。結ぶ条件(決定可能): 記録のゲートが上程のゲートの語に等しく、記録の対象の欄の `#番号` が
 * 上程の Issue の番号か判定資料の所在の PR の番号に等しい。ちょうど1件に結べたときだけ結ぶ(0件・2件以上は結ばない)
 */
export function bindRecord(rec, proposals) {
  if (!rec.gate || !rec.target) return null;
  const refs = [...String(rec.target).matchAll(/#\s*(\d+)(?!\d)/g)].map((m) => Number(m[1]));
  const hits = proposals.filter((p) => gateTokenOf(p) === rec.gate && refs.some((n) => n === p.number || n === p.materialPr));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 応答の揃いの検査(IMPL-0214)。判定の記録を基底ブランチへ入れる PR の記録ファイルごとに、結べた上程の宣言行を照らす。
 * 範囲: R1 の上程は指名レビュアの全員、必須応答を導出できる上程は担当の全員。
 * 結べた上程ごとに、導出した意見を聞く担当を出力の行に出す(起案者が判定の前に見られるように)。
 * 上程と結べない記録は失敗にせず「確かめていない」。応答の中身・ブランチ保護の回避は確かめない。
 * 戻り値: { status: 'fail'|'pass'|'out'|'unverified', lines }
 */
export function respondedCheck({ records, issues, config, repo = null, prFiles = {}, codeownersText = null, offsetMinutes = DEFAULT_OFFSET_MINUTES, listUnreadable = null }) {
  const proposals = issues.map((i) => readProposal(i, { config, repo })).filter((p) => p.target && !p.problems.length);
  const lines = [];
  const seen = new Set();
  const flagged = [];
  // 確かめていない行(注記の対象)。合格の行の「応答の中身は確かめていない」は含めない
  const unv = (line) => {
    seen.add('unverified');
    lines.push(line);
    flagged.push(line);
  };
  // 変更ファイルの一覧そのものを読めない: 記録の有無を言えないので「記録を含まない」とは表示せず、注記の対象にする
  if (listUnreadable) {
    const line = `確かめていない(変更ファイルを読めない): PR の変更ファイルの一覧を読めないため、判定の記録(docs/gates/*.md)の有無を確かめていない(${listUnreadable})`;
    return { status: 'unverified', lines: [line], flagged: [line], noRecords: false };
  }
  // 一覧を読めて、記録のパスが1つも無いときだけ「記録を含まない PR」
  if (!records.length) return { status: 'unverified', lines: ['確かめていない(記録を含まない PR): 判定の記録(docs/gates/*.md)を含まない PR のため、この検査の対象ではない'], flagged: [], noRecords: true };
  for (const r of records) {
    if (r.text === null || r.text === undefined) {
      unv(`${r.path}: 記録を読めない(${r.why ?? '内容の取得に失敗'})。確かめていない`);
      continue;
    }
    const rec = parseGateRecord(r.text);
    const p = bindRecord(rec, proposals);
    if (!p) {
      unv(`${r.path}: 事前レビューの上程と結べない(ゲート ${rec.gate ?? '(読めない)'}・対象 ${rec.target ?? '(読めない)'}。結ぶのは、ゲートの語の一致と、対象の欄の #番号が上程か判定資料の PR の番号に等しいこと)。確かめていない`);
      continue;
    }
    const req = requiredLoginsOf(p, { prFiles, codeownersText, config });
    const isR1 = p.risk === 'R1';
    // 導出した意見を聞く担当は、結果の行の後に出す(起案者が判定の前に見る出口)
    const derived = `${r.path}: 上程 #${p.number} の意見を聞く担当(CODEOWNERS から導出): ${req.logins === null ? `導出できない(${req.why})` : req.logins.length ? req.logins.map(mention).join(' ') : '(当たる所有者なし)'}${isR1 ? `。R1 の指名レビュア: ${p.reviewers.map(mention).join(' ')}` : ''}。ロール・依存関係・設定の種別から導く担当は導出しない(起案者が判定資料へ書き、決定者が確かめる)`;
    if (!isR1 && req.logins === null) {
      unv(`${r.path}: 上程 #${p.number}(${p.risk})。必須応答の者を導出できない(${req.why})ため、担当の範囲かを確かめていない`);
      lines.push(derived);
      continue;
    }
    const needed = uniq([...(isR1 ? p.reviewers : []), ...(req.logins ?? [])]);
    if (!needed.length) {
      seen.add('out');
      lines.push(`${r.path}: 上程 #${p.number}(${p.risk})は R1 でも必須応答の記載を要する上程でもないため、この検査の範囲外`);
      lines.push(derived);
      continue;
    }
    const got = respondedUpTo(p, rec.day, offsetMinutes);
    const missing = needed.filter((l) => !got.has(l.toLowerCase()));
    const cut = rec.day ? `判定日 ${rec.day} まで` : '判定日を読めないため期限を切らず';
    // R1 で判定資料の PR があるのに必須応答の者を導出できない: 指名レビュアの分だけ照らしたことを出し、合格にしない
    const reqUnresolved = isR1 && req.logins === null && Boolean(p.materialPr);
    const unresolvedLine = `${r.path}: 上程 #${p.number}(${p.risk})。必須応答の者を導出できない(${req.why})。指名レビュアの分だけ照らした`;
    if (missing.length) {
      seen.add('fail');
      lines.push(`${r.path}: 上程 #${p.number}(${p.risk})。宣言行(賛否の欄が書かれた意見)が揃っていない(${cut}): ${missing.map(mention).join(' ')}`);
      if (reqUnresolved) lines.push(unresolvedLine);
    } else if (reqUnresolved) {
      unv(unresolvedLine);
      unv(`${r.path}: 指名レビュアの宣言行は揃った(${cut}。${needed.length} 名)。必須応答の者の分は確かめていない`);
    } else {
      seen.add('pass');
      lines.push(`${r.path}: 上程 #${p.number}(${p.risk})。宣言行が揃った(${cut}。${needed.length} 名)。応答の中身は確かめていない`);
    }
    lines.push(derived);
  }
  // 優先: 失敗 > 確かめていない > 合格 > 範囲外(確かめていないものが混ざる PR を合格に見せない)
  const status = ['fail', 'unverified', 'pass', 'out'].find((s) => seen.has(s));
  return { status, lines, flagged, noRecords: false };
}

export const VERDICTS = { fail: '失敗: 応答の宣言行が揃っていない', pass: '合格: 宣言行が揃った(応答の中身は確かめていない)', out: '範囲外(この検査は確かめない)', unverified: '確かめていない(理由は個別の行を見よ。失敗にはしない)' };
/** 検査の出力に出す、実装の例である旨(採用者がほかの方法で確かめてもよい) */
export const EXAMPLE_NOTE = 'この検査は実装の例です。ほかの方法で確かめてもかまいません(標準が求めるのは、意見を聞く担当の応答が揃うまで判定へ進まないことです)。機械が確かめるのは宣言行の揃いまでで、機械が導出しない担当と、判定へ進めてよいかは人が確かめます。';

// ---- GitHub からの読み取り(差し替えられる) ----

// ページ送りは `gh api --paginate --slurp`(ページごとの配列を平らにする。本文の中の文字列は触らない。review-queue.mjs の json)
const parse = json;
const commentOf = (c) => ({ id: c.id, body: c.body ?? '', login: c.user?.login ?? '', userId: c.user?.id ?? null, bot: c.user?.type === 'Bot', at: c.created_at });

/**
 * Issue(PR を除く)をコメントつきで読む。gh は差し替えられる。
 * label を渡さなければラベルで絞らない。accept(Issue)が false のものは、コメントを読まずに外す(様式の上程だけにコメントの読み取りを使う)
 */
export function fetchIssues(gh, repo, { label = null, state = 'all', accept = null } = {}) {
  const q = `state=${state}${label ? `&labels=${encodeURIComponent(label)}` : ''}&per_page=100`;
  const raw = parse(gh, [`repos/${repo}/issues?${q}`]).filter((i) => !i.pull_request && (!accept || accept({ number: i.number, title: i.title, body: i.body ?? '' })));
  return raw.map((i) => ({
    number: i.number,
    state: i.state,
    title: i.title,
    body: i.body ?? '',
    labels: (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)),
    association: i.author_association ?? '',
    createdAt: i.created_at ?? null,
    comments: parse(gh, [`repos/${repo}/issues/${i.number}/comments?per_page=100`]).map(commentOf),
  }));
}

/** 様式で起票された上程(ラベルに依らない)をコメントつきで読む。gh は差し替えられる */
export function fetchProposals(gh, repo) {
  return fetchIssues(gh, repo, { state: 'all', accept: (i) => isProposalForm(i.body) });
}

/** 判定資料の所在が指す PR の変更ファイルのパスを読む。読めなければ null。gh は差し替えられる */
export function fetchPrFiles(gh, repo, n) {
  try {
    return parse(gh, [`repos/${repo}/pulls/${n}/files?per_page=100`]).flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])).filter(Boolean);
  } catch {
    return null;
  }
}

const decodeContent = (r) => {
  const o = Array.isArray(r) ? r[0] : r;
  return o?.content ? Buffer.from(String(o.content).replace(/\n/g, ''), o.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8') : null;
};
const RECORD_PATH = /^docs\/gates\/[^/]+\.md$/;

/** 判定の記録を基底ブランチへ入れる PR の、記録ファイル(docs/gates/*.md。head の版)を読む。読めないファイルは text: null と理由で返す(確かめていないとして数える)。変更ファイルの一覧を読めないときは例外を投げる。gh は差し替えられる */
export function fetchPrRecordFiles(gh, repo, n) {
  const files = parse(gh, [`repos/${repo}/pulls/${n}/files?per_page=100`]).filter((f) => RECORD_PATH.test(f.filename ?? '') && f.status !== 'removed');
  if (!files.length) return [];
  const pr = parse(gh, [`repos/${repo}/pulls/${n}`]);
  const sha = (Array.isArray(pr) ? pr[0] : pr)?.head?.sha;
  const out = [];
  for (const f of files) {
    try {
      const text = decodeContent(parse(gh, [`repos/${repo}/contents/${encodeURI(f.filename)}${sha ? `?ref=${sha}` : ''}`]));
      out.push(text !== null ? { path: f.filename, text } : { path: f.filename, text: null, why: '内容が空' });
    } catch (e) {
      // 読めないファイルも落とさず、text: null で返す(respondedCheck が確かめていないとして数える)
      out.push({ path: f.filename, text: null, why: String(e.message).split('\n')[0].slice(0, 80) });
    }
  }
  return out;
}

/**
 * 既定ブランチの docs/gates/*.md を、最初に入れた時点(PR のマージの時刻。読めなければコミットの時刻)つきで読む。読めなければ []。gh は差し替えられる
 */
export function fetchGateRecords(gh, repo) {
  let list;
  try {
    list = parse(gh, [`repos/${repo}/contents/docs/gates`]).filter((f) => f.type === 'file' && /\.md$/.test(f.name ?? ''));
  } catch {
    return [];
  }
  const out = [];
  for (const f of list) {
    try {
      const text = decodeContent(parse(gh, [`repos/${repo}/contents/${encodeURI(f.path)}`]));
      if (text === null) continue;
      let mergedAt = null;
      let mergedBasis = null;
      try {
        const commits = parse(gh, [`repos/${repo}/commits?path=${encodeURIComponent(f.path)}&per_page=100`]);
        const first = commits.at(-1);
        if (first) {
          const prs = parse(gh, [`repos/${repo}/commits/${first.sha}/pulls`]);
          const prMerged = prs.map((x) => x.merged_at).filter(Boolean).sort()[0] ?? null;
          if (prMerged) {
            mergedAt = prMerged;
            mergedBasis = 'pr';
          } else if (first.commit?.committer?.date) {
            mergedAt = first.commit.committer.date;
            mergedBasis = 'commit';
          }
        }
      } catch {
        mergedAt = null;
        mergedBasis = null;
      }
      out.push({ path: f.path, text, mergedAt, mergedBasis });
    } catch {
      // 読めない記録は結べない上程と同じく母数から外れる
    }
  }
  return out;
}

/** 応答の揃いの検査の入口(IMPL-0214)。--pr <番号>(判定の記録を基底ブランチへ入れる PR)。失敗は終了コード 1、確かめていないは 0 */
function respondedMain({ opt, repo, config, offset }) {
  const n = Number(opt('--pr') ?? process.env.PR_NUMBER);
  if (!Number.isInteger(n) || n <= 0) {
    console.error('--pr <番号> を渡してください(判定の記録を基底ブランチへ入れる PR)');
    process.exit(2);
  }
  const issues = fetchProposals(ghCli, repo);
  let records = [];
  let listUnreadable = null;
  try {
    records = fetchPrRecordFiles(ghCli, repo, n);
  } catch (e) {
    listUnreadable = String(e.message).split('\n')[0].slice(0, 80);
  }
  const prFiles = {};
  for (const i of issues) {
    const rp = readProposal(i, { config, repo });
    if (rp.target && rp.materialPr && !(rp.materialPr in prFiles)) prFiles[rp.materialPr] = fetchPrFiles(ghCli, repo, rp.materialPr);
  }
  const coPlace = CODEOWNERS_PLACES.find((f) => fs.existsSync(path.join(ROOT, f)));
  const codeownersText = coPlace ? fs.readFileSync(path.join(ROOT, coPlace), 'utf8') : null;
  const r = respondedCheck({ records, issues, config, repo, prFiles, codeownersText, offsetMinutes: offset, listUnreadable });
  for (const l of r.lines) console.log(l);
  const verdict = `応答の揃いの検査: ${VERDICTS[r.status]}。ブランチ保護の回避は確かめない。実物の GitHub では確かめていない。`;
  console.log(verdict);
  console.log(EXAMPLE_NOTE);
  // 確かめていない(終了コードは 0 で、チェックは緑になる)ものが、チェックの画面で合格に見えないよう、注記と要約へ出す。記録を含まない PR(一覧を読めて、記録のパスが無い。全 PR で動く)だけは注記を出さない。変更ファイルの一覧や記録を読めないときは出す
  if (r.status === 'unverified' && !r.noRecords) {
    console.log(`::warning title=pre-review-responded::確かめていない: ${r.flagged.join(' / ')}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## pre-review-responded: 確かめていない\n\n合格ではありません。次の点を確かめていません(失敗にもしていません)。\n\n${r.lines.map((l) => `- ${l}`).join('\n')}\n\n${EXAMPLE_NOTE}\n`);
      } catch {
        // 要約を書けなくても検査の結果は変えない
      }
    }
  }
  process.exit(r.status === 'fail' ? 1 : 0);
}

function main(argv) {
  if (!argv.includes('responded')) {
    console.error('使い方: node scripts/gate/pre-review.mjs responded --pr <番号> [--offset-minutes 540]');
    process.exit(2);
  }
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.error('GITHUB_REPOSITORY が未設定です');
    process.exit(2);
  }
  const offset = opt('--offset-minutes') !== null ? Number(opt('--offset-minutes')) : DEFAULT_OFFSET_MINUTES;
  respondedMain({ opt, repo, config: loadConfig(), offset });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
