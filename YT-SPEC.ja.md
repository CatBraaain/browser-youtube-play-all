# YouTube ナビゲーションリファレンス

YouTube がページ遷移（ナビゲーション）をどのように行うかを記述する。拡張実装とテストの双方で必要になる共有リファレンスであり、テスト側の待機ルールは `AGENTS.md` にある。

この文書が記述するのは YouTube であり、拡張機能ではない。拡張機能自体の契約は
`SPEC.md` である。YouTube は予告なくこの挙動を変更する。テストがこの文書で説明されていない仕方で失敗したときは、修正とともにこの文書も更新する。

## ナビゲーションシグナルと各々が証明すること

| シグナル | 何か | 何を証明するか | 何を証明しないか |
| --- | --- | --- | --- |
| `domcontentloaded` | HTML document のパース完了 | document が存在する | SPA が何かをレンダリング・ルーティングしたこと |
| ナビゲーション開始（`yt-navigate-start` / `state-navigatestart`） | ルーターが遷移を受け付けた | 遷移が始まった | 遷移が完了したこと、着地ルートがどこか |
| ナビゲーション終了（`yt-navigate-finish` / `state-navigateend`） | ルーターが遷移を完了した | 発火時に記録された URL のルートで遷移が終わった | 追従 UI（グリッド・チップ）のレンダリング完了、追加の遷移が始まっていないこと |
| URL 変化 | `pushState`（soft）または document 読み込み（hard） | 可視ルートが動いた | soft 変化について: ルーターの内部状態が準備済みであること（下記ドロップ時間帯を参照） |
| sort 応答 + グリッド入れ替え | その sort 自身の `/youtubei/v1/browse` 応答が描画された | クリックした sort が適用された（下記） | ナビゲーションについての何も — sort はナビゲーションではない |

ハードナビゲーション（完全なページ読み込み）: ルーターは初期読み込みの完了後、ナビゲーション終了を一度だけ発火する。開始イベントは先行しない。ソフト（アプリ内）ナビゲーション: 開始、次に終了。コミット済み document の差し替え（ハードナビゲーション、リダイレクト）は、リスナー・フラグ・データを含むページ状態をすべて初期化する。

## ソフトナビゲーションの仕組み

アプリ内アンカーのクリックはブラウザナビゲーションを一切行わない。ルーターは次のステップで処理する:

| ステップ | 何が起こるか |
| --- | --- |
| 1 | document レベルのルーターリスナーがクリックを捕捉し、アンカーに対して `preventDefault()` を呼び出す |
| 2 | ナビゲーション開始イベントが発火し、ページデータがリクエストされる（`/youtubei/v1/browse` と関連エンドポイント） |
| 3 | SPA がページを再レンダリングし、`pushState` で URL を更新する |
| 4 | ナビゲーション終了イベントが発火する |

DOM はルーターの内部状態の準備より先にレンダリングされうる。この時間帯のアプリ内アンカーへのクリックは、ステップ 1 と 2 の間で静かにドロップされることがある — ナビゲーションイベントは発火せず URL も動かない。したがって「クリックが飲み込まれた」ことは、すべての開始シグナルの不在からのみ証明でき、経過時間だけからは決して証明できない。同一アンカーの再クリックでもこのドロップは起こりうる。

モバイル YouTube は別の実装であり、イベント名も異なる。拡張機能は
`src/entrypoints/play-all-button.content/youtube-hooks.ts` でそれらを対応付ける:

| スコープ | ナビゲーション開始 | ナビゲーション終了 |
| --- | --- | --- |
| Desktop | `yt-navigate-start` | `yt-navigate-finish` |
| Mobile | `state-navigatestart` | `state-navigateend` |

