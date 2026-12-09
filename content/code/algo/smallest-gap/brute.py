def solve(heights):
    n = len(heights)
    return min(abs(heights[i] - heights[j]) for i in range(n) for j in range(n) if i != j)
