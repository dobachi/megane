# Megane - ウォークスルーの自動実行

[WALKTHROUGH.md](WALKTHROUGH.md) のシナリオのうち、AI を使わないもの（S-1・S-2・S-3・S-4・S-5・S-8 の一部・S-10）を、
本物の窓・設定・プロジェクトに触れずに自動で歩かせる手順。別の Linux の環境でも同じ手順で再現できる。

- 判定するのは「操作が通ったか・その文言が出たか」まで。「画面だけで分かるか」は判定しない。スクリーンショットを人かレビューの AI が読む
- 型階層（S-3）は、継承の多い題材（`tools/walk/fixture-oop`、Python と Java）を `make walk-hier` で別に歩く
- AI を使うシナリオ（S-6〜S-9）は `make walk-ai` で別に歩く。OpenRouter に送信し、費用がかかる（1回およそ $0.1〜0.2。上限は OpenRouter 側で掛ける）。AI の答えは毎回変わるので、判定は答えの中身ではなく画面の動き（道具の行・出どころの印・知らせ・ピン・依頼文・送信ログ）で見る
- 対応するのは Linux だけ。tauri-driver は macOS に対応しておらず、Windows では Edge の WebDriver を使う別の準備が要る（未整備）

## 仕組み

| 部品 | 役目 |
| --- | --- |
| Xvfb | 画面の無い専用のディスプレイ（既定 `:97`）。デスクトップや WSLg に窓を出さない |
| tauri-driver + WebKitWebDriver | アプリを起動し、W3C WebDriver でキー・クリックを送り、画面の文言（DOM）を読む |
| xdotool | WebDriver で押せないものを押す。マウスのサイドボタン（戻る・進む）と、ネイティブの確認ダイアログ（GTK。保存・信頼・外部送信）。撮る前に窓を描き直させる |
| ImageMagick（`import`） | スクリーンショット。Xvfb の窓を直接撮る（無ければ WebDriver で撮るが、静止した画面で詰まる） |
| dbus-run-session | D-Bus のセッションを分ける。分けないと、画面から保存した API キーが本物の鍵ストアに入る |
| `tools/walk/env.sh` | 隔離した作業場所を作り、上の部品を立てる・止める |
| `tools/walk/wd.mjs` | 依存の無い最小の WebDriver クライアント（Node 22 の fetch だけ） |
| `tools/walk/walk.mjs` | シナリオの手順と判定。結果を `report.md` と `shots/` に書く |

作業場所（`megane-walk.XXXXXX`）の中身:

| パス | 中身 |
| --- | --- |
| `proj/` | 開くプロジェクトのコピー。git の管理下なら、管理しているファイルと無視していない新しいファイル・`.git` だけを写す（`target`・`node_modules` などは写さない）。S-5 の編集や `.megane/` はここに書かれる。S-9 用の偽の `.env` も置く |
| `home/` `config/` `data/` `cache/` | アプリの `HOME` と `XDG_*`。信頼の状態・設定・送信の同意はここに残る |
| `report.md` `shots/` | 結果 |
| `xvfb.pgid` `driver.pgid` `.megane-walk` | 止めるための記録と、作業場所であることの印 |

## 安全のための決まり

`env.sh` は次を守る。直すときも崩さない。

- **作業場所は `env.sh up` が `mktemp` で作ったものだけを扱う。** `stop` は、名前が `megane-walk.XXXXXX` で、中に自分が置いた印（`.megane-walk` に自分のパス）があるときだけ動く
- **止めるのは、自分が `setsid` で起動したプロセスグループだけ。** 番号を記録し、止める前にグループの先頭が `Xvfb` / `dbus-run-session` であることを確かめる。プロセスの名前や環境変数の一致で探して止めることはしない（条件が緩むと関係ないプロセスを止める）
- **何も消さない。** 作業場所は結果を読んだあとで人が消す。`stop` は作業場所の大きさと、消すコマンドを出す
- **写すのは要るものだけ。** git の管理下に無いプロジェクトは丸ごと写すが、1GB を超えるときは写さずに止める
- アプリが dbus の下で起こす補助（ポータルなど）も同じグループに入る。`stop` のあとに何も残らないことは確かめてある

