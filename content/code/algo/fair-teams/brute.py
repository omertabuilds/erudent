def solve(skills):
    # Try every way to pair the players. Tiny inputs only.
    def best(rest):
        if not rest:
            return 0
        first, others = rest[0], rest[1:]
        out = None
        for i in range(len(others)):
            strongest = max(first + others[i], best(others[:i] + others[i + 1 :]))
            out = strongest if out is None else min(out, strongest)
        return out
    return best(list(skills))
