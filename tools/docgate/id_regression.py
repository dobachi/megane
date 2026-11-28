#!/usr/bin/env python3
"""後退の検出: 編集前に定義されていた ID が、編集後も定義されているか。

他の検出器はどれも「消せば通る」。要求を落とすなら行を消さず、優先度を W にするか
状態を変えて残す（追跡を切らない）。この検出器がその下限を受け持つ。
使い方:   python3 id_regression.py <前のdir> <後のdir>    （各 dir の *.md を読む）
終了コード: 0=OK  1=NG  2=引数エラー
"""

import re
import sys
from pathlib import Path

# ═══════════ 編集点 ここから ═══════════
KIND = "spec"
KINDS = "PR|P|G|FR|NFR|C|T|D|H|Q|S|M"
NOT_GUARANTEED = [
    "ID が残っていても、行の中身が薄められたかは見ない（受入基準の削り込みなど）",
    "数が増えたことは、内容が良くなったことを意味しない",
]
# ═══════════ 編集点 ここまで ═══════════

DEF_RE = re.compile(rf"^\|\s*((?:{KINDS})-\d+)\s*\|")


def defs(d):
    out = set()
    for p in sorted(Path(d).glob("*.md")):
        for line in p.read_text(encoding="utf-8").splitlines():
            if m := DEF_RE.match(line):
                out.add(m.group(1))
    return out


def main():
    if len(sys.argv) != 3 or not all(Path(a).is_dir() for a in sys.argv[1:]):
        print(__doc__)
        return 2
    before, after = defs(sys.argv[1]), defs(sys.argv[2])
    ng = []
    if not before:
        ng.append("前提を満たさない: 前の版に ID 定義が無い。測定できない")
    lost = sorted(before - after)
    for i in lost:
        ng.append(f"消えた定義 {i}（落とすなら W / 状態変更で残す）")
    print(f"定義数: 前 {len(before)} → 後 {len(after)}（追加 {len(after - before)} / 消失 {len(lost)}）")
    for s in ng:
        print(f"  NG  {s}")
    print("\n保証しないこと")
    for s in NOT_GUARANTEED:
        print(f"  - {s}")
    print(f"\n判定: {'NG' if ng else 'OK'}（{len(ng)}件）")
    return 1 if ng else 0


if __name__ == "__main__":
    sys.exit(main())
