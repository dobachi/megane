#!/bin/bash
# docs/diagrams/*.drawio を、図データ埋め込みの SVG（draw.io で直接編集できる）に書き出す。
# 使い方: tools/export-diagrams.sh [--png <出力dir>]   ※ --png は目視確認用（リポジトリには置かない）
set -eu
cd "$(dirname "$0")/../docs/diagrams"
command -v drawio >/dev/null || { echo "drawio（draw.io デスクトップ）が必要"; exit 2; }
PNG=""; [ "${1:-}" = "--png" ] && PNG="${2:?出力dir}"
for f in *.drawio; do
  drawio -x -f svg --embed-diagram -o "${f}.svg" "$f" 2>/dev/null | grep -- '->' || true
  [ -n "$PNG" ] && drawio -x -f png -s 1.5 -o "$PNG/${f%.drawio}.png" "$f" >/dev/null 2>&1
done
