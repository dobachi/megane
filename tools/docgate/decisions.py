#!/usr/bin/env python3
"""判断の状態: 設計判断（D）・仮説（H）・未決事項（Q）が検証や決定の状態と矛盾していないか。

通常モード（ループ中）: 書式と矛盾だけを見る。暫定の判断・未決の問いは数を出すだけ。
--final（出口判定）  : 全 D が確定し、未決の Q が 0 であることまで求める。
使い方:   python3 decisions.py [--final] <file>...
終了コード: 0=OK  1=NG  2=引数エラー
"""

import re
import sys
from pathlib import Path

# ═══════════ 編集点 ここから ═══════════
KIND = "spec"
KINDS = "PR|P|G|FR|NFR|C|T|D|H|Q|S|M"
H_STATES = ("未検証", "検証済", "反証")
D_STATES = ("確定", "暫定", "保留")
DEFER_MARK = "v1.x"   # 「保留」は、理由にこの印がある（v1 の範囲外の機能に関わる）ときだけ出口判定で許す（Q-14）
Q_STATES = ("未決", "決定")
NOT_GUARANTEED = [
    "『検証済』の根拠 S-xx が仮説を本当に支えるかは見ない（research/ の記録を人か別工程が読む）",
    "Q の『推奨』が妥当かは見ない",
    "前提に挙げるべき H が漏れていても気づかない",
    "『保留』の D が本当に v1 の範囲外の機能だけに関わるかは見ない（理由欄の印だけを見る）",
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


def main():
    args = sys.argv[1:]
    final = "--final" in args
    paths = [Path(a) for a in args if a != "--final"]
    if not paths or not all(p.is_file() for p in paths):
        print(__doc__)
        return 2
    rows = parse(paths)
    pick = lambda k: {i: r for i, r in rows.items() if i.startswith(k + "-")}
    H, D, Q = pick("H"), pick("D"), pick("Q")
    ng = []
    if not D:
        ng.append("前提を満たさない: D 表が無い。測定できない")
    for i, r in H.items():
        st = r.get("状態", "")
        if st not in H_STATES:
            ng.append(f"{i}: 状態『{st}』は {'/'.join(H_STATES)} のどれでもない")
        elif st == "未検証" and not r.get("検証方法"):
            ng.append(f"{i}: 未検証なのに検証方法が無い")
        elif st != "未検証" and not re.search(r"S-\d+", r.get("根拠", "")):
            ng.append(f"{i}: {st}だが根拠に出典 S-xx が無い")
    for i, r in D.items():
        st = r.get("状態", "")
        deps = [h for h in ID_RE.findall(r.get("前提", "")) if h.startswith("H-")]
        if st not in D_STATES:
            ng.append(f"{i}: 状態『{st}』は {'/'.join(D_STATES)} のどれでもない")
        for h in deps:
            hs = H.get(h, {}).get("状態", "（未定義）")
            if hs == "反証":
                ng.append(f"{i}: 前提 {h} が反証された。判断を見直す")
            elif st == "確定" and hs != "検証済":
                ng.append(f"{i}: 確定だが前提 {h} が{hs}")
        if final and st == "保留" and DEFER_MARK not in r.get("理由", ""):
            ng.append(f"[final] {i}: 保留だが理由に {DEFER_MARK} の機能である旨が無い")
        elif final and st == "暫定":
            ng.append(f"[final] {i}: 暫定のまま")
    for i, r in Q.items():
        st = r.get("状態", "")
        if st not in Q_STATES:
            ng.append(f"{i}: 状態『{st}』は {'/'.join(Q_STATES)} のどれでもない")
        elif st == "未決" and not (r.get("選択肢") and r.get("推奨")):
            ng.append(f"{i}: 未決なのに選択肢か推奨が空（利用者が即決できない）")
        elif st == "決定" and not r.get("決定"):
            ng.append(f"{i}: 決定済みなのに『決定』欄が空")
        if final and st != "決定":
            ng.append(f"[final] {i}: 未決のまま")

    cnt = lambda rs, s: sum(1 for r in rs.values() if r.get("状態") == s)
    print(f"D: 確定 {cnt(D, '確定')} / 暫定 {cnt(D, '暫定')} / 保留 {cnt(D, '保留')}   "
          f"H: 検証済 {cnt(H, '検証済')} / 未検証 {cnt(H, '未検証')} / 反証 {cnt(H, '反証')}   "
          f"Q: 決定 {cnt(Q, '決定')} / 未決 {cnt(Q, '未決')}")
    for s in ng:
        print(f"  NG  {s}")
    print("\n保証しないこと")
    for s in NOT_GUARANTEED:
        print(f"  - {s}")
    print(f"\n判定: {'NG' if ng else 'OK'}（{len(ng)}件）{' [final]' if final else ''}")
    return 1 if ng else 0


if __name__ == "__main__":
    sys.exit(main())
