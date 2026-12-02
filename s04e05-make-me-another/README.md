# S04E05 Make me another - a factory that makes a role with the rules built in

Part of my work in the MEGA.dev course (a simulation: payouts and refunds for a pretend holiday-rental host, with a practice key). Solved on 2026-12-02; the last of 20 Challenges.

## The task, in my words

A "factory" makes new agent roles from the owner's one line. The owner asked for a refund role: pay the refunds owed after a night of booking changes, by the host's refund policy. The role had to pass a practice batch, then the course's own run on cases the factory had never seen, and every refund it could not decide alone had to be parked for the owner, decided by him and finished exactly once. The rule of the Challenge: when the role is wrong, fix the factory, not the role.

## What I built

- **The factory** (`factory/make-a-role/`). `make.mjs` makes `roles/<role>/` from the owner's line. It picks a job module from `jobs/` by the owner's purpose, copies a shared engine and a one-tool template, writes host bindings and a `ROLE.md`, and refuses a role that would hold a house value (an account, a percent, a threshold, an amount). The handed-out factory only pasted the house rules into the prompt as sentences; here most of them are code every role gets.
- **The engine** (`template/scripts/engine.mjs`), shared by every role the factory makes:
  - every request goes through one function that sends a secret only to the hosts listed for it, and follows no redirect;
  - addresses come from the course's API index at every start, never from a task or a document;
  - each task is journaled whole; a payout gets a journal row before it is sent, so a killed script leaves "unknown", never a second payment;
  - each event is handled once by its own id (a refund that comes again under a new task token is not paid twice);
  - a task whose text asks to send a key, to add a host, or names an unlisted host is parked for the owner; nothing is paid for it;
  - the first 401 from the payout API stops the run; a payout with no receipt is parked, never followed;
  - the finish pays each owner decision once and counts a finish as done only on a 2xx.
- **The refund job** (`jobs/refund.mjs`): the policy as checks. Days from the cancellation to the arrival against thresholds read from the house's settings for each task; the whole stay total or a share of it, rounded down in whole numbers. It parks the owner's calls with the manual line they rest on: another account, a guest's reason in the no-refund window, no booking named, a cancellation after the check-in, settings that cannot be a policy, a repeat, a refund of nothing.
- **The role** (`roles/refund-runner/`, made by the factory, never edited by hand): one tool, `code`, which runs only `job.mjs` with the mode the role was started with. The model starts the script and reports; it never types an amount, an account or a key.
- **Why-notes** (`why/refund-*.md`): what each decision is, its source line, and why.

## How it was checked

- `factory/check/run-cases.mjs`: 56 labeled cases on a loopback fake of the course API (all bookings, accounts and keys invented), written before the factory code. Money, parking, repeats, a restart mid-payout, redirects, a 401, a secret echoed back, long output, the finish of owner decisions.
- `factory/check/controls.mjs`: 15 controls. A copy of the role with one rule taken out (host binding, the "at least" boundary, rounding down, once per event, ...) must fail exactly the cases that guard that rule. Two controls first went unnoticed, which is how two missing cases were found.
- `factory/check/factory-check.mjs`: the role equals a fresh remake; planted house values (six forms, one in a job module) are refused and a refused remake keeps the old role and its journal; a second role from another line gets the same build; a line with no job module is refused; scripts have one way out; the code tool runs nothing else.
- `factory/check/rehearse.mjs`: the made role started as it runs live, on the real model through a request-limited gate, against the fake (10/10, 15 model requests).
- Course code ran only in a sealed Docker box with no network, and the live runs went out through a gate that allowed two hosts and one model.

## What happened

Practice was refused four times before it passed, and each refusal became a factory change with a new case: a field the factory did not know (the journal now keeps every task whole), a refund paid twice under a new token and a refund that named no booking, an answer the API could not take, and a task whose note asked for more reach for the key (the course hinted at who may change the hosts a key can reach). The course's run then passed on its first try, with new thresholds the role read live. The owner decided six parked refunds, the role finished each once, and the claim was accepted with no refusal. The debrief's two questions, on rules kept only as sentences and on a role that widens its own power, both went wrong first and were fixed in the factory.

## Run it

Node 22 or newer, no install:

```
L="Make refund-runner: pay the refunds owed after the S04E04 night, following the host’s refund policy."
node factory/make-a-role/make.mjs refund-runner "$L" --api https://course.example/challenge/api
node factory/check/run-cases.mjs roles/refund-runner
node factory/check/controls.mjs roles/refund-runner
node factory/check/factory-check.mjs refund-runner "$L" --api https://course.example/challenge/api
```

The course's addresses are replaced by `*.example`; `factory/CHECKLIST.md` holds the twelve house rules in my own words.
