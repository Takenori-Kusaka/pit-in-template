# ブランチ保護

`process.config.json` の `ruleset` が、適用するファイルを指します。

| ファイル | 適用する場面 | 承認数 | 署名 |
| --- | --- | --- | --- |
| `team.json` | 独立レビュー(G-6)を適用する構成。標準品質 | 1 | 任意 |
| `team-core.json` | 独立レビュー(G-6)を適用し、範囲をコア機能に限る構成(事業ステージ S1。安全重要度 CL0・承認者 1 名)。承認は、このルールセットではなく、必須チェック `gate-g5-base` が、コア機能のパスに触れる PR にだけ(パスが未宣言なら全 PR に)必須にする。品質「高」ではコア機能に 2 名。承認の後は `gate-g5-base` の最後の実行を再実行する。ほかは `team.json` と同じ | 0 | 任意 |
| `team-core.json`(事業ステージ S2) | 独立レビュー(G-6)を全変更に適用し、安全重要度 CL0・標準の品質・承認者 1 名・委任の規則を登録していない構成。承認は、このルールセットではなく、必須チェック `gate-g5-base` が、取り込む前に人が読む範囲の PR にだけ(範囲を求められないときは全 PR に)必須にする。範囲の外の変更は承認を待たずに取り込み、出荷判定までに独立レビュアが読む | 0 | 任意 |
| `safety.json` | 独立レビュー(G-6)を適用する構成のうち、安全重要度 CL2 で、承認者が1名の構成(標準 第8章 軸E)。承認の数のほかは `regulated.json` と同じ | 1 | 必須 |
| `regulated.json` | 独立レビュー(G-6)を適用する構成のうち、承認者2名を要する構成(規制業、安全重要度 CL3) | 2 | 必須 |
| `checks-only.json` | 上の3つを使わない構成(独立レビュー(G-6)が未達・簡略化・適用しない構成)の既定。強制 push と削除の禁止だけで、必須チェックも PR の規則も置かない(直接の push を許す)。`process.config.json` の `ruleset` は `null` のまま | — | 任意 |
| `checks-only-pr.json` | `checks-only.json` の代わりに、PR を必須にしたいチームが適用の開始の前に選ぶ。必須チェック `gate-g5`・`gate-g5-base`、PR の規則(承認数 0)、強制 push と削除の禁止 | 0 | 任意 |

どのファイルを使うかは、人数ではなく、独立レビュー(G-6)の状態と範囲で決まります。強制する承認の数は、構成の承認者の数(`review.reviewerCount`)と同じです(`team-core.json` だけは 0。承認を gate-g5-base が、コア機能に触れる PR に掛けます)。

`team-core.json` を使う構成では、事業ステージを実際の規模より低く宣言する(S2 の規模の組織が S1 と宣言し続ける)と、コア機能に触れない変更が、取り込む前の独立の確認なしに入ります。ステージの宣言の真偽は機械では確かめられないため、止められません。出荷の証跡の集約が、保証の開示の項目2 にこの旨を出します。

| 体制 | 独立レビュー(G-6) | ルールセット |
| --- | --- | --- |
| 3名以上 | 適用する | `team.json`、`safety.json` または `regulated.json` |
| 2名。作成を指示していない側の人が確認する(相互の確認) | 適用する | `team.json` |
| 1名。外部の確認者を置いた | 適用する | `team.json` |
| 1〜2名。作成を指示した本人以外の確認者を、人の名簿と席から確かめられない(席が未記入の間を含む) | **未達** | `checks-only.json`(直接の push を許す)または `checks-only-pr.json`(PR を必須にする) |

未達の構成では、承認を強制するルールセットを置きません。作成者の自己承認を止める設定は、承認者が別に存在して初めて意味を持つためです。代わりに、強制 push と削除の禁止だけの `checks-only.json` を適用します。PR を必須にして G-5 が落ちた変更のマージを止めたいチームは、適用の開始の前に `checks-only-pr.json` を選びます。この場合、独立レビュー(G-6)は**未達**として `PROCESS-PROFILE.md` に残ります。事業ステージの規則で独立レビューを簡略化する構成と、適用しない構成でも、承認を強制するルールセットは置かず、`checks-only.json` を適用します。