## 準備（1回だけ）

Ubuntu 22.04 で確かめた。sudo が要るのは1つ目だけ。

```bash
# WebDriver の本体・専用の画面・キー送信の道具
sudo apt-get update
sudo apt-get install -y webkit2gtk-driver xvfb xdotool imagemagick

# Tauri の WebDriver 仲介役（~/.cargo/bin に入る）
cargo install tauri-driver --locked

# 確認（5行とも場所が出ればよい）
command -v WebKitWebDriver tauri-driver Xvfb xdotool import
```

ほかに Megane のビルドに要るもの（`make doctor` で見る）と、Node 22 以上が要る。

確かめた版: Ubuntu 22.04.5、webkit2gtk-driver 2.50.4、tauri-driver 2.2.0、xdotool 3.20160805.1、ImageMagick 6.9.11、Node 22.18.0。

## 実行

```bash
make walk                      # 既定は ../tana を開く
make walk PROJECT=~/src/foo    # 別のプロジェクトを開く
```

`make walk` は次を順に行う。

1. フロントエンドとリリースのバイナリをビルドする
2. `tools/walk/env.sh up` で作業場所を作り、Xvfb と tauri-driver を立てる
3. `node tools/walk/walk.mjs` で歩く
4. `tools/walk/env.sh stop` で止める（作業場所は残る）
5. `report.md` の場所を出す。失敗した手順があれば終了コードは 1

手で分けて走らせるとき:

```bash
W=$(tools/walk/env.sh up ../tana)     # 作業場所のパスが出る
node tools/walk/walk.mjs "$W"
tools/walk/env.sh stop "$W"
```

型階層を継承の多い題材で:

```bash
make walk-hier                 # tools/walk/fixture-oop（Python と Java）を開いて S-3 を歩く
```

AI を使うシナリオ:

```bash
make walk-ai                   # S-6〜S-9。キーは OPENROUTER_API_KEY か ~/.config/megane/openrouter_key
```

- キーは表示しない。`env.sh up` に環境変数で渡し、隔離したアプリだけが受け取る。隔離した鍵ストアにも本物の鍵ストアにも書かない
- 起動前に、除外の対象 `secrets.yaml`（中身は偽物）を作業場所のコピーに置く。S-9 で送信ログにその中身が無いことを確かめる
- 質問の文には、確かめたい秘密の全体を書かない。書くと質問として送信ログに入り、確かめの意味が無くなる

環境変数: `WALK_BASE`（作業場所を作る場所。既定は `$TMPDIR` か `/tmp`）、`WALK_DISPLAY`（既定 `:97`）、`WALK_PORT`（既定 `4444`）、`MEGANE_BIN`（歩かせるバイナリ）。

## 結果の読み方

`report.md` は手順ごとに1行。

| 結果 | 意味 |
| --- | --- |
| PASS | 操作が通り、期待した文言・位置になった |
| FAIL | 通らなかった。詳細に、実際の値と期待した値を書く |
| NOTE | 失敗ではないが記録しておく所見（例: 呼び出し元に別の言語が混ざる） |

スクリーンショット（`shots/`）は、手順の要所で撮る。分かりやすさはここで見る。

## 落とし穴（実際に踏んだもの）

