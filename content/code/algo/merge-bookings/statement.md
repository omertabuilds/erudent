# Merge Bookings

Each booking `[start, end]` reserves the room from time `start` up to (not including) time
`end`. Merge bookings that overlap or touch (one ends exactly when the next starts) into
single blocks.

Return the blocks as `[start, end]` pairs, sorted by start.