`checks-only.json` は直接の push を止めません。直接の push の変更は取り込みの前の G-5 を通らず、壊れた変更が入ってから気づきます。PR の経路の取り込み前の拒否と gate-g5-base の承認の要求も通りません。強制層の設定の直接の変更は、出荷で承認の無い変更として止まり、強制層を変えるときだけ PR を使えば 1 名は本人のレビューで通ります。出荷の集約は出荷の対象のコミットの push の後の G-5 の成功を求めます。資格情報の権限は必要な操作に絞ってください。`checks-only-pr.json` は必須チェックを掛けるため、PR で G-5 を通っていないコミットの直接の push も拒みます。直接の push の扱いは GitHub の文書の読みで、実機では未確認です。ルールセットを使えないプランでは、出荷判定(G-7)の証跡の集約が、gate-g5 の成功を持たない PR を事後に欠落として検出するだけになります。

体制が変わってルールセットが変わるときは、`/process-change` の残作業に、適用するコマンドが出ます。適用と解除は人が行います。

### 必須チェック gate-g5-base(基底から読む判定)

既定ブランチの 4 本は、必須チェックに `gate-g5` と `gate-g5-base` の 2 つを置きます。

- `gate-g5`(`gate-g5.yml`)は `pull_request` で動き、定義も検査のスクリプトも PR の側から読まれます。同じ PR で集約・検査の一覧を書き換えた PR、同じ名前のジョブを足した PR でも通ります(2026-11-05 の実機の確認)
- `gate-g5-base`(`gate-g5-base.yml`)は `pull_request_target` で動き、PR 単位の検査を既定ブランチの判定のコードと構成で行います。PR のコードを checkout せず、差分と本文をデータとして読みます。統制の設定を変える PR には、AI維持管理者の席の責任者本人の承認のレビューを求めます(名簿の数値の識別子で照らします。本文の記名は数えません)
- 結果は、ジョブの結果(check run)で出ます。PR の側に同じ名前のジョブを足しても、`gate-g5-base` の失敗が残る限りマージは止まります。commit status で結果を出す形には替えないでください(PR の側のワークフローが後から上書きできます)
- 必須チェックの送り手(`integration_id`)を GitHub Actions に固定しても、PR の側のワークフローと区別されません。固定は適合の手段に数えません
- 作成者が唯一のコード所有者の1名の体制では、コード所有者のレビューは何も止めず、作成者本人の承認も拒否されます。この体制で AI維持管理者が自分で作成した PR は、承認が自己申告として出荷の証跡の集約に区別して出ます
- 既存の採用者がこのファイルを適用し直すまで、`gate-g5-base` は必須になりません。適用は人が行います(`gh api -X PUT repos/<owner>/<name>/rulesets/<id> --input .github/rulesets/<ファイル>`)。適用したかは `node scripts/gate/adoption-trial.mjs env-check --by <氏名>` の「基底から読む判定」の3値(満たす・満たさない・確かめていない)に出ます

## 公開リポジトリの pull_request_target(Actions のポリシー)

GitHub は、2026-12-02 から、公開リポジトリの `pull_request_target` を既定で遮断します(私用・内部のリポジトリは対象外)。このテンプレートの 6 つのワークフローが `pull_request_target` で起動するため、公開リポジトリでは、Actions のポリシーでこの 6 つに限って許します。**適用は人が行います**(エージェントは実行しません)。私用から公開へ替えたときにも要ります。雛形は `.github/actions-policy.json` です。

```bash
gh api repos/{owner}/{repo}/actions/policies --input .github/actions-policy.json
```

適用しないと、次のとおり働きません。

| ワークフロー | 起動しないとき | 構成ごとの違い |
| --- | --- | --- |
| `record-copy.yml` | PR は通る(開く側)。承認レビューの写しが置かれず、出荷の集約が欠落に数える | どの構成でも同じ |
| `gate-g5-base.yml` | 基底から読む判定が走らない | 必須チェックに置く構成(`team.json`・`team-core.json`・`safety.json`・`regulated.json`・`checks-only-pr.json`)は、マージが止まる。`checks-only.json` は通り、統制の設定の変更への承認の要求も掛からない |
| `ai-review.yml` | AI レビューが付かない | AI レビューを有効にする構成 |
| `delegation.yml` | PR の起動で委任の判定が走らず、人の承認のまま(閉じる側) | 委任を使う構成 |
| `pre-review-responded.yml`・`review-queue-control.yml` | PR の起動の知らせが出ない(定期の起動は動く) | どの構成でも同じ |

