def solve(start, changes):
    for i in range(len(changes)):
        if start + sum(changes[: i + 1]) < 0:
            return i
    return -1
