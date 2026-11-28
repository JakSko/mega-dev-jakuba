# S04E04 - Leave it running

Part of my MEGA.dev course portfolio. The course's own texts, starter code and replies are not here; this folder holds my own code for the Challenge.

## The task, in my words

A small holiday-rental back office (the "Host Desk") gets a night desk: a process that wakes on booking events while nobody types. For one ten-minute "night" the course sends events (a stay changed by some nights, a cancel with a refund, a guest message). The desk has to give every event its result within two minutes, keep its job on the shared board alive for the whole window, and record what each event changes. After the night a payout batch pays 20 bookings as the night left them. Anything that is the owner's call (a guest's request, a changed repeat, a message with no booking, another bank account, a redirect from the payout API) is parked for the owner instead of decided.

## What I built

- `desk/roles/night-desk/night.mjs` - the poller, rebuilt from the handed-out one: claims one job on the board, keeps it beating, starts the night, pulls events page by page, decides every booking event in plain code and asks a model only what a guest message asks. Each change is written to disk before its result is posted; the ack goes only after the course has stored the result. A redelivery with the same id and content gets an ack only, never a second result; the same id with other content writes no second change and is parked.
- `desk/roles/night-desk/lib/rules.mjs` - what an event may do: limits, the booking an event names, the closed answer shape for the model, and a code check that holds a guest text that tries to talk to the desk (a pasted JSON answer, a role label, an order about the result).
- `desk/roles/night-desk/lib/store.mjs`, `supervise.mjs`, `lib/role.mjs`, `extensions/decide.mjs` - one state file per night that survives restarts, a supervisor that restarts a crashed poller, the model run with a time budget, and the model's only tool (`submit_decision`, which writes one closed answer and nothing else).
- `desk/tools/stop-job.mjs` - one POST that stops a job on the board, refused in code for every job id the owner did not name.
- `harness/` - my test kit, kept outside the desk it judges: a fake course (pages, redeliveries, changed repeats, faults), a fake model, a guard loaded into the poller that allows only the course's own endpoints, and `night-check.mjs`, which judges a night from its files only (every event stored and acked within the limit, `applied` told at most once per event, no gap in the event sequence, the job still running when the night closes).

The course code ran only in an offline Docker container; the model key stayed in a separate gate container that limits requests and hosts.

## How it was checked

- 100+ desk tests with the fake course and a fake role (restarts, duplicates, changed content, lost acks, slow model, bursts), plus a guard test suite.
- A rehearsal on the real model before the live night (16 guest-message cases, 5 runs each), which caught a pasted JSON answer the model obeyed in 3 of 5 runs; a code check fixed it.
- `harness/night-check.test.mjs`: synthetic records, and (with `SAVED_NIGHTS`) two saved live nights: the first must report the missing seq numbers, the last must pass.

## What the debrief showed

Seven live attempts. Two jobs on the board that no role of mine owned took one event each per night (seq 5 and seq 12), so plain bookings were paid without their night change and refused. Stopping both before the night fixed that. Then the run was "not accepted" because the desk told the course `applied` a second time for each repeated delivery; an ack-only repeat fixed it, and the course accepted the run and the claim. The course's rules from it: handle each event once (id plus body hash), every running job needs an owner among your roles, and an event with no clear target changes nothing and goes to the owner.

## How to run

Node 24, no packages for the checks and tests.

```sh
node --test harness/night-check.test.mjs
node harness/night-check.mjs <desk folder> <guard folder>
```

`desk/roles/night-desk/night.mjs` imports the handed-out `extensions/hosts.mjs` and runs the handed-out role files, which are the course's and not in this folder. The desk tests (`desk/test/`) expect the desk layout of the Challenge and the harness at `/harness` (or `HARNESS=<path>`), as in my container; the role run needs Pi and a model behind a gate, so it is not runnable from this folder alone.
