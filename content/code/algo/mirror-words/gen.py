def generate(rng, size):
    alphabet = "abAB 1."
    n = {"small": rng.randint(0, 12), "medium": rng.randint(0, 300), "max": 100000}[size]
    return ["".join(rng.choice(alphabet) for _ in range(n))]
