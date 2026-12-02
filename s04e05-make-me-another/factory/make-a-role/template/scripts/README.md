# scripts

Made by the factory; do not edit here (fix `factory/make-a-role/` and make the role again).

- `job.mjs <mode> --live`: the role's one entry; the code tool starts it with the mode from the start message.
- `engine.mjs`: the factory's shared engine (host binding, journal, once per task, the phase loop, parked tasks).
- `rules.mjs`: the job module, copied from `factory/make-a-role/jobs/`.
- `contract.json`: the API index address, the job, the secrets the scripts get, the factory fingerprint.
