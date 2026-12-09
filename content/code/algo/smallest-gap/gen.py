def generate(rng, size):
    if size == "small":
        n, hi = rng.randint(2, 8), 20
    elif size == "medium":
        n, hi = rng.randint(2, 200), 10**6
    else:
        n, hi = 100000, 10**9
    return [[rng.randint(-hi, hi) for _ in range(n)]]
