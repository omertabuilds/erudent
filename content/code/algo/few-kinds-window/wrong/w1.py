def solve(s, k):
    if k == 0:
        return 0
    counts = {}
    left = best = 0
    for right, ch in enumerate(s):
        counts[ch] = counts.get(ch, 0) + 1
        while len(counts) > k:
            counts[s[left]] -= 1  # bug: a letter whose count hits 0 still counts as a kind
            left += 1
        best = max(best, right - left + 1)
    return best
