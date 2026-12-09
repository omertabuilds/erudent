import re

def solve(text):
    return sum(1 for w in re.findall(r"[A-Za-z]+", text) if w == w[::-1])
