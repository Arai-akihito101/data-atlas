# World Bankデータと利用条件

2026-11-30にWorld Development Indicators（ソースID 2）の指標メタデータと個別ページのライセンス表示を確認しました。元の候補20系列でJPN・2020の数値応答を確認し、代替1系列でも数値を確認しました。[指標別の確認記録](world-bank-review.json) にメタデータURL、確認用URL、個別ページのハッシュ、採否根拠があります。

|配信する系列|指標コード|単位|観測行|原典のnull|
|---|---|---|---:|---:|
|農林水産業の付加価値|NV.AGR.TOTL.CD|当年米ドル|100|3|
|電力アクセス率|EG.ELC.ACCS.ZS|総人口に対する割合（%）|100|0|
|輸出額（財・サービス）|NE.EXP.GNFS.CD|当年米ドル|100|0|
|輸入額（財・サービス）|NE.IMP.GNFS.CD|当年米ドル|100|0|
|都市部の電力アクセス率|EG.ELC.ACCS.UR.ZS|都市人口に対する割合（%）|100|0|

対象はブラジル、ドイツ、日本、米国の4か国で、2000〜2024年を収録します。取得日は2026-11-30（UTC）です。取得時刻と応答内容のSHA-256は各 [スナップショット](../data/snapshots.json) に記録しました。ページ単位のハッシュは取得した応答本文のバイト列を対象とし、トップレベルのハッシュはページのハッシュ配列をJSONにしたUTF-8バイト列を対象とします。

World Bankのデータセット固有規約は、個別の例外がないデータをCC BY 4.0と追加の出典表記条件で提供します。第三者提供の素材には独自の条件が適用される場合があります。配信5系列の個別ページにはCC BY-4.0が表示されます。電力アクセス2系列はWorld BankのSDG 7.1.1 Electrification Dataset、貿易と農林水産業の付加価値はWDIの公的国民経済計算とWorld Bank推計を典拠とし、指標ページ上に再利用の個別例外は表示されていません。取得・整形・配信時はWorld Bankと系列名、原典、追加条件、DATA ATLASによる選択・並べ替えを記録します。[World Bankデータ利用条件](https://data.worldbank.org/summary-terms-of-use) · [WDI原典](https://datacatalog.worldbank.org/search/dataset/0037712/world-development-indicators) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en)

16系列は、外部提供元の再利用条件確認が残っているため、カタログ検索と詳細表示のみです。たとえば国連人口統計、OECD等の混在するGDP系列、ILOの失業率、IMFの物価、FAOの土地指標、ITUのインターネット利用率があります。電力消費量は、IEAのEnergy Statistics Data Browserに由来する系列の再配布許諾を確認できなかったため、別の電力指標として都市部の電力アクセス率を採用しました。消費量とアクセス率は異なる概念です。[IEA利用規約](https://www.iea.org/terms) · [都市部の電力アクセス率](https://data.worldbank.org/indicator/EG.ELC.ACCS.UR.ZS)

機械判定には [共通・系列別ライセンス](../registry/licenses/world-bank.json) を使用します。商用利用、再配布、キャッシュ、加工、加工物の再配布、出典表記、継承条件、第三者の権利を個別に記録し、必要条件を満たす旨の記録がある許可状態だけを通過させます。配信データの出典表記とライセンスはREST、MCPおよびダウンロードから取得できます。
