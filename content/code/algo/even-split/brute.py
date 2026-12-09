def solve(votes):
    best = 0
    for i in range(len(votes)):
        a = b = 0
        for j in range(i, len(votes)):
            if votes[j] == "a":
                a += 1
            else:
                b += 1
            if a == b:
                best = max(best, j - i + 1)
    return best
