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
| M-0 雛形と試作計測 | 着手前 |

### M-0 でやること（DESIGN §7）

1. Tauri v2 + Vanilla JS + esbuild の雛形（Fude・Tana と同じ構成、`make setup/dev/build/test/lint/check`）
2. CI（Windows / macOS / Linux のビルドとテスト）
3. テスト基盤（Vitest + jsdom、cargo test）
4. 道具登録表（C-04）と状態ストア（C-22）の骨格。道具1つ（`list_files`）を UI・テストの両方から呼べるところまで
5. CSP と特権操作の確認の仕組み（NFR-16, D-26）
6. 試作計測: H-08（起動時間・本体メモリ）、H-17（OpenRouter のストリーミング時の道具呼び出しの連結）
