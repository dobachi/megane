#!/usr/bin/env python3
"""図の約束: 図は draw.io で描き、編集可能な SVG として埋め込む。

NG にするもの:
  - コードブロック内の罫線アスキーアート図（draw.io に描き直す）
  - 埋め込んだ図が `.drawio.svg` でない / ファイルが無い
  - SVG に図データが埋め込まれていない（draw.io で開いて編集できない）
  - 元データ `.drawio` が無い、または SVG より新しい（書き出し忘れ）
使い方:   python3 diagrams.py <file>...
終了コード: 0=OK  1=NG  2=引数エラー
"""

import re
import sys
from pathlib import Path

# ═══════════ 編集点 ここから ═══════════
KIND = "spec"
ASCII_ART = re.compile(r"[┌┐└┘├┤┬┴┼│─►◄▲▼]")
IMG = re.compile(r"!\[[^\]]*\]\(([^)\s]+)\)")
SVG_SUFFIX = ".drawio.svg"
NOT_GUARANTEED = [
    "図の中身が本文と一致しているか（図にだけある／本文にだけある要素）は見ない",
    "図が読みやすいか（線の重なり等）は見ない。書き出した PNG を人が見る",
    "図の無い文書は 0件で OK になる（図を必須にはしない）",
]
# ═══════════ 編集点 ここまで ═══════════


def check(p):
    ng, in_code, text = [], False, p.read_text(encoding="utf-8")
    for n, line in enumerate(text.splitlines(), 1):
        if line.lstrip().startswith("```"):
            in_code = not in_code
            continue
        if in_code and ASCII_ART.search(line):
            ng.append(f"{p.name}:{n} コードブロックに罫線の図。draw.io で描き直す")
            continue
        for ref in IMG.findall(re.sub(r"`[^`]*`", "", line)):
            if ref.startswith(("http://", "https://")):
                ng.append(f"{p.name}:{n} 外部の画像 {ref}。draw.io の図をリポジトリに置く")
                continue
            svg = p.parent / ref
            if not ref.endswith(SVG_SUFFIX):
                ng.append(f"{p.name}:{n} {ref} は {SVG_SUFFIX} でない")
            elif not svg.is_file():
                ng.append(f"{p.name}:{n} {ref} が無い")
            else:
                src = svg.with_name(svg.name[: -len(".svg")])
                head = svg.read_text(encoding="utf-8", errors="ignore")[:4000]
                if 'content="' not in head:
                    ng.append(f"{p.name}:{n} {ref} に図データが埋め込まれていない（--embed-diagram）")
                if not src.is_file():
                    ng.append(f"{p.name}:{n} 元データ {src.name} が無い")
                elif src.stat().st_mtime > svg.stat().st_mtime + 1:
                    ng.append(f"{p.name}:{n} {src.name} が SVG より新しい。書き出し直す")
    return ng


def main():
    paths = [Path(a) for a in sys.argv[1:]]
    if not paths or not all(p.is_file() for p in paths):
        print(__doc__)
        return 2
    ng = [s for p in paths for s in check(p)]
    for s in ng:
        print(f"  NG  {s}")
    print("\n保証しないこと")
    for s in NOT_GUARANTEED:
        print(f"  - {s}")
    print(f"\n判定: {'NG' if ng else 'OK'}（{len(ng)}件）")
    return 1 if ng else 0


if __name__ == "__main__":
    sys.exit(main())
