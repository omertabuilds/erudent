def solve(bookings):
    # Mark every unit of time that's booked, then read the blocks back. Small coordinates only.
    if not bookings:
        return []
    top = max(e for _, e in bookings)
    booked = [False] * (top + 1)
    for s, e in bookings:
        for t in range(s, e):
            booked[t] = True
    out = []
    t = 0
    while t <= top:
        if booked[t]:
            u = t
            while u <= top and booked[u]:
                u += 1
            out.append([t, u])
            t = u
        else:
            t += 1
    return out
