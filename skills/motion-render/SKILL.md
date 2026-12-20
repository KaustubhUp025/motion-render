---
name: motion-render
description: テーマを渡されたら、それを説明する平面の図解アニメ（カード・ラベル・番号付きの流れ）を HTML で作り、ナレーション（Gemini TTS）と一定の音量の BGM（Lyria）を付けて、質問も見直しも挟まずに 1 回の書き出しで MP4 にする。アニメーションに合わせた効果音（ElevenLabs）も付けられる。「〇〇を説明する動画を作って」「〇〇の紹介動画」「motion-render で〇〇」、既存の Claude Motion の動画を MP4 にしたいときに使う。音ハメ・宣伝動画・凝った演出を頼まれたときは motion-render-rich スキルを使う。
compatibility: Node.js 22.18 以上と npm が要る。初回は npm のレジストリから依存を入れ、初回の描画で Chromium（約 210 MB）と ffmpeg を取得する。narrate と bgm は GEMINI_API_KEY と Gemini API への通信を、sfx は ELEVENLABS_API_KEY を使う。描画の Chromium は、エージェントの sandbox の外で動かす必要がある。
metadata:
  argument-hint: "<動画のテーマ。長さ・出力先などの指定があれば一緒に>"
---

# Motion Render

テーマを 1 つ渡されたら、それを説明する平面の図解アニメを作り、ナレーションと BGM を付けて MP4 にする。
1 つの仕組みを 1 分前後で説明する依頼を、約 10 分で仕上げる。

- **ナレーションと BGM は必ず付ける。** BGM は 1 曲を一定の小さな音量で敷く。効果音は `ELEVENLABS_API_KEY` があるときだけ付ける
- **しないこと**: 音ハメ（曲の候補・並べ替え・一打への反応）、three.js・モーションブラー・仕上げ（`look`）、
  書き出し前の `preview` と批評役の見直し、書き出し後の同期の測定
- 書き出しは 1 回だけ。`check` を `layout ok` まで直したら書き出し、報告する

利用者が音ハメ・宣伝動画・凝った演出を求めたら、このスキルではなく motion-render-rich スキルを使う。

## 決め方: 聞かずに決める

テーマ以外はエージェントが決める。利用者が指定したものだけ従う。質問で止めない。

| 項目         | 既定                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 長さ         | 1 つの仕組みなら 60〜80 秒（6〜8 場面）。最終的にはナレーションの長さで決まる                                                              |
| 見た目・配色 | テーマに合わせて決める（html-film.md の「作風」）。利用者の組織に既定のデザインシステムがあればその配色                                    |
| 曲の作風     | 題材に合う実在のジャンルを毎回選ぶ（下の「BGM」）                                                                                          |
| 声・話速     | `Kore`、1.1 倍速                                                                                                                           |
| 出力先       | 指定が無ければ `$MOTION_RENDER_OUT_DIR`、無ければカレントディレクトリ。カレントが git リポジトリなら `~/Movies` など作業用でない場所にする |

## 0. 準備（毎回、最初に確かめる）

このスキルは、描画と合成を `motion-render` コマンドで行う。Claude Code のプラグインとして入れた場合は、
プラグインが `motion-render` を用意するので、利用者は何もしなくてよい。skills CLI などでスキルだけを入れた場合は、
このスキルのフォルダ（この SKILL.md があるフォルダ。以下 `<skill>`）から入れる。

1. 前後に何も付けない `motion-render`（PATH で見つかるもの）で、次の 2 つを確かめる。両方そろったときだけ次へ進む
   - `motion-render --version` が `<skill>/package.json` の `version` と同じ
   - `motion-render docs` が成功し、`<skill>` の実体パス（`cd "<skill>" && pwd -P` の出力）と同じフォルダを 1 行で出す。
     版が同じでも、`docs` を持たない前のコマンドが残っていれば失敗し、別の場所のスキルを指すコマンドなら別のフォルダを出す
