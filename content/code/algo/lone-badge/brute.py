def solve(badges):
    for b in badges:
        if badges.count(b) == 1:
            return b
    return ""
