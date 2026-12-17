# テストケース

本書は、YouTube Play All拡張のテストを選ぶ利用者・開発者・agent向けに、検証する条件・操作・期待結果と撮影範囲を定める。その他の実装方法は指定しない。

D01〜D03 は `tests/e2e/play-all.test.ts` の E2Eテストとして実装され、`tests/e2e/combinations.ts` の組合せ定義で駆動される。A01・E01・E02 は `tests/e2e/resolution.test.ts` で実行する。A02 は `tests/e2e/menu-resolution.test.ts` で実行する。S01 は `tests/e2e/ui-sync.test.ts` で実行する。

## 適用範囲と凡例

### ナビゲーション経路

hard では検索を経由せず、対象の URL を直接開いてページ全体を読み込む。

| ケース | 直接開くページ |
| --- | --- |
| D01・D02 | 対象カテゴリ（Members only の Popular を含む） |
| D03 | チャンネルホーム |
| A01・E01・E02 | 最初に検証するカテゴリ |
| A02 | 固定応答を使ったチャンネルホーム |

soft1 と soft2 では、最初のチャンネルから検索結果、別のチャンネルのホーム、そのチャンネルのカテゴリまで、ページを再読み込みせずに移動する。検索結果で選ぶリンクが異なる。

- soft1：チャンネルのサムネイル
- soft2：チャンネル名

並び順の選択と公開範囲フィルタの操作はページ遷移ではない。

### テストデバイス

各ケースを次の組合せで確認する。

| ケース・経路 | Chrome desktop | Chrome mobile | Firefox desktop |
| --- | --- | --- | --- |
| D01〜D03・A01・E01・E02（hard） | 対象 | 対象 | 対象 |
| A02（hard） | 対象 | 対象外 | 対象外 |
| S01（soft1） | 対象 | 対象 | 対象 |
| S01（soft2） | 対象 | 対象外 | 対象 |

### ボタン表示の組合せ

各セルは、そのカテゴリ・並び順・公開範囲で Play All ボタンが表示されるかを示す。カテゴリを行、並び順を列として読む。

| カテゴリ | 公開範囲 | Latest | Popular | Oldest |
| --- | --- | --- | --- | --- |
| Videos | Public | 表示 | 表示 | 表示 |
| Shorts | Public | 表示 | 表示 | 表示 |
| Streams | Public | 表示 | 表示 | 表示 |
| Videos | Members only | 表示 | 非表示 | 表示 |
| Shorts | Members only | 表示 | 非表示 | 表示 |
| Streams | Members only | 表示 | 非表示 | 表示 |

## ケース一覧

D01〜D03 では自動検証とレビュー用の撮影を行う。その他のケースは自動検証のみ行う。

| ID | 区分 | 対象ページ | カテゴリ | 並び順 | 公開範囲 | 遷移方法 |
| --- | --- | --- | --- | --- | --- | --- |
| D01 | 表示 / リンク先 | メンバーシップのないチャンネル @Apple のカテゴリ | Videos / Shorts / Streams | Latest / Popular / Oldest | Public | hard |
| D02 | 表示 / リンク先 | メンバーシップのあるチャンネル @NASASpaceFlight のカテゴリ | Videos / Shorts / Streams | Latest / Popular / Oldest | Public / Members only | hard |
| D03 | 表示 | D01・D02 の各チャンネルのホーム | — | — | Public / Members only | hard |
| A01 | 非同期 | チャンネルカテゴリ | Videos | Oldest → Latest → Popular | Public / Members only | hard |
| A02 | 非同期 | メンバーシップのあるチャンネルの home | — | — | Public / Members only | hard |
| E01 | エラー | チャンネルカテゴリ | Videos | Oldest → Popular | Public | hard |
| E02 | エラー | チャンネルカテゴリ | Videos / Shorts / Streams | Latest / Oldest | Members only | hard |
| S01 | チャンネル切り替え | 別のチャンネルのカテゴリ | Videos | Latest | Public | soft1 / soft2 |

### A01: Oldest解決の遅延

公開の Videos / Oldest リンクの解決が遅延している間、Play All メニューには公開の Latest と Popular のリンクが通常どおりの順序で表示される。解決が完了すると、このリンクが公開の Videos / Popular リンクの直後に表示される。

Videos / Oldest の解決が遅延している間に、視聴者が Oldest、次に Latest、次に Popular を選択する。Oldest の解決が完了する。ボタンは「Play All (Popular)」のままで、選択は Popular にとどまる。Members only でも同様に、選択は保持され、遅延した解決が完了しても上書きされない。

### A02: 解決が遅延している間のリンク表示

公開の Videos / Oldest の解決だけを保留する。保留中も、解決済みの公開 Shorts / Oldest、Streams / Oldest とメンバー限定の各項目が、対応するプレイリストへの有効なリンクとして表示される。表示済みの項目は D03 の順序で並ぶ。Shorts / Oldest のリンクを開いた後、保留したままチャンネルのメニューを開き直す。保留を解除すると、公開 Videos / Oldest のリンクが D03 の順序に従って加わることを確認する。