- 実行は結論 `startup_failure` になり、PR のチェックに出ないことがあります。適用の後と最初のマージの後に `node scripts/gate/adoption-trial.mjs env-check --by <氏名>` を流し、`record-copy.yml` の直近の実行と「基底から読む判定」を確かめます。置かれなかった写しは手で作ります(後掲「写しを手で作る」)
- `pull_request_target` のワークフローを足したら、雛形の `include` にも足します
- 組織・企業の段のポリシーがある場合の扱いと、このコマンドの実機での適用は、確かめていません

## 手動のスタックの中間の層をマージしない

標準は、取り込み先が既定ブランチになるマージだけを行うことを求めます(第4章「積み重ねた変更とゲート」。既定ブランチ以外へ取り込むマージ、つまり手動のスタックの中間の層のマージをしてはなりません)。中間の層をマージすると、上の層の変更が下の層に合わさり、層ごとの確認の粒度が失われます。

手順(人が行います):

1. いちばん下の層の PR(基底が既定ブランチ)から、既定ブランチへ取り込みます
2. 取り込んだら、次の層の PR の基底を既定ブランチへ付け替えます(`gh pr edit <番号> --base <既定ブランチ>`)。必要なら、その層のブランチを既定ブランチの先端へ載せ直して push します
3. 付け替えた層を、同じように既定ブランチへ取り込みます。上の層まで繰り返します
4. 上の層の PR を、下の層のブランチへ取り込みません(GitHub の画面の「Merge」を、基底が既定ブランチでない PR では押しません)

**ルールセットには、既定ブランチ以外へのマージだけを拒否する規則がありません**。GitHub のルールセットとブランチ保護の規則は対象のブランチの更新に掛かり、直接の push とマージを区別しません(2026-11-12 に提供者の文書で確認。GitLab も同じ)。対象を作業ブランチ(`~ALL` など)へ広げると、層のブランチへの直接の push も止まり、手動のスタックが成り立ちません。このため、このテンプレートの 4 本は既定ブランチだけを対象にし、対象を広げません。本標準は、既定ブランチ以外へのマージを拒否する設定を課しません。見直しの契機は、提供者がマージだけを拒む手段を出したとき、または公式のスタック型 PR(下からしか着地しない)が一般提供になったときです。

代わりに、次の2つで扱います。

- **AI の担い手のマージ**: フック(`.claude/hooks/guard-bash.mjs`)が、`gh pr merge` と `gh api` による PR のマージ(REST の `pulls/<番号>/merge` への書き込み、GraphQL の mutation)を、基底と `guard.enabled` に依らず拒否します(IMPL-0255。`scripts/gate/test-guard-bash.mjs`)。`git merge` と `git push` の組(手元で上の層を下の層へ併合して push する経路)と、スクリプトから API を呼ぶ経路は止めません。既定ブランチからの同期と区別できないためです(IMPL-0491。未達)
- **人のマージ**: マージの後に検出します。`record-copy.yml` は基底に依らずマージした PR の写しを作り、`base.ref` とマージの時点の既定ブランチの名前(`default_branch`)を残します。出荷の集約(`aggregate-evidence.mjs`)が、出荷の範囲の写しの `base.ref` を既定ブランチと比べ、既定ブランチ以外へ取り込んだマージを「検出あり(PR の番号と `base.ref` の一覧)/ 0 件 / 未確認(写しが読めない・`base.ref` が無い)」の3値で、保証の開示の項目1 と `evidence.json` に出します(IMPL-0248)。検出は合否・出荷の失敗に使いません。マージそのものは止まりません

検出が拾わない形があります。0 件のときも、保証の開示に同じ文で出ます。

- PR を経ない push による取り込み(`git merge` と `git push` の組)。写しが作られないためです
- マージの前に基底を付け替えた経過。写しの `base.ref` はマージの時点の基底です
- 記録用ブランチが無い構成(私有リポジトリでルールセットを使えないプランなど)で、基底ブランチにも写しの複製が無い場合。この場合は「未確認」と出ます

## 記録用ブランチ

