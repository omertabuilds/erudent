def generate(rng, size):
    if size == "small":
        return [[rng.randint(0, 2) for _ in range(rng.randint(0, 8))]]
    if size == "medium":
        return [[rng.randint(0, 3) for _ in range(rng.randint(0, 200))]]
    out = []
    while len(out) < 100000:
        out.extend([rng.randint(-10**9, 10**9)] * rng.randint(1, 50))
    return [out[:100000]]
