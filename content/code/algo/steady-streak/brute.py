def solve(readings):
    best = 0
    n = len(readings)
    for i in range(n):
        j = i
        while j < n and readings[j] == readings[i]:
            j += 1
        best = max(best, j - i)
    return best
