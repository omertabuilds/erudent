def solve(votes):
    first = {0: -1}
    bal = best = 0
    for i, v in enumerate(votes):
        bal += 1 if v == "a" else -1
        if bal in first:
            best = max(best, i - first[bal])
        else:
            first[bal] = i
    return best
