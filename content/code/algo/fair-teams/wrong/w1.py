def solve(skills):
    s = sorted(skills)
    return max(s[i] + s[i + 1] for i in range(0, len(s), 2))
