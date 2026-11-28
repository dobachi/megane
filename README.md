# Megane (眼鏡)

AI と一緒にコードを読むための軽量ワークベンチ（設計段階）。

- コンセプトと要求: [docs/CONCEPT.md](docs/CONCEPT.md)
- 設計: [docs/DESIGN.md](docs/DESIGN.md)
- 洗練ループ（ゴールと進め方）: [docs/LOOP.md](docs/LOOP.md)

```bash
tools/docgate/gate.sh docs <前の版のdocs>   # ループ中のゲート
tools/docgate/gate.sh --final docs          # 出口判定
tools/docgate/test_docgate.sh               # 検出器のテスト
tools/export-diagrams.sh                    # 図(.drawio)を編集可能SVGに書き出し
```
