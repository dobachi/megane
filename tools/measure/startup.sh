#!/bin/bash
# H-08 の計測: 本体の起動時間（操作可能になるまで）と、プロセス全体の常駐メモリ。
# 使い方: tools/measure/startup.sh <megane のバイナリ> <開くプロジェクト> [回数=5]
# Linux 専用（/proc と ps を使う）。WSLg では GDK_BACKEND=x11 を付けて動かす。
set -u
BIN="$1"; ROOT="$2"; N="${3:-5}"
[ -x "$BIN" ] && [ -d "$ROOT" ] || { echo "usage: $0 <binary> <project-dir> [runs]"; exit 2; }
tree_rss_kb() { # 親と子孫（WebKit の別プロセスを含む）の RSS 合計
  local pids="$1" all="$1" next
  while [ -n "$pids" ]; do
    next=$(for p in $pids; do pgrep -P "$p"; done | tr '\n' ' ')
    all="$all $next"; pids="$next"
  done
  ps -o rss= -p $(echo $all | tr ' ' ',') 2>/dev/null | awk '{s+=$1} END {print s+0}'
}
for i in $(seq "$N"); do
  log=$(mktemp)
  MEGANE_MEASURE=1 "$BIN" "$ROOT" 2> "$log" &
  pid=$!
  for _ in $(seq 200); do grep -q megane-ready-ms "$log" && break; sleep 0.1; done
  ready=$(grep -o 'megane-ready-ms [0-9]*' "$log" | awk '{print $2}')
  sleep 2
  rss=$(tree_rss_kb "$pid")
  echo "run=$i ready_ms=${ready:-timeout} tree_rss_mb=$((rss / 1024))"
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; rm -f "$log"
done
