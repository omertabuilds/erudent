def solve(heights):
    return min(abs(heights[i + 1] - heights[i]) for i in range(len(heights) - 1))
