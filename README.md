# DATA ATLAS

公開データをソフトウェアやAIから共通の方法で検索し、取得するためのカタログです。Webでも検索、対象地域・期間の指定、表での確認、CSVおよびJSONの保存ができます。REST、MCP、Webの取得処理は同じ静的スナップショットとライセンス判定を使います。

## ローカルで使う

[.node-version](.node-version) の Node.js 24.22.3 と npm 11.19.1 を使います。

```sh
npm ci
npm run check
npm run dev
```

ブラウザで http://127.0.0.1:3000 を開きます。電力アクセス率を検索し、指標、地域、開始年、終了年を選択して「データを取得」を押します。表の右上から CSV または JSON を保存できます。CSV は UTF-8 BOM、CRLF、メタデータ行付きです。JSONにはRESTと同じ観測値とメタデータを保存します。原典で明示された欠損は表では「—」、CSVでは空欄、JSONでは `null` です。数値の0はそのまま保存します。

```sh
curl 'http://127.0.0.1:3000/v1/search?q=exports&min_level=4'
curl 'http://127.0.0.1:3000/v1/datasets/wdi-eg-elc-accs-zs'
curl 'http://127.0.0.1:3000/v1/query' \
  -H 'Content-Type: application/json' \
  -d '{"dataset_id":"wdi-eg-elc-accs-zs","entities":["JPN","DEU"],"start_year":2020,"end_year":2022}'
```

稼働中のAPIは [OpenAPI JSON](http://127.0.0.1:3000/openapi.json) と [稼働状況](http://127.0.0.1:3000/v1/status) を返します。仕様の生成元は [scripts/openapi.ts](scripts/openapi.ts) です。静的ファイルとして出力するには `npm run build` を使用します。

### MCP

MCPクライアントで stdio コマンドを登録します。スクリプトを絶対パスで指定すると、クライアントの作業ディレクトリに依存しません。

```json
{
  "mcpServers": {
    "data-atlas": {
      "command": "node",
      "args": ["/absolute/path/to/data-atlas/apps/mcp/server.ts"]
    }
  }
}
```

`search_datasets` → `describe_dataset` → `fetch_data` の順で、ID、単位、収録範囲、利用条件を確認できます。年は整数、地域は大文字のISO3です。検索と観測値取得には `next_cursor` があり、継続時は同じ条件を使います。1リクエストで1系列・30地域・100年、1ページ最大1,000行です。原典に観測行が存在しない組み合わせには行を生成せず、警告と `partial` を返します。

## データと検証

- 2026-11-30にWorld Bank WDIの候補20系列と電力アクセスの代替1系列から定義、提供機関、指標別ライセンス表示、日本2020年の数値応答を確認しました。
- 配信は5系列・500行です。対象はBRA、DEU、JPN、USAの2000〜2024年で、原典が明示した欠損3行を含みます。詳細は [データ・権利の確認記録](docs/data-review.md) を参照してください。
- `npm run check` は型、JSON Schema、参照整合性、固定フィクスチャ、ローカルWorkerとMCPを検証します。
- `npm run test:web` はChromiumで検索、地域・期間選択、表、CSVとJSONを検証します。Chromiumの場所は `ATLAS_CHROMIUM` で指定できます。
- `npm run test:live` はWorld Bank APIと保存済み観測値を別のページサイズで比較します。期待値の更新は行いません。
- `npm run collect` は承認された系列だけを直列で再取得します。中断や取得失敗時は公開スナップショットの置換前に終了します。収集運用は [運用と拡張](docs/operations.md) を参照してください。

## 実装範囲

静的検索、WDIコネクタ、事前取得と権利制御、REST、ローカルMCP、検索・表・ダウンロードのWeb画面をPhase 1で実装しました。Cloudflare WorkersとStatic AssetsはMiniflareで統合検証します。公開MCP、外部APIのリアルタイム中継、他提供元のコネクタ、農地専用・地理空間機能は後続範囲です。`table` はレジストリで表現でき、取得処理は今回のWDI時系列を対象とします。運用予算とCloudflareアカウントの無料枠を確認できるまで、本番公開は保留です。

## Phase 2（v0.3）

[正式設計 v0.3](docs/design-v0.3.md) を基準とします。初回の `npm run build` が原典照合済み500行から配信版を作成します。RESTとMCPに同じ `ATLAS_DELIVERY_DIR` の絶対パスを設定できます。ブラウザでは「比較する指標（任意）」で追加指標を選びます。RESTとMCPでは次の形式を使用します。

```json
{"dataset_ids":["wdi-eg-elc-accs-zs","wdi-ne-exp-gnfs-cd"],"entities":["JPN"],"start_year":2020,"end_year":2022}
```

各列に独立した単位・出典を保持し、双方に存在する観測キーだけを結合します。[Phase 2の運用手順](docs/phase2-operations.md)

## WDI拡充と性能測定

[二段階のWDI収集計画と原典照合手順](docs/wdi-expansion.md)を使って、許可済み5系列の地域・期間を拡張します。合成データによるローカル試験は `npm run bench:scale` で実行できます。[性能測定結果](docs/scale-benchmark.md)

## v0.4

既存のREST・MCP・Webを維持し、観測データにはコンパクトJSONと系列別の検証済み索引を使用します。旧配信版は `npm run release -- migrate` で変換できます。[正式設計](docs/design-v0.4.md) · [配信形式の比較](docs/delivery-v04-benchmark.md) · [移行・運用](docs/delivery-v04-operations.md)

## 保存・復元と収集運用

[バックアップと復元](docs/backup-and-restore.md) · [収集拡大と提供元の優先順位](docs/collection-roadmap.md) · [Cloudflare公開前の確認](docs/cloudflare-launch-check.md)

[Windows PCでの永続保存・収集](docs/windows-operations.md) · [Eurostatの実データと照合](docs/eurostat-pilot.md)

[公式一括取得・追加系列・小規模公開版の調査](docs/bulk-collection-review.md)
