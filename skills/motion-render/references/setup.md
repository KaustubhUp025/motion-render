# 動かすための設定

`motion-render` が止まったときに、エージェントが利用者に伝える内容をまとめる。
エージェントは自分の権限設定を変えない。設定を足すのは利用者で、エージェントは何をどこに足すかを伝える。

## 共通

### API キー

- `GEMINI_API_KEY` が無いと `narrate`・`bgm` が止まる。キーを Google AI Studio で発行して、
  シェルの設定に `export GEMINI_API_KEY=...` を足し、エージェントを起動し直すよう案内する。
  起動中のエージェントは、起動したときの環境変数を使い続けるので、足しただけでは届かない
- `ELEVENLABS_API_KEY` は効果音（`sfx`）にだけ使う。無ければ効果音を付けずに進める。足し方は `GEMINI_API_KEY` と同じ

### 通信先

| いつ                         | 通信先                                            | 止められたとき                                                  |
| ---------------------------- | ------------------------------------------------- | --------------------------------------------------------------- |
| 依存を入れるとき（`npm ci`） | npm のレジストリ                                  | 表示を利用者に伝える                                            |
| 初回の描画                   | Chromium の配布元（`cdn.playwright.dev` など）    | `CHROMIUM_PATH` に手元の Chrome か Chromium を指定              |
| 初回の音声の書き出し         | ffmpeg の配布元（GitHub の Releases）             | `FFMPEG_PATH` に手元の ffmpeg を指定（PATH の `ffmpeg` も使う） |
| `narrate`・`bgm`             | Gemini API（`generativelanguage.googleapis.com`） | 表示を利用者に伝える                                            |
| `sfx`                        | ElevenLabs API                                    | 効果音を付けずに進める                                          |

### 描画のブラウザが起動しない

`stills`・`preview`・`build` は Chromium で描画する。エージェントの sandbox（コマンドの読み書きや通信を制限する仕組み）の
中では、Chromium が起動できないことがある。症状は次のどちらか。

- `bootstrap_check_in ... Permission denied`
- `sandbox_parameters_mac.mm ... Check failed` の後、`SIGTRAP` で終わる
- 起動の直後に `SIGTRAP` で終わる

Chromium の起動時の設定（Chromium 自身の sandbox）を変えても直らない。外側の sandbox の中では、Chromium 自身の sandbox を切っても起動しないため。

このときは、`motion-render` だけを sandbox の外で動かす設定が要る。下の「ハーネス別の設定」から、自分のハーネスの節を
利用者に案内する。自分のハーネスの節が無ければ、「`motion-render` コマンドを sandbox の外で実行できるようにする設定が要る」と伝え、
ハーネスの説明書の該当する箇所を探してもらう。

`motion-render` は単体で実行する。`| grep`・`&&`・`FOO=1 motion-render` のように前後に何か付けると、
ハーネスによっては、sandbox の外で動かす設定が効かない。

## ハーネス別の設定

### Claude Code

`~/.claude/settings.json` に次の 2 つを足すよう案内する。どちらも既存の配列に足す。

```jsonc
{
  "sandbox": { "excludedCommands": ["motion-render:*"] },
  "permissions": { "allow": ["Bash(motion-render:*)"] },
}
```

`excludedCommands` は、コマンドの先頭が一致したときだけ効く。前に `cd` や環境変数を付けたり、
`|`・`&&` でつないだりすると sandbox の中で動く。

auto mode を使っていて、それでも実行が拒否されるときは、`autoMode.environment` に次の 1 行も足すよう案内する。

```jsonc
"**Motion rendering**: rendering Motion or HTML films to MP4 with headless Chromium via the `motion-render` command, outside the Bash sandbox, is routine work requested by the user"
```

### Codex CLI

`~/.codex/rules/motion-render.rules` を作り、次の内容を書くよう案内する（`~/.codex/rules/default.rules` に足してもよい）。
Codex を起動し直すと効く。

```python
prefix_rule(
    pattern = ["motion-render"],
    decision = "allow",
    justification = "motion-render renders with headless Chromium, which cannot start inside the Codex sandbox",
)
```

- このルールに合うコマンドは、承認を求めずに sandbox の外で動く。Chromium の起動、Gemini API・ElevenLabs API への通信、
  初回の Chromium と ffmpeg の取得がどれも通る。sandbox の通信の設定（`network_access`）は要らない
- 合うのは `motion-render` で始まる単体のコマンドだけ。`|`・`&&`・`;` でつないだり、前に環境変数を付けたりすると sandbox の中で動く
- 対話しない `codex exec` では、その場で sandbox の外での実行を承認できないので、このルールが要る
- 「0. 準備」の手順 2 の 2 行（`npm ci`・`npm install -g`）は、Codex の sandbox からはスキルのフォルダと npm のグローバルの場所に
  書けず、既定では通信もできないので失敗する。利用者にターミナルで実行してもらう
- `GEMINI_API_KEY` は、キーを `export` したシェルから `codex` を起動すれば届く。`~/.codex/config.toml` の
  `[shell_environment_policy]` で `ignore_default_excludes = false` か `include_only` を設定していると、名前に `KEY` を含む変数が
  消えるので、`GEMINI_API_KEY` と `ELEVENLABS_API_KEY` を残すよう案内する
