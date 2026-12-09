from collections import Counter

def solve(badges):
    counts = Counter(badges)
    lone = [b for b in counts if counts[b] == 1]
    return min(lone) if lone else ""
