# 収集の継続と次の拡張

## 2026-12-01のWDI停止

第1段階は `UPSTREAM_UNAVAILABLE / World Bank transport failed`、チェックポイント0件。HTTPステータスは得られていない。既存コードは再試行終了時に元の例外を置き換えるため、この記録からDNS、経路、TLS、タイムアウトを区別できない。HTTPS_PROXYは環境に設定されていたが、収集時のATLAS_TRUST_HTTPS_PROXYは未設定で、コードは直接接続を選んだ。組織の許可済みプロキシを使う場合は、次回解禁後、オリジン・公開IPv4・TLSの検証を従来どおり適用する。[プロキシ設定](operations.md)

WDIの次回解禁は2026-12-02 11:11:18.931 JST。接続確認のための追加の統計取得は行っていない。今後の失敗では、既知の通信エラーコードだけを出力し、例外のURLやプロキシ情報は出力しない。

## Driveから引き継ぐ

保存成功と読み戻し成功の両方を確認した世代を運用記録に残す。DriveファイルIDまたは世代名、外側ZIPのSHA-256、マニフェストのSHA-256、両台帳の時刻、使用コミットを記録する。名前やDrive更新時刻だけで最新の世代を採用しない。複数世代の台帳が食い違う場合は後続実行を調査し、台帳を遡らせない。別ホストへ切り替える前に旧収集と自動タスクを停止し、最新の撤回一覧を確認する。

Drive for desktop上の世代フォルダは、独立に記録したマニフェストのハッシュを指定して検索・復元できる。

```powershell
$env:ATLAS_RESTORE_REVOCATIONS = 'D:\AtlasTransfer\current-revocations.json'
npm.cmd run backup -- restore-drive 'G:\My Drive\DATA ATLAS' 'D:\AtlasRestored' '<確定済み世代のマニフェストSHA-256>'
```

Codexコネクタで保存したZIPでは、指定ファイルをダウンロードして先にZIPハッシュを照合し、展開したbundleを既存のrestoreへ渡す。取得失敗で進んだ台帳も保存する。失敗ランの計画ハッシュ・状態・標準の理由コード・時刻を保存し、未検証ページの内容や任意の例外文字列はコピーしない。Windowsのランナーはホスト内排他と保存保留マーカーを使い、保存に失敗した場合は次回の収集を止めて保存だけを行う。100 GB上限と単一収集元を維持する。ローカルへの同期書き込みだけではクラウド到達を確認できないため、無人の本番稼働には同期完了と独立の読み戻しを確認できる経路が必要。

## 公式WDI一括取得の受け入れ仕様

WDI公式カタログのCSV ZIPを候補とし、最初に ZIP のファイル一覧とサイズを検査する。データCSVの国コード・系列コード・年列をヘッダ名で解決し、国・系列メタデータを別ファイルから照合する。承認済みの系列・ISO3・期間だけに絞り、集計地域を除く。空セルを数値の0に変えず、ZIPにない行と空欄を区別する。ただしCSVの空欄をAPIの明示欠損と同等に扱えるかは同一改訂のAPIで検証する。版の識別に公式更新情報とZIPハッシュを残し、同一改訂・同一範囲をAPIで独立確認する。ライブ取得の前に、URLの許可、圧縮・展開・保存のバイト上限、第三者系列を含む全量ファイルの保管可否を確定する。現行APIの待機・予算を回避する経路として起動しない。[World Bank公式WDIカタログ](https://datacatalog.worldbank.org/search/dataset/0037712/world-development-indicators) · [取得ガイド](https://datatopics.worldbank.org/world-development-indicators/user-guide.html)

## 追加系列とEurostat拡張

WDIの次の登録候補はILOEST公開推計の労働参加率 `SL.TLF.CACT.ZS`・`SL.TLF.CACT.FE.ZS` と失業率 `SL.UEM.TOTL.ZS`・`SL.UEM.1524.ZS`。公開推計のCC BY 4.0を根拠に、まず同じ年次版、総数・女性・若年の年齢区分と分母を照合する。出力ではWorld Bankへの出典表示に加え、ILOESTの版、出典URL、選択範囲・変換を表示する。ここで公開推計と限定公開の入力個票を分ける。承認設定を変えるまでは観測値の収集対象外。[ILOESTの系列表](https://ilostat.ilo.org/databases/iloest/) · [ILOデータの権利](https://www.ilo.org/rights-and-permissions)

Eurostatの再生可能エネルギー比率は、同一定義 `A / PC / REN` のまま、まず独・仏・伊の2024年を追加する案と、2021年以降のEU加盟国追加を分ける。現行の一括1回と3回の独立照合では、4か国以上の国別全件照合は枠を超える。対象国を増やす際は公式のSDMXとStatistics APIで同一改訂・同じ次元の独立照合を設計し、4回上限を維持する。2004〜2020年は2021年に方法変更があるため、別の期間として扱い、障害・改訂・暫定フラグを落とさない。追加指標は人口 `demo_pjan` の1月1日・全性別・全年齢・人数、名目GDP `nama_10_gdp` の市場価格・百万ユーロを初回対象として、EU域内の出典例外と品質フラグを確認する。この計画では既存の収集許可範囲を変更していない。[SHARES公式メタデータ](https://ec.europa.eu/eurostat/cache/metadata/en/nrg_ren_esmsip2.htm) · [Eurostatの再利用条件](https://ec.europa.eu/eurostat/help/copyright-notice)
