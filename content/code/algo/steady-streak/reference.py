def solve(readings):
    best = 0
    run = 0
    for i, r in enumerate(readings):
        run = run + 1 if i > 0 and r == readings[i - 1] else 1
        if run > best:
            best = run
    return best
