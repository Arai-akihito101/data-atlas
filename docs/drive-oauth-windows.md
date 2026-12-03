# WindowsでDATA ATLASのDrive OAuthを設定する

Node.js（リポジトリの `.node-version`）とGitHub CLIがPATHにある状態で、最新版の `main` を開く。GitHub CLIで未認証なら `gh auth login --hostname github.com --web` を実行し、対象リポジトリを管理できるアカウントで認証する。GitHubの `data-atlas-drive` 環境はデプロイ対象を `main` のみに制限する。

Windows PowerShellでリポジトリのルートから実行する。

```powershell
powershell.exe -NoProfile -STA -File .\scripts\windows\Connect-AtlasDrive.ps1
```

1. ファイル選択で、ダウンロード済みのデスクトップOAuthクライアントJSONを指定する。
2. 開いたブラウザで、専用フォルダを所有するGoogleアカウントを選び、`drive.file` のアクセスを許可する。
3. 初回認証が完了すると、スクリプトはリフレッシュでオフラインアクセスを確認する。既存の専用フォルダがアプリから見えない場合、マイドライブ直下のアプリ用非公開フォルダを作成するか、以前に作った同フォルダを再利用する。
4. GitHub CLIの標準入力を使って4つの環境シークレットを登録し、mainの **DATA ATLAS Drive round trip** を起動する。GitHub Actions画面で成否を確認できる。小さな合成ファイルを作り、所有、非共有、バイト単位の読み戻しを確認する。既存バックアップに変更は加えない。アプリ専用フォルダを新設した場合、旧バックアップのアクセス範囲が自動で広がることはない。

JSON、クライアントシークレット、リフレッシュトークンは画面出力やログに貼らない。アプリは認証情報のファイルを新規作成しない。Googleの認証画面でアカウント・権限を確認し、不明な場合はキャンセルする。

OAuthのテスト状態でトークンが短期失効する場合は、Google Auth PlatformのAudienceで運用可能な設定を確認する。Google Cloud Billingや追加プランは有効化しない。GitHub Actionsの試験は公開リポジトリの標準ランナーを利用する。Drive APIのStandard Tierを使う。

[GoogleデスクトップOAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [Driveスコープ](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