モバイルで `www.youtube.com` へハードナビゲーションすると、`m.youtube.com`
へ単一のコミット済み document としてリダイレクトされ、その初期読み込みで
モバイルのナビゲーション終了イベントが一度発火する（一部の読み込みでは 2 回
発火も観測されている）。m ルートからの `m.youtube.com/#searching` のような
ハッシュのみの URL 変化は同じ document のまま扱われ、ナビゲーションイベント
は発火しない。これは検索 UI を開く操作であり、ルート遷移ではない。

### stale ページは hidden のまま残存する

ソフトナビゲーションの後、page manager は前のルートのページを `hidden`
属性付きで DOM に残し続けることがある。hidden のページは内容を保持する:
stale な検索結果ページは channel card のページヘッダと、そこに含まれる別の
`yt-flexible-actions-view-model` を、document 順でアクティブページより先に
持ち続ける。そのため `yt-flexible-actions-view-model` の document 順の
クエリは、アクティブページではなく hidden の stale ページ内に解決する
ことがある。この種のクエリは描画中のコンテナに限定すること
（`Element.checkVisibility()`）。

### 検索結果 URL

結果ページの URL は `…/results?search_query=<query>` だが、追加のクエリ
パラメータがその前後に来ることがある（保存されたモバイルトレースでは
`/results?sp=mAEA&search_query=%40Apple` を観測）。パラメータの並びと追加
パラメータは契約ではない。位置によるパターンではなく、パースした pathname
とデコード済みの `search_query` 値を検証すること。追加パラメータを付与する
要因は不明である（モバイル実行のすべてに出現したわけではない）。

### 検索結果の2形式

desktop の結果ページは2つの形式で描画され、どちらの形式の応答が返るかは
リクエストごとに変わる。

| 形式 | 動画行 | チャンネル要素 | チャンネルカード |
| --- | --- | --- | --- |
| legacy | `ytd-video-renderer` | SPA アンカー: `#channel-thumbnail`（アバター）と `#channel-info #channel-name`（名前）。クリックは SPA のソフトナビゲーション | `ytd-channel-renderer` 行。こちらも SPA アンカー |
| lockup | 主アンカーが `/watch?` URL の `yt-lockup-view-model` 行（広告は `ytd-ad-slot-renderer` 配下） | 各行のメタデータ内のチャンネル href（`/@handle` か `/channel/UC…`）を持つ素のアンカーのみ。`#channel-thumbnail`・`#channel-info`・`ytd-channel-renderer` は存在しない | なし |

対応する `/youtubei/v1/search` 応答は `videoRenderer` /
`channelRenderer` の代わりに `lockupViewModel` を運ぶ。lockup のアンカーは
フルページロードで遷移する。SPA ルータはクリックを横録せず、アバターと
名前のアンカーへの信頼されたクリックはドキュメントを置き換え、ナビゲーション
イベントは発火しない。つまり lockup 形式の結果ページではチャンネルへの
ソフトナビゲーションは不可能である。legacy のチャンネル要素が DOM には
存在し続けながら可視化されないこともある（可視化されない
`#channel-info #channel-name` の最初の一致）。

### 同一検索の反復での channel card 欠落

短時間に同一クエリの検索を繰り返すと、応答から channel card が抜けることがある
（desktop の E2E 反復実行で観測。consent・captcha・unusual traffic の表示は
先行しなかった）。ある読み取りでは `ytd-channel-renderer` が可視で、
数秒後のクリック時点では存在しない: その間に結果の DOM が card なしで
再構築される。レート制限かは不明で、欠落は一時的: 同じ検索の再発行で
legacy 形式が戻る。

## sort 切り替えはナビゲーションではない

sort チップ（Latest / Popular / Oldest）のクリックは SPA ルーターを経由しない。
ナビゲーションイベントは発火せず、URL のクエリも変化しない。代わりにページは
その場で更新される:

| ステップ | 何が起こるか |
| --- | --- |
| 1 | チップの `aria-selected` がすぐに反転する（mobile では選択済みチップが一度 false に戻ってから true に戻ることがある） |
| 2 | クリックはページコンテキストから `/youtubei/v1/browse` をちょうど 1 件リクエストし（fetch）、そのボディはクリックしたチップの継続トークン（`chip-view-model` の `data.tapCommand.innertubeCommand.continuationCommand.token`）を伴う。応答は次ページ用の継続トークンを伴う。選択済みチップを含む 3 チップすべてがトークンを持つ。mobile ではチップの描画後に data が付与されることがある。リクエストボディはクライアントが対応している場合 gzip 圧縮されるため、ボディを観測するテストはパース前にデコードが必要である |
| 3 | クリック直後、応答の到着前に、グリッドが古い sort の動画を再レンダリングすることがある: 先頭動画ノードが同一 href の別ノードに置き換えられる |
| 4 | グリッドに新しい sort の動画が描画される。先頭の動画リンクが置き換わることも、同じリンクの動画 ID が変わることもある。desktop ではチップバーも再構築され、その中のノード（拡張機能の UI を含む）が detach されることがある |
| 5 | 選択済みチップの再クリックでも browse リクエストが再発行され、グリッドは入れ替わる。no-op ではなく、置換後のノードが同じ href を保つこともある |

テストは、sort の適用を確認するために次のすべてを待つ:

1. クリックした sort の継続トークンを持つリクエストへの browse 応答が着く。
2. グリッドで表示中の先頭3本の動画 ID（応答が3本未満ならその本数分）が、
   応答の先頭から同じ順に一致する。
3. クリック後に、グリッド内の先頭の動画リンクが置き換わる。または、クリック直前に
   表示上の先頭だったリンクが引き続き表示上の先頭にあり、その動画 ID が
   クリック直前とは異なる応答先頭の ID に変わる。応答や再レンダリングだけでは不十分である。
4. グリッドが安定する。同じ先頭リンクの動画 ID が変わるたびに安定待ちを
   数え直す。これはテストのヒューリスティックであり、YouTube の保証ではない。

描画と応答到着はどちらを先に観測してもよい。sort のトークンや一致する応答を
観測できない場合はフェイルクローズドする。拡張機能の Play All ボタンは別経路で
解決され、グリッドより遅れることがある（Oldest はネットワーク裏付けのプレイリスト）。

まれに、sort クリックが `aria-selected` を反転させるが browse リクエストを
一切発行せず、グリッドも変化しないことがある（1 台のマシンで短時間に多数の
新生ヘッドレスコンテキストを起動した系列で繰り返し観測。e2e 相当セッション
では未観測）。トリガーは不明である。このようなセッションは、置換だけを待つ
のではなくトークン一致でフェイルクローズドするもう 1 つの根拠である。

## メンバーシップチャンネルの sort ドロップダウン UI

メンバーシップを提供するチャンネルは、desktop・mobile web ともにカテゴリの
sort 操作を別の UI で描画する。3 つの sort チップの代わりに、チップバーに
sort ドロップダウンチップとオーディエンスフィルタチップが並ぶ。

| 要素 | DOM | 挙動 |
| --- | --- | --- |
| sort ドロップダウンチップ | `chip-bar-view-model button[role=combobox]`（desktop は `ytd-browse[page-subtype='channels'] #primary` 内、mobile は `ytm-browse .tab-content` 内） | ラベルテキスト（`.ytChipShapeText`）が現在の sort を表す。自身の `aria-selected` は常に `false` で sort 状態を持たない |
| オーディエンスフィルタチップ | `aria-selected` を持つ `button[role=tab]`。観測では「Members only」と「Public」 | グリッドのオーディエンスフィルタ。sort チップと同様に `aria-selected` を反転させるが、sort 操作ではない |
| sort 選択シート | desktop: `ytd-popup-container` 内の `button[role=menuitem]`。mobile: 同じ要素が `bottom-sheet-container` 内 | 項目順は Latest・Popular・Oldest の正規順。各項目の tap コマンドはチップと同様に `continuationCommand.token` を持つ |