2. どちらかがそろわないとき（コマンドが無い、版が違う、`docs` が失敗するか別のフォルダを出す、`ERR_MODULE_NOT_FOUND`・
   `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` などのエラーで止まる）は、版が同じでも次の 2 つを順に実行して入れ直す。
   スキルを更新すると `<skill>` の中の依存が消え、スキルのフォルダを移すとリンクが切れるが、
   どちらもこの 2 つで入れ直せる（npm で前に入れた `motion-render` は、同じ版でも上書きされる。`--force` は使わない）
   1. `cd "<skill>" && npm ci --omit=dev --ignore-scripts`: `<skill>` の中に依存を入れる。ffmpeg は初回の書き出しで取得する
   2. `npm install -g "<skill>"`: `<skill>` へのリンクとして `motion-render` を置く。Node は `node_modules` の中の
      `.ts` を実行しないので、コピーで入れる方法（`--install-links` など）は使えない

   入れ直したら、1 をもう一度確かめる。それでも `docs` が失敗するか別のフォルダを出すなら、PATH の前の方にある別の `motion-render`
   （古いプラグインや、別の方法で入れた古いもの）が、いま入れたものを隠している。先へ進まずに止まり、次の 2 つの場所を利用者に伝える。
   - `command -v motion-render` の出力: いま使われている、古い `motion-render` の場所
   - `"$(npm prefix -g)/bin"` の場所: いま入れた `motion-render` がある所

   そのうえで、シェルの設定ファイル（`~/.zshrc` など）で `"$(npm prefix -g)/bin"` を PATH の先頭に置くか、古いプラグインや
   古い `motion-render` を更新か削除してもらい、エージェントを起動し直してから頼み直すよう案内する。古い `motion-render` は自分では消さない。

   npm のレジストリへの通信か書き込みの権限が無くて失敗したら、表示を利用者に伝える。Claude Code なら、
   プラグインとして入れ直す方法も案内する（README の「インストール」。それで追加の作業は要らなくなる）。
   `Unknown file extension ".ts"` で止まるのは Node が 22.18 より古いため。Node の更新を案内する

3. `GEMINI_API_KEY` が無いと `narrate`・`bgm` が止まる。止まったら、`<skill>/references/setup.md` の「API キー」に沿って案内する。
   `test -n "$ELEVENLABS_API_KEY" && echo set` で効果音のキーの有無も見ておく（無ければ効果音を付けずに進める）
4. `motion-render stills` などで Chromium が起動しない（`bootstrap_check_in ... Permission denied`、起動直後の `SIGTRAP`）のは、
   エージェントの sandbox の中で動いているため。`<skill>/references/setup.md` の「ハーネス別の設定」から、
   自分のハーネスの節を利用者に案内する。自分の権限設定は変えない

初回の `stills` か `build` では、Chromium（約 210 MB）が自動でダウンロードされる。

## 前提

- **`motion-render` は単体で実行する。** `| grep`・`&&`・`FOO=1 motion-render` のように前後に何か付けると、
  ハーネスによっては sandbox の外で動かす設定が効かず、Chromium が起動に失敗する。ネットワークを使う `narrate`・`bgm`・`sfx` も同じ
- 作業フォルダ `<work>` はハーネスが用意する作業用の一時フォルダ（なければ作業ディレクトリ）に、テーマを表す英小文字の名前で作る

## 作業フォルダ

```
<work>/
  script.json   # 原稿と BGM の指示文（エージェントが書く）
  timing.json   # 場面の秒数（narrate が書く）
  words.json    # 語りの文字ごとの秒（narrate が書く）
  steps.jsonl   # 各コマンドの開始と終了（motion-render times で表にする）
  audio/        # <場面id>.wav、bgm.mp3、bgm.plan.txt（Lyria 4 が返した曲の構成）、mix.m4a、sfx/
  film/         # html の映像（kit が用意し、エージェントが index.html を書く）
```

`script.json` の形:

```json
{
  "title": "<題>",
  "bgm": "<英語の 1〜2 文の指示文。下の「BGM」>",
  "scenes": [
    { "id": "title", "name": "<場面の名前>", "narration": "<語り>" },
    { "id": "token", "name": "<場面の名前>", "narration": "<語り>" }
  ]
}
```

