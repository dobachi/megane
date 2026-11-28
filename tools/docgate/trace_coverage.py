#!/usr/bin/env python3
"""追跡の網羅: ゴール → 要求 → 設計（コンポーネント・道具・マイルストーン）がつながっているか。

規則（R1〜R7）は下の編集点と main() のコメント。Megane の原則 PR-2（道具のパリティ）を R5 で見る。
使い方:   python3 trace_coverage.py <file>...
終了コード: 0=OK  1=NG  2=引数エラー
"""

import re
import sys
from pathlib import Path

# ═══════════ 編集点 ここから ═══════════
KIND = "spec"
KINDS = "PR|P|G|FR|NFR|C|T|D|H|Q|S|M"
CRITERIA_COLS = ("受入基準", "基準")
PARITY_CATEGORIES = ("解析", "レビュー")  # この分類の FR は AI の道具（T）を持たねばならない
DESIGNED_PRIORITIES = ("M", "S")  # コンポーネントとマイルストーンへの割り当てを求める優先度
NOT_GUARANTEED = [
    "受入基準が検証可能な文になっているかは見ない（空でないことだけ）",
    "C の『満たす』に書いた FR を、その C が本当に満たせるかは見ない",
    "道具（T）の入出力が FR の受入基準を満たすかは見ない",
]
# ═══════════ 編集点 ここまで ═══════════

ID_RE = re.compile(rf"(?<![A-Za-z0-9-])(?:{KINDS})-\d+(?![0-9])")
SEP_RE = re.compile(r"^\|[\s:|-]+\|$")


def cells(line):
    return [c.strip() for c in line.strip().strip("|").split("|")]


def parse(paths):
    rows, header = {}, None
    for p in paths:
        lines = p.read_text(encoding="utf-8").splitlines()
        for i, line in enumerate(lines):
            if not line.startswith("|"):
                header = None
                continue
            if i + 1 < len(lines) and SEP_RE.match(lines[i + 1].strip()):
                header = cells(line)
                continue
            c = cells(line)
            if header and c and ID_RE.fullmatch(c[0]):
                rows[c[0]] = dict(zip(header, c))
    return rows


def ids_in(rows, kind, col):
    out = set()
    for k, r in rows.items():
        if k.startswith(kind + "-"):
            out.update(ID_RE.findall(r.get(col, "")))
    return out


def main():
    paths = [Path(a) for a in sys.argv[1:]]
    if not paths or not all(p.is_file() for p in paths):
        print(__doc__)
        return 2
    rows = parse(paths)
    reqs = {k: r for k, r in rows.items() if k.startswith(("FR-", "NFR-"))}
    ng = []
    if not reqs or not any(k.startswith("C-") for k in rows):
        ng.append("前提を満たさない: 要求表または C 表が無い。測定できない")
    goal_refs = set()
    for r in reqs.values():
        goal_refs.update(ID_RE.findall(r.get("ゴール", "")))
    satisfied = ids_in(rows, "C", "満たす")
    scheduled = ids_in(rows, "M", "含むFR")
    tooled = ids_in(rows, "T", "対応FR")
    for g in (k for k in rows if k.startswith("G-")):          # R1 ゴールに要求がある
        if g not in goal_refs:
            ng.append(f"R1 {g}: どの要求のゴールにも挙がっていない")
    for k, r in reqs.items():
        pr = r.get("優先度", "")
        crit = next((r[c] for c in CRITERIA_COLS if c in r), "")
        if pr == "M" and crit in ("", "-"):                    # R2 Must に受入基準
            ng.append(f"R2 {k}: Must だが受入基準が空")
        if pr in DESIGNED_PRIORITIES and k not in satisfied:   # R3 設計に載っている
            ng.append(f"R3 {k}: 優先度 {pr} だがどの C の『満たす』にも無い")
        if k.startswith("FR-") and pr in DESIGNED_PRIORITIES and k not in scheduled:
            ng.append(f"R4 {k}: 優先度 {pr} だがどのマイルストーンにも無い")  # R4
        if k.startswith("FR-") and pr == "W" and k in scheduled:
            ng.append(f"R7 {k}: Won't なのにマイルストーンに入っている")
        if (k.startswith("FR-") and r.get("分類") in PARITY_CATEGORIES
                and pr != "W" and k not in tooled):            # R5 道具のパリティ
            ng.append(f"R5 {k}: {r.get('分類')}機能だが AI の道具（T）が無い")
    for k, r in rows.items():                                  # R6 道具の配線
        if k.startswith("T-") and not (ID_RE.search(r.get("対応FR", ""))
                                       and ID_RE.search(r.get("実装C", ""))):
            ng.append(f"R6 {k}: 対応FR か 実装C が空")

    print(f"要求 {len(reqs)}件 / C {sum(k.startswith('C-') for k in rows)}件 / "
          f"T {sum(k.startswith('T-') for k in rows)}件")
    for s in ng:
        print(f"  NG  {s}")
    print("\n保証しないこと")
    for s in NOT_GUARANTEED:
        print(f"  - {s}")
    print(f"\n判定: {'NG' if ng else 'OK'}（{len(ng)}件）")
    return 1 if ng else 0


if __name__ == "__main__":
    sys.exit(main())
