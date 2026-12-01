# 一括収集と公開準備

## 公式の取得方式

|提供元・方式|適する範囲|更新・照合と保存|
|---|---|---|
|World Bank WDI 全体 ZIP（CSV / Excel）|広い国・期間の多数系列。運用の第一候補はCSV。|公式カタログのファイルとメタデータを同じ改訂で取得し、対象系列だけを取り出す。別クエリの Indicators API で原典照合する。圧縮ファイル、展開一時領域、正規化データ、複数世代のバックアップを見積もる。|
|World Bank Indicators API v2（JSON、指標別CSV ZIP、複数指標）|少数系列の増分確認と全行照合。複数指標は公式仕様で同一 source の最大60指標。|従来の単一指標JSONは、取得量を制御しやすく既存の収集・照合処理を再利用できる。公式APIの上限とアプリの60リクエスト上限は別。ZIPや複数指標経路は現行の許可対象外。|
|Eurostat データセット別 GZIP TSV / SDMX-CSV / SDMX 2.1|テーブルの全域または多次元のバッチ。母集団の大きい表は SDMX で先に絞る。|TSVの次元順序、欠損記号、脚注とステータスを保持する。SDMXで構造・コード表を確認し、別経路の Statistics API 各国照会と同じ改訂・次元で比較する。|
|Eurostat Statistics API（JSON-stat）|絞り込み済み年次系列の小規模取得・照合。|現行パイロットの4照会で一括と各国の全行を比較する。APIは最新版を返すため、過去版の再現には取得時の原典が必要。|