- **`bpm`・`section`・`score` は書かない。** これらがあると、コマンドが音ハメの流れ（motion-render-rich スキルの、曲の候補 4 本と並べ替え）で動く
- `id` は英小文字・数字・`-`。`bgm`・`score`・`mix`・`hits`・`sfx` は使えない
- `narration` は TTS に読ませる文。英語の固有名詞・略語はカタカナで書く（`GitHub Actions` → `ギットハブアクションズ`）。画面の文字は元の表記のまま
- 任意: `bgmModel`（既定 `lyria-4`。`lyria-3.5` などを書けばそのモデルで作る）・`voice`（既定 `Kore`）・`speed`（既定 1.1）・`bgmVolume`（既定 0.15）・`sfxVolume`・`sfxCredit`（既定 true。効果音の表記を自動で描く）・`lead`・`tail`・`endHold`、場面ごとの `sfx`（下の「効果音」）。既定のままなら書かない

## 手順

### 1. 原稿を書く

テーマを、1 場面 1 つの出来事に分ける。冒頭で「何の話か」、最後で「結局どうなるか」を 1 文で言う。
1 場面のナレーションは 1〜2 文（話して 5〜8 秒）。正確さを優先し、自信がない部分は公式ドキュメントで確かめる。

### 2. ナレーションを作る（場面の秒数が決まる）

```bash
motion-render narrate <work>
```

`timing.json` に各場面の開始と秒数が出る。`<work>/words.json` には、場面ごとの語りの文（`text`）と、その 1 文字ずつの声の [開始, 終了]（`chars`）が入る。
`chars` の秒は音声ファイルの頭からの秒で、場面の頭からの秒は `lead`（既定 0.25）＋ その秒 ÷ `speed`（既定 1.1）になる。
映像では `film.word(場面, "語")` がこの換算をした秒を返すので、映像の中では words.json を読まない。

### 3. 道具を置き、曲を裏で作る

```bash
motion-render kit <work>
motion-render bgm <work>
```

`kit` で `<work>/film/` にプレーヤー・部品・フォント・GSAP・場面の秒数が置かれる。`bgm` は裏で（バックグラウンドで）実行し、終わるのを待たずに次へ進む
（数分。1 回で最大 5 分待つ）。裏で動かせないハーネスでは、ここでは実行せず、手順 5 の `check` が通った後、手順 6 の `build` の直前に実行して待つ。既定の `lyria-4` には、動画の長さに合わせて曲を閉じる時刻付きの構成を渡す（45 秒より短い動画でも、映像の終わりで最後の和音が鳴る）。
曲は 1 曲ごとに課金される（`lyria-4` で 0.10 ドル）。`bgm` は、同じ指示文で作った曲が `audio/` にあれば作り直さずに使う。
`bgm` は混雑（HTTP 429）で待つとき以外は API を 1 回しか呼ばない。失敗しても、保存済みの曲と `bgm.json` はそのまま残る。
`audio/bgm.json` に載っていない曲のファイル（記録が無い・壊れている、前の実行の残り、記録の前に止まった）があるときは、作り直さずに止まる。表示された内容を利用者に伝え、ファイルをどけるか、`--new` で作り直すかを決めてもらう。
保存の途中で止まった実行が残した `audio/bgm.mp3.tmp` などがあるときは、`--new` でも何も送らずに止まる。消さず、聴いて確かめてから `audio/` の外へ移すかを利用者に決めてもらう。
同じ動画で別の `bgm` が動いている間は、何も送らずに止まる。待って実行し直す。`audio/bgm.lock` を自分では消さない。持ち主の実行が止まっていると表示されたら、`audio/` に残ったファイルを利用者に伝え、確かめてもらってから消す。
`bgm` が失敗したら、自分では再実行せず、指示文も書き換えない。時間切れ・通信断・音声の無い応答は課金されている恐れがあり、
再実行も書き直しも新しい課金になるため。表示された理由・再試行のコマンド・費用を利用者に伝え、やり直すかを決めてもらう。
`blocked (SAFETY)`（安全フィルタ。`lyria-4` では課金されない。`lyria-3.5` など他のモデルでは課金されたかは分からない）か `stopped without audio`（`RECITATION` など。課金されている恐れがある）なら、書き直した指示文の案を添える。答えを待つ間も映像の作業は進め、`build` の前で止まる。

### 4. 映像を書く

