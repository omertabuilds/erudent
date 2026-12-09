def generate(rng, size):
    if size == "small":
        return [[rng.choice(["a", "b", "c", "d1"]) for _ in range(rng.randint(0, 8))]]
    if size == "medium":
        pool = ["p%d" % i for i in range(60)]
        return [[rng.choice(pool) for _ in range(rng.randint(0, 200))]]
    pool = ["b%d" % i for i in range(50000)]
    badges = [p for p in pool for _ in range(2)]
    rng.shuffle(badges)
    badges[-1] = "lone7"
    return [badges]
