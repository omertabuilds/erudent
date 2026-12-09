def generate(rng, size):
    if size == "small":
        return ["".join(rng.choice("abc") for _ in range(rng.randint(0, 9))), rng.randint(0, 3)]
    if size == "medium":
        return ["".join(rng.choice("abcdef") for _ in range(rng.randint(0, 120))), rng.randint(1, 4)]
    out = []
    while len(out) < 100000:
        out.extend(rng.choice("abcdefgh") * rng.randint(1, 30))
    return ["".join(out[:100000]), rng.randint(2, 5)]