`<skill>/references/html-film.md` のうち、次の節だけを読む: 「ページの骨組み」「作る前に決めること」「作風」「部品」「配置の決まり」「確認」「動き」「文字」「決まった絵になるように」「効果音」。
それらの節にある拍・曲・山場・演出・音ハメ・`film.draw`・`kit/beat.js` に触れた行は、このスキルでは当てはまらない。ほかの節は読まない。

- 「作る前に決めること」は、作風と配色・文字の役割・動きの性格の 3 つだけを書く（最初の項目は読まない節のもの）
- 「ページの骨組み」はそのまま写してよい。`kit/beat.js` の読み込みは残しても外してもよく、`<!-- scenes -->` の行は要らない
- 画面は 1920×1080。安全域は左右 144px、上下 81px

`<work>/film/index.html` 1 枚に、全場面を `<section class="scene" id="<場面id>">` として書く（`scenes/` には分けない）。
plan.md は書かない。各場面の動きの秒は、語りの語の秒（`film.word`）と場面の長さから、書きながら決める。
仕組みの説明は次の形が伝わりやすい。

- 登場するもの（サービス、人、データの置き場）を、カードとして場面に置く
- やり取り（トークン、要求、データ）は、カードの間を動くチップとして描く（`film.spot`・`film.arc`）
- 順番は番号付きの流れ図（部品の「工程の列」）で示し、今の段を `film.light` で光らせる
- 次の場面でも使う物は `#stage` に置き、場面の頭で新しい位置へ動かしてつなぐ
- 語りの要の語は `film.say`・`film.mark` で、言った瞬間に出す・強調する

秒は `film.at`・`film.end`・`film.word` だけで書く。`check` で止められやすい書き方は、最初から避ける。

- 1 つのチップの出る・動く・消えるは、値ごとに 1 本の動きにまとめる（不透明度は `keyframes` で 1 本、位置は `fromTo` で 1 本）。
  出発点はタイムラインの外で `gsap.set(チップ, film.spot(チップ, 出発点))` と決める。同じ値を 2 本の動きで書くと、巻き戻しで絵が変わる
- `film.say`・`film.typeIn` は文字だけを持つ要素に使う（子要素があるとエラーで止まる）
- 字幕は要る場面だけに付ける

効果音を付けるときは、映像を書き終えてから、効果音を鳴らす動きの秒を `script.json` の `sfx` に書き、`motion-render sfx <work>` を裏で始める
（確認の間に終わる。裏で動かせなければ `build` の直前に実行して待つ）。`at` は、その動きに渡した `film.at(場面, 秒)` の秒にする。`film.say`・`film.mark` の動きなら、その語の最初の文字の `chars` の開始秒を、手順 2 の式で場面の頭からの秒に直した値にする。

### 5. 確認する

```bash
motion-render check <work>/film
motion-render stills <work>/film <work>/stills <各場面の中ほどの秒をカンマ区切り>
```

`check` を `layout ok` まで直す（出力の読み方は html-film.md の「確認」の最初の表）。静止画は全場面を 1 回見て、
見出しの不自然な改行、はみ出し、重なり、読めない文字があれば直す。
直したら `check` をやり直し、直した場面の秒だけ静止画を見直す。`stills` の秒は動画の頭からの秒。効果音があれば、同じ `stills` で各効果音の秒（timing.json の場面の `start` ＋ `at`）も書き出し、
鳴らす対象がその時点で画面に出ているかを見る。

画像を読めるかは、最初の `stills` の 1 枚を読み込みツールで開き、画像として中身が見えるかで決める。読めないときは静止画の目視を行わず、
合格の条件を `check` の `layout ok` だけにする（`stills` は利用者が見るために実行して残す）。`check` は、見出しの不自然な改行、
絵として何が写っているか、効果音の対象が画面に出ているかを見ないので、手順 7 の報告でそう書く。

### 6. MP4 にする

```bash
motion-render build <work> [<出力.mp4>]
```

ナレーションを各場面の頭に置き、BGM を一定の音量で重ね（短ければつないで延ばし、最後の 3 秒でフェードする）、30fps で書き出す。
`warning:` で語りが場面に収まらないと出たら、原稿を削るか `speed` を上げて `narrate` からやり直す。

### 7. 報告する

- `ffprobe` で、長さと映像・音声の両トラックがあることを見る
- 報告: 出力のパス、長さ、場面の流れ、BGM の作風、`<work>/film/index.html` のパス、
  かかった時間（`motion-render times <work>` の最後の行）。耳で聞いていないことは聞いていないと書く
