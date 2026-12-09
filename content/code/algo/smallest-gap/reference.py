def solve(heights):
    h = sorted(heights)
    return min(h[i + 1] - h[i] for i in range(len(h) - 1))
