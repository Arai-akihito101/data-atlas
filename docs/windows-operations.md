# Windows PCを保存先・収集元にする

既存のローカルNTFSドライブをDATA ATLAS専用に使う。クラウド契約や追加サービスは不要。Windows PC本体に対する設定変更は実施していない。GitHub CIではWindowsランナーでバックアップ・復元とコネクタのテストを行う。

## 初回復元

1. 元の実行環境で収集を止め、`npm run backup -- export` で元の台帳、配信版、原典と収集履歴を含むバックアップを取る。バックアップは私有の媒体で移し、マニフェストSHA-256と最新の撤回リストは別経路で照合する。
2. WindowsでNode.js 24.22.3とGitを用意し、同じGitコミットを安定したローカルパスにチェックアウトする。PowerShellでリポジトリを開いて `npm.cmd ci` を実行する。例のドライブやパスは手持ちの空き領域に合わせる。
3. 新規の保存先を使い、バックアップを検証・復元してから台帳を引き継ぐ。復元対象と同じファイルを既存環境でも更新しない。

```powershell
Set-Location 'C:\Repos\data-atlas'
$env:ATLAS_RESTORE_REVOCATIONS = 'D:\AtlasTransfer\current-revocations.json'
$trustedManifestHash = '<元環境で確認したSHA-256>'
npm.cmd run backup -- restore 'D:\AtlasTransfer\bundle' 'D:\AtlasData' $trustedManifestHash
if ($LASTEXITCODE -ne 0) { throw 'Restore failed' }
npm.cmd run backup -- adopt-ledger 'D:\AtlasData'
if ($LASTEXITCODE -ne 0) { throw 'Ledger adoption failed' }
$env:ATLAS_DELIVERY_DIR = 'D:\AtlasData\delivery'
$env:ATLAS_ARCHIVE_DIR = 'D:\AtlasData\archive'
npm.cmd run dev
```

PCの専用ユーザーだけが保存先を読み書きできるようにし、同期フォルダーやWeb公開ディレクトリの外に置く。読み取り先を別ディスクへ移す際もSHA-256と撤回リストを確認する。定期バックアップは新規ディレクトリへ出力し、別媒体からの復元を確認する。

## 収集と自動実行

```powershell
.\scripts\windows\Run-WdiStage.ps1 -Stage 1 -Repository 'C:\Repos\data-atlas' -DataRoot 'D:\AtlasData'
```

第1段階を全行照合した後に第2段階へ進む。検証済みの段階は再照会せず、取得済み・未照合の段階は照合だけを再試行できる。途中まで取得した段階は同じ実行IDでチェックポイントから再開する。元の台帳、24時間間隔、排他制御、各実行のリクエスト上限は維持される。

Windowsタスク スケジューラを使う場合は、元のホストの収集を停止してから、単一のWindowsユーザーでタスクを登録する。操作は `powershell.exe`、引数は `-NoProfile -File "C:\Repos\data-atlas\scripts\windows\Run-WdiStage.ps1" -Stage 1 -Repository "C:\Repos\data-atlas" -DataRoot "D:\AtlasData"`。開始フォルダーはチェックアウト先とし、`npm.cmd` と `node.exe` がタスクのPATHから解決できることを確認する。次の実行時刻を台帳上の解禁後に設定し、「既に実行中の場合は新しいインスタンスを開始しない」を選ぶ。最初の運転は手動実行で確認する。第1段階の照合結果が出た後、引数の段階だけを2へ変更する。台帳とアーカイブを削除して早めに再動作させない。

Eurostatは別の24時間台帳を持つ。復元時に元のWDIとEurostatの両台帳がある場合は両方引き継ぐ。独立比較の成功レポートも対応する完了済み収集と一緒にバックアップする。[バックアップの原則](backup-and-restore.md)

第1段階または第2段階の全行照合に成功した時点でバックアップも作成するには、別の既存ローカル媒体に未使用の出力先を指定する。前回の照合が記録済みなら、原典へ再照会せずにバックアップを再試行できる。出力ログのマニフェストSHA-256は別経路で保管する。

```powershell
.\scripts\windows\Run-WdiStage.ps1 -Stage 1 -Repository 'C:\Repos\data-atlas' -DataRoot 'D:\AtlasData' -BackupTarget 'E:\AtlasBackup\wdi-stage-1'
```

元のホストまたは台帳を回収できないときは、[収集台帳と原典アーカイブの復旧](collection-recovery.md) に従う。
