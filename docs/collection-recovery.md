# 収集台帳と原典アーカイブの復旧

## 回収の確認結果

2026-11-30に、現在接続できるCodex作業環境の作業領域と共有ダウンロード、GitHub Actionsの成果物一覧、接続済みGoogle DriveのDATA ATLAS関連名を確認した。現在の作業環境には前回の検証で生成したWDI配信版がある。元の2つの台帳、原典アーカイブ、台帳付きバックアップは見つかっていない。以前の実行環境が停止・破棄済みかは、現セッションから確認できていない。

Gitの `data/snapshots.json` は既存WDI 5系列、500行、明示欠損3行を含む。系列ごとの正規化SHA-256が既存の独立照合記録と一致した。元の原典応答・収集台帳は含まれない。Eurostatの9行は原典と照合した履歴・ハッシュのみがGitにあるため、ハッシュから観測値を復旧することはできない。[WDI照合記録](measurements/wdi-baseline-2026-11-30.json) · [Eurostat照合記録](measurements/eurostat-2026-11-30.json)

## 所有者の画面操作と回収対象

1. ChatGPTで前回の収集タスクを開き、タスクに紐づくCodex環境と、添付・ダウンロード済みのバックアップを確認する。再接続できる場合は前回の環境の端末を開き、現在の収集プロセスと起動元を確認する。Windowsが旧ホストなら **タスク スケジューラ → タスク スケジューラ ライブラリ → DATA ATLASの収集タスク → 無効**。実行中の処理が終了したことを確認する。別途予約したChatGPTの定期タスクがあれば **プロフィール → 設定 → 通知 → タスクを管理** で該当タスクを一時停止する。タスク画面の停止表示に加え、手動実行や別ホストに残る収集・ライブ照会も確認する。作業の終了時刻と根拠をUTCで控える。
2. 旧ホストに戻れる場合は、データを変更する前に、非公開の別媒体へ `npm run backup -- export <未使用の出力先>` を実行する。元の `ATLAS_ARCHIVE_DIR` と `ATLAS_DELIVERY_DIR` が設定されていることを確認する。出力された `manifest.json` のSHA-256と、最新の撤回IDを配列で保存した `current-revocations.json` は独立した経路で保持する。
3. エクスポートが使えない場合は、停止した環境から `.atlas-collection-last-run`、`.atlas-eurostat-last-run`、元のアーカイブと配信ディレクトリの全体、使用コミット、実行ログを私有媒体へ退避する。既定のディレクトリ名は `.atlas-archive` と `.atlas-delivery`。Windows Explorerでは **表示 → 表示 → 隠しファイル** も確認する。途中のチェックポイントを含む未完了ランは標準エクスポートの対象外なので、元のアーカイブを停止状態のまま別に保全する。回収ファイルは公開リポジトリへアップロードしない。

## 台帳付きバックアップが回収できた場合

既存Windows PCを収集ホスト1台に固定し、既存NTFSドライブに非公開の保管先を作る。バックアップを作ったコミットをチェックアウトして、信頼済みハッシュと最新撤回一覧を使い、未使用の出力先に `backup -- restore` する。`backup -- adopt-ledger` は現行台帳と復元値のうち新しい方を維持する。復元完了を確認してから、元環境で停止した処理だけを同じ実行IDで再開する。未完了ランは状態・ハッシュ・計画・原典改訂の確認が終わるまで停止状態で保つ。[復元コマンド](windows-operations.md) · [バックアップ形式](backup-and-restore.md)

## 回収できなかった場合

旧ホストと予約処理の停止を確認できるまで、収集・独立照合を停止したままにする。以下の時刻は過去記録の下限であり、以降に実行がなかったことの根拠にはならない。

|提供元|確認できた記録（UTC）|
|---|---|
|WDI|従来台帳に基づく解禁は2026-12-01 01:37:49.219。Gitにある5系列の最終取得は2026-11-30 01:37:54.291。独立照合の終了時刻が分かる場合は、その時刻も使う。|
|Eurostat|取得と独立照合の後に記録された `retrieved_at` は2026-11-30 08:01:48.055。旧環境にそれ以後の実行がなかったと確認できるまでは、2026-12-01 08:01:48.055に達しても再開しない。|

