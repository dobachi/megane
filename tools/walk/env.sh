#!/usr/bin/env bash
# env.sh — ウォークスルーを自動で歩かせるための隔離環境を立てる・止める（docs/WALKTHROUGH-AUTO.md）。
#
#   tools/walk/env.sh up <開くプロジェクト>   # 作業場所を新しく作り、そのパスを1行で出す
#   tools/walk/env.sh stop <作業場所>         # 立てたものを止める。作業場所は消さない
#
# 本物のプロジェクト・設定・鍵ストアには触らない:
#   - 開くのはプロジェクトのコピー（<作業場所>/proj）
#   - HOME と XDG_* は作業場所の下
#   - D-Bus のセッションは dbus-run-session で分ける（鍵ストアを本物と分ける）
#   - 画面は Xvfb の専用ディスプレイ（デスクトップに窓を出さない）
#
# 安全のための決まり:
#   - 作業場所はこのスクリプトが mktemp で作ったものだけを扱う。印（.megane-walk）の無い場所は stop でも拒否する
#   - 止めるのは、このスクリプトが setsid で起動したプロセスグループだけ。名前やパスの一致で探して止めることはしない
#   - 何も消さない（rm しない）。作業場所は結果を読んだあとで人が消す
set -euo pipefail

cmd="${1:-}"
here="$(cd "$(dirname "$0")" && pwd)"
port="${WALK_PORT:-4444}"
display="${WALK_DISPLAY:-:97}"
base="${WALK_BASE:-${TMPDIR:-/tmp}}"
MARK=".megane-walk"

need() { command -v "$1" >/dev/null 2>&1 || { echo "✗ $1 が無い（docs/WALKTHROUGH-AUTO.md の準備を見る）" >&2; exit 1; }; }

# 作業場所として扱ってよいか。実在し、名前が megane-walk.XXXXXX で、自分が置いた印があること
checked_dir() {
  local w
  w="$(realpath -e -- "$1" 2>/dev/null)" || { echo "✗ 作業場所が無い: $1" >&2; exit 1; }
  case "$(basename -- "$w")" in
    megane-walk.??????) ;;
    *) echo "✗ env.sh up が作った作業場所ではない: $w" >&2; exit 1 ;;
  esac
  [ -f "$w/$MARK" ] && [ "$(cat -- "$w/$MARK")" = "$w" ] || { echo "✗ 印が無い・合わない: $w" >&2; exit 1; }
  printf '%s\n' "$w"
}

# 記録したプロセスグループを止める。番号と、グループの先頭のプロセスが期待どおりかを確かめてから
stop_group() {
  local w="$1" name="$2" expect="$3" pg leader
  [ -f "$w/$name.pgid" ] || return 0
  pg="$(cat -- "$w/$name.pgid")"
  [[ "$pg" =~ ^[0-9]+$ ]] && [ "$pg" -gt 1 ] || { echo "✗ $name.pgid が不正: $pg" >&2; return 1; }
  if ! leader="$(ps -o args= -p "$pg" 2>/dev/null)"; then
    echo "· $name は既に止まっている"
    return 0
  fi
  case "$leader" in
    "$expect"*) ;;
    *) echo "✗ $name のグループ $pg の先頭が想定外（$leader）。止めない" >&2; return 1 ;;
  esac
  kill -TERM -- "-$pg" 2>/dev/null || true
  echo "· $name を止めた（グループ $pg）"
}

