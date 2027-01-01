# NE3XS v117 依存監査と回帰試験

2027-01-01 JST。比較元は非公開 Sites v116（5ff9ad05d55cf4d302bdcf73fbc91a2fffa8f98c）。公開環境と GitHub main は変更しない。

## 監査結果

Node 24.24.0、npm 11.21.3。旧版の npm audit 36パッケージ（Critical 4、High 13、Moderate 18、Low 1）から全区分0件。22パッケージに固有の勧告があり、14件は下位依存の影響。末尾に旧勧告と版の照合を記載。新ロックの npm audit は total 939、脆弱性0。既知勧告の時点評価であり、未報告の欠陥や実環境での到達可能性の証明は含まない。

- Next、React、RSC、vinext、Vite と Cloudflare の開発環境を互換版に合わせた。直接の WebAuthn、drizzle-orm、zod、ipaddr.js の版は維持。
- 依存更新だけでは12件が残存。ws 8.23.4、fflate 0.8.4 の固定後は4件。残った Drizzle Kit 配下の @esbuild-kit/core-utils に限り esbuild 0.28.2 を指定。旧版の入れ子を再解決した。強制ダウングレードや監査除外なし。将来の親パッケージ更新時に固定の解除可否を再確認する。
- 隔離ディレクトリで ws のループバック往復、fflate の日本語 ZIP 往復、core-utils から解決した esbuild の TypeScript 変換を確認。npm ls --all は成功。
- Drizzle Kit の generate では旧版と新版で同じ履歴衝突（0017〜0019）が発生。終了値0でもエラー出力あり。履歴のないコピーでは設定を読めたが db/schema.ts は空。既存SQLと履歴は変更していない。今後スキーマを自動生成する前に要調査。
- Miniflare 5 で当初17件が設定の読み込みに失敗。標準 convertV4MiniflareOptions と TLS 証明書の内容、構造化ログに対応。テストの期待値変更はゲスト版表示のみ。vinext の比較処理は生成モジュールを実行せず解析し、ランダム値7個の形式と RSC ID、prerenderSecret のファイル間一致を検査してから比較する。安定したビルドIDと互換IDは比較対象。配布物には書き戻さない。
- クリーンビルド2回で90ファイルの正規化後のハッシュが一致。Vite の将来の設定読込方式と RSC のソースマップに警告あり。旧 esbuild-kit と node-domexception の非推奨警告も残る。

## ローカル検証

主な再実行コマンド。CI 相当のビルド比較は別コピーで dist と Vite/Next キャッシュを空にして2回実行。QA は Chromium 143 と仮想認証器、ローカルDBを使用。free91 は別途旧版 b91 の比較用コピーが必要。

```bash
npm ci --prefer-offline --no-audit
npm ls --all
npm audit --json
npm audit --include=dev --include=optional --include=peer --json
npm run db:generate # 履歴確認用の使い捨てコピーのみ
export WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false
npm run build
node scripts/verify-release.mjs
python3 scripts/verify_spec.py
for t in public refill network-policy check free91 files-storage; do node tests/$t.mjs; done
node --test --test-concurrency=1 $(rg -l 'node:test' tests -g'*.mjs' | sort)
export CHROME=/tmp/chromium
AXE_JS="$PWD/node_modules/axe-core/axe.min.js" python3 -Bu tests/qa/guest.py
for t in keyflow release spend navigation media http-loss; do python3 -Bu tests/qa/flow.py ../q117/$t $t; done
```

画面コードの差分は NE3XS v116 から v117 への版表示のみ。Worker、API、EMP、配信、予算、DB、同期設定は差分なし。公開 JS は gzip 49,803 → 49,802 B、CSS は 15,871 B のまま。ゲスト8条件、無料枠、添付のアクセス制御と削除、2アカウントのローカル認証と応答を確認。