[WDI公式カタログ](https://datacatalog.worldbank.org/search/dataset/0037712/world-development-indicators) · [WDI取得ガイド](https://datatopics.worldbank.org/world-development-indicators/user-guide.html) · [World Bank API](https://datahelpdesk.worldbank.org/knowledgebase/articles/898581) · [Eurostat Bulk Download](https://ec.europa.eu/eurostat/web/user-guides/data-browser/download-data/bulk-download) · [Eurostat API](https://ec.europa.eu/eurostat/en/web/user-guides/data-browser/api-data-access/api-introduction)

一括方式を収集に使う前に、許可するURL、ファイルごとの送受信バイト上限、展開後と一時領域の上限を明示する。シリーズの権利確認前は、混在する全量ファイルの永続保存・再配布も保留する。全量ファイルを保存できる権利が確認できない場合は、承認済み系列に絞れる公式APIを選ぶ。全量ファイルの実サイズと展開後容量は未測定。取得から照合まで、同一の実行台帳とリクエスト制限を適用する。ステージ1は既存の収集20＋独立照合30リクエスト見込み。ステージ2は35＋55なので、両処理を同じ60リクエスト枠で運用するときは日をまたぐチェックポイントが必要。

原典の更新日時、取得日時、ファイルまたは応答の SHA-256、対象次元、保存オブジェクトのサイズを記録する。版の途中で原典が改訂されたら収録を中断する。全行照合では観測キー、数値、明示欠損、元に行がないキーを区別する。ZIP導入時はエントリ名・個数・展開バイト数を制限し、展開先への予期しない書き込みを防ぐ。自動更新は既存の単一ホストで実行し、照合後のバックアップを別媒体に保存する。照合失敗時は公開用の版として扱わない。

## WDIの系列別権利

未承認65系列の確認先と現在の根拠を [審査表](wdi-rights-review.md) に記録した。World Bankの表示は原則CC BY 4.0と追加条件。提供元による再配布制限があれば系列の条件を優先する。審査を完了するには、公式系列ページ、全入力元、対象地域・期間の例外、改変・出典表示条件を揃える。出典表示をREST、MCP、Webとダウンロードで満たせることも確認する。[World Bank データ利用条件](https://www.worldbank.org/ext/en/legal/terms-conditions/datasets) · [要約](https://data.worldbank.org/summary-terms-of-use)

## Eurostat

再生可能エネルギー比率は年次、百分率、全用途 `A / PC / REN` のまま、EU加盟国と2004年以降を検証対象にできる。まず2021年以降を対象に、同一改訂で地域と年の実在キーを確認する。2004〜2020年も候補だが、2020年と2021年の境界にはRED IからRED IIへの定義上の断絶がある。比較・出力で断絶を明示するまで境界をまたぐ拡張を公開しない。商用再利用は出典表示付きで原則可能。EFTAと公式加盟・候補国にも原則の対象となる範囲があるが、個別の第三者出典、地域区分、提供時期を確認してから対象化する。修正時は変更内容とEurostatの免責を表示する。既存の3か国パイロットからの自動拡張は未承認。[Eurostatの再利用条件](https://ec.europa.eu/eurostat/help/copyright-notice) · [SHARES公式メタデータ](https://ec.europa.eu/eurostat/cache/metadata/en/nrg_ren_esmsip2.htm) · [公式データ表](https://ec.europa.eu/eurostat/databrowser/view/nrg_ind_ren/default/table?lang=en)

|分野・公式表|最初に照合する系列|
|---|---|
|[人口 demo_pjan](https://ec.europa.eu/eurostat/databrowser/view/demo_pjan/default/table?lang=en)|1月1日人口。年齢・性別とも合計、単位は人数。基準日を記録する。|
|[経済 nama_10_gdp](https://ec.europa.eu/eurostat/databrowser/view/nama_10_gdp/default/table?lang=en)|市場価格GDP。名目ユーロと連鎖実質額のうち一つを指定し、尺度を明示する。|
|[産業 sts_inpr_a](https://ec.europa.eu/eurostat/databrowser/view/sts_inpr_a/default/table?lang=en)|年次の工業生産指数。NACE集計、指数基準年、調整方法を固定する。|
|[エネルギー nrg_bal_s](https://ec.europa.eu/eurostat/databrowser/view/nrg_bal_s/default/table?lang=en)|年次の最終エネルギー消費。バランス項目、燃料集計、単位を固定する。|

いずれも調査候補。データ構造、EU域内行の権利、推計・暫定・断絶フラグ、ISO3変換、原典照合を確認してから収集設定を変更する。EU集計コードは単一国と区別する。

## 小規模公開版

現行のAPI、MCP、ローカル動作は維持する。別の公開先で単一系列と、計測で許容できた地点・年数を優先し、結合が必要な場合はまず2系列と少量の読み出しに絞る。専用のOpenAPIと画面で上限を明示し、既存のエラー形式を利用する。5系列結合を案内する既存のエンドポイントには設定を適用しない。公開配信の入口、非公開データへの直接アクセス防止、日次予算枯渇時の遮断、撤回後の旧URLおよびキャッシュを実環境で確認する。現在のWorker内の拒否応答だけでは、Worker呼び出し自体の計量を止められない。[公開前の確認](cloudflare-launch-check.md) · [Cloudflareの制限](https://developers.cloudflare.com/workers/platform/limits/) · [Static Assetsの料金と制限](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

所有者に必要なのは、既存の収集ホストを一つに確定し、元の台帳付きの非公開バックアップと、既存Windowsドライブの空き容量・書き込み先を確認すること。Cloudflareは対象アカウントのWorkers Freeとアカウント全体の既存使用量の確認が必要。前回の購読APIはHTTP 403。無料枠と入口予算を確認できるまで本番ルートは開かない。課金の有効化は不要。

## 合成100万行の性能測定

既存のWorkerdプローブに2系列結合を追加した。ローカルNodeの内訳測定は、1系列と5系列結合で同じ4地域・25年を照会する。各ケース64回、10系列・630チャンクの合成データを使用し、読込とUTF-8変換、JSON解析、SHA-256、行の復号・検証、内部結合を個別に計測した。並行する索引読み込みの計測値は重複時間を含む。以下は1照会あたりの平均、単位はms。

|Nodeの処理|1系列・変更前|5系列・変更前|5系列・変更後|
|---|---:|---:|---:|
|配信ルートのJSON解析|3.30|3.41|3.46|
|系列索引の読込とUTF-8変換|0.41|3.98|4.05|
|系列索引のJSON解析|0.06|0.26|0.28|
|チャンクの読込とUTF-8変換|1.47|5.72|5.79|
|チャンクのJSON解析|0.61|3.03|3.18|
|索引＋チャンクのSHA-256（再符号化を含む）|0.44|2.90|2.94|
|チャンク行の復号と検証|0.81|4.09|3.38|
|内部結合|—|0.11|0.11|

5系列で負荷が増える主因は、系列ごとの索引と観測チャンクの読み込み・解析・検証。連続する同一地域コードの書式・範囲チェックを1回にし、行の順序、年、値、件数、ハッシュの検証はすべて行う。配信形式と既存APIは維持した。今回のローカルNode測定では5系列の復号・検証時間が約17%減少、照会全体は20.42から20.04msだった。キャッシュによるルート解析の短縮は、最新の撤回情報を毎照会取得する挙動に影響するため今回の変更に含めていない。

Workerdは従来と同じ5系列・625チャンクの別ケース。変更後の1系列100行／2系列結合／5系列結合はそれぞれ4／7／16読込、約331／421／681 kB。並列8のP95は71.23／121.34／191.56 ms。5系列の変更前後は並列1の平均プロセスCPUが17.97→16.72 ms、並列8で19.84→18.91 ms。2系列でも約11 msの平均プロセスCPUを観測したため、最初の公開範囲は単一系列から検証する。計測はローカルで各1セット、CPUはWorkerdプロセス全体の値でありCloudflare本番の計量値は未確認。[測定記録](measurements/delivery-profile-2026-11-30.json)

ローカルZIPの検査と観測候補の抽出には `python3 scripts/import-wdi-zip.py <ZIP> <信頼済みSHA-256> --withdrawals <最新撤回一覧JSON> --code <承認コード> --country <ISO3> --start <年> --end <年>` を使う。出力は独立原典照合待ちの候補。空セルをAPIの明示欠損へ変換せず、配信を更新しない。