# 開くプロジェクトを写す。git の管理下なら、管理しているファイルと、無視していない新しいファイル
# （と、プロジェクトの根なら .git）だけを写す。target や node_modules まで写すと、tana では 1 回で
# 40GB になり、作業場所を残すうちにディスクを使い切った。git の外は丸ごと写すが、大きすぎれば止める
copy_project() {
  local src="$1" dst="$2"
  mkdir -p -- "$dst"
  if git -C "$src" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$src" ls-files -z --cached --others --exclude-standard |
      while IFS= read -r -d '' f; do
        # 消したがまだコミットしていないファイルは飛ばす
        if [ -e "$src/$f" ] || [ -L "$src/$f" ]; then
          (cd -- "$src" && cp -rP --parents -- "$f" "$dst")
        fi
      done
    if [ "$(git -C "$src" rev-parse --show-toplevel)" = "$(cd -- "$src" && pwd -P)" ]; then
      cp -r -- "$src/.git" "$dst/.git"
    fi
  else
    local kb
    kb="$(du -sk -- "$src" | cut -f1)"
    if [ "$kb" -gt 1048576 ]; then
      echo "✗ git の管理下に無く、1GB を超える（$((kb / 1024))MB）。写さずに止める: $src" >&2
      return 1
    fi
    cp -r -- "$src/." "$dst"
  fi
}

case "$cmd" in
up)
  src="${2:?開くプロジェクトのパスを渡す}"
  [ -d "$src" ] || { echo "✗ プロジェクトが無い: $src" >&2; exit 1; }
  for c in Xvfb tauri-driver WebKitWebDriver dbus-run-session setsid; do need "$c"; done
  W="$(mktemp -d -- "$base/megane-walk.XXXXXX")"
  printf '%s\n' "$W" > "$W/$MARK"
  mkdir -p -- "$W"/{home,config,data,cache,shots}
  copy_project "$src" "$W/proj" || exit 1
  # S-9 用の秘密らしいファイル（中身は偽物）
  [ -e "$W/proj/.env" ] || printf 'OPENROUTER_API_KEY=dummy-walk-secret\n' > "$W/proj/.env"

  # setsid で新しいプロセスグループにする。$! がそのままグループの番号になる
  setsid Xvfb "$display" -screen 0 1400x900x24 -nolisten tcp >"$W/xvfb.log" 2>&1 &
  echo $! > "$W/xvfb.pgid"
  sleep 1

  # tauri-driver が起動するアプリは、この環境変数を引き継ぐ。dbus-run-session の下で動く補助
  # （ポータルなど）も同じグループに入るので、stop で一緒に止まる
  setsid env -i PATH="$PATH" HOME="$W/home" XDG_CONFIG_HOME="$W/config" XDG_DATA_HOME="$W/data" \
    XDG_CACHE_HOME="$W/cache" DISPLAY="$display" GDK_BACKEND=x11 LANG="${LANG:-C.UTF-8}" \
    ${OPENROUTER_API_KEY:+OPENROUTER_API_KEY="$OPENROUTER_API_KEY"} \
    WEBKIT_DISABLE_COMPOSITING_MODE=1 GTK_USE_PORTAL=0 NO_AT_BRIDGE=1 \
    dbus-run-session -- tauri-driver --port "$port" --native-driver "$here/webkitdriver.sh" \
    >"$W/driver.log" 2>&1 &
  echo $! > "$W/driver.pgid"
  for _ in $(seq 50); do
    curl -s "http://127.0.0.1:$port/status" >/dev/null 2>&1 && break
    sleep 0.2
  done
  curl -s "http://127.0.0.1:$port/status" >/dev/null || { echo "✗ tauri-driver が立たない: $W/driver.log" >&2; exit 1; }
  printf '%s\n' "$W"
  ;;
stop)
  W="$(checked_dir "${2:?作業場所を渡す}")"
  stop_group "$W" driver "dbus-run-session"
  stop_group "$W" xvfb "Xvfb"
  sleep 0.5
  # ポータルが作業場所の下に FUSE をつないでいたら外す（対象は確かめた作業場所の下だけ）
  if mountpoint -q -- "$W/cache/doc" 2>/dev/null; then fusermount -u -- "$W/cache/doc" || true; fi
  echo "作業場所は残した: $W（$(du -sh -- "$W" 2>/dev/null | cut -f1)。結果を読んだら消す: rm -r $W）"
  ;;
*)
  sed -n '2,17p' "$0"; exit 1 ;;
esac
