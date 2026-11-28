#!/usr/bin/env python3
"""ID の整合: 定義の重複・未定義の参照・どこからも参照されない定義。

対象は CONCEPT.md / DESIGN.md の書式（表の1列目が `FR-01` などの ID の行を「定義」とみなす）。
使い方:   python3 ids_integrity.py <file>...
終了コード: 0=OK  1=NG  2=引数エラー
"""

import re
import sys
from pathlib import Path

# ═══════════ 編集点 ここから ═══════════
KIND = "spec"
KINDS = "PR|P|G|FR|NFR|C|T|D|H|Q|S|M"
# 参照されなくてよい種類（原則・道具・問い・マイルストーン・設計判断）
ORPHAN_OK = {"PR", "T", "Q", "M", "D"}
# 前提: これらの種類の定義が1件も無ければ、この文書は書式に乗っていない
REQUIRED_KINDS = ["FR", "C"]
NOT_GUARANTEED = [
    "参照の向きが正しいか（FR が C を指すべき所で C が FR を指していても通る）は見ない",
    "参照されていることは、その参照が意味的に妥当であることを意味しない",
    "定義を消して参照も消せば通る。id_regression.py を併用する",
]
# ═══════════ 編集点 ここまで ═══════════

ID_RE = re.compile(rf"(?<![A-Za-z0-9-])(?:{KINDS})-\d+(?![0-9])")
DEF_RE = re.compile(rf"^\|\s*((?:{KINDS})-\d+)\s*\|")


def kind(i):
    return i.rsplit("-", 1)[0]


def main():
    paths = [Path(a) for a in sys.argv[1:]]
    if not paths:
        print(__doc__)
        return 2
    defs, refs = {}, {}
    for p in paths:
        if not p.is_file():
            print(f"{p}: 見つからない")
            return 2
        for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            body = line
            if m := DEF_RE.match(line):
                defs.setdefault(m.group(1), []).append(f"{p.name}:{n}")
                body = line[m.end():]
            for r in ID_RE.findall(body):
                refs.setdefault(r, []).append(f"{p.name}:{n}")

    ng = []
    missing = [k for k in REQUIRED_KINDS if not any(kind(d) == k for d in defs)]
    if missing:
        ng.append(f"前提を満たさない: {', '.join(missing)} の定義が無い。測定できない")
    for d, locs in sorted(defs.items()):
        if len(locs) > 1:
            ng.append(f"重複定義 {d}: {', '.join(locs)}")
    for r, locs in sorted(refs.items()):
        if r not in defs:
            ng.append(f"未定義の参照 {r}: {', '.join(locs[:3])}")
    for d in sorted(defs):
        if kind(d) not in ORPHAN_OK and d not in refs:
            ng.append(f"どこからも参照されない {d}: {defs[d][0]}")

    counts = {}
    for d in defs:
        counts[kind(d)] = counts.get(kind(d), 0) + 1
    print("定義数: " + " / ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    for s in ng:
        print(f"  NG  {s}")
    print("\n保証しないこと")
    for s in NOT_GUARANTEED:
        print(f"  - {s}")
    print(f"\n判定: {'NG' if ng else 'OK'}（{len(ng)}件）")
    return 1 if ng else 0


if __name__ == "__main__":
    sys.exit(main())
