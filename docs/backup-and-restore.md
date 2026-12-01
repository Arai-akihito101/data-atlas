# バックアップと復元

## 確認結果

Google Drive連携で認証済みプロフィールは読み取れた。利用可能容量を返す `about.get(fields=storageQuota)` が連携ツールに公開されておらず、共有ブラウザのGoogle One容量画面はログインを要求した。アカウントの実残容量とAPIプロジェクトの課金設定、アプリ用OAuthと保存先の権限は未確認。Standard TierはGoogleの案内では無課金、Scaled Tierには従量課金条件がある。アカウント・アプリの実設定を確認できるまでDriveに書き込まない。[Drive 容量API](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get) · [Drive APIの利用制限と課金](https://developers.google.com/workspace/drive/api/guides/limits)

次の確認には、対象アカウントの `storageQuota.limit`・`usage`、対象プロジェクトの無課金ティア・課金防止設定、アプリ用の最小権限 `drive.file`、専用の非共有保存先での読み書き権限を使う。実際の残量と日次クォータが確認できた場合だけ、他用途差し引き後の20%以内で単一小規模バックアップを試す。アカウント全体の権限や既存の個人データへのアクセスは不要。Cloudflareは購読APIがHTTP 403であり、同じ作業には使用しない。公開GitHubにデータのバックアップは置かない。

作業環境の空き容量は約7.00 GBと確認した。環境外から再接続できる永続ボリュームは確認できていないため、一時領域は永続バックアップと数えない。

## 保存と復元

```sh
npm run backup -- export /private-volume/atlas-backup-2026-11-30
# コマンドが出すmanifest.jsonのSHA-256をバックアップとは別経路で保管
ATLAS_RESTORE_REVOCATIONS=/trusted/current-revocations.json \
  npm run backup -- restore /mounted-backups/atlas-backup-2026-11-30 /private-volume/atlas-restored TRUSTED_SHA256
```

保存先と復元先は作成前の専用ディレクトリを指定する。バックアップは現在版の観測データ、系列索引、配信ルート、指定レジストリ、収集間隔台帳、完了済みの収集の原典・正規化済みデータ・履歴を含む。現行ルートが参照するファイルと、収集チェックポイントに掲載されたファイルのみを選ぶ。未完了の実行は対象外として件数を表示する。撤回済み・再配布制限のある系列を含むアーカイブは処理を停止する。

別の実行環境には同一のGitコミットをチェックアウトし、バックアップと独立経路で伝えたマニフェストSHA-256を渡す。最新の撤回リストを信頼できる運用元から受領し、配列JSONで渡す。現行配信があるホストではその撤回も確認する。バックアップが現在の撤回を欠く場合は復元を拒否する。各オブジェクトのサイズとSHA-256、レジストリの一致、配信とアーカイブの参照整合性を検証し、最後に `restored.json` を作る。既存の復元先は上書きしない。作業環境からの無断送信、クラウド認証、ZIPの無制限展開は必要ない。

検証完了後は `ATLAS_DELIVERY_DIR` と `ATLAS_ARCHIVE_DIR` を復元済みの各ディレクトリに切り替える。試験用の復元先で実収集を起動しない。正式に収集元を切り替える際は、旧環境の収集を止めて最終取得時刻を確認し、最新のバックアップを復元してから次のコマンドで台帳を引き継ぐ。現行値と復元値の大きいほうを採用する。外部ストアに移行する場合も同時に二環境から収集しない。

```sh
npm run backup -- adopt-ledger /private-volume/atlas-restored
```

## 復元ドリル

既存の原典照合済み500行を含む配信版を、19オブジェクト・73,405 Bと3,201 Bのマニフェストとして書き出した。元の配信とは異なるパスとNodeプロセスで復元し、500行、明示的null 3行、版IDの一致を確認した。復元対象に現行の原典アーカイブはなかった。CIの隔離フィクスチャでは、原典応答、gzip済み正規化ファイル、収集履歴を新規環境への復元で検証し、改ざんと撤回情報の欠落を拒否した。Driveへの実アップロードと、環境を終了・破棄した後の永続ストレージからの復元は未検証。

## Google Driveへの保存

所有者指定の非公開フォルダに対する現在の運用と認証は、[Google Driveへの永続バックアップ](drive-backup.md) を参照する。
