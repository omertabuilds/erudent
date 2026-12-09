def solve(start, changes):
    balance = start
    for i, change in enumerate(changes):
        balance += change
        if balance <= 0:
            return i
    return -1
