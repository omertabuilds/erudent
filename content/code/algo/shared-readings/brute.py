from collections import Counter

def solve(a, b):
    ca, cb = Counter(a), Counter(b)
    return sum(min(ca[v], cb[v]) for v in ca)
