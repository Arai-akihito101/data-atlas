# 運用と拡張

Phase 2の現行手順は [ローカル運用](phase2-operations.md) を参照。以下に初期設計の記録を維持する。

## 取得・検証

`npm run collect` は有効な WDI コネクタを検証し、再配布可能な指標だけを処理します。リポジトリにローカルの排他ロックを作成し、実行開始から24時間は再実行を拒否します。ネットワークはHTTPSの固定ホスト・パスのみです。通常モードはDNSで確認したパブリックIPv4アドレスに接続し、元のホスト名でTLSを検証します。リダイレクトを拒否し、1.2秒以上の間隔、1実行60件、1系列6ページ、15秒・2 MiBを上限とします。429応答時はその実行を停止します。異常終了でロックが残った場合は、収集プロセスが終了したことを確認してからロックを解除してください。

DNSとTLSを管理側が検証する、信頼済みのHTTPSプロキシが必須な環境では、通常の `HTTPS_PROXY` 設定と `ATLAS_TRUST_HTTPS_PROXY=1` を使えます。接続先制限、DNSの公開IPv4チェック、TLS、リダイレクト拒否はこのモードでも必要です。プロキシが組織のCAを用いる場合は、NodeがそのCAを信頼するよう環境を設定します。REST・MCP・Webの観測値取得は保存済みデータを読んで応答します。

ライブ比較は観測行、地域、年、値、明示的なnull、原典の改訂日を確認します。原典が改訂された場合は現行規約と変更を再確認し、収集と検証を別々に実行します。比較試験は収集と同じ排他ロックを使用し、スナップショットを書き換えません。

## Cloudflare公開の判定

`npm run build` でWorkerのESモジュール `dist/worker.js` とStatic Assetsの `dist/web` を生成します。実行設定は [cloudflare-runtime.json](../apps/api/cloudflare-runtime.json) を参照してください。ローカルでは同じWorkerと静的アセットをMiniflareで検証します。固定したworkerdが扱える日付に合わせて互換日付は2026-07-30です。

公式上限はWorkers Freeで1アカウントあたり100,000リクエスト/日、UTC 0時リセットです。Cloudflare Workersの前にアカウント全体で強制できる上限を確認し、既存ワークロードを含めた残余無料枠の20%以下を日次予算とします。ログや別サービスを有効にする際はそれぞれの無料枠も確認します。アカウントの購読情報を読むAPIは今回HTTP 403を返し、Freeプランと使用量を確定できなかったため、公開操作を保留しました。[Workers上限](https://developers.cloudflare.com/workers/platform/limits/#daily-requests) · [Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/)

本番用の `BUDGET` バインディングは `POST https://budget.internal/consume` に204を返した場合だけAPI処理を許可します。バインディングなし、または204以外の応答では `BUDGET_EXHAUSTED` を返します。本番の共有カウンターとWorkerの手前でのアカウント単位の制限は未構成です。Worker内で拒否してもWorkerへの着信はアカウント枠に数えられるため、公開前に入口の制限も必要です。`ATLAS_LOCAL=1` はローカル試験用です。

公開MCPの接続方式・スロットリング・セキュリティ・無料枠評価は別途必要です。

## レジストリと拡張

提供元、コネクタ、データセット、意味対応、ライセンスはJSONファイルとして独立しています。Ajvは未定義フィールド、許可リスト外のホスト・アダプター、無効な量制限を拒否し、ビルド時に参照とスナップショットの範囲を検証します。実行可能なコードはコネクタ定義から読み出しません。

アダプターは応答を取得し、ノーマライザーは指標・地域・時間・値を検証します。ISO3・暦年の意味対応は別レジストリに保存し、配信が検証済みの系列をLevel 4とします。結合規則の検証を伴うLevel 5は未実装です。将来のテーブルや地理空間形式には形式別のスキーマと配信処理を追加し、検索とライセンス制御を再利用できます。静的インデックスとスナップショットで今回の規模を処理できるため、D1は導入していません。

[Indicators API](https://datahelpdesk.worldbank.org/knowledgebase/articles/889392) · [MCP Tools仕様](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)
