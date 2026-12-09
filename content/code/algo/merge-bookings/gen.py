def generate(rng, size):
    if size == "small":
        n, hi, span = rng.randint(0, 6), 20, 5
    elif size == "medium":
        n, hi, span = rng.randint(0, 150), 2000, 40
    else:
        n, hi, span = 100000, 10**9 - 10**6, 10**4
    out = []
    for _ in range(n):
        s = rng.randint(0, hi)
        out.append([s, s + rng.randint(1, span)])
    return [out]
