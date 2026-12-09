def solve(a, b):
    i = j = matches = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            matches += 1
            i += 1
            j += 1
        elif a[i] < b[j]:
            i += 1
        else:
            j += 1
    return matches