- 画像を読めなかったときは、次の型で書く:

  ```
  静止画は目視していない（画像を読めない環境）。代わりに motion-render check が layout ok
  （重なり・はみ出し・切れ・隠れ・文字の大きさ・コントラスト・表示時間・巻き戻し）。
  見ていない点: 見出しの改行位置、絵の見た目、効果音の対象が画面に出ているか。
  確認用の静止画: <work>/stills/
  ```

## BGM

`script.json` の `bgm` に、英語の 1〜2 文で書く。曲は語りの下に一定の小さな音量で敷くだけなので、指示文も短くてよい。

- 題材の速さと温度に合う**実在のジャンルを 1 つ選び**、下位ジャンル・時代まで絞って書く。ジャンルを書かずに気分だけを書くと、
  どの音楽にも属さない無機質な曲になる。前に作った動画と同じジャンルを選ばない
- そのジャンルを特徴づける楽器と、速さ（BPM）を添える。歌は入れない（語りとぶつかる）
- 例の形: `Instrumental <ジャンル>: <楽器と奏法>, around <n> BPM, steady and unobtrusive under a voice-over.`

利用者が曲を「ださい」などと言ったら、`bgm` を書き直して `motion-render bgm` → `motion-render build` をやり直す（映像は直さない）。
指示文が変われば新しい曲を作る。指示文を変えずに別の演奏が欲しいときだけ `motion-render bgm <work> --new` を使う（どちらも 1 曲分課金される）。
曲の作り直しは、利用者がこのように頼んだときだけ行う。自分の判断で指示文を書き換えて `bgm` を実行しない。

## 効果音

`ELEVENLABS_API_KEY` があるときだけ付ける。無ければ付けずに進め、報告で「効果音はキーが無いので付けていない」と書く。

- 画面で目に見える出来事（カードが出る、チップが着く、段が光る、拒否される）にだけ、柔らかく短い音（0.5〜1.5 秒）を置く。音は語りより前に出ないこと
- `script.json` の場面ごとの `sfx` に、`at`（秒の決め方は手順 4 の終わり）・`prompt`（英語）・`duration`（0.5〜10 秒）を書く。
  同じ種類の出来事には同じ `prompt` と `duration` を使う（音がそろい、同じ音は 1 回しか作られない）
- `build` は、効果音ごとに音量をナレーションの平均より 4 dB 下にそろえ、`duration` で切り、両端をフェードしてから混ぜる
- 報告には試聴用の `audio/sfx/preview.m4a` のパスと順番を書き、合わない音があれば教えてほしいと添える。答えは待たずに終える

**表記**: 月額プランなしで作った効果音は、商用に使えず、公開するときは題名に `elevenlabs.io` か `11.ai` を入れる
（ElevenLabs のヘルプ「Can I publish the content I generate on the platform?」）。効果音を付けた動画では、
タイトルの場面に `SFX: 11.ai` を小さく入れる。html の映像では、プレーヤーが最初の場面の右下に自動で描く（手で入れない）。
Claude Motion で作る映像では、タイトルの場面に手で小さく入れる。利用者が月額プランに入っていると言った場合は、
`script.json` に `"sfxCredit": false` を書いて外す（Motion では入れない）。

## Claude Motion で作るとき（Claude 専用）

`Artifact`・`ArtifactData` ツールがあるとき（Claude の Motion 対応の環境）だけ使える。無いハーネスで Motion を指定されたら、
使えないことを伝えて HTML の映像で作る。既存の Motion の URL を渡されたら、この環境では取得できないと伝える。

利用者が Claude Motion を指定したときと、既存の Motion の動画の URL を渡されたときに使う。曲は手順 3 と同じ 1 曲にする。

1. 新しく作るときは、`Artifact` の `quickstart`（`intent: "other"`）か `list`（`scope: "types"`）で Motion 型を探し、`type_url` に `title` を付けて作る。
   返ってきた Motion 型の指示に従って場面を作る。質問はしない。`scenes.json` の場面の `id`・`dur` は `timing.json` と同じにする。
   Motion 内蔵の BGM（`score.js`）は作らない
