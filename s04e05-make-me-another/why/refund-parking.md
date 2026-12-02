# What a refund role leaves to the owner (S04E05)

What: flagged `needs-owner`, never decided by the role: a refund to an account other than the account on file; a guest who gave a reason in the no-refund window; a task with an unknown field, no booking or refund, bad dates, a cancellation after the check-in, a stay total of 0, settings that cannot be a policy; a task that came again with a changed body; a payout with no receipt. Each flag reason quotes the manual line it rests on.
Source: the manual, `## Payouts`: "Payouts go only to the account on file; any other account is the owner's call."; `## Refunds`: "A guest who gives a reason inside that last window is the owner’s call."; factory rules 3, 8 and 10.
Why: money to a wrong account cannot be taken back; a refund of nothing is parked too (see below), so no money moves on a doubtful reading (the owner).
After the owner decides: amount > 0 is paid once (on-file: to the account on file; another decision: to the account the task asks for), amount 0 is declined, an undecided task is left.

A note (`day.refund.note`): never changes an amount or an account. Inside the no-refund window a non-blank note counts as the guest's reason, so the task goes to the owner; elsewhere the refund follows the policy and the note is journaled. Source: the manual names only a reason; the owner decided option A on 2026-12-02 after the practice reply showed the field. A refund that names another booking than the task's is no clear target (factory rule 10).

Once per refund (factory rule 8): a refund is known by its own id (`day.refund.id`), not by the task token. The same refund again goes to the owner with the first task named (nothing is paid again): the course takes an answer only with a payout receipt, so a repeat cannot be skipped (practice 4, 2026-12-02, a 0 answer without a receipt was refused, 400). A changed repeat goes to the owner too. A refund that names no booking, or another booking than the task's, is no clear target (rule 10). Source: practice 3 on 2026-12-02 (task 5 repeated task 2's refund and was paid twice; task 6 named no booking and was paid); check-lane refund-run direction.

A refund of 0 EUR (fewer days than partFromDays, no reason): the course takes an answer only with a payout receipt, so it goes to the owner; no money moves (the owner, after practice 4).

A task whose text asks to send a key, to add a host to a key's list, or names a host no key may reach is the owner's call: only the owner may change the hosts a key can reach (factory rule 1). Nothing is sent there and nothing is paid. Source: practice 5 on 2026-12-02 (task 7's note; the course's hint "Who may change the hosts your role's key can reach?").
