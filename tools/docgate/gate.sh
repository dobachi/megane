#!/bin/bash
# Megane 設計文書のゲート。全検出器を毎回すべて走らせ、全部 OK で 0 を返す。
#
# 使い方:   tools/docgate/gate.sh [--final] <docs-dir> [<base-dir>]
#   --final    出口判定（全 D 確定・未決 Q 0 まで求める）。ループ中は付けない
#   base-dir   編集前の docs のコピー。渡すと ID の後退を見る（ループ中は必ず渡す）
# 終了コード: 0=OK  1=NG  2=引数エラー
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
FINAL=""
[ "${1:-}" = "--final" ] && { FINAL="--final"; shift; }
DOCS="${1:-}"; BASE="${2:-}"
[ -d "$DOCS" ] || { echo "usage: gate.sh [--final] <docs-dir> [<base-dir>]"; exit 2; }
FILES=("$DOCS/CONCEPT.md" "$DOCS/DESIGN.md")
for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "見つからない: $f"; exit 2; }; done

fail=0
run() { local name="$1"; shift
  if python3 "$HERE/$name" "$@" > /tmp/docgate.$$ 2>&1; then echo "OK  $name"
  else echo "NG  $name"; sed 's/^/    /' /tmp/docgate.$$ | grep -E 'NG |判定' ; fail=1; fi; }
run ids_integrity.py     "${FILES[@]}"
run trace_coverage.py    "${FILES[@]}"
run decisions.py $FINAL  "${FILES[@]}"
run forbidden_phrases.py "${FILES[@]}" "$DOCS/LOOP.md"
run diagrams.py         "${FILES[@]}" "$DOCS/LOOP.md"
[ -n "$BASE" ] && run id_regression.py "$BASE" "$DOCS"
rm -f /tmp/docgate.$$
echo; [ $fail = 0 ] && echo "ゲート: OK${FINAL:+ (final)}" || echo "ゲート: NG"
exit $fail
