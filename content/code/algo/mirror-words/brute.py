def solve(text):
    words, cur = [], ""
    for ch in text + " ":
        if ("a" <= ch <= "z") or ("A" <= ch <= "Z"):
            cur += ch
        else:
            if cur:
                words.append(cur)
            cur = ""
    count = 0
    for w in words:
        lo = w.lower()
        ok = True
        for i in range(len(lo)):
            if lo[i] != lo[len(lo) - 1 - i]:
                ok = False
        count += ok
    return count
