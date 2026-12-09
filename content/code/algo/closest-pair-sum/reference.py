def solve(nums, target):
    a = sorted(nums)
    i, j = 0, len(a) - 1
    best = None
    while i < j:
        s = a[i] + a[j]
        if best is None or (abs(s - target), s) < (abs(best - target), best):
            best = s
        if s == target:
            return s
        if s < target:
            i += 1
        else:
            j -= 1
    return best
