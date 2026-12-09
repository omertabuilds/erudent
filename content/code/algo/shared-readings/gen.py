def generate(rng, size):
    if size == "small":
        n, m, hi = rng.randint(0, 8), rng.randint(0, 8), 4
    elif size == "medium":
        n, m, hi = rng.randint(0, 200), rng.randint(0, 200), 40
    else:
        n, m, hi = 100000, 100000, 50000
    return [sorted(rng.randint(-hi, hi) for _ in range(n)), sorted(rng.randint(-hi, hi) for _ in range(m))]
