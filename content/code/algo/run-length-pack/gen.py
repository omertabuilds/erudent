def generate(rng, size):
    n = {"small": rng.randint(0, 10), "medium": rng.randint(0, 300), "max": 100000}[size]
    letters = "ab" if size == "small" else "abcz"
    out = []
    while len(out) < n:
        out.extend(rng.choice(letters) * rng.randint(1, 15))
    return ["".join(out[:n])]
