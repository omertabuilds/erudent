# First Overdraft

An account opens with a balance of `start`. The list `changes` holds the deposits (positive)
and withdrawals (negative) applied to it, in order.

Return the 0-based index of the first change **after which** the balance is below zero.
If the balance never goes below zero after any change, return `-1`.

A balance of exactly zero is not below zero. The opening balance alone doesn't count:
only the balance after a change does.
