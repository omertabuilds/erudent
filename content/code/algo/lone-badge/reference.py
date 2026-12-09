from collections import Counter

def solve(badges):
    counts = Counter(badges)
    for b in badges:
        if counts[b] == 1:
            return b
    return ""
