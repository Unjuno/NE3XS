# NE3XS v118 非公開検証

2027-01-01 JST。比較元 Sites v117、5c786ed312d5be946a900b4eee57fae6d04f495e。Node 24.24.0、npm 11.21.3、ローカル Miniflare と Chromium のみ。

## 待機監視

v117 の tests/qa/probe-rows.mjs は64接続の監視用 first() で、2回目の読み取り後に在席更新、3回目の読み取り後にセッション削除も待っていた。nexus/quiet.mjs の probe は予定時刻から900 msを超えて遅れた結果を採用せずに監視を終える。これにより、正常な読み取りに試験用書き込みの所要時間が加算され、4回目の検査に到達できない場合がある。

隔離コピーの旧テストで3回目の削除直前だけに1050 msの待機を挿入。読み取り197、5、5行、書き込み0、0、0行で終了し、前回と同じ失敗を再現した。前回の個別SQL所要時間は記録されていないため、当時のスケジューラ遅延と書き込み遅延の内訳は特定できない。

v118 は読み取り結果を直ちに返し、試験データの更新を3.9秒の監視間隔内で別処理にした。削除前の1050 msの遅延を回帰条件として残し、次の読み取り開始前の書き込み完了を検査。書き込みエラーも失敗とする。既存の全員4フレーム、失効した1人の停止、残る63人の継続、監視SQLの書き込み0の条件を維持。実装の期限・配信・同期・予算・EMPは変更していない。実際の読み取り自体が期限を超える環境では引き続き失敗し得る。

## Drizzle

0017、0018、0019の3つのスナップショットで prevId が全てゼロUUID。旧版の generate は衝突メッセージを出して終了するため終了値だけでは判定せず、出力を確認した。0018の親を0017、0019の親を0018に修正。既存の0020、0032、0033へ続く6枚の連鎖とIDの重複をパッケージ検査に追加した。49本のSQL、各ID、既存ジャーナル、テーブル、データは不変。

隔離コピーで drizzle-kit check は成功し、generate は No schema changes。生成前後の drizzle ディレクトリに差分なし。db/schema.ts は空で、手書きSQLの最終番号0048とジャーナル末尾0038には既存の差がある。適用済みSQLを再実行させないため履歴を追加していない。将来の自動採番や本番DBの状態を保証する検査ではない。SQLの検証は別途データ入りのローカル移行試験で行った。

## 検証手順

ビルドの比較は scripts/verify-release.mjs でビルドごとの秘密値等を正規化したもの。1回目の成果物を隔離コピーに置き、移行試験と待機監視を並行実行した。2回目の成果物ではChromiumと待機監視を並行実行した。DB生成と差分比較には作業ツリーとは別のコピーを使用した。

```bash
export WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false
node_modules/.bin/drizzle-kit check
npm run db:generate
for i in 1 2; do npm run build && node scripts/verify-release.mjs >../q118/id$i; done
diff -q ../q118/id1 ../q118/id2
node --test --test-concurrency=2 tests/qa/probe-rows.mjs tests/qa/release-migrations.mjs
CHROME=/tmp/chromium AXE_JS="$PWD/node_modules/axe-core/axe.min.js" python3 -Bu tests/qa/guest.py &
guest=$!
node --test tests/qa/probe-rows.mjs
wait "$guest"
node --test --test-concurrency=1 $(rg -l 'node:test' tests -g'*.mjs'|sort)
npm audit --json
python3 scripts/verify_spec.py
git diff --check
```

並行2条件とも監視SQLの読み取り197、5、5、195行、書き込み各0行。データを含む0045→0048→0045→0048の移行と配布物56ファイルの照合に成功。2ビルドの比較は一致し、依存監査は0件。

最終直列実行は222件全て成功、失敗・取消・スキップ・TODO各0。ゲスト8条件成功。直列実行の監視も4回成立。AMD EPYC 9V74（クロック未取得）、Node 24.24.0、ローカル24組の中央値で通常D1呼び出し2回・18行読み・1行書き、通知時1回・20行読み・1行書き。WS不通の仮想時計70秒で空待機17〜18回、未回答あり32回。v117の直列実行記録と一致。

仕様検査成功。10万アクティブ向け設定は維持。10万同時接続、実機、本番D1、デプロイ環境での独立2アカウント認証は未検証。総合公開判定は UNCERTAIN。公開とGitHub main反映は行わない。
