from collections import Counter

def solve(words):
    best = 0
    for a in words:
        best = max(best, sum(1 for b in words if Counter(a) == Counter(b)))
    return best