2. 既存の動画のときは、`scenes.json` の場面ごとに、その秒数に収まるナレーションを書く（1 秒あたり 7〜8 字が目安。`id` は `scenes.json` と同じにする）
3. 映像データを取得して MP4 にする:
   1. `Artifact` の `read` で `paths: ["index.html", "artifact-type/app.js", "artifact-type/app.css"]`、`out_dir: <work>/film`
   2. `ArtifactData` の `list`（`collection: "modules"`）と `get`（`film`/`script`）を `out_dir: <work>/store` で保存
   3. `motion-render prepare <work>/store <work>/film`
   4. `motion-render check <work>/film` を `layout ok` まで直す（出力の読み方は html-film.md の「確認」の最初の表）。
      直すのは Motion の場面で、直したら 2・3 で取り直してから `check` をやり直す。意図した重なりは、html の映像と同じく
      その要素に `data-layout-ok` を付ける
   5. `motion-render stills` で全場面を見てから `motion-render build <work>`（画像を読めなければ手順 5 と同じ扱いにする）

`build` はナレーションを動画の実際の場面の開始時刻に置き、場面に収まらないナレーションがあれば警告を出す。
警告が出たら、原稿を削るか `speed` を上げて `narrate` からやり直す。

## ファイル

- `scripts/cli.ts`・`scripts/beatcli.ts`: `motion-render` コマンド（TypeScript。Node 22.18 以上がそのまま実行する）
- `scripts/audio.ts`: Gemini TTS の呼び出し（90 秒の上限と再試行付き）、音声の合成
- `scripts/music.ts`: Lyria の呼び出し（300 秒の上限。混雑（HTTP 429）で待つとき以外は再試行しない）、同じ指示文の曲の再利用、曲の候補
- `scripts/busy.ts`: 混雑（HTTP 429）の応答で、指定された時間を待ってから送り直す処理（ナレーション・BGM・効果音が共通で使う）
- `scripts/score.ts`: 曲の候補を小節ごとに測った表、選んだ小節の並べ替えと書き出し、山場の点検（`score`。motion-render-rich スキルが使う）
- `scripts/signal.ts`・`scripts/tempo.ts`・`scripts/hits.ts`: 音の読み込み、テンポと小節の頭、16 分音符ごとの打音の検出
- `scripts/sync.ts`: 語り・山場・一打の同期を、MP4 か、必要なコマだけを描いて測る（`sync`・`preview`）
- `scripts/sfx.ts`: ElevenLabs による効果音の生成（`sfx`）、音量の測定とそろえ方、試聴用ファイル
- `scripts/work.ts`: `script.json` の検証、`timing.json` の計算、ナレーションを場面の開始時刻に置く処理
- `scripts/render.ts`: プレーヤーを開いてコマを返す。描画中は外部への通信を遮断し、Chromium の sandbox を有効にする
- `scripts/kit.ts`・`kit/`: html の映像のプレーヤー（`player.js`）、音ハメの部品（`beat.js`）、土台・作風・部品の CSS を、フォントと GSAP と一緒に置く（`kit`）
- `scripts/scenes.ts`: `film/scenes/*.html` を index.html の `<!-- scenes -->` に差し込んで、描画するページにする
- `scripts/layout.ts`・`scripts/snapshot.js`・`scripts/repeat.ts`: html の映像の確認（配置、短すぎる文字、巻き戻しで変わる絵。`check`。`stills`・`build` も実行する）
- `scripts/steps.ts`: 各コマンドの開始と終了を `<work>/steps.jsonl` に残し、工程ごとの時間の表にする（`times`）
- `references/html-film.md`: html の映像の書き方、音ハメの演出と書き方、配置の決まり、部品、場面を分けて書くときの決まり
- `references/setup.md`: API キー、通信先、描画のブラウザが起動しないときと、ハーネス別の設定（利用者に案内する内容）
- `references/pipeline.md`: motion-render-rich スキルの工程のつながり（何を待ち、何を裏で動かすか）と、工程を足すときの決まり
- `scripts/json.ts`: ファイル・API・プレーヤーから来る JSON を、形を確かめながら読む
- `scripts/store.ts`: Motion の store（ArtifactData の保存先）を映像データのフォルダに展開する（`prepare`）