シートからの sort 選択はナビゲーションではない: ナビゲーションイベントは発火
せず、URL のクエリも変化しない（mobile はシート表示中に `#bottom-sheet`
ハッシュが付くことがある）。選択した sort が現れるのは DOM のみである:

- combobox のラベルが選択した sort に変わる。
- desktop ではチップバー全体が同じタイミングで再構築される（combobox 要素も
  置き換わる）。mobile ではラベルテキストだけが差し替わり、combobox 要素は
  生き残る。
- グリッドには通常の sort チップと同じ待機条件を使う。Firefox desktop の
  Streams タブでは先頭の動画リンクの再利用を観測した。

オーディエンスフィルタチップの選択もナビゲーションではない: ナビゲーション
イベントは発火せず、URL のクエリも変化しない。チップバーは同じタイミングで
再構築され（desktop を観測）、グリッドは sort 選択と同様に入れ替わる。両チップ
はページ読み込み時はどちらも未選択で、片方を有効にするとそのチップだけが選択
される（観測: もう片方を有効にすると選択が移る。選択中のチップを再度有効にして
解除できるかは未観測）。チップは sort combobox の後ろに、Members only、次に
Public の正規順で並び、Videos・Shorts・Streams のどのタブでも同じバーが描画
される。チップの同一性はこの正規順から読み、ローカライズされたラベルからは
読まない。classic チャンネルも自身の3つの sort チップを role=tab の
chip-bar-view-model で描画することがある（メンバーシップなしチャンネルで観測）。
したがってメンバーシップのチップバーは、同梱する sort combobox で識別し、
chip-bar-view-model の存在だけでは判別しない。

メンバー限定ショートもカテゴリの並び順に現れる: メンバーシップ特典のある
チャンネルでは、Shorts タブの Oldest 並びの先頭がメンバー限定ショートになる
ことがある一方、公開ショートプレイリスト（UUSH）はメンバー限定ショートを含ま
ない。そのため行数や index 単位の項目解決がグリッドの先頭行と食い違う
（メンバーシップチャンネルで観測。ショートのプレイリストページ自体、動的に
選ばれた1行のみを描画し、行を列挙しない）。

メンバー限定ショートにも、メンバー限定動画（UUMF）やメンバー限定配信
（UUMV）と同様の自動生成プレイリスト（UUMS）が存在する: メンバー限定
ショートを投稿するチャンネルには存在し（@NASASpaceflight で観測）、
メンバーシップはあってもメンバー限定ショートがないチャンネルにはない
（@NakiriAyame で観測: プレイリストページは ERROR アラート "The playlist
does not exist" を返す）。UUMS のプレイリストページも行を列挙しない —
ヘッダー件数のみが描画される（行 0 件を観測） — 各行は index で解決する:
index=1 が最新、index=件数 が最古で、watch ページのプレイリストパネルが
供給する順序と同じである。ログアウト状態ではメンバー限定ショートの watch
ページは UNPLAYABLE（メンバーシップの案内）だが、プレイリストパネルと
その行は描画される。

combobox のラベルとシート項目のタイトルはローカライズされる（英語 Latest /
Popular / Oldest、日本語 新しい順 / 人気の動画 / 古い順 を観測）。シート
項目には構造的な選択マーカーがなく、DOM の形状はすべて同一で、選択状態は
combobox ラベルにのみ現れる。シートモデルの `isSelected` と、シート項目の
browse 応答を特定するトークンは、チップの view-model data として main
world にのみ存在し、content script からは読めない。

sort はタブを離れて戻るときも、ハードリロードのたびにも Latest にリセット
される（ログアウト状態で観測）。ラベル→sort 対応はライブページからではな
く、フェッチしたカテゴリページから事前に学習する: フェッチした
ytInitialData は classic・メンバーシップどちらのチャンネルでも同じパスに
`chipBarViewModel` を持ち、sort ラベルは classic ではチップ自身の text に、
メンバーシップでは combobox チップのシートモデルに載る。1つの抽出で両UIに
対応できる。対応表にないラベルは Latest として解決される。

