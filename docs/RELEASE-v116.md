# NE3XS v116 公開前検証

2027-01-01 JST。比較元は Sites v115 の eef082f6aa89d5bf79817f22c5d8cbd3b5321194。検証対象は隔離したローカルDBとブラウザ。公開環境には未反映。EMPの発行、料金、配信、在席、同期間隔、予算閾値、DBスキーマは変更していない。10万同時接続試験・実機パスキー・本番WebSocket・本番設定・外部法務の確認は行っていない。

## 16項目

1. 既存パスキーによる認証を追加・削除双方で要求。操作の種類、会員、セッション、削除先をサーバー側に保持。各段階の有効期間は120秒。最終キー削除禁止。旧形式の追加要求は期限切れとして処理し、セッションだけでの削除経路を廃止。
2. 認証のRP IDは ne3xs.com に限定。Origin は HTTPS の同ドメイン、ローカル試験のみ HTTPS localhost。別ホストの独自ドメイン・プレビューで本番用認証を許可しない。
3. 変更処理のトランザクションでセッションを再照合し、全セッションと残存チャレンジを削除、新しい自端末セッションを発行。既存接続が切れるまでの遅延の実網検証は未実施。
4. [依存監査](DEPENDENCIES-v116.md) に全件を記載。npm audit のHigh以上が残り、公開品質ゲートはFAIL。監査29の28件の個票は未入手。
5. 旧スナップショット経路を全メソッドで404とし、旧環境変数がある場合も読み出さない。実際の本番バインディングは未確認。
6. emp_heads 削除時の既存トリガーに加えて親のない emp_segments を退会処理で明示削除。台帳・監査記録は保持。削除に関する日英表示を更新。
7. 支払い確定直前にアカウント、モード、基本料金、見積もり、上限、残高不足を再照合。同期時の追加料金変更でも確認を閉じる。既存のDB原子処理を維持。すべての競合の不存在までは保証しない。
8. 既存の閲覧記録再送で同一キー・3試行を維持。未確認のまま終了すると短い案内を出す。台帳への報酬付与を保証する表示はしない。
9. WS不通、仮想時計70秒、揺らぎの両端で検証。v115とv116とも空の答えるは17〜18回、自分の未回答ありは32回。監査29の31回は空状態で再現できず。タイマーと配信条件は不変。
10. 予算はサービス内部の見積もり。2027年1月末、保存容量ゼロの試験で424,999件は圧力2、425,001件は圧力3。先行する容量や日付による圧力も検査。上限緩和や実課金の推定は行わない。
11. モーダルと非モーダルを区別し、モーダル内のTabとShift+Tab折返しを検査。非モーダルでは背後の操作を維持。
12. 有料確認の長文より上に送信上限を常時先頭表示。確定ボタンの金額表示も維持。
13. 設定画面にv116を表示。scripts/verify-release.mjs でチェックアウトのHEAD、Node、ロックファイルと生成物のSHA-256を記録。未コミットの検証中はHEADが親を指すため、確定版では保存済みコミットから再実行すること。
14. 毎回異なっていたビルドIDとRSC互換IDを入力ファイルに基づく値に変更。Vinext のサーバー用2ファイル内の prerenderSecret のみ比較時に置換し、本物の秘密値は書き換えない。
15. 読取専用権限のCI設定を同梱。デプロイ処理なし。GitHub側での実行は未実施。npm audit --audit-level=high が通るまでCI全体を合格としない。
16. Linux AMD EPYC 9V74、クロック不明、Node 24.24.0、Chromium 143.0.7499.0、ローカルWorkerと仮想認証器。初答24組の中央値で通常読取はD1呼出2、読取18行、書込1行。通知時は1、20行、1行。いずれもv115の同一試験記録と一致。並行処理負荷が異なるためDB時間は同等性の根拠にしない。追加・削除時は再認証の通信が増える。

## 実行記録

- ローカルHTTPS、仮想パスキーで既存キー認証→別プロバイダで登録→削除→退会を検証。変更前にセッションを2本用意し各変更後に1本かつ新しいCookieとなること、最後のキーの削除操作が表示されないこと、退会前の親なし履歴1件が退会後0件になることを確認した。
- ゲスト8条件、表示試験5群、有料上限、戻る操作、ビルド済みWorkerの再接続、メディア、認証変更、通信断の6シナリオ成功。4アカウントで質問1、回答3、報酬3、重複0、差額0。実機・スクリーンリーダーによる確認は未実施。
- 旧無料枠試験は最初に比較元が欠落。Git履歴からv91導入直前を隔離環境に復元し再実行。過去版の表記はテスト内のラベル。初回の全件試験は221/222。sync-window.mjsで256件の処理後に実時計から6秒を引く初期化が、固定された処理時刻に対し若すぎる場合があった。v115に2.2秒の待ち時間を挿入して経過3秒で失敗、初期化を同じ時計に合わせると経過6秒で成功。既存の配信判定と合否基準は変更していない。
- 2ビルド82ファイルのうち80ファイルが完全一致。残り2ファイルも差分は prerenderSecret だけ。別ビルドにも同じWorker本体を確認。ローカル同一依存環境での試験であり、他OSやGitHub上の再現は未確認。
- v115→v116のJS＋CSS gzipは64,967→65,674 B、Brotliは54,258→54,728 B。WS無効・2アカウント・通信異常3回で回答と報酬確定までの各1試行ではAPI要求22→23（同期GET 14→15、POST 8→8）、メーター30→31。4回目取得は6.930→6.564秒。終了時刻依存のため負荷増減とは断定しない。描画は交互実行、ウォームアップ後各10標本の中央値。300件更新（10回平均）は0.590→0.540 ms、104件一括到着は8.75→6.30 ms。後者の範囲は4.3–19.1→3.3–22.9 ms。処理時間には並行試験による変動を含む。

### コマンド

```sh
npm audit --json
node --check nexus/api.mjs
node --check nexus/ui.js
git diff --check
python3 scripts/verify_spec.py
npm run build
node scripts/verify-release.mjs
node tests/public.mjs
node tests/network-policy.mjs
node tests/refill.mjs
node tests/check.mjs
node tests/free91.mjs
node --test tests/qa/release116.mjs tests/qa/launch-transport.mjs
node --test tests/qa/meter-paths.mjs tests/qa/launch-transport.mjs
node --test --test-concurrency=1 $(rg -l 'node:test' tests -g'*.mjs'|sort)
AXE_JS="$PWD/node_modules/axe-core/axe.min.js" python3 -Bu tests/qa/guest.py
python3 -Bu tests/qa/reply_render.py
for t in spend navigation release media; do python3 -Bu tests/qa/flow.py ../qa116/$t $t; done
python3 -Bu tests/qa/flow.py ../qa116/finalkeys keyflow
python3 -Bu ../bench.py ../qa116/baseline http-loss
python3 -Bu ../bench.py ../qa116/finalhttp http-loss
python3 -Bu ../qa116/perf.py
```

bench.py は tests/qa/flow.py に Playwright の request イベントでAPIメソッドとパスを数える処理を加えた検証用ラッパー。perf.py は tests/qa/reply_render.py の measure に v115 の ui.js を渡す検証用ラッパー。これらは本番配布対象外。

最終直列実行は既存216件＋新規6件、222件成功。失敗・取消・スキップ0。仕様検査も成功。依存監査は未解消のため公開判定はFAIL。
