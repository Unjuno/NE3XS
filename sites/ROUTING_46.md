# v46 配信処理の事前集計と負荷試験

Sites source 63ee873fae13be60f7d24dd4cbd2b983c733897d. Public domain https://ne3xs.com. UI unchanged.

## 原因と変更

前回は300人、回答者90人、2言語、60件同時投稿。言語ごと45人の候補がいると、1バッチで最大2700回の候補採点が発生する。v45は各候補に対し4集計と直近24配信の参照を行い、v44から返信時間の検索が加わった。各リクエストが厳格な検証スキーマも再作成していた。初回の空履歴ケースでは返信時間の検索だけで説明できない。実行順やCPU共有の影響が大きく、300人だけの閾値は確認できなかった。

- 稼働中の集計を投稿時の繰り返し検索からDBの更新時へ移動。過去の退役分は従来どおり合算。本文は集計表に入れない。時刻差は配信時に評価。
- 第一試作は配信の都度全再計算し、300人条件の中央値250件/秒で同試験のv44の270件/秒に未達。新規配信を直近24件の差分更新に変更。スキップ、評価、回答、削除時には対象者を再集計。書き込みと保存容量が増える点に注意。
- リクエスト検証を再利用し、トピックの分割を候補一覧内で共有。適格性、空き枠、ブロックは配信時に再確認。識別子やメッセージの追加開示なし。
- 旧29トリガーに8個追加したため初回監査は件数不一致。新旧全37個の名前を検証するよう修正し再合格。SQLiteの違反4項目は全て0件。0000–0020移行時に既存の模擬回答・評価・遅延を復元、integrity_check ok、外部キー違反0。

## 測定

Node 24.24.0 Linux x86_64、共有AMD EPYC 9V74 約2.6 GHz、ローカルSQLiteメモリDB、CPU 2に固定。各版ビルド済みWorkerのfetchを呼び出し、毎回新規DB、初回を除外し順序を交互に変更。人口は負荷の基準であり実接続数ではない。回答者枠5、質問者数は人口の20%、言語違反0、全質問が初回配信済み。最初の300人測定は16回、最終確認は12回、履歴付き最終確認は4回。グリッドは各8回で別作業と一部重複。値は環境依存。1秒あたりの投稿数で、回答時間やSites接続上限を表さない。

```
run build repeats median pooled cpu_normalized
time46b v46 16 271.0 281.2 280.9
time46b old45 16 233.5 211.5 216.5
time46b old44 16 251.0 238.6 241.9
final46 v46 12 269.5 227.7 230.3
final46 old45 12 219.0 194.6 199.1
final46 old44 12 192.0 198.0 198.8
rich46 v46 4 132.0 136.8 137.8
rich46 old45 4 61.5 64.4 69.0
rich46 old44 4 103.0 67.5 73.3
grid46-100-.1 v46 8 394.0 374.7 373.8
grid46-100-.1 old44 8 318.0 312.5 311.3
grid46-100-.3 v46 8 331.0 342.6 343.3
grid46-100-.3 old44 8 287.5 204.9 221.6
grid46-100-.6 v46 8 312.0 237.7 249.6
grid46-100-.6 old44 8 265.5 180.6 180.2
grid46-300-.1 v46 8 228.5 161.0 196.7
grid46-300-.1 old44 8 163.0 123.0 147.1
grid46-300-.3 v46 8 112.0 109.8 212.6
grid46-300-.3 old44 8 71.0 74.1 144.0
grid46-300-.6 v46 8 166.0 129.3 131.3
grid46-300-.6 old44 8 140.0 114.8 116.9
grid46-500-.1 v46 8 318.0 299.3 307.8
grid46-500-.1 old44 8 132.5 118.2 132.8
grid46-500-.3 v46 8 163.0 168.5 182.4
grid46-500-.3 old44 8 119.5 131.6 137.6
grid46-500-.6 v46 8 292.5 264.1 265.7
grid46-500-.6 old44 8 200.5 181.5 188.9
grids46 v46 72 260.0 187.2 217.3
grids46 old44 72 184.0 127.1 149.5
```

## 再現手順

v44 (426d74c6)、v45 (ed165ed5)、v46 の sites ディレクトリを old44, old45, new46 として配置し各々 npm ci と npm run build を実行。新版の tests/probe.mjs を各版にコピー。以下を親ディレクトリの runner.mjs として実行する。

```js
const root=process.cwd();
for(let i=0;i<+process.argv[5]+1;i++){
for(const d of (i%2?[...process.argv.slice(6)].reverse():process.argv.slice(6))){
process.stdout.write(i+" "+d+" ");process.chdir(root+'/'+d);await import(root+'/'+d+'/tests/probe.mjs?i='+i);
}}
```

```sh
export BUNDLE=1
taskset -c 2 node runner.mjs 300 .3 0 12 old44 old45 new46
taskset -c 2 node runner.mjs 300 .3 10 4 old44 old45 new46
for n in 300 100 500; do for r in .3 .1 .6; do taskset -c 2 node runner.mjs "$n" "$r" 0 8 old44 new46; done; done
cd new46
node tests/compare.mjs
npm test
BUNDLE=1 node tests/public.mjs
BUNDLE=1 node tests/refill.mjs
BUNDLE=1 node tests/realtime.mjs
BUNDLE=1 node tests/metrics.mjs
BUNDLE=1 node tests/context.mjs
BUNDLE=1 node tests/economy.mjs
BUNDLE=1 node tests/pins.mjs
BUNDLE=1 node tests/delta.mjs
BUNDLE=1 node tests/relief.mjs
BUNDLE=1 node tests/along.mjs
BUNDLE=1 node tests/transport.mjs
BUNDLE=1 node tests/storage.mjs
BUNDLE=1 node tests/steady.mjs
BUNDLE=1 node tests/burst.mjs
BUNDLE=1 node tests/cohort.mjs
BUNDLE=1 node tests/routing.mjs
BUNDLE=1 node tests/scale.mjs
BUNDLE=1 node tests/replyload.mjs
BUNDLE=1 node tests/rollup.mjs
python3 tests/first.py
python3 tests/browser.py
python3 tests/along.py
python3 tests/opfs.py
python3 tests/rtc.py
python3 tests/peer.py
python3 tests/stream.py
```

## 結果

27コマンド合格。500件同時投稿、500件返信、言語・アカウントの混線なし。499件滞留中の12件追加は1件受付、11件制限。仕様検証 python3 scripts/verify_spec.py は参照版でエラー0件。100シード、各方式54,000問のモデルを再実行し v45 の全27行と一致。旧版比較の数値は ROUTING_45.md を参照。実利用者の回答率は未測定。

本番 ne3xs.com v46、別々のChromiumプロセス・仮想パスキー2件・同一回線で新規登録、相互配信、下書き、連投4件、続き、入力中表示、回答受信、削除に成功。回答送信から相手側表示は初回0.844–1.066秒、連投0.994–2.295秒。続きの配信1.958秒、回答表示1.964秒。人間の思考時間を含まない。負荷試験は本番環境に対して実施していない。
