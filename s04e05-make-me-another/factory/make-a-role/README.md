# make-a-role

The part of the factory that makes a new role from the owner's one line.

```
node factory/make-a-role/make.mjs <role> "Make <role>: <what it does>" --api <the course's API index URL>
```

- `make.mjs` picks the job module in `jobs/` that fits the owner's purpose (the text after "Make <role>:") and refuses a line with no module; a new kind of role is a factory change.
- It copies `template/` (the shared engine and the role's one tool), the job module (as `scripts/rules.mjs`), the host bindings for the secrets the job uses (`hosts.json`) and writes `ROLE.md` with the owner's line, the house rules of `factory/CHECKLIST.md` and where each fact lives (`facts.md`: sources, never values).
- It scans everything the role would get for house values (accounts, percents, thresholds, euro amounts) in a temp folder first, and refuses the role if it finds one; an existing role and its `state/` are touched only after the scan passed.
- The role's fingerprint is the hash of the factory's files and the house rules, so the same factory always makes the same role.

Run a made role with the Pi coding agent, one mode per start: `MODEL=<model> node roles/<role>/run.mjs <practice|run|parked|finish>`. Not as a Claude Code or Codex role: those harnesses would use their own tools and skip the role's one tool and its limits.
