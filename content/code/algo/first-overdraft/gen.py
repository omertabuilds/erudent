def generate(rng, size):
    if size == "small":
        n = rng.randint(0, 8)
        return [rng.randint(-3, 6), [rng.randint(-5, 5) for _ in range(n)]]
    if size == "medium":
        n = rng.randint(0, 200)
        return [rng.randint(0, 500), [rng.randint(-100, 90) for _ in range(n)]]
    n = 100000
    changes = [rng.randint(-10000, 10000) for _ in range(n - 2)] + [-10**9, -10**9]
    return [10**9, changes]