提供元ごとに **最終取得・照合・試行の確認済み時刻と、旧環境での全実行停止の確認時刻のうち最も遅い時刻** を記録し、その時刻から24時間以上待つ。既存台帳を一部回収できた場合は、その台帳の解禁時刻も満たす。停止時刻や時刻同期に不確かさがある場合は、確実に停止を確認できた時刻から待つ。どの実行元も停止したと確認できなければ再開不可。

待機と確認を終えたら、停止証跡、時刻の根拠、UTCの再開可能時刻、欠落ファイル、最新の撤回IDを非公開の復旧記録へ残す。最後の収集開始時刻を確認できない場合は、確認した上限時刻を **復旧時の待機基準** として記録する。失った原台帳の再現とは扱わない。手動設定は停止証跡と時刻をレビューした後に、新しい専用チェックアウトの欠落した台帳だけに適用する。既存の値があるときは保持し、早い方に書き換えない。復旧記録は別媒体のバックアップと一緒に保全する。

### 待機基準を新しいチェックアウトに適用する

Windows PowerShellで、収集元にするチェックアウトへ移動する。全実行が停止している間に、以下の提供元・時刻を復旧記録の確定値に置き換えて実行する。各提供元について個別に実行する。時刻は収集終了やホスト停止の確認済み上限であり、上表の下限をそのまま入力しない。再開可能時刻には、回収した台帳の解禁時刻があればそれも反映する。

```powershell
$ledgerName = '.atlas-collection-last-run'  # Eurostat: .atlas-eurostat-last-run
$upperBoundText = '<確認済みのUTC上限時刻。末尾Z>'
$notBeforeText = '<復旧記録に記載した最も遅い再開可能時刻。末尾Z>'
if ($upperBoundText -notmatch 'Z$' -or $notBeforeText -notmatch 'Z$') { throw 'UTC timestamps required' }
$upperBound = [DateTimeOffset]::Parse($upperBoundText)
$notBefore = [DateTimeOffset]::Parse($notBeforeText)
if ($notBefore -lt $upperBound.AddHours(24) -or [DateTimeOffset]::UtcNow -lt $notBefore) {
  throw 'Collection hold is still active'
}
if ($ledgerName -notin @('.atlas-collection-last-run', '.atlas-eurostat-last-run')) {
  throw 'Unknown ledger'
}
$lockPath = Join-Path (Get-Location).Path '.atlas-collection.lock'
$lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
  $ledgerPath = Join-Path (Get-Location).Path $ledgerName
  $bytes = [Text.Encoding]::ASCII.GetBytes($upperBound.ToUnixTimeMilliseconds().ToString())
  $stream = [IO.File]::Open($ledgerPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush($true)
  } finally {
    $stream.Dispose()
  }
} finally {
  $lock.Dispose()
  Remove-Item -LiteralPath $lockPath -ErrorAction Stop
}
```

この操作から外部照会は発生しない。初回は定期タスクを有効にする前に、既存のステージ手順で1回だけ実行し、原典照合とバックアップを確認する。以前の台帳が後から見つかった場合は、新しい方の待機制限を適用したうえで継続する。

Gitから回収できるWDI 500行は、全系列のハッシュと撤回一覧が確認できた場合に限り、新しい空の配信領域でオフライン再構築できる。8か国の拡張やEurostatの再取得を、失われた版の復元として扱わない。再開後に得たものは新しい版・原典記録として保管する。

## 追加費用ゼロの運用

稼働用は既存PCのローカルディスク、復元用は既存の別ディスクまたは手持ちのUSB媒体に置く。収集と照合が成功したら、未使用の保存先に標準バックアップを生成する。マニフェストSHA-256、コミット、撤回一覧はバックアップと別に保管する。使用中のコピーと別媒体のコピーを保持し、新規フォルダへの復元で検証してから収集ホストを切り替える。別媒体がない場合は、既存ディスクで稼働の継続性は得られるが、ディスク障害からの復旧は未解決として扱う。今回、所有者PCへの配置や実データの復元は未実施。
