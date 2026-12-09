def solve(readings):
    best = 0
    run = 1
    for i in range(1, len(readings)):
        run = run + 1 if readings[i] == readings[i - 1] else 1
        best = max(best, run)
    return best
