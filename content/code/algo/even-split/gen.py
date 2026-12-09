def generate(rng, size):
    n = {"small": rng.randint(0, 12), "medium": rng.randint(0, 250), "max": 100000}[size]
    p = rng.choice([0.5, 0.6, 0.75])
    return ["".join("a" if rng.random() < p else "b" for _ in range(n))]
