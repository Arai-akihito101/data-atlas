# DATA ATLAS v0.5

2026年12月1日承認。基準は `d4713a4`、配信6系列・509行、許諾12系列。v0.4の権利・撤回・排他・バックアップおよびREST、Web、MCPの互換性を引き継ぐ。商用利用可能な実データの収集と公開を先行し、無人収集を並行して整備する。追加の支出や自動課金は禁止。

## 実装開始時点

* WDIは公式CSV ZIPを優先。カタログ公称269.4 MBに対して、受信上限320 MiB、ZIPメンバーの展開上限1 GiB、1回1リクエスト、同時1、10分、即時再試行0、週1回の保守的な確認間隔を設定した。初回から旧WDI台帳の24時間待機を適用する。サーバーが明示した待機時間が長ければ延長する。既存APIとEurostatの制限は移行検証まで維持する。[収集ポリシー](../registry/policy/collection-v05.json) · [WDI公式カタログ](https://datacatalog.worldbank.org/search/dataset/0037712/world-development-indicators)
* 原本層では送信先、TLS、公開IPv4、取得容量、ZIP構造、SHA-256を確認する。ZIPを一時領域で扱い、全体の永続保存はしない。次の配布照会には同じ範囲と権利レジストリに対応するETagとLast-Modifiedを使う。変換層では承認済みかつ撤回されていない系列と非集計地域を選び、主キー、形式、メタデータ、数値の有限性を検証する。数値、空セル、行の不在を別に記録し、選択範囲のハッシュを作る。独立照合用に系列・国を分けて期間端、値域端、空セルの標本キーを抽出する。標本を公式値と照合する処理と原子的な配信反映は後続。現段階の出力は隔離された候補で、実収録には算入しない。
* 一次提供元・契約・資料に共通根拠がある場合はグループ審査を用い、個別条件と第三者例外を優先する。WDI全体やライセンス欄だけで許諾しない。農業・土地利用・水資源を優先し、種別ごとに保存・加工・商用利用・再配布の権限を管理する。
* Driveは非公開アーカイブ、Cloudflareは小さく分割した配信・検索を担当する。Parquetマスター、チャンクサイズの拡大、需要計測の実装は実収録と公開条件に合わせる。需要計測には検索の件数・ゼロ件、系列別参照、利用経路、ダウンロード、エラーだけを使い、入力文字列・IP・利用者識別子を独自に保存しない。現時点で本番URLはない。

## 実行

既存の最新台帳・撤回一覧を持つ唯一の収集ホストで、専用の非公開ローカルディレクトリを使う。ネットワークの管理ポリシーで直接通信が許可される環境向け。経路を無理に変更しない。

```sh
node scripts/collect-wdi-bulk.ts /private/wdi-candidate.json --code EG.ELC.ACCS.ZS --country JPN --start 2021 --end 2024
```

`ATLAS_ARCHIVE_DIR` と `ATLAS_DELIVERY_DIR` を稼働ストアへ指定する。候補ファイルは新規パスが必要。試行結果はアーカイブ内の `control/wdi-bulk-state.json` に記録され、標準のバックアップとともに復元できる。バックアップには候補JSONそのものは含まれないため、照合後に候補の来歴と許諾済み抽出原本を保存する実装が残っている。

## 無人収集の認証

標準のGitHubホストランナーを公開リポジトリの範囲で使用する。現段階の手動Drive preflightは保護された `main` から読み取りのみ実行する。PRには秘密を渡さない。Driveとの読み書き、最新台帳の引き継ぎ、読戻し、失敗時の停止が一連で確認できるまで定期収集を有効にしない。公的リポジトリの定期ワークフローは60日間アクティビティがないと無効になる。[GitHub Actionsの料金](https://docs.github.com/en/billing/concepts/product-billing/github-actions) · [定期実行](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

所有者はGoogle Cloudの **Google Auth Platform → Audience** で利用できる公開状態を確認し、**Clients** で専用OAuthクライアントを用意する。テスト状態の短期トークンは本運用に採用しない。オフライン認証では `drive.file` のみ同意し、既存フォルダをアプリから開けなければGoogle Pickerで明示的に許可するか、同クライアントで専用の非公開フォルダを作成する。GitHub **Settings → Environments → data-atlas-drive** にmainのブランチ制限を設定し、`ATLAS_DRIVE_CLIENT_ID`、`ATLAS_DRIVE_CLIENT_SECRET`、`ATLAS_DRIVE_REFRESH_TOKEN`、`ATLAS_DRIVE_FOLDER_ID` を環境シークレットとして登録する。値をチャットやGitに貼らない。Workflowはスコープ、非共有の所有フォルダへの読み書き権限、100 GB予算と20%余裕を確認する。請求アカウント・Scaled Tierは有効化しない。[Driveスコープ](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) · [料金ティア](https://developers.google.com/workspace/guides/quota-pricing)

## 到達条件

ベータは原典照合済み実データと検索・取得の利用検証を優先する。1万〜10万行は目安。無人収集は連続2回の永続保存・読み戻しまで成功を数える。その後は需要と容量を実測し、100万〜1,000万行への拡張、さらに大きな規模の要否を判断する。合成行・未検証候補は実績から除外する。