| 症状 | 原因 | 対処 |
| --- | --- | --- |
| `in_path` と打つと `in-path` になる | WebKitWebDriver は Shift の要る記号を Shift なしで送る | `wd.mjs` が記号と大文字で Shift を明示的に押す |
| 1回目が落ちた後、次の実行がセッションを作れない | 前のセッションが残る | `webkitdriver.sh` で `--replace-on-new-session` を付ける |
| 実行が固まる | ネイティブの確認ダイアログを WebDriver は押せない | `walk.mjs` の `answerDialog` が xdotool で押す。WebDriver の各呼び出しには 20 秒の上限を付け、固まりは失敗として出す |
| `<select>` を選べない | WebDriver からネイティブの選択肢は操作できない | 値を変えて `change` を送る（人の操作とは違う、と報告に書く） |
| スクリーンショットが時間切れになる。一度なると以後も撮れない | WebKitWebDriver の screenshot は次の描画を待つ。Xvfb では起動して間もなく X の窓への描画が止まり（DOM は更新され続ける）、待ち続ける | `import` で窓を直接撮る |
| 撮れた画像が古い（起動直後の画面のまま） | 上と同じで、窓への描画が止まっている。マウス・キー・フォーカスのイベントでは戻らない。窓を隠して出し直すと真っ黒になる | 撮る前に窓の大きさを 1px 変えて戻す（`walk.mjs` の `shot`） |
| ディスクを使い切る | プロジェクトを丸ごと写していた。tana は `src-tauri/target` だけで 39GB あり、1回で 40GB。作業場所を残すうちに溜まった | git の管理しているファイルだけを写す（tana は 24MB）。`stop` が大きさと消すコマンドを出す |
| マウスのサイドボタンを押せない | WebDriver に無い | xdotool で 8（戻る）・9（進む）を押す |
| 隔離したのに鍵ストアが本物 | 鍵ストアは `HOME` ではなく D-Bus のセッションに付く | `dbus-run-session` で分ける |

## これで見つかったもの（2026-11-29）

| 見つかったこと | 扱い |
| --- | --- |
| 最初の保存・信頼・最初の AI 送信で、アプリが固まる。ネイティブの確認がメインスレッドを止めていた（Tauri は async でないコマンドをメインスレッドで走らせる） | 直した（3つのコマンドを async にした） |
| Vim 風の `12G` が効かない。Shift を押した瞬間に回数が消えていた | 直した（修飾キーだけの keydown を無視する） |
| Ctrl+T で跳んだ直後に `e` を押しても、カーソルがエディタに入らず、打った文字が入らない | 直した（`e` でエディタにフォーカスする） |
| Rust の関数の呼び出し元に、JS の関数が混ざる（`in_path` の35件中17件）。深さ3で `find` のような短い名前を経由して広がる | 直した（v0.1.2。名前の一致を同じ言語の系統に限る。35件→18件） |
| 親型・子型が空のとき、空だと分からない（S-3） | 直した（v0.1.2。「見つからなかった」と出す） |
| 未確認のピンが選べない理由がツールチップにしか無い（S-8） | 直した（v0.1.2。行の中に出す） |
| （S-11、v0.1.5）`Ctrl+O` で最近のプロジェクトに切り替え、戻ると前回のファイルと行に戻る・`Ctrl+P`・外での追加と書き換えの反映を `make walk` で確かめる。2つ目のプロジェクトは起動前に隔離したデータ領域の `recent.json` に載せる（フォルダのダイアログは押さない） | 入れた |
| 送信ログを画面から見られない（S-9 の4） | 直した（v0.1.3。チャットの「送信ログ」か `v l`。文字で絞り込める） |
| 総称型の基底（`Box[Shape]`・`Repo<Triangle>`・`impl<T> Trait for Wrap<T>`）を型階層で辿れない（`make walk-hier` の準備で発見） | 直した（v0.1.3。Python・Java・Rust・C++） |
| スクリーンショットが古い画面のまま、または時間切れ。v0.1.2 までの `shots/` には古い画面が混ざっていた可能性がある | 直した（撮り方を変えた。上の落とし穴） |
| 依頼文を作ると窓が下に伸び、コピー・保存のボタンが窓の外に出て押せない（S-8、`make walk-ai` で発見） | 直した（v0.1.2。窓の高さを画面に収め、中身をスクロールさせる） |
| 前回の状態に戻すとき、AI の区画を開き直すだけでなく質問欄にカーソルを置いていた。起動直後に打ったキー（`v p` など）が質問に入る（v0.1.5。`make walk-ai` の再起動後の S-7 で発見） | 直した（区画は開き直し、カーソルは本文に置く。S-7 に確かめる手順を足した） |
| （S-6）AI に Mermaid の図を頼み、回答の中に SVG が出て、`script`・`foreignObject` が無いことを確かめる | 入れた |
