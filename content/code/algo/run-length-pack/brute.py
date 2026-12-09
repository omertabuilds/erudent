from itertools import groupby

def solve(s):
    parts = []
    for ch, grp in groupby(s):
        k = len(list(grp))
        parts.append(ch + (str(k) if k > 1 else ""))
    return "".join(parts)
