def generate(rng, size):
    if size == "small":
        return [[rng.randint(-4, 4) for _ in range(rng.randint(0, 8))], rng.randint(-4, 4)]
    if size == "medium":
        return [[rng.randint(-30, 30) for _ in range(rng.randint(0, 200))], rng.randint(-20, 20)]
    return [[rng.randint(-50, 50) for _ in range(100000)], rng.randint(-10, 10)]
