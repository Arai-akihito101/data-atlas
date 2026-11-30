# Phase 2 ローカル運用

```sh
npm ci
npm run check
npm run test:web
npm run audit:repo
npm run dev
```

既定の `.atlas-delivery` と `.atlas-archive` は作業ディレクトリ下です。運用時には `ATLAS_DELIVERY_DIR` と `ATLAS_ARCHIVE_DIR` で別々の非公開の永続ディレクトリを指定します。別ディレクトリから起動するMCPには配信先の絶対パスを環境変数で渡します。Workerの内部バインディングは配信層だけを参照します。

```sh
npm run release -- bootstrap
npm run collect -- 2026-12-01-refresh
npm run collect -- 2026-12-02-exports wdi-ne-exp-gnfs-cd
npm run retention -- 90 3
```

収集は承認済みの4か国・2000〜2024年を3年区分に分けて実行します。中断時は24時間間隔を守り、同じ実行ID・同じ系列で再開します。保存済みの原典とgzip CSVをハッシュ検証し、完了済み単位を再取得しません。改訂日変更やキー消失は要確認です。原典比較は別途 `npm run test:live` で実施できます。仮のテスト応答は隔離された一時ストアにのみ書き込みます。保持コマンドの既定は報告モードです。アーカイブは実行記録が5件に達すると新規取得を拒否します。権利とバックアップを確認した運用者は、期限・世代を確認のうえ `npm run retention -- 90 3 --apply` で該当するアーカイブだけを削除できます。

範囲拡大は承認済み系列を使い、`ATLAS_COLLECTION_PLAN` にJSON配列を指定します。単位の例は `{"id":"exports-jpn-2020","dataset":"wdi-ne-exp-gnfs-cd","region":["JPN"],"start":2020,"end":2024}` です。各単位は30地域・10年まで、計画は300単位まで。更新する系列では既存公開範囲と追加範囲を計画に含めます。原典の利用上限、期限、現在版と新しいカバレッジを確認してから実行してください。

権利変更時に `npm run release -- revoke <dataset_id>` を実行します。現在版と拒否状態が原子的に更新されます。後続の公開版切替も拒否を維持します。既に受け取ったデータは回収できません。将来本番を公開する場合は、その前に拒否リストを旧版・プレビューでも参照する仕組み、CDN停止、入口でのアカウント予算制限を用意します。

Cloudflare本番のプラン確認と入口制限、Driveの保存容量・アプリOAuth・APIティアの確認は未完了です。GitHubではソース、設計書、運用文書、テストを管理します。登録・更新前に、公開予定のファイルと履歴を検査します。 [GitHubリポジトリ](https://github.com/Arai-akihito101/data-atlas)
