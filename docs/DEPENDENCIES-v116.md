# v116 依存関係の確認 2027-01-01

このリポジトリの package-lock.json に対し npm audit --json を実行。36パッケージ（Critical 4、High 13、Moderate 18、Low 1）。件数は依存経由の警告を含み、独立した脆弱性数ではない。監査29の個票・当時のDBがないため28件との一対一照合は未確定。

Worker の fetch は NE3XS 独自ルートを処理し、その他を404にする。Next.js や RSC の一般的なサーバー経路へリクエストを引き渡していない。ライブラリ各関数の完全な到達性は未証明。ビルド・開発環境への影響は残る。パスキー・DBの修正にツールチェーンの一括更新を混ぜていない。

Critical のうち next は通常の依存、react-server-dom-webpack、vite、cross-spawn は開発依存。フレームワーク一式の互換更新を独立に検証する。CI は High 以上を検出すると失敗する。下表の用途は一次分類であり、dev はロック上の分類。

|対象|インストール版|重大度|区分|主な用途|npmの根拠（番号または経由先）|
|---|---|---|---|---|---|
|cross-spawn|7.0.6|critical|dev|共通ライブラリ|[1250823](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [1251546](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), [1251581](https://github.com/advisories/GHSA-w3gc-668g-rf8f)|
|next|16.3.4|critical|通常|フレームワーク|[1240609](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j), [1241489](https://github.com/advisories/GHSA-3w37-wq28-93x7), [1241490](https://github.com/advisories/GHSA-4jqv-mc3x-m676), [1241492](https://github.com/advisories/GHSA-39w2-rjm5-chcv), [1241493](https://github.com/advisories/GHSA-f87g-xv8r-7p7x), [1241495](https://github.com/advisories/GHSA-mcj8-r9mp-w47p), [1241496](https://github.com/advisories/GHSA-cjq9-62q9-8jv4), [1242816](https://github.com/advisories/GHSA-2464-fhr4-w9xw), [1242818](https://github.com/advisories/GHSA-p3m5-59mp-jv5r), [1242825](https://github.com/advisories/GHSA-h694-7cp9-m8p3), [1242859](https://github.com/advisories/GHSA-673q-mjm6-r5xr), [1247486](https://github.com/advisories/GHSA-mfr8-8qww-v76h), [1247712](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8), [1248078](https://github.com/advisories/GHSA-7qx7-33qx-rqx2), [1248080](https://github.com/advisories/GHSA-f3mh-rxg3-f5g2), [1248083](https://github.com/advisories/GHSA-pc58-hwjq-p385), [1248084](https://github.com/advisories/GHSA-rhh4-g77r-r9qj)|
|react-server-dom-webpack|19.2.6|critical|dev|フレームワーク|[1124314](https://github.com/advisories/GHSA-wx67-qw84-cm4g), [1246055](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3)|
|vite|8.0.13|critical|dev|ビルド|[1120786](https://github.com/advisories/GHSA-v6wh-96g9-6wx3), [1242624](https://github.com/advisories/GHSA-698v-4r3x-3vcv), [1242653](https://github.com/advisories/GHSA-r825-w8mm-5pxw), [1242660](https://github.com/advisories/GHSA-587h-7wmj-h5pm), [1242726](https://github.com/advisories/GHSA-9jrq-w75r-8gcw), [1242732](https://github.com/advisories/GHSA-rq7h-c2jc-7f22), [1243434](https://github.com/advisories/GHSA-fx2h-pf6j-xcff), [1253288](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)|
|@cloudflare/vite-plugin|1.37.1|high|dev|ローカル実行・配備|miniflare, wrangler, ws|
|brace-expansion|1.1.14, 5.0.6|high|dev|共通ライブラリ|[1123897](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp), [1123898](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp), [1130588](https://github.com/advisories/GHSA-mh99-v99m-4gvg), [1130591](https://github.com/advisories/GHSA-mh99-v99m-4gvg), [1130734](https://github.com/advisories/GHSA-rgw5-rvv9-x895), [1130737](https://github.com/advisories/GHSA-rgw5-rvv9-x895), [1240100](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr), [1240103](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr), [1240104](https://github.com/advisories/GHSA-qhr7-859c-m2p7), [1240107](https://github.com/advisories/GHSA-qhr7-859c-m2p7), [1240108](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p), [1240111](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p)|
|browserslist|4.28.2|high|dev|ビルド|[1153171](https://github.com/advisories/GHSA-c83g-rgw3-j3cx), [1153172](https://github.com/advisories/GHSA-73wf-gq98-2v4g)|
|es-toolkit|1.50.0|high|通常|共通ライブラリ|[1254465](https://github.com/advisories/GHSA-mc5p-3gj7-h877)|
|image-size|2.0.2|high|dev|画像処理|[1239765](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq), [1239766](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr)|
|js-yaml|4.1.1|high|dev|共通ライブラリ|[1121860](https://github.com/advisories/GHSA-h67p-54hq-rp68), [1123911](https://github.com/advisories/GHSA-52cp-r559-cp3m), [1138115](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj), [1193727](https://github.com/advisories/GHSA-2883-xcg3-v3hh), [1255210](https://github.com/advisories/GHSA-2xrw-5p2q-h55j)|
|miniflare|4.20260515.0|high|dev|ローカル実行・配備|sharp, undici, ws|
|sharp|0.35.4|high|通常|画像処理|[1241331](https://github.com/advisories/GHSA-wq5f-xc86-pv6w)|
|source-map-js|1.2.1|high|通常|ビルド|[1241209](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)|
|undici|7.24.8|high|dev|ローカル実行・配備|[1121187](https://github.com/advisories/GHSA-vmh5-mc38-953g), [1121241](https://github.com/advisories/GHSA-p88m-4jfj-68fv), [1121247](https://github.com/advisories/GHSA-hm92-r4w5-c3mj), [1121254](https://github.com/advisories/GHSA-g8m3-5g58-fq7m), [1121428](https://github.com/advisories/GHSA-pr7r-676h-xcf6), [1130715](https://github.com/advisories/GHSA-8xcm-r25x-g524), [1130718](https://github.com/advisories/GHSA-4cwx-7wf7-3272), [1130726](https://github.com/advisories/GHSA-m8rv-5g2x-5cg5), [1130729](https://github.com/advisories/GHSA-jr45-8vmc-qm54), [1130731](https://github.com/advisories/GHSA-v3r7-h72x-cjcm), [1137242](https://github.com/advisories/GHSA-35p6-xmwp-9g52), [1240036](https://github.com/advisories/GHSA-pmjh-fq2x-6v4x), [1240038](https://github.com/advisories/GHSA-r53p-7pc4-xj5r), [1240041](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5), [1240044](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm), [1240046](https://github.com/advisories/GHSA-2jfj-6hjv-fm6j), [1240048](https://github.com/advisories/GHSA-2gqq-gqf2-x968), [1240050](https://github.com/advisories/GHSA-w293-vg96-wgc3), [1240052](https://github.com/advisories/GHSA-8436-99hf-9mmv), [1240055](https://github.com/advisories/GHSA-rx4f-c7p8-82vq), [1243078](https://github.com/advisories/GHSA-4qv8-2p9j-2685), [1243081](https://github.com/advisories/GHSA-f72v-6w45-q472), [1243113](https://github.com/advisories/GHSA-xjj6-f33q-929c), [1243473](https://github.com/advisories/GHSA-4w7w-5xrc-9h26), [1243475](https://github.com/advisories/GHSA-2m5v-pch6-74hx), [1243478](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm), [1243481](https://github.com/advisories/GHSA-9fm3-97px-rjf6), [1243484](https://github.com/advisories/GHSA-55wc-3pg8-jfw6), [1244533](https://github.com/advisories/GHSA-vxpw-j846-p89q)|
|vinext|1.0.0-beta.5|high|dev|フレームワーク|@vercel/og, image-size|
|wrangler|4.92.0|high|dev|ローカル実行・配備|esbuild, miniflare|
|ws|8.18.0|high|dev|ローカル実行・配備|[1119108](https://github.com/advisories/GHSA-58qx-3vcg-4xpx), [1123259](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), [1251030](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), [1255200](https://github.com/advisories/GHSA-rx28-c24h-x234), [1255213](https://github.com/advisories/GHSA-w7p6-25gg-jppr), [1255226](https://github.com/advisories/GHSA-8862-65x6-997w), [1255230](https://github.com/advisories/GHSA-25qv-j4h4-x525)|
|@esbuild-kit/core-utils|3.3.2|moderate|dev|DB開発ツール|esbuild|
|@esbuild-kit/esm-loader|2.6.5|moderate|dev|DB開発ツール|@esbuild-kit/core-utils|
|@typescript-eslint/eslint-plugin|8.59.3|moderate|dev|静的検査|@typescript-eslint/type-utils, @typescript-eslint/utils|
|@typescript-eslint/parser|8.59.3|moderate|dev|静的検査|@typescript-eslint/typescript-estree|
|@typescript-eslint/type-utils|8.59.3|moderate|dev|静的検査|@typescript-eslint/typescript-estree, @typescript-eslint/utils|
|@typescript-eslint/typescript-estree|8.59.3|moderate|dev|静的検査|minimatch|
|@typescript-eslint/utils|8.59.3|moderate|dev|静的検査|@typescript-eslint/typescript-estree|
|@vercel/og|0.8.6|moderate|dev|フレームワーク|satori|
|baseline-browser-mapping|2.10.30|moderate|通常|ビルド|[1193686](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv)|
|drizzle-kit|0.31.10|moderate|dev|DB開発ツール|@esbuild-kit/esm-loader|
|esbuild|0.18.20, 0.27.3, 0.28.0|moderate|dev|ビルド|[1102341](https://github.com/advisories/GHSA-67mh-4wv8-2f99), [1120680](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)|
|fast-uri|3.1.7|moderate|通常|共通ライブラリ|[1240091](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj), [1243098](https://github.com/advisories/GHSA-w74x-v6f9-j3xg), [1243101](https://github.com/advisories/GHSA-xhq7-xmqj-769h), [1243104](https://github.com/advisories/GHSA-wjr9-j795-jxcr), [1243107](https://github.com/advisories/GHSA-333x-w4r6-6crp)|
|fflate|0.7.4|moderate|dev|共通ライブラリ|[1164783](https://github.com/advisories/GHSA-px8p-9vwx-vf98)|
|minimatch|10.2.5|moderate|dev|共通ライブラリ|[1244623](https://github.com/advisories/GHSA-g3hv-75wg-m249), [1251034](https://github.com/advisories/GHSA-c859-jr93-m5j4)|
|satori|0.16.0|moderate|dev|フレームワーク|[1243436](https://github.com/advisories/GHSA-wx4j-mvgx-mqwp)|
|semver|6.3.1, 7.8.0, 7.8.5|moderate|通常|共通ライブラリ|[1253088](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), [1253089](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)|
|terser|5.47.1|moderate|dev|ビルド|[1251040](https://github.com/advisories/GHSA-6jpm-p5cq-9q44)|
|typescript-eslint|8.59.3|moderate|dev|静的検査|@typescript-eslint/eslint-plugin, @typescript-eslint/parser, @typescript-eslint/typescript-estree, @typescript-eslint/utils|
|@babel/core|7.29.0|low|dev|ビルド|[1123528](https://github.com/advisories/GHSA-4x5r-pxfx-6jf8)|