## チャンネルタブ

チャンネルページのタブは `yt-tab-shape` 要素として描画される（desktop・mobile
web とも）。ローカライズされた `tab-title` 属性（ホーム/動画/ショート/ライブな
ど）と `aria-selected` は持つが、href は持たない。`yt-tab-shape` には
`tab-identifier` シグナルプロパティが存在するが、観測したすべてのケースで
未設定だった。観測された並びは Home, Videos, Shorts, Live, Playlists,
（Search）で、Live タブのクリックは `/@channel/streams` へ遷移する。ラベルは
ローカライズされ、並びも契約ではないが、タブの同一性はページのデータモデル
から機械可読である: タブごとに 1 つの `tabRenderer` を持ち、その
`endpoint.commandMetadata.webCommandMetadata.url` がカテゴリルートを保持する
（例: `/@Apple/videos`）。所在地は `contents.twoColumnBrowseResultsRenderer.tabs`
（desktop）/ `contents.singleColumnBrowseResultsRenderer.tabs`（mobile）である。

そのモデルをどのオブジェクトが持つかは、ページへの到達方法による:

- ハードロード後は `ytInitialData` が現在ページのモデルである。
- ソフト到着後は、`ytInitialData` は初期ハードロード時のモデルのままであり、
  document 内に複数の `ytd-browse`/`ytm-browse` 要素が同時に存在しうる —
  以前にルーティングされたページの古い非表示要素（観測例: 非表示の home
  browse が document の先頭に残存）と、現在ページの browse 要素（その
  `.data` が現在のモデルを保持する）。first-match の読み取りはよそページの
  モデルを解決するため、現在のモデルは内容で特定する必要がある: 期待する
  ルートに一致するタブ endpoint である。現在の browse の data は着地後に
  付与されることもあるため、配列形状のモデルを待つのではなく、一致する
  endpoint を待つ必要がある。
- いずれも `.data.tabs` を直接は持たず、タブは
  `.data.contents.*BrowseResultsRenderer.tabs` の下にある
  （`yt-tab-shape` 自身の `.data` は null である）。

モデルのタブ並びは、観測したすべてのケースで `yt-tab-shape` の DOM 順と一致
した。この前提が破れた場合の最終的な因果チェックとして、クリックが着地した
URL を引き続き使う。

## 観測範囲と未知点

desktop・mobile web の Chromium と desktop の Firefox で、ヘッドレスの
プローブセッションとテスト用拡張機能をロードした e2e 相当セッション、
日本語・英語 UI、少数のチャンネル（@Apple 等）で観測した。生のプローブログ
と詳細な実験記録はこのファイルではなく、このリポジトリのテスト作業記録に
ある。未知点:

- チップトークンとリクエストボディの一致が長期的・チャンネル横断的に成り立つか。
- 上記のノーリクエスト sort セッションのトリガー。
- グリッドのレンダリングが自分の sort 応答に先行しうるか（順序は前提にしていない）。
- 選択済み _カテゴリ_ タブの再クリックが navigation-end を再発火するかどうか。
- チャンネル間でタブ並びがどの程度変化するか、タブモデルの並びが
  `yt-tab-shape` の DOM 順から乖離しうるか（1:1 を仮定。乖離があれば
  誤タブクリックとして現れ、着地 URL の待機で後から検出される）。
- 検索結果 URL に追加パラメータを付与する要因と、その出現の安定性。
- 検索応答がどの形式になるか、それを決める要因、lockup 形式がモバイル
  YouTube に来るか、lockup 応答にチャンネルカードが含まれうるか。
- 適用済み内容チェックは、グリッドの先頭の可視動画 id が応答の走査順で
  先頭の `videoId` 値と一致することを仮定する。先頭項目が描画されない
  応答（フィルタ・非公開など）はフェイルクローズドとなる。
