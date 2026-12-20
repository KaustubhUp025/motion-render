# Google AI Studio で Gemini API キーを発行する

[English](api-key.md)

motion-render は、ナレーション（Gemini TTS）と BGM（Lyria）を API キーで Gemini API から作る。このページでは、Google AI Studio でキーを発行し、motion-render に渡すまでの手順を説明する。

## 1. キーを発行する

1. Google AI Studio の [API キーページ](https://aistudio.google.com/api-keys)を開き、Google アカウントでログインする。
2. 初回は利用規約に同意する。同意すると、AI Studio がデフォルトの Google Cloud プロジェクトを作成する。
3. **Create API key** を押す。
4. プロジェクトを選ぶ。デフォルトのプロジェクトでもよい。他の用途とキーを分けたい場合は **Create API key in new project** を選ぶ。
5. 表示されたキー文字列をコピーする。

キーは必ずどれかの Google Cloud プロジェクトに属し、課金とレート制限はプロジェクト単位で管理される。Google Cloud に既にあるプロジェクトが一覧に出ない場合は、ダッシュボードの **Projects** から **Import projects** を押して取り込む。

> [!NOTE]
> 2026 年 5 月 28 日以降、AI Studio で新しく作るキーは認可キー（auth key）になる。Gemini API は、制限のない標準キー（standard key）を拒否する。API キーページの **Key type** 列が **Standard** になっているキーを使っている場合は、新しいキーを作って古いキーを削除すること。詳細は [Using Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key) を参照。

## 2. キーを設定する

motion-render は環境変数 `GEMINI_API_KEY` からキーを読む。キーをリポジトリや dotfiles にコミットしないこと。

シェルの設定ファイルに書く場合:

```sh
# ~/.zshrc など
export GEMINI_API_KEY="..."
```

macOS でキーをファイルに書きたくない場合は、キーチェーンに入れてシェルの起動時に読み出す（キーは入力プロンプトで渡すので、シェル履歴に残らない）:

```sh
security add-generic-password -a "$USER" -s gemini-api-key -w
```

```sh
# ~/.zshrc など
export GEMINI_API_KEY="$(security find-generic-password -a "$USER" -s gemini-api-key -w)"
```

設定したらエージェント（Claude Code など）を起動し直す。起動中のエージェントは、起動したときの環境変数を使い続ける。

## 3. 動作を確認する

利用できるモデルの一覧を取得して、キーが有効かを確かめる。

```sh
curl -s "https://generativelanguage.googleapis.com/v1beta/models" \
  -H "x-goog-api-key: $GEMINI_API_KEY" | head
```

モデル一覧の JSON が返ればキーは有効。`API_KEY_INVALID` や `PERMISSION_DENIED` を含む `error` が返った場合は、キーの誤り、ブロック、または他の API 向けの制限が考えられる。

## 無料枠と有料枠

新しいプロジェクトは無料枠から始まる。無料枠では、送信した内容が Google のプロダクト改善に使われることがある（[Gemini API 利用規約](https://ai.google.dev/gemini-api/terms)）。ナレーションの原稿を外に出したくない場合や、レート制限を上げたい場合は、AI Studio の **Plan & Pricing** または **Settings** ページで **Set up billing** を押し、プロジェクトを有料枠に切り替える。

BGM には有料枠が要る。Lyria には無料枠が無い。曲の長さに関わらず、1 曲ごとに課金される（[料金](https://ai.google.dev/gemini-api/docs/pricing)）。

| BGM のモデル      | 1 曲      | 通常版（1 曲） | rich 版（候補 4 本） |
| ----------------- | --------- | -------------- | -------------------- |
| `lyria-4`（既定） | 0.10 ドル | 0.10 ドル      | 0.40 ドル            |
| `lyria-3.5`       | 0.08 ドル | 0.08 ドル      | 0.32 ドル            |

これは曲を新しく作るときの料金。同じ指示文で `bgm` をもう一度実行しても、保存済みの曲を使うので課金されない。失敗した候補の作り直し、`--new` での作り直し、ナレーション、効果音は別に課金される。安全フィルタで止められた要求は、`lyria-4` では課金されない（`lyria-3.5` で課金されるかは分からない）。2 つのモデルの料金の比較と、課金されるもの・されないもの: [lyria-pricing.ja.md](lyria-pricing.ja.md)。

## キーが漏れたとき

API キーページでそのキーを削除し、新しいキーを作る。削除したキーを使っているアプリケーションは動かなくなるので、新しいキーに差し替える。
