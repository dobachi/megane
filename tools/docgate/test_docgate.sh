#!/bin/bash
# 検出器が生きているかを確かめる。正常版で OK、欠陥を1つ注入した版で NG、
# 書式に乗っていない文書で「測定できない」NG になることを見る。
# 使い方: tools/docgate/test_docgate.sh    終了コード: 0=全件一致 / 1=食い違い
cd "$(dirname "$0")"
# git は更新時刻を保存しないので、「書き出し忘れ」の fixture は実行のたびに時刻を作る
touch fixtures/diagram_stale/diagrams/usage-loop.drawio
touch -d '2026-01-01' fixtures/diagram_stale/diagrams/usage-loop.drawio.svg
f=fixtures
cc() { echo "$f/$1/CONCEPT.md $f/$1/DESIGN.md"; }
CASES=(
  "0|ids_integrity.py $(cc clean)"
  "0|trace_coverage.py $(cc clean)"
  "0|decisions.py $(cc clean)"
  "0|decisions.py --final $(cc clean)"
  "0|forbidden_phrases.py $(cc clean)"
  "0|id_regression.py $f/clean $f/clean"
  "1|ids_integrity.py $(cc undefined_ref)"
  "1|ids_integrity.py $(cc orphan_goal)"
  "1|trace_coverage.py $(cc orphan_goal)"
  "1|trace_coverage.py $(cc no_tool)"
  "1|trace_coverage.py $(cc no_component)"
  "1|trace_coverage.py $(cc empty_criteria)"
  "1|trace_coverage.py $(cc review_no_tool)"
  "1|decisions.py $(cc unverified_fix)"
  "1|decisions.py $(cc open_q_no_rec)"
  "0|decisions.py $(cc open_q)"
  "1|decisions.py --final $(cc open_q)"
  "0|decisions.py --final $(cc deferred_ok)"
  "1|decisions.py --final $(cc deferred_bad)"
  "1|forbidden_phrases.py $(cc with_history)"
  "1|id_regression.py $f/clean $f/regressed"
  "1|ids_integrity.py $(cc no_markers)"
  "1|trace_coverage.py $(cc no_markers)"
  "1|decisions.py $(cc no_markers)"
  "1|id_regression.py $f/no_markers $f/no_markers"
  "1|trace_coverage.py $(cc real_round0)"
  "1|ids_integrity.py $(cc real_round0)"
  "0|diagrams.py $(cc clean)"
  "0|diagrams.py $f/diagram_ok/doc.md"
  "1|diagrams.py $f/diagram_ascii/doc.md"
  "1|diagrams.py $f/diagram_png/doc.md"
  "1|diagrams.py $f/diagram_noembed/doc.md"
  "1|diagrams.py $f/diagram_nosrc/doc.md"
  "1|diagrams.py $f/diagram_stale/doc.md"
  "1|diagrams.py $(cc real_round0)"
  "0|gate.sh $f/clean $f/clean"
  "1|gate.sh $f/no_tool $f/clean"
)
bad=0
for c in "${CASES[@]}"; do
  want="${c%%|*}"; cmd="${c#*|}"
  case "$cmd" in gate.sh*) ./$cmd >/dev/null 2>&1;; *) python3 $cmd >/dev/null 2>&1;; esac
  got=$?
  if [ "$got" = "$want" ]; then echo "ok   [$want] $cmd"; else echo "FAIL [want $want got $got] $cmd"; bad=1; fi
done
exit $bad
