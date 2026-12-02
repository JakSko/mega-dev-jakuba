# Refund policy (S04E05)

What: a refund is the whole stay total when the cancellation came at least `fullFromDays` days before the arrival, `partPct` % of it when at least `partFromDays` days, and nothing when fewer. The days are the check-in date minus the cancellation date, in whole calendar days; "at least" includes the boundary.
Source: the manual, `## Refunds`: "The host’s refund policy counts the days from the cancellation (cancelledOn) to the arrival (checkIn) ..."; the numbers come from GET settings for each task, never from a file (factory rule 4).
Why: the house sets the thresholds and may change them (`version`); a number copied here would be stale.
Reading checked: a separate agent, given only the manual, came to the same day count and boundary.
