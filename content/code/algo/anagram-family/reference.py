from collections import Counter

def solve(words):
    if not words:
        return 0
    return max(Counter("".join(sorted(w)) for w in words).values())