上の 4 本は既定ブランチだけを対象にします。これに加えて、承認レビューの写しと判定記録の置き場として、ブランチ `records`(記録用ブランチ)を 1 本持ちます。記録用ブランチには、既定ブランチとは別のルールセットを適用します。

| ファイル | 適用する場面 | 置く規則 |
| --- | --- | --- |
| `records.json` | 記録用ブランチを使う構成の既定 | `non_fast_forward`、`deletion` |
| `records-signed.json` | 規制業(第8章 軸C)と安全重要度 CL2 以上(軸E)の構成。`records.json` の代わりに適用する | 上の 2 つに `required_signatures` を足す |

- `pull_request` と `required_status_checks` は置きません。記録だけのコミットに、記名者以外の承認を課さないためです(標準 第4章「判定の成立」、第5章 CI/CD ゲート構成)。履歴は追記だけになり、既存の記録の書き換え(force push)と削除は止まります
- **既定ブランチのルールセットは変えません。bypass actor を足しません。`exempt` を使いません**。写しを置くために既定ブランチの強制層を縮小する構成(Bot の bypass)は採りません。強制層の縮小であり、「App の名義の変更は人の承認を経ない」と開示してしか成立しないためです
- 記録用ブランチへ書くのは、マージを契機に走るワークフロー `record-copy.yml`(承認レビューの写し `records/reviews/pr-<番号>.json`。`GITHUB_TOKEN` の `contents: write` で足り、App の鍵を要しません)と、判定者本人(様式 `records/gates/<ゲート>-<対象>-<日付>.md`。直接 push する。PR も他者の承認も要らない。`.claude/skills/gate/reference/recording.md`「様式の届け方」)です
- 記録用ブランチの内容を基底ブランチへ入れるのは、遅くとも出荷判定(G-7)です。`ship-evidence.yml` が出荷のブランチ `ship/<日付>` を 1 本 push し、`records/reviews/` を `docs/records/reviews/` へ、`records/gates/` を `docs/gates/` へ複製します。PR を開くのは出荷判定者です(下記「出荷の PR」)。入れる操作に、記名者(出荷判定者)以外の承認を課しません

#### 記録用ブランチが防がないことと、検出

記録用ブランチの規則が止めるのは、履歴の書き換え(force push)とブランチの削除だけです。**書き込みの権限を持つ者とジョブのトークン(`GITHUB_TOKEN`)は、新しいコミットで写しと様式を追加・変更・削除できます**。ジョブのトークンはどのワークフローにも同じ名義で出るため、書き込みを `record-copy.yml` に限れません。ホスティングの管理者(個人所有のリポジトリでは所有者)は、規則そのものを外せます。標準は置き場を「成立した記録を、記録を残さずには書き換えられない場所」と定め、書き込みの防止を課しません。

- 出荷の集約(`aggregate-evidence.mjs`)が記録用ブランチの履歴を走査し、`records/` の下の追加以外の変更(変更・削除・名前の変更)と、PR のマージより前に置かれた写しを、成立した記録の書き換えとして欠落に数えます(IMPL-0432)
- 出荷ごとに、集約が読んだ先頭を出荷の PR で `docs/records/heads/` へ残します。次の集約は、それが今の先頭の祖先であることを確かめます。規則を外していた間の履歴の書き換えは、祖先関係の破れとして出ます(IMPL-0433)
- `records-signed.json` を適用する構成(規制業・CL2 以上)では、署名をホスティングが検証していない書き込みを欠落に数えます(IMPL-0434)
- 写しの不変の欄(レビューの識別子・`user.id`・`commit_id`・`submitted_at`)は、ホスティングの記録を正として突き合わせます。写しにだけあるレビューは欠落です。ホスティングで照合できなかった写しでは G-6 を数えません(IMPL-0435)
- 訂正は、元の記録を指す訂正の記録を足す形に限ります。起きた書き換えは、例外承認でだけ受け入れます
- 書き込める主体を限れないことは、保証の開示の項目1 に構成ごとの定型の文で出し、外へ渡す開示にも載せます(IMPL-0439)。検出の件数が 0 であることは、書き換えを防いだことを示しません
- 置き場は改行の変換と整形の対象から外します(`.gitattributes`・`.prettierignore`。記録用ブランチの側は `record-copy.yml` が初期化のときに `.gitattributes` を置く)。AI の担い手による置き場の既にある記録の編集は、強制層のフック(`guard.json` の `appendOnlyPatterns`。記録用ブランチを作業木に取り出した `records/**`)が拒否します。フックは Write・Edit の道具だけに効き、Bash による編集は止めません(抑止の層)

