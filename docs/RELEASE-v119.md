# NE3XS v119 リリース検証

2027-01-01 JST。比較元は Sites 53c88e382da399b33259a1052885f8bd4f46f540 と GitHub 8d2bf7b7bb617f8a7d63851d26219160ae6f37b7。Node 24.24.0、npm 11.21.3、Chromium 143、隔離したSQLiteとMiniflareを使用。

## 監査30b 対応

1. 同一セッションのリーダー、期限内のリース、同じモード・対象・状態ダイジェストを確認して空の返信欄の重複同期を抑制。実入力時とリース喪失時には自力で取得。署名付き引継ぎ情報を状態比較に使わない。異なるセッションや作業内容の通信は統合しない。
2. 自分の質問を開くと本文・IDを含まない履歴を1段追加。実際の質問と回答を用い、Backでホームに戻れることを検査。
3. 通常質問が無料対象になった場合、古い有料見積もりをトランザクション内で409 PRICE_CHANGEDにして再照合。残高不足だけで処理する旧テストは初回失敗。再検査では20件のうち10件だけが成立し、残り10件は価格変更として拒否されることを要求した。残高・料金・無料適格条件・台帳トリガーは維持。
4. 閲覧報酬の新規付与件数を冪等な受領記録に含め、全件に付与されなかった場合は閲覧者へ案内。既払いや期限切れ等を一律に障害扱いして再発行しない。判定SQL・発行額は維持。
5. 正しいセッションと未使用チャレンジがあっても署名がない鍵追加・削除は双方403。鍵数・セッション数の不変を検査。
6. 退会成功後に当該アカウントの保管設定とIndexedDBの copies を削除。別アカウントを消さない。進行中の同期もアカウントを再確認。ブラウザの保存領域にアクセスできない場合は手動消去を案内。
7. 送信上限・現在残高・受付時残高を本文の前に表示。
8. 添付の選択順で空き枠まで取り込み、超過を通知。送信上限5件を維持。
9. 未読数を前景・背景ともタイトルに表示。内容・投稿者の記載なし。
10. Workerで静的JS/CSSのSet-Cookieを除去し、GET・HEADを検査。本番配信層の __cf_bm はCloudflareの管理対象。サイト全体の保護は無効化しない。
11. release.json に主要入力の SHA-256 を保存。設定画面は先頭12桁、HTMLの ne3xs-source と X-NE3XS-Source は全桁。node scripts/source-id.mjs が対象パス・長さ・内容から再計算する。両リポジトリで異なるコミットIDの対応は同期コミット本文を参照。対象は同スクリプトに列挙した入力であり、ホスト環境・秘密・本番バイナリ全体の署名ではない。
12. GitHub Actions の実行概要にコミット、入力ハッシュ、テスト内訳、監査の全重要度を掲載。スキップ、取消、TODOも検出。npm audit のHigh以上で失敗する条件は維持。

## 再実行手順

リポジトリ直下。出力先は作業ツリー外。free91 は旧比較コピー ../b91 が必要。テストと本番環境を混在させない。

```bash
export CHROME=/tmp/chromium WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false
mkdir -p ../q119
node scripts/source-id.mjs
for i in 1 2; do npm run build && node scripts/verify-release.mjs >../q119/id$i; done
diff -q ../q119/id1 ../q119/id2
for t in public refill network-policy check settlement103 free91; do node tests/$t.mjs; done
node --test tests/qa/launch-transport.mjs
node --test --test-concurrency=1 $(rg -l 'node:test' tests -g'*.mjs'|sort)
for t in release keyflow tabs spend navigation media http-loss; do python3 -Bu tests/qa/flow.py ../q119/$t $t; done
AXE_JS="$PWD/node_modules/axe-core/axe.min.js" python3 -Bu tests/qa/guest.py
python3 -Bu tests/qa/reply_render.py
npm audit --json --audit-level=high
python3 scripts/verify_spec.py
git diff --check
```

## 観測結果と範囲

- ビルド2回は既存の生成秘密値等の正規化後に一致。公開用JSはgzip 50,189 B、CSS 15,871 B。npm audit の全重要度0。
- WS無効で同一セッション・回答可能な質問を表示する可視2タブ。安定後70秒で31回と0回、リーダーを閉じた後6.5秒で残るタブが4回取得。Chromium 143、AMD EPYC 9V74、クロック未取得、並行試験中の1窓。仮想時計の単独70秒は空待機17〜18回、未回答保有32回。実回線や他のブラウザへの外挿は行わない。
- ローカル2アカウントの初答、Backによるホーム復帰、仮想パスキーでの追加・削除・失効・退会、5件までの選択、支払い確認・未読数・画面遷移を検査。4アカウントで回答3件、新規報酬3件、台帳差0。価格変更時の受付拒否、受領記録の再送・競合・0件応答も検査。
- ローカル自動テスト223件成功（既存222件と追加1件）。失敗・スキップ・取消・TODOは0。ゲスト画面も通過。実機、商用回線のWS、本番DB、10万同時接続は未検証。