### E01: Oldest解決の失敗

Videos / Oldest 単体が解決できない。Oldest を選択し、表示された「Play All (Oldest) (error)」を押下する。エラーボタンは機能するプレイリストリンクを持たず、押下しても同じページにとどまる。このエラー状態から次の2つの振る舞いを別々に検証する。

- 拡張メニューを開き Videos / Popular を選択すると、プレイリストへ遷移して動画が表示される。
- 元のカテゴリページで YouTube の並び順操作から Popular を選択すると、カテゴリページから離れず、機能する「Play All (Popular)」ボタンが表示される。

### E02: メンバー限定プレイリスト解決の失敗

Members only フィルタが選択中で、そのカテゴリのメンバー限定プレイリスト単体が解決できない。ボタンは、選択中の並び順に応じて「Play All (Latest) (error)」または「Play All (Oldest) (error)」と表示する。

### S01: チャンネル切り替え後のセレクターと UI 更新

対応する経路とデバイスの組合せごとに、次の確認を1つのテストで1回行う（計5件）。

1. チャンネル A の Videos / Public / Latest を直接開き、Play All ボタンのリンクを確認する。
2. チャンネル B を検索し、指定の経路で B のホームを開いて Videos に移動する。A を開いた後の各遷移でページが再読み込みされていないことを確認する。
3. hard と同じセレクターで、選択中の Latest、Play All ボタン、メニューを取得できることを確認する。
4. ボタンとメニューがそれぞれ1つだけ存在することを確認する。ボタンは「Play All (Latest)」で、リンクは A から B の Videos / Latest に変わる。メニューを開き、公開の9項目を確認する。各カテゴリの Latest と Popular は B の該当プレイリストを指し、Oldest は動画 ID とプレイリスト ID を含む再生リンクになっている。

## レビュー運用

E2Eテストが本書のケースを検証する。D01〜D03 は、アサーションと同じ実行内でレビュー画像を撮影する。各画像はケース・チャンネル・カテゴリ・並び順・公開範囲・経路・撮影場面の構造化メタデータを持つ。

D03 は、チャンネルと対応デバイスの組合せごとに1回確認する。Videos / Public / Latest のテストで、カテゴリの URL を直接開く前に確認する。チャンネルホームでトグルによるメニューの開閉を確認する。ボタン表示の組合せ表どおりのエントリが所定の順序で並ぶこと、各エントリのリンク、全ボタンが同時に画面内に表示されることを確認する。メニューは公開のエントリを先に、メンバー限定のエントリを後に表示する。どちらのグループもカテゴリ順は Videos、Shorts、Streams とし、各カテゴリ内は Latest、Popular、Oldest の順に利用可能なエントリだけを表示する。閉じた状態と開いた状態を撮影し、メニュー外のクリックで閉じることを確認する。

D01・D02 では、ボタンの状態を確認し、カテゴリの状態を撮影する。ボタンが表示される場合はリンクを確認し、ボタンを押してリンク先を検証し、プレイリストを撮影する。

アサーションと同じ実行内で viewport 全体を撮影する。スクリーンショットは操作順にテスト結果へ添付する。レビュー対象のtraceは成功時も失敗時も保持し、対象外のテストは失敗時のみtraceを保持する（`trace: "retain-on-failure"`）。モバイルはPixel 5縦向きviewportを維持する。

D01・D02 の Public の Latest・Popular では、ボタンのリンクに含まれるプレイリスト ID が対象チャンネル・カテゴリ・選択中の並び順に対応する ID と完全に一致することを確認する。さらに、ボタンを押すと同じ ID のプレイリストが開き、パネルに動画が1件以上表示されることを確認する。

Public の Oldest では、YouTube が再生不可と示す動画を除き、選択したカテゴリの Oldest 一覧の先頭動画が、ボタンで開いたプレイリストの開始動画と一致することを確認する。

E2Eギャラリー（`e2e-gallery.html`）は同じ E2E実行のスクリーンショットを表示する。Playwright HTML reportからはスクリーンショットとtraceを参照できる。所有者はスクリーンショットで観測された振る舞いを判断する。アサーションの合否はスクリーンショットの見た目ではなく、ランナーのpass/failに従う。

### レビューの実行と閲覧

`bun run test` は拡張をビルドし、すべての spec・E2Eプロジェクトを Chrome desktop・Chrome mobile・Firefox desktop で実行する。Chrome mobile は soft2経路を skipする（desktop専用のため）。ギャラリーはこの実行で添付された画像を使用する。

`bun run review` はテストを実行せず、Vite でギャラリーを配信する。先に `bun run test` を実行する。Vite が起動時に表示する URL の `e2e-gallery.html`（通常 `http://127.0.0.1:5173/e2e-gallery.html`）で閲覧する。

Play Allボタンの通常・hover・focus時の背景色は、通常のインライン指定より拡張CSSの色を優先する。traceスナップショット内でもこれらの色を維持し、ビューアの対象要素用の枠線を抑制する。他の対象要素のハイライトとクリック位置のマーカーは維持する。
