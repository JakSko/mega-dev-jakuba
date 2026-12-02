# Refund rounding (S04E05)

What: a refund is a share of the stay total (nights × nightly rate + cleaning fee), in whole EUR, rounded down; computed in whole numbers (total × percent, then divided by 100 and floored), so no float error moves it a euro. Sent as a JSON number.
Source: the manual, `## Refunds`: "A refund is a share of the stay total ..., in whole EUR, rounded down. The long-stay discount, the commission and the city tax of S04E02–S04E03 do not change a refund."
Why: the payout rules of earlier days (discount, commission, city tax) are not part of a refund; using them would change the amount.
