# Google Driveへの永続バックアップ

2026-11-30の所有者承認により、v0.4設計で保留していたDrive書き込みを、専用の非公開フォルダへのバックアップに限って使う。稼働中のアーカイブ、配信ストア、台帳、排他ファイルは収集ホストのローカルディスクに置く。収集元は1台。Driveは復元元とし、Web配信や複数ホスト間の排他に使用しない。収集60リクエスト上限、既存の待機時間、許諾レジストリ、撤回判定は従来どおり。

## 容量と課金

所有者が確認した既存枠は5 TB、使用済み0.14 GB。DATA ATLASの初期予算は100 GB（100,000,000,000バイト）。アプリはDrive for desktopで見える専用フォルダの既存ファイルを合計し、残り容量の範囲で新しい世代へ出力する。既存の1 GiBのバックアップデータ上限も適用される。上限到達時は処理が止まり、世代は自動削除しない。専用フォルダは収集ホスト1台からのみ書き込み、Driveの全体使用量、ゴミ箱、同期状況はGoogle画面で確認する。ローカル集計はGoogle側の同期キューや契約クォータを取得しない。

Drive for desktopを既存契約のストレージ内で使う。アプリ用のCloudプロジェクト、APIキー、OAuthクライアント、請求アカウント、Scaled Tierは作成・有効化しない。Codexの接続確認は別経路で、接続済みGoogle Driveコネクタを使用した。継続運用ではコネクタの認証やクォータに依存しない。[Google Drive for desktopの設定](https://support.google.com/drive/answer/13470231) · [Google Workspace APIの料金](https://developers.google.com/workspace/guides/quota-pricing)

## 所有者が行う認証

1. 収集に使うWindows PCで [Drive for desktop](https://support.google.com/drive/answer/10838124) を開き、アプリをインストールする。タスクバーのDriveアイコン → **ログイン** → ブラウザで専用フォルダの所有者アカウントを選ぶ。組織の管理端末なら、Drive for desktopの利用が許可されていることも確認する。ChatGPTの連携で済ませた認証とは独立している。
2. Driveアイコン → **歯車 → 設定 → Google Drive** で **ファイルをストリーミング** を選び、エクスプローラーで **Google Drive → マイドライブ → DATA ATLAS** を開く。初回にフォルダがWeb上の専用フォルダと同じこと、試験ファイルが見えることを確認する。フォルダの完全パスを控える。例は `G:\My Drive\DATA ATLAS`。同期先とローカル稼働領域を重ねない。
3. タスクスケジューラで自動化する場合は、Drive for desktopにサインインしたWindowsユーザーで、**ユーザーがログオンしているときのみ実行する** を使う。同じホストとチェックアウトから実行し、収集原典への既存待機時間に従う。二重起動を防ぐ設定は **設定 → タスクが既に実行中の場合 → 新しいインスタンスを開始しない**。

## バックアップと収集後の継続保存

有効な前回台帳を復元してから、既存の配信とアーカイブを指定する。元台帳が失われた場合、旧環境の停止証跡と24時間以上の待機を含む[復旧手順](https://github.com/Arai-akihito101/data-atlas/blob/369f828/docs/collection-recovery.md)を先に適用する。試験用の時刻や空の台帳から本番を開始しない。

```powershell
Set-Location 'C:\Repos\data-atlas'
$env:ATLAS_DELIVERY_DIR = 'D:\AtlasData\delivery'
$env:ATLAS_ARCHIVE_DIR = 'D:\AtlasData\archive'
npm.cmd run backup -- export-drive 'G:\My Drive\DATA ATLAS'
```

成功出力に世代名と `manifest.json` のSHA-256が含まれる。稼働コミット、世代名、そのSHA-256、最新撤回一覧、収集の停止記録を別経路で保管する。Driveアイコンで同期完了を確認し、Web上の専用フォルダから同じ世代を確認する。アップロード前のローカル成功と、Driveからの復元成功は別に記録する。未完了ランのチェックポイントは標準バックアップに含まれない。元ホストに残る未完了ランは停止状態で保全する。

```powershell
.\scripts\windows\Run-DriveCollection.ps1 -Stage 1 -Repository 'C:\Repos\data-atlas' -DataRoot 'D:\AtlasData' -DriveFolder 'G:\My Drive\DATA ATLAS'
.\scripts\windows\Run-DriveCollection.ps1 -EurostatRun '<承認済みの実行ID>' -Repository 'C:\Repos\data-atlas' -DataRoot 'D:\AtlasData' -DriveFolder 'G:\My Drive\DATA ATLAS'
```

各コマンドは対応する既存の収集処理を呼び、失敗で台帳が進んだ場合もバックアップを試みる。Driveパスが見つからない場合は収集開始前に停止する。中断後に未保存の実行が残る場合は、次回はバックアップのみ行う。Driveの同期障害が表示される場合はタスクを一時停止し、同期を復旧する。ホスト喪失時にDrive上の最終バックアップ以降の実行を否定できなければ、旧ホスト停止後の24時間待機も適用する。

## 別環境からの復元

別PCのブラウザで所有者アカウントにログインし、過去のログから世代名を特定する。フォルダをダウンロードしてローカルへ展開するか、そのPCのDrive for desktopで読み出す。書き出した時点のGitコミットをチェックアウトする。収集を起動せず、空の復元先に向けて実行する。`backup -- restore` は別経路のマニフェストSHA-256、全オブジェクトのサイズとSHA-256、レジストリ、撤回、原典アーカイブ、両台帳を検証する。

```powershell
$env:ATLAS_RESTORE_REVOCATIONS = 'D:\AtlasTransfer\current-revocations.json'
npm.cmd run backup -- restore 'D:\AtlasTransfer\<世代フォルダ>' 'D:\AtlasRestored' '<別経路で確認したSHA-256>'
if ($LASTEXITCODE -ne 0) { throw 'Restore failed' }
```

復元試験ではここで止める。本番移行では旧ホストの収集を停止し、最新世代であることを確認してから `npm.cmd run backup -- adopt-ledger 'D:\AtlasRestored'` を実行する。既存台帳がある場合は古い時刻に戻さない。新ホストで復元先のローカル配信・アーカイブを設定し、既存の待機後に1回手動実行してからスケジュールを有効にする。

## 確認済みの範囲

Codexからフォルダの所有者権限と非共有状態を確認した。非公開フォルダへ接続試験ファイルと合成データだけのバックアップをアップロードし、クラウドから再取得した。別の一時ディレクトリとプロセスで20オブジェクト、1件の確定アーカイブ、合成1行、WDI・Eurostat両方の台帳を復元した。実原典への照会や既存台帳の変更は発生していない。WindowsのDrive for desktopからの同期と、別PCでの実データ復元は所有者PCで初回確認が必要。
