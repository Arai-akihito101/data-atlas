# Eurostatの実データ試験

実データとして確認したのは **1系列・3か国・3年・9観測行**。NRG_IND_RENの年間総最終エネルギー消費に占める再生可能エネルギーの割合で、対象はドイツ、フランス、イタリアの2021〜2023年。JSON-statのA / PC / RENを使い、EU域内のこの範囲だけを許諾・通信範囲とした。Eurostatの統計再利用条件の出典表示を適用し、SHARESの公式メタデータと域内加盟国の報告データであることを確認した。Eurostatの非EUや第三者の例外を別系列に一般化しない。[Eurostat利用条件](https://ec.europa.eu/eurostat/web/main/help/copyright-notice) · [SHARESメタデータ](https://ec.europa.eu/eurostat/cache/metadata/en/nrg_ren_esmsip2.htm)

3か国一括の公式API応答を各国個別の照会と全行照合した。9行一致、明示欠損0、未収録キー0。同じ原典改訂時刻を確認し、DE/FR/ITをISO3に対応付けて数値は変更しなかった。原典応答のSHA-256、正規化CSV、収集履歴を非公開ローカルに保存した。検索、REST応答のEurostat出典・条件、ChromiumでCSV（UTF-8 BOM）とJSONダウンロードを確認した。Gitにはコネクタ、カタログ、数値を含まない検証記録だけを登録する。[実データの取得・照合記録](measurements/eurostat-2026-11-30.json)

```sh
npm run build
npm run collect:eurostat -- eurostat-ren-2021-23
npm run test:web:eurostat
```

新規環境のGitチェックアウトはEurostatのメタデータを検索できる。観測値を提供するには認証不要の公式APIから承認済みパイロットを取得するか、元の台帳付きバックアップを復元する。Eurostatの収集は24時間間隔、1実行最大4照会、最低1.2秒間隔、リダイレクト拒否、2 MiBの応答制限を使う。WDIの台帳や頻度を変更しない。レポート上の実測範囲を超える国・指標・年は、追加の権利確認とコード変更が必要。

拡張版は同じ3か国で2021〜2024年を扱う。旧実行ID `eurostat-ren-2021-23` は元の範囲を維持する。再生可能エネルギー比率の拡張と、新規人口・GDPは別の実行IDを使う。共有台帳の24時間制限と4照会の上限を適用する。

```sh
npm run collect:eurostat -- eurostat-ren-2021-24 eurostat-renewable-share
npm run collect:eurostat -- eurostat-pop-2021-24 eurostat-population-jan1
npm run collect:eurostat -- eurostat-gdp-2021-24 eurostat-gdp-current-eur
```

それぞれ別の収集枠で実行する。人口は1月1日の全年齢・全性別の人数、GDPは市場価格・名目百万ユーロ。現行モデルで保持できない品質フラグを検出した場合は停止する。本番原典の取得・照合は未実施。
