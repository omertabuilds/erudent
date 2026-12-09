def generate(rng, size):
    if size == "small":
        n, hi = 2 * rng.randint(1, 4), 20
    elif size == "medium":
        n, hi = 2 * rng.randint(1, 5), 1000
    else:
        n, hi = 100000, 10**9
    return [[rng.randint(0, hi) for _ in range(n)]]
