def generate(rng, size):
    if size == "small":
        n, hi = rng.randint(2, 8), 10
    elif size == "medium":
        n, hi = rng.randint(2, 200), 1000
    else:
        n, hi = 100000, 10**9
    return [[rng.randint(-hi, hi) for _ in range(n)], rng.randint(-2 * hi, 2 * hi)]