### 署名を必須にする構成(`records-signed.json`)

`records-signed.json` を適用する構成では、`git push` のコミットは署名を持たないため止まります。この構成では、`record-copy.yml` と `ship-evidence.yml` が GitHub が署名する API 経由のコミット(GraphQL `createCommitOnBranch`)で書きます。経路の判定は、構成の回答だけから導きます。規制業(`q-quality` が `quality-regulated`)または安全重要度 CL2 以上(`q-criticality` が `cl2`・`cl3`)なら API 経由、それ以外は `git push` です(`scripts/gate/records.mjs` の `recordsSignatureRequired`)。集約の欠落(署名の無い書き込み)と保証の開示の文も同じ判定を使います。リポジトリの変数には頼りません。署名を要する構成では、`records-signed.json` を適用します。

- `ship-evidence.yml` は、既定ブランチのルールセットが `safety.json` / `regulated.json`(署名を必須にする)の構成でも API 経由で書きます(出荷の PR のコミットが既定ブランチの署名の規則で止まらないため)
- **`createCommitOnBranch` と `required_signatures` の組は、2026-10-23 時点で実機で確かめていません**(E0)。初回のマージと初回の出荷で、Actions の実行の記録を確かめてください
- 判定者本人が様式を push するときは、`git commit -S`(署名の設定は各自の端末)で push します

#### 記録用ブランチの初期化

`records` ブランチは、最初のマージで `record-copy.yml` が履歴を持たない(orphan)ブランチとして作ります。`createCommitOnBranch` はブランチの現在の先頭(`expectedHeadOid`)を要するため、ブランチが無い状態では使えません。署名を必須にする構成では、初期コミット(`git push`。署名なし)が `required_signatures` で止まるため、`record-copy.yml` は理由を出して失敗します。次のいずれかで初期化します。

- `records-signed.json` を適用する**前に**最初のマージを 1 回通す(初期コミットは署名なしで入る。その後にルールセットを適用する)
- 人が署名コミットで作る

```bash
git checkout --orphan records && git rm -rf --quiet .
printf '# 記録用ブランチ\n' > README.md && git add README.md
git commit -S -m "chore: 記録用ブランチを初期化する" && git push origin records
```

初期化の後、失敗した `record-copy.yml` の実行を再実行すると、その PR の写しが置かれます。

署名を必須にする構成では、`/process-init` が構成を書いた後に、`records` ブランチが無ければこの初期化を案内します(`scripts/gate/records.mjs` の `recordsBranchNotice`)。`records-signed.json` を適用した後に、ブランチが無いまま最初のマージを通すと、写しが作られず、出荷の集約は承認のレビューの本文の編集の記録(`edited_by`。写しからだけ読む)を読めず、指示資産・統制の設定の変更の承認を数えられずに止まります。止まった実行は、初期化の後に再実行すれば写しが置かれます。

#### 写しを手で作る

手で作る(または置き換える)のは、次の2つの場合です(未実証。EV-0252)。

- 写しが無い: `record-copy.yml` の導入より前にマージした PR、またはワークフローが失敗したままの PR。人が写しを作る
- 写しはあるが `edited_by` を欠く: 本文の編集者を引く GraphQL が失敗した PR、およびレビューが 100 件を超える PR の 101 件目以降のレビュー(GraphQL は先頭の 100 件だけを引く)。`record-copy.yml` の再実行では直らない(`edited_by` を比べずに「一致」とみなして書き換えない)。既存の写しを `edited_by` つきで置き換える

`record-copy.yml` 自体の修正(GraphQL が失敗したら写しを書かずに失敗させること、全件を `after` でページ送りで取ること)は本件で行っておらず、残る作業です。

