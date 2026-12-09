def solve(scores):
    for h in range(len(scores), -1, -1):
        if sum(1 for x in scores if x >= h) >= h:
            return h
    return 0
