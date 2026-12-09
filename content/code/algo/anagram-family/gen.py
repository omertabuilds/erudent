def generate(rng, size):
    n = {"small": rng.randint(0, 8), "medium": rng.randint(0, 120), "max": 20000}[size]
    letters = "abc" if size != "max" else "abcd"
    top = 4 if size != "max" else 10
    return [["".join(rng.choice(letters) for _ in range(rng.randint(1, top))) for _ in range(n)]]