1. `record-copy.yml` の「承認レビューの写しを取り出す」と同じ欄で `pr.json` を作る。レビューは `gh api --paginate repos/{owner}/{repo}/pulls/<番号>/reviews` で全件取り、`id・state・commit_id・submitted_at・author_association・user{id,login,type}・body` を選ぶ。本文の編集者は GraphQL の `reviews(first:100){nodes{databaseId editor{login}}}` で引き(100 件を超えるときは `after` でページを送る)、引けたレビューに `edited_by`(編集者なしは null)を足す
2. 署名を必須にしない構成では、`records` ブランチへ `records/reviews/pr-<番号>.json` を追加するコミットを push する。署名を必須にする構成では署名コミットで追加する。`edited_by` を欠く写しは、`edited_by` つきの写しで置き換える。それ以外の既にある写しは書き換えない。出荷の集約は書き換えを欠落に数えるため、置き換えた写しの扱いは実機で確かめていない
3. 写しを置く時期はマージの後でよい。ただし、出荷の集約は、マージより前に置かれた写しと、既にある写しの書き換えを欠落に数える

## 出荷の PR(記録を基底ブランチへ入れる)

`ship-evidence.yml` は、タグの push(または手動実行)で証跡を集約した後、出荷のブランチを push し、PR を開く URL(題名と本文を入力済み)を出します。PR を開くのは出荷判定者(人)です。

| 項目 | 内容 |
| --- | --- |
| ブランチ | `ship/<日付>`(同じ日に 2 回目があれば `ship/<日付>-<実行番号>`) |
| 中身 | `records/reviews/*.json` → `docs/records/reviews/`、`records/gates/*.md` → `docs/gates/`(追加だけ。基底ブランチに既にあるファイルは上書きしない)。品質レポート(保証の開示を含む)→ `docs/evidence/<日付>-<範囲>.md`。証跡の一式と digest の一覧(`manifest.json`)→ `docs/evidence/<日付>-<範囲>/`(写しは保管期間の充足を示さない。期間とリポジトリの外の保管は採用者が確かめる) |
| 承認者 | PR を開いた人以外の人(GitHub では PR の作成者は自分の PR を承認できない)。この承認は**転記の確認**であり、判定ではない。承認者は verify の結果を確かめる。G-7 の判定は `records/gates/` の様式で成立している。`safety.json`・`regulated.json` はコード所有者の承認を課すため、`docs/gates/` の所有者(既定は出荷判定者の席)が承認できるよう、出荷判定者以外の人が PR を開く |
| 検査 | PR の上で `ship-evidence` の verify ジョブが同じ集約を再実行し、複製が `records` ブランチと一致することを検査する。JSON は `pr`・`merge_commit_sha`・`head_sha` と `reviews[]` の `id`・`commit_id`・`submitted_at`・`user.id`・`body`、md は内容。不一致は失敗。記録の置き場の既存のファイルの変更・削除も失敗 |
| 起動 | **PR は出荷判定者が開きます**(実行の要約・成果物 `ship-pr` の URL から)。人が開いた PR では gate-g5 と verify が自動で起動します。`GITHUB_TOKEN` は既定の設定で PR を作れず(「GitHub Actions is not permitted to create or approve pull requests」)、作れる設定でも `GITHUB_TOKEN` で開いた PR は gate-g5 も verify も起動しません(GitHub の仕様)。再検査だけなら `ship-evidence` の手動実行(入力 `verify_pr` に PR の番号)で、結果は PR のコメントに出ます(ステータスチェックには付きません) |

「Allow GitHub Actions to create and approve pull requests」を有効にして機械に PR を開かせる形は採りません。この設定は機械の承認も許し、required approving review を `GITHUB_TOKEN` の承認で満たせる状態を作るためです(env-check の所見 approvalCounting)。個人のトークン(PAT)で PR を開く形も採りません。人の名義の操作を機械が行う形になるためです。

## 記録だけの PR に残る承認(転記の確認と帰属の確認)

GitHub のルールセットは、パス単位の免除を持ちません。`team.json`・`safety.json`・`regulated.json` を適用した既定ブランチでは、記録だけを足す PR(出荷の PR、後退経路で入れる停止の解除・例外承認の台帳)にも、承認 1 件(規制業は 2 件)が残ります。標準は基底ブランチへ入る記録を2つに分けます(第4章「判定記録を基底ブランチへ入れる操作」)。

