def solve(words):
    groups = {}
    for w in words:
        key = "".join(sorted(set(w)))
        groups[key] = groups.get(key, 0) + 1
    return max(groups.values(), default=0)
