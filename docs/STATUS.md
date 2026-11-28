# Megane - 現在地

> この文書が「いまどこにいるか」の真実源。作業の区切りごとに更新する。

## 設計（洗練ループ）

- 2026-11-29: 洗練ループを終了。出口条件1〜4がそろった（[LOOP.md](LOOP.md) §1）
  - 1・2: `tools/docgate/gate.sh --final docs` が OK（v1 の判断はすべて確定。v1.x の機能に関わる D-14・D-24 は保留）
  - 3: 外部レビュー R-1〜R-3 の重大度「高」23件すべてに対応か理由を記録（`review/`）
  - 4: 利用者が承認
- 画面イメージ（静的なモック、サンプルデータ）: https://claude.ai/artifact/BWxEQwnFz46oiDmH4t1WqW
  - 読解の画面・グラフ表示・レビューの画面・信頼の確認（各画面の Tweaks でダーク／ライトを切替。下部にキーガイド）
- 設計を変えるときは、ゲート（`tools/docgate/gate.sh docs <前の版>`）を通してからコミットする

## 実装

| マイルストーン | 状態 |
| --- | --- |
| M-0 雛形と試作計測 | **完了**（2026-11-29） |
| M-1 閲覧と構文解析 | 次 |

### M-0 の結果

- 雛形: Tauri 2.12 + Vanilla JS + esbuild、`make check`（format・lint・test・フロントのビルド・docgate）
- megane-core: 道具登録表（C-04）、パスの検査、`list_files`、状態ストア（C-22）の骨格。Rust 27件・JS 10件のテスト
- 安全: 厳格な CSP、JS の権限は `core:default` のみ、特権操作は Rust 側のネイティブダイアログで確認、`innerHTML` 系は ESLint で禁止
- CI: Ubuntu 22.04・Windows・macOS で format・lint・test・docgate が通る
- 計測: H-08（起動 約0.9秒・初回 約1.1秒、Rust 本体 PSS 96MB、合計 284MB、バイナリ 12.5MB）、H-17（ストリーミングの道具呼び出しの連結 OK）
- 持ち越し: 初回起動の 1.1 秒を NFR-01 の 1 秒以内に詰める（M-1）。H-17 を他の提供元でも確かめる（M-2）

### M-0 でやったこと（DESIGN §7）

1. Tauri v2 + Vanilla JS + esbuild の雛形（Fude・Tana と同じ構成、`make setup/dev/build/test/lint/check`）
2. CI（Windows / macOS / Linux のビルドとテスト）
3. テスト基盤（Vitest + jsdom、cargo test）
4. 道具登録表（C-04）と状態ストア（C-22）の骨格。道具1つ（`list_files`）を UI・テストの両方から呼べるところまで
5. CSP と特権操作の確認の仕組み（NFR-16, D-26）
6. 試作計測: H-08（起動時間・本体メモリ）、H-17（OpenRouter のストリーミング時の道具呼び出しの連結）