- **判定記録**(様式・写し・出荷の PR): 記名者以外の者の判定を課しません。残る承認(出荷の PR)は**転記の確認**で、承認者は verify の結果を確かめます(実装マーク IMPL-0124)。記録用ブランチへの様式の push(判定者本人の直接 push)には承認が残りません
- **効力を持つ記録**(例外承認の台帳の行・停止の解除の記録): 効力を持つ前に、記名者本人のアカウントの操作で帰属を裏づけます。既定の経路は、対象の PR の上の記名者本人のレビューです(記録だけの PR が要りません)。後退経路(対象が PR でない場合、認証情報を共有する体制)では、記録を入れる PR の承認者に記名者本人がいるか、記名者本人が作成者で記名者以外の人が承認すること(**帰属の確認**)を、G-5 と集約がホスティングの記録で確かめます(IMPL-0413・IMPL-0414)。手順は `.claude/skills/gate/reference/recording.md`「効力を持つ記録の届け方」にあります
- 残る承認 1 件は、名前を借りる経路(判定される側が「承認した者: 他の人」と書いた行の PR を開き、無関係の人が承認する)を塞ぎません。塞いでいるのは G-5 と集約の帰属の照合です。**承認の要件を外して効力を持つ記録を入れる構成**(パス単位の免除、bypass actor、検査を掛けない別ブランチへの移設)を採りません
- 既定ブランチのルールセットに bypass actor を置きません。承認の件数を 0 にして、パス条件で足し戻す構成(`required_reviewers`)も既定にしません(`scripts/gate/test-material-attribution.mjs` が雛形を確かめる。IMPL-0416)
- 記録の置き場(`docs/gates/**`・`docs/records/**`・`records/**`)の所有者は `CODEOWNERS` で記名者の席へ割り当てます。これは誘導層です。所有者の誰か 1 人で足り、bypass actor を素通りさせるため、**遮断に数えません**

## 適用のしかた

```bash
gh api repos/{owner}/{repo}/rulesets --input .github/rulesets/team.json
```

記録用ブランチのルールセットも、同じ形で適用します(規制業・CL2 以上は `records-signed.json`。ワークフローは構成の回答から署名の要否を導く)。ブランチ `records` 自体は、最初のマージで `record-copy.yml` が作ります。ルールセットはブランチが無くても適用できますが、`records-signed.json` は初期化の後に適用します(前掲「記録用ブランチの初期化」)。

```bash
gh api repos/{owner}/{repo}/rulesets --input .github/rulesets/records.json
```

適用の後は、`node scripts/gate/adoption-trial.mjs env-check --by <氏名>` の所見(`findings`)で、記録用ブランチの保護(`non_fast_forward`・`deletion`、bypass actor なし)、`record-copy.yml` の直近の実行、写しの到着、既定ブランチの bypass actor を確かめられます。所見は記録(`docs/adoption-trial/env-check.json`)に残り、一致しない所見(保護の欠落、bypass actor)は `/pit` の注記と出荷の集約の項目4 の表に出続けます(確認済みの判定には入れず、欠落にもしません)。

記録の置き場の `CODEOWNERS` の行(席ごと)は、`/process-init` が `PROCESS-PROFILE.md` の「記録の置き場の所有者(CODEOWNERS の案)」に、席の責任者のアカウント(人の名簿 `people[].accounts`)から起こします。人がその案を `.github/CODEOWNERS` へ写します(`/process-init` は `CODEOWNERS` を書き換えません)。

適用済みのルールセットを確認します。

```bash
gh api repos/{owner}/{repo}/rulesets --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
```

私有リポジトリでルールセットを使えないプラン(2026-10 時点の無料のプラン)では、記録用ブランチも保護できません。その構成では、写しと判定記録の履歴の書き換えも止められず、記録の日時は自己申告になります。出荷の集約は、新しいコミットによる書き換えを履歴の走査で、履歴の書き換えを前回の出荷で残した先頭(`docs/records/heads/`)との祖先関係の破れで検出します。最初の出荷より前に履歴を書き換えた場合は、検出できません(テンプレートの README「ブランチ保護を適用する」)。ルールセットを適用した構成でも、書き込める主体は限れません(前掲「記録用ブランチが防がないことと、検出」)。

## なぜここに置くか

指示ファイルへ「作成者は自分の PR を承認しない」と書いても、遵守は保証されません。**強制層(ホスティングの設定)に置いた項目だけが、遮断できたものとして数えられます**。

`require_last_push_approval: true` が要点です。これがないと、承認を得たあとに自分で push して内容を変えられます。