追加の隔離シナリオは支払い、ナビゲーション、メディア、パスキー再認証・鍵追加・削除・セッション失効・退会、HTTP応答3回喪失後の復帰が成功。補助リクエストだけ localhost で接続断が再現し、同一リスナーの IPv4 アドレスで成功。テスト用 fetch は localhost の HTTPS に限定し、元の Host と Origin を維持して IPv4 ループバックへ1回送る。鍵変更の Cookie 判定は実際のページ URL に一致する Cookie を確認。テスト用制御は配布コードから分離。

ブラウザ試験並行中の直列テストでは221/222。64人の実タイマー試験でD1確認が3回で止まり、4回を要求する判定に失敗。単独再実行（node --test tests/qa/probe-rows.mjs）は読み取り197、5、5、195行、書き込み全て0で成功。遅延の直接原因は未確定。実装、タイマー、合格条件は変更していない。

10万アクティブ向け設定の回帰確認はローカルの範囲。WS不通・仮想時計70秒で空の答える17〜18回、未回答あり32回は旧版と同数。10万同時接続、実機パスキー、本番の実網・D1・外部CI・法務確認は未実施。総合公開判定は UNCERTAIN。

最終直列実行は222/222成功。失敗、取消、スキップ、TODOはすべて0。64人の監視も4回成立。全件終了後に node --test --test-name-pattern='a notified owner receives' tests/qa/owner-read.mjs で旧→新→新→旧の順に各24組を計測。AMD EPYC 9V74、クロック未取得、Node 24.24.0、ローカルMiniflare、同時ベンチなし。各回の中央値の範囲を示す。

|版|通常 ms|通知時 ms|通常・通知時の呼び出し数|通常・通知時の読み取り行数|書き込み行数|
|---|---|---|---|---|---|
|v116|49.55〜94.88|31.42〜44.60|2・1|17〜18・19〜20|各1|
|v117|69.93〜72.99|37.27〜38.19|2・1|18・20|各1|

新版の中央値は旧版の観測範囲内。環境負荷と試行数の制約から実網の遅延や性能同等性の統計的保証はできない。

## v116 の36件と v117 の照合

|パッケージ|旧重要度|旧版|新版|波及元または勧告|
|---|---|---|---|---|
| @babel/core | low | 7.29.0 | 7.29.21 | 下記勧告 |
| @cloudflare/vite-plugin | high | 1.37.1 | 1.72.4 | miniflare, wrangler, ws |
| @esbuild-kit/core-utils | moderate | 3.3.2 | 3.3.2 | esbuild |
| @esbuild-kit/esm-loader | moderate | 2.6.5 | 2.6.5 | @esbuild-kit/core-utils |
| @typescript-eslint/eslint-plugin | moderate | 8.59.3 | 8.79.0 | @typescript-eslint/type-utils, @typescript-eslint/utils |
| @typescript-eslint/parser | moderate | 8.59.3 | 8.79.0 | @typescript-eslint/typescript-estree |
| @typescript-eslint/type-utils | moderate | 8.59.3 | 8.79.0 | @typescript-eslint/typescript-estree, @typescript-eslint/utils |
| @typescript-eslint/typescript-estree | moderate | 8.59.3 | 8.79.0 | minimatch |
| @typescript-eslint/utils | moderate | 8.59.3 | 8.79.0 | @typescript-eslint/typescript-estree |
| @vercel/og | moderate | 0.8.6 | 1.0.3 | satori |
| baseline-browser-mapping | moderate | 2.10.30 | 2.11.46 | 下記勧告 |
| brace-expansion | high | 5.0.6, 1.1.14 | 5.1.6, 1.1.22 | 下記勧告 |
| browserslist | high | 4.28.2 | 4.30.0 | 下記勧告 |
| cross-spawn | critical | 7.0.6 | 7.1.2 | 下記勧告 |
| drizzle-kit | moderate | 0.31.10 | 0.31.11 | @esbuild-kit/esm-loader |
| es-toolkit | high | 1.50.0 | 1.54.0 | 下記勧告 |
| esbuild | moderate | 0.18.20, 0.25.12, 0.28.0, 0.27.3 | 0.25.12, 0.28.2 | 下記勧告 |
| fast-uri | moderate | 3.1.7 | 3.1.9 | 下記勧告 |
| fflate | moderate | 0.7.4 | 0.8.4 | 下記勧告 |
| image-size | high | 2.0.2 | 依存経路消滅 | 下記勧告 |
| js-yaml | high | 4.1.1 | 4.3.3 | 下記勧告 |
| miniflare | high | 4.20260515.0 | 5.20261217.0 | sharp, undici, ws |
| minimatch | moderate | 10.2.5, 3.1.5 | 11.0.33, 3.1.5 | 下記勧告 |
| next | critical | 16.3.4 | 16.5.3 | 下記勧告 |
| react-server-dom-webpack | critical | 19.2.6 | 19.3.1 | 下記勧告 |
| satori | moderate | 0.16.0 | 0.33.5 | 下記勧告 |
| semver | moderate | 7.8.0, 6.3.1, 7.8.5 | 7.8.6, 6.3.2 | 下記勧告 |
| sharp | high | 0.35.4 | 0.35.6, 0.35.5 | 下記勧告 |
| source-map-js | high | 1.2.1 | 1.3.0 | 下記勧告 |
| terser | moderate | 5.47.1 | 5.51.4 | 下記勧告 |
| typescript-eslint | moderate | 8.59.3 | 8.79.0 | @typescript-eslint/eslint-plugin, @typescript-eslint/parser, @typescript-eslint/typescript-estree, @typescript-eslint/utils |
| undici | high | 7.24.8 | 8.13.1 | 下記勧告 |
| vinext | high | 1.0.0-beta.5 | 1.4.9 | @vercel/og, image-size |
| vite | critical | 8.0.13 | 8.4.6 | 下記勧告 |
| wrangler | high | 4.92.0 | 4.176.1 | esbuild, miniflare |
| ws | high | 8.18.0 | 8.23.4 | 下記勧告 |

