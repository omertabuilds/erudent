def solve(skills):
    s = sorted(skills)
    n = len(s)
    return max(s[i] + s[n - 1 - i] for i in range(n // 2))
