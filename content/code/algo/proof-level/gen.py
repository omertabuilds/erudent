def generate(rng, size):
    if size == "small":
        return [[rng.randint(0, 8) for _ in range(rng.randint(0, 8))]]
    if size == "medium":
        return [[rng.randint(0, 150) for _ in range(rng.randint(0, 200))]]
    return [[rng.randint(0, 10**5) for _ in range(100000)]]