## 勧告別照合

旧監査の URL 重複を除いた 99 件。新版の全ロック版を npm semver.satisfies で各旧影響範囲に照合し、一致なし。

- @babel/core [GHSA-4x5r-pxfx-6jf8](https://github.com/advisories/GHSA-4x5r-pxfx-6jf8) @babel/core: Arbitrary File Read via sourceMappingURL Comment `<=7.29.0`
- baseline-browser-mapping [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv) baseline-browser-mapping process termination on invalid input causes denial of service `>=2.0.0 <2.11.0`
- brace-expansion [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) brace-expansion: DoS via exponential-time expansion of consecutive non-expanding {} groups `>=3.0.0 <5.0.7`
- brace-expansion [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) brace-expansion: DoS via unbounded expansion length causing an out-of-memory process crash `>=4.0.0 <5.0.8`
- brace-expansion [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) brace-expansion: DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation `<1.1.18`
- brace-expansion [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) brace-expansion: Quadratic-time expansion of the `{a},b}` rewrite causes CPU denial of service `>=4.0.0 <5.0.12`
- brace-expansion [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) brace-expansion: DoS via uncontrolled recursion on nested brace groups causing stack exhaustion `>=4.0.0 <5.0.11`
- brace-expansion [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) brace-expansion: DoS via uncontrolled recursion in parseCommaParts causing stack exhaustion `>=4.0.0 <5.0.10`
- browserslist [GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx) Browserslist: Unbounded memory growth (no cache eviction) via distinct query results, leading to eventual OOM `<=4.28.6`
- browserslist [GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g) Browserslist: Uncaught crash / prototype write via untrusted browserslist-stats.json custom stats (normalizeStats) `<=4.28.6`
- cross-spawn [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) cross-spawn: Command injection on Windows when spawning batch files `>=7.0.0 <7.1.0`
- cross-spawn [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) cross-spawn: Argument injection on Windows via backslashes before a double quote `>=7.0.4 <7.1.0`
- cross-spawn [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) cross-spawn: Command injection on Windows when the command is not a plain program name or path `>=7.0.0 <7.1.1`
- es-toolkit [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877) es-toolkit `compat` `template` compiles attacker-controlled options into executable source (three injection sites) `>=1.26.0 <1.53.1`
- esbuild [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99) esbuild enables any website to send any requests to the development server and read the response `<=0.24.2`
- esbuild [GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr) esbuild allows arbitrary file read when running the development server on Windows `>=0.27.3 <0.28.1`
- fast-uri [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) fast-uri vulnerable to inconsistent host case normalization via percent-encoded octets `>=3.0.0 <3.1.8`
- fast-uri [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) fast-uri vulnerable to URI scheme spoofing via percent-encoded scheme decoding `>=3.0.0 <3.1.9`
- fast-uri [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) fast-uri vulnerable to improper path equivalence in relative reference normalization `>=3.0.0 <3.1.9`
- fast-uri [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr) fast-uri vulnerable to host confusion via unchecked WHATWG host canonicalization `>=3.1.3 <3.1.9`
- fast-uri [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) fast-uri vulnerable to scheme injection via an unescaped first-segment colon in suffix references `>=3.0.0 <3.1.9`
- fflate [GHSA-px8p-9vwx-vf98](https://github.com/advisories/GHSA-px8p-9vwx-vf98) fflate unzipSync can enter an infinite loop when parsing malformed ZIP64 archives `>=0.7.0 <0.7.5`
- image-size [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) image-size: JXL and HEIF parsers allow denial of service through infinite loops `>=1.2.0 <=2.0.2`
- image-size [GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) image-size: ICNS parser allows denial of service through an infinite loop `>=0.6.3 <=2.0.2`
- js-yaml [GHSA-h67p-54hq-rp68](https://github.com/advisories/GHSA-h67p-54hq-rp68) JS-YAML: Quadratic-complexity DoS in merge key handling via repeated aliases `>=4.0.0 <=4.1.1`
- js-yaml [GHSA-52cp-r559-cp3m](https://github.com/advisories/GHSA-52cp-r559-cp3m) js-yaml: YAML merge-key chains can force quadratic CPU consumption `>=4.0.0 <4.3.0`
- js-yaml [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj) JS-YAML: Quadratic CPU consumption in !!omap resolution (3.x and 4.x) — CVE-2026-59870 fix not backported `>=4.0.0 <4.3.1`
- js-yaml [GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) js-yaml: maxTotalMergeKeys does not limit CPU use for empty merge sources `>=4.0.0 <4.3.2`
- js-yaml [GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j) js-yaml: Uncontrolled Resource Consumption `>=4.0.0 <4.3.3`
- minimatch [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) minimatch has potential denial of service via globparts amplification `>=7.0.0 <11.0.1`
- minimatch [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) minimatch: minimatch.escape() output matches more or less than the literal input `>=7.4.0 <=11.0.7`
- next [GHSA-vcvr-r3jv-pc5j](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j) Next.js: Remote Code Execution in next/og ImageResponse `>=16.2.0 <16.3.6`
- next [GHSA-3w37-wq28-93x7](https://github.com/advisories/GHSA-3w37-wq28-93x7) Next.js: Pending `use cache` fill can leak Draft Mode content into regular responses and persisted pages `>=16.3.0 <16.3.8`
- next [GHSA-4jqv-mc3x-m676](https://github.com/advisories/GHSA-4jqv-mc3x-m676) Next.js has cache poisoning of SSG and ISR pages in self-hosted applications `>=16.0.0 <16.3.8`
- next [GHSA-39w2-rjm5-chcv](https://github.com/advisories/GHSA-39w2-rjm5-chcv) Next.js has information disclosure in development server's Model Context Protocol endpoint `>=16.0.0 <16.3.8`
- next [GHSA-f87g-xv8r-7p7x](https://github.com/advisories/GHSA-f87g-xv8r-7p7x) Next.js has information disclosure in App Router metadata image routes via dynamicParams bypass `>=16.0.0 <16.3.8`
- next [GHSA-mcj8-r9mp-w47p](https://github.com/advisories/GHSA-mcj8-r9mp-w47p) Next.js has cache poisoning in SSG/ISR rendering that leads to cross-user content substitution and persistent denial of service `>=16.0.0 <16.3.8`
- next [GHSA-cjq9-62q9-8jv4](https://github.com/advisories/GHSA-cjq9-62q9-8jv4) Next.js has Server-Side Request Forgery in Image Optimization `>=16.0.0 <16.3.8`
- next [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw) Next.js: Unauthenticated Remote Code Execution in Image Optimization API when SVG files are used `>=16.0.0 <=16.4.0`
- next [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r) Next.js: Denial of Service in App Router using Server Actions `>=16.0.0 <=16.4.0`
- next [GHSA-h694-7cp9-m8p3](https://github.com/advisories/GHSA-h694-7cp9-m8p3) next.js cache leak across root param values in nested 'use cache' functions `>=16.3.0 <16.3.8`
- next [GHSA-673q-mjm6-r5xr](https://github.com/advisories/GHSA-673q-mjm6-r5xr) Next.js: Unauthenticated Remote Code Execution in `use cache` functions returning typed arrays `>=16.0.0 <=16.4.0`
- next [GHSA-mfr8-8qww-v76h](https://github.com/advisories/GHSA-mfr8-8qww-v76h) Next.js: Information disclosure across root params when a 'use cache' function is called through unstable_cache() `>=16.3.0 <=16.4.4`
- next [GHSA-vc7v-qv4w-wrv8](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8) Next.js: Cache leak across root param values in nested 'use cache' functions via delayed inner stream metadata `>=16.2.0 <=16.4.4`
- next [GHSA-7qx7-33qx-rqx2](https://github.com/advisories/GHSA-7qx7-33qx-rqx2) Next.js: SVG rejection bypass in the image optimization `>=16.0.0 <=16.4.4`
- next [GHSA-f3mh-rxg3-f5g2](https://github.com/advisories/GHSA-f3mh-rxg3-f5g2) Next.js: HttpOnly cookie exposure through internal response header on Next.js Edge runtime routes `>=16.0.0 <=16.4.4`
- next [GHSA-pc58-hwjq-p385](https://github.com/advisories/GHSA-pc58-hwjq-p385) Next.js: Cross-client response injection and disclosure in self-hosted Next.js applications forwarding fetched responses `>=16.0.0 <=16.4.4`
- next [GHSA-rhh4-g77r-r9qj](https://github.com/advisories/GHSA-rhh4-g77r-r9qj) Next.js: Cross-user cache disclosure and poisoning in Next.js use cache with binary arguments `>=16.0.0 <=16.4.4`
- react-server-dom-webpack [GHSA-wx67-qw84-cm4g](https://github.com/advisories/GHSA-wx67-qw84-cm4g) react-server-dom: Denial of Service in Server Functions `>=19.2.0 <19.2.8`
- react-server-dom-webpack [GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3) React: Unauthenticated Remote Code Execution in React Server Components `>=19.2.0 <19.2.9`
- satori [GHSA-wx4j-mvgx-mqwp](https://github.com/advisories/GHSA-wx4j-mvgx-mqwp) Satori-generated SVG has improper escaping `>=0.0.27 <0.33.5`
- semver [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) node-semver has Regular Expression Denial of Service (ReDoS) in range parsing `>=6.0.0 <6.3.2`
- sharp [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) sharp : Vulnerability in librsvg dependency CVE-2026-96889 `<0.35.5`
- source-map-js [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) source-map-js allows event-loop denial of service through indexed source-map section offsets `>=1.0.0 <1.2.2`
- terser [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44) Terser: Input sourcemap sourcesContent leaks, revealing input source code `>=5.0.0 <5.51.3`
- undici [GHSA-vmh5-mc38-953g](https://github.com/advisories/GHSA-vmh5-mc38-953g) undici vulnerable to TLS certificate validation bypass via dropped requestTls in SOCKS5 ProxyAgent `>=7.23.0 <7.28.0`
- undici [GHSA-p88m-4jfj-68fv](https://github.com/advisories/GHSA-p88m-4jfj-68fv) undici vulnerable to HTTP header injection via Set-Cookie percent-decoding `>=7.0.0 <7.28.0`
- undici [GHSA-hm92-r4w5-c3mj](https://github.com/advisories/GHSA-hm92-r4w5-c3mj) undici vulnerable to cross-origin request routing via SOCKS5 proxy pool reuse `>=7.23.0 <7.28.0`
- undici [GHSA-g8m3-5g58-fq7m](https://github.com/advisories/GHSA-g8m3-5g58-fq7m) undici vulnerable to Set-Cookie SameSite attribute downgrade via permissive substring matching `>=7.0.0 <7.28.0`
- undici [GHSA-pr7r-676h-xcf6](https://github.com/advisories/GHSA-pr7r-676h-xcf6) undici vulnerable to cross-user information disclosure via shared cache whitespace bypass `>=7.0.0 <7.28.0`
- undici [GHSA-8xcm-r25x-g524](https://github.com/advisories/GHSA-8xcm-r25x-g524) undici vulnerable to downstream response desynchronization via retry interceptor `>=7.0.0 <7.29.0`
- undici [GHSA-4cwx-7wf7-3272](https://github.com/advisories/GHSA-4cwx-7wf7-3272) undici vulnerable to cross-user information disclosure and parse-time crash via degenerate private cache directives `>=7.0.0 <7.29.0`
- undici [GHSA-m8rv-5g2x-5cg5](https://github.com/advisories/GHSA-m8rv-5g2x-5cg5) undici vulnerable to CRLF Injection via blob-like body 'type' property `>=7.0.0 <7.29.0`
- undici [GHSA-jr45-8vmc-qm54](https://github.com/advisories/GHSA-jr45-8vmc-qm54) undici vulnerable to cross-user information disclosure via whitespace around equals in Cache-Control directives `>=7.0.0 <7.29.0`
- undici [GHSA-v3r7-h72x-cjcm](https://github.com/advisories/GHSA-v3r7-h72x-cjcm) undici vulnerable to cookie attribute injection via unsanitized domain and unparsed setCookie fields `>=7.0.0 <7.29.0`
- undici [GHSA-35p6-xmwp-9g52](https://github.com/advisories/GHSA-35p6-xmwp-9g52) undici vulnerable to HTTP response queue poisoning via keep-alive socket reuse `>=7.0.0 <7.28.0`
- undici [GHSA-pmjh-fq2x-6v4x](https://github.com/advisories/GHSA-pmjh-fq2x-6v4x) undici vulnerable to Denial of Service via orphaned RetryHandler response body `>=7.11.0 <7.29.1`
- undici [GHSA-r53p-7pc4-xj5r](https://github.com/advisories/GHSA-r53p-7pc4-xj5r) undici vulnerable to downstream response splitting via retry interceptor `>=7.0.0 <7.29.1`
- undici [GHSA-rfgv-xxqx-mfg5](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5) undici vulnerable to Denial of Service via unrequested WebSocket subprotocol `>=7.0.0 <7.29.1`
- undici [GHSA-3xpg-4rpp-hhhm](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm) undici vulnerable to Denial of Service via unbounded decompression of compressed responses `>=7.15.0 <7.29.1`
- undici [GHSA-2jfj-6hjv-fm6j](https://github.com/advisories/GHSA-2jfj-6hjv-fm6j) undici vulnerable to cross-user cookie disclosure via Set-Cookie caching in shared caches `>=7.0.0 <7.29.1`
- undici [GHSA-2gqq-gqf2-x968](https://github.com/advisories/GHSA-2gqq-gqf2-x968) undici vulnerable to response truncation via oversized chunked responses in the dump interceptor `>=7.1.0 <7.29.1`
- undici [GHSA-w293-vg96-wgc3](https://github.com/advisories/GHSA-w293-vg96-wgc3) undici vulnerable to TLS certificate validation bypass via dropped connect options in BalancedPool `>=7.24.1 <7.29.1`
- undici [GHSA-8436-99hf-9mmv](https://github.com/advisories/GHSA-8436-99hf-9mmv) undici vulnerable to caching and replay of unsafe HTTP method responses `>=7.0.0 <7.29.1`
- undici [GHSA-rx4f-c7p8-82vq](https://github.com/advisories/GHSA-rx4f-c7p8-82vq) undici vulnerable to Denial of Service via WebSocketStream unclean close `>=7.0.0 <7.29.1`
- undici [GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685) undici vulnerable to Denial of Service via unbounded memory in the EventSource parser `>=7.0.0 <7.30.1`
- undici [GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472) undici vulnerable to Subresource Integrity bypass via non-lowercase algorithm tokens `>=7.15.0 <7.30.1`
- undici [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) undici vulnerable to Denial of Service via unhandled error on excessive content-encodings `>=7.18.0 <7.30.1`
- undici [GHSA-4w7w-5xrc-9h26](https://github.com/advisories/GHSA-4w7w-5xrc-9h26) undici vulnerable to cache poisoning and cross-user disclosure via cross-origin redirects `>=7.0.0 <7.30.1`
- undici [GHSA-2m5v-pch6-74hx](https://github.com/advisories/GHSA-2m5v-pch6-74hx) undici vulnerable to TLS certificate validation bypass via dropped tls options in Agent `>=7.0.0 <7.30.1`
- undici [GHSA-qrxm-fqhp-jwvm](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm) undici vulnerable to Denial of Service via TLS 1.2 certificate-changing renegotiation `>=7.0.0 <7.30.1`
- undici [GHSA-9fm3-97px-rjf6](https://github.com/advisories/GHSA-9fm3-97px-rjf6) undici WebSocket client vulnerable to Denial of Service via unbounded automatic PONG buffering `>=7.0.0 <7.30.1`
- undici [GHSA-55wc-3pg8-jfw6](https://github.com/advisories/GHSA-55wc-3pg8-jfw6) undici vulnerable to Denial of Service via unhandled exception in the decompress interceptor `>=7.15.0 <7.30.1`
- undici [GHSA-vxpw-j846-p89q](https://github.com/advisories/GHSA-vxpw-j846-p89q) undici WebSocket client vulnerable to denial of service via fragment count bypass `>=7.0.0 <7.28.0`
- vite [GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3) launch-editor: NTLMv2 hash disclosure via UNC path handling on Windows `>=8.0.0 <=8.0.15`
- vite [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv) launch-editor: escapeCmdArgs() omits % escaping on Windows `>=8.0.0 <=8.1.5`
- vite [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw) launch-editor: Editor CLI flag misinterpretation causing arbitrary command execution for some editors `>=8.0.0 <=8.1.5`
- vite [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm) launch-editor: `fs.existsSync()` existence check can be bypassed on Windows `>=8.0.0 <=8.1.5`
- vite [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw) Vite: Cross origin script execution through Vite custom middleware `>=8.0.0 <=8.1.5`
- vite [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22) Vite: Files outside `server.fs.allow` could be served when project paths match system paths on non-Windows machine `>=8.0.0 <=8.1.5`
- vite [GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff) vite: `server.fs.deny` bypass on Windows alternate paths `>=8.0.0 <=8.0.15`
- vite [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) Vite: Network-exposed development server permits remote code execution `>=8.0.0 <8.1.7`
- ws [GHSA-58qx-3vcg-4xpx](https://github.com/advisories/GHSA-58qx-3vcg-4xpx) ws: Uninitialized memory disclosure `>=8.0.0 <8.20.1`
- ws [GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p) ws: Memory exhaustion DoS from tiny fragments and data chunks `>=8.0.0 <8.21.0`
- ws [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) ws: Memory exhaustion DoS via unbounded automatic pong responses `>=8.0.0 <8.23.0`
- ws [GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234) ws: Memory exhaustion DoS via retained backing buffers `>=8.0.0 <8.23.2`
- ws [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr) ws: DoS via uncaught TypeError when parsing WebSocket frames `>=8.0.0 <8.23.2`
- ws [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) ws: DoS via unaborted decompression after payload limit exceeded `>=8.0.0 <8.23.4`
- ws [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525) ws: DoS via event loop blocking when parsing WebSocket frames `>=8.0.0 <8.23.4`
