# mega-dev-jakuba

My work from the MEGA.dev program (October-December 2026): a four-week course on building with AI agents (core mechanics, agents, product engineering, autonomy). Each lesson ends with a Challenge that the course checks automatically, and the course reviewer often calls what you built while you are away.

I solve every Challenge together with my coding agent (Claude Code), with a fixed process: I first write my own understanding and plan, then we write a spec, a plan with marked outgoing and waiting steps, a full request log, and a short learning note after the course's debrief. Nothing leaves my machine without my approval.

**Status:** all 20 Challenges solved, the last on 2026-12-02; MEGA Developer certificate.

This repo holds **my own code** for each Challenge. It does not hold the course's materials, briefs, starter projects, tickets, receipts or logs.

## What the four weeks add up to

I learned to design the system around an AI agent. First, control what the model sees. Then put its limits in code. Then choose the right outcome and prove it on the live product. Finally, let it run on its own, check it from my own records, and keep the important decisions for a person.

## The Challenges

### Week 1 - Core: how models and harnesses really work

| Challenge | What it asked | What I built | Where |
|---|---|---|---|
| S01E01 somebody slow | Pass a long message to an API under a length limit, keeping one paragraph byte for byte, then answer a form | body builder from whole paragraphs with SHA-256 checks, verify and log helpers | [s01e01-somebody-slow](s01e01-somebody-slow/) |
| S01E02 who said what | Report what an audio and a video recording say, and when, then answer from a new session | local transcription with word timestamps (faster-whisper), second-pass rechecks, pass comparison, media inspection | [s01e02-who-said-what](s01e02-who-said-what/) |
| S01E03 what it shows | Split a support ticket that merged 412 reports into its real problems, one GitHub issue each, and add a kb page | independent counts (the desk's own code and a Python check), issue bodies by script, a signed kb page | [s01e03-what-it-shows](s01e03-what-it-shows/) + [public repo](https://github.com/JakSko/mega-s01e03-what-it-shows) |
| S01E04 before i looked | Take over a team's repo, turn its plan into issues, let agents build it, send a reviewer a public preview | 7 issues built by 5 agents in parallel worktrees (35 tests), preview on Railway checked like a stranger | [s01e04-before-i-looked](s01e04-before-i-looked/) + [public repo](https://github.com/JakSko/mega-s01e04-before-i-looked) |
| S01E05 answer where i asked | Put agents on a host that answer the course's signed pings with nobody at the keyboard; one writes a failing test | two agents behind one address: signature checks, live tracker reads, least rights per agent, a test proven red in a clean child process (60 tests) | [s01e05-answer-where-i-asked](s01e05-answer-where-i-asked/) |

### Week 2 - Agents: agents with their limits in code

| Challenge | What it asked | What I built | Where |
|---|---|---|---|
| S02E01 found out late | Read two teams' agent sessions (Claude Code and Codex), write the plan that holds with a cited session per row, build the store it describes | session logs to cited text, a plan checker against the raw rows, a Claude Code stop hook that re-reads live sources before the agent stops | [s02e01-found-out-late](s02e01-found-out-late/) |
| S02E02 nobody asked | Build an agent people can reach by email: its own inbox, its own tools, a reply in the same thread within ten minutes, while nobody is at the keyboard | a mail reader agent: sender check in code (SPF/DKIM/DMARC), request vs data context, an SSRF-safe page fetch with paging, one reply per mail; 25 tests, live on a host | [s02e02-nobody-asked](s02e02-nobody-asked/) |
| S02E03 schema first | Build and host a remote MCP server of my own (memo, upload, transcribe), connect my harness to it, and let a stranger sign in and call it | schema-first tools on the official Python SDK, my own OAuth 2.1 sign-in with a consent page, SSRF-safe fetch, small results and errors that name the input; 60 tests, live on a host | [s02e03-schema-first](s02e03-schema-first/) |
| S02E04 two places | Hand two jobs, each with its skill, to two workers in two places, and let the main agent only join the results | one MCP client per worker with a submit gate by sha and a privacy rule in code, a local and a cloud Claude Code worker, a way home through a private repo, a time-zone-aware join; 14 tests | [s02e04-two-places](s02e04-two-places/) |
| S02E05 while you're away | Let an agent answer signed messages while I am away: safe acts alone, risky acts only after my approval from a phone push, and a status log that matches the sender's clock | HMAC-checked HTTPS agent, policy per act in code, ntfy push, an approve page with my owner code, a key handoff, an append-only event log and a status log builder; 25 tests, ran on a host | [s02e05-while-youre-away](s02e05-while-youre-away/) |

### Week 3 - Product: choose the outcome and prove it live

| Challenge | What it asked | What I built | Where |
|---|---|---|---|
| S03E01 status for the night | Turn six people's mixed files (voice memo, video, screenshot, whiteboard photo, PDF, a live board) into one cited requirements list, send disagreements back to their owner, and build a public status page from the list | An intake skill with scripts for PDF word boxes, ink notes, video frame changes, local transcription and sound onsets, and a list checker; a no-dependency status page and JSON that read the feed live; 8 tests and a 19-check outside checker | [s03e01-status-for-the-night](s03e01-status-for-the-night/) |
| S03E02 nothing ships unmarked | Triage a product's requests from support, clients, product, analytics and finance into its tracker, so every open issue is ready for an agent or a question for a person | A triage skill (six ordered questions as principles with reasons, each decision citing a rule id) with a bookkeeping checker (23-case self-test), a poll-until-empty script, a reply logger and a claim builder | [s03e02-nothing-ships-unmarked](s03e02-nothing-ships-unmarked/) |
| S03E03 out of office | Let an agent work a product's issue tracker alone while the owner is away: pick up each issue, ship it to a live address, ask the owner only what is theirs to decide, and keep a ship log | A no-dependency runner where the model only decides and returns files as JSON and code does every outside step (gates, separate review, deploy, live check, rollback, decision records, ship log), a triage skill grown to run alone, a fake tracker with a whole scripted round; 11 tests, ran on a host | [s03e03-out-of-office](s03e03-out-of-office/) |
| S03E04 show me when | Build an on-call incident board from a plan and four issues, deploy it, record it in use, report to product, then build product's decision and let the course replay the new build | A board built test-first (Playwright, three time zones, the click race), a deploy gate that stamps the commit and refuses red or changed builds, report and claim builders that read evidence from logs, a screen-recording timeline and masking tool; the replay found 3 of 3 acks on the incident aimed at | [s03e04-show-me-when](s03e04-show-me-when/) + [public repo](https://github.com/JakSko/s03e04-show-me-when) |
| S03E05 what came back | Decide what to do with four flagged releases from two batches of returned signals: group them, give each group one of six verbs with cited ids, send direction calls to the owner, and keep one rule for the next batch | Scripts that recompute metrics from raw event rows, index and check every cited id, diff every frame of a screen recording, and build the answer from files | [s03e05-what-came-back](s03e05-what-came-back/) |

### Week 4 - Takeoff: agents that run alone

| Challenge | What it asked | What I built | Where |
|---|---|---|---|
| S04E01 twenty payouts | Pay 20 bookings of a pretend host alone, in 6 seconds for all, and leave the owner's calls (a payout to another account) to the owner | One script runs the whole loop with rules in code, flags anything unknown or unpaid for the owner, never follows a redirect and never sends its key to another host | [s04e01-twenty-payouts](s04e01-twenty-payouts/) |
| S04E02 looks good to me | Add a reviewer role that judges another agent's change hunk by hunk, run it as given and then improve it, and pass the day's payout batch | A reviewer with two tools that reads live facts and the reasons behind decisions and cannot send anything, and a guard outside the agent that survives the agent's own fetch swap and holds the one allowed POST for the owner's yes | [s04e02-looks-good-to-me](s04e02-looks-good-to-me/) |
| S04E03 three small changes | Give a host's payout code a team of agents: my own planner posts a plan by files before any job starts, a critic asks the host first, workers and an integrator build and merge, then the payout batch runs | A planner role, a harness that holds every post for the owner's yes on the exact text or hash and checks each result against its job's files, and a sealed Docker box whose only way out is a gate that holds the model key | [s04e03-three-small-changes](s04e03-three-small-changes/) |
| S04E04 leave it running | Give the host's back office a night desk that handles booking events alone for a whole night, then pay 20 bookings as the night left them, parking the owner's calls | A rebuilt poller that decides events in code, tells the course each result once and asks a model only about guest messages; a stop script with an allow list; a night check that judges a night from its files, including gaps in the event sequence | [s04e04-leave-it-running](s04e04-leave-it-running/) |
| S04E05 make me another | Make the first role with the factory from the owner's one line: pay the refunds owed after the night by the host's policy, pass practice and the course's run on unseen cases, and finish every parked refund once | A factory that builds the week's rules into every role it makes: a shared engine (host-bound requests, journal, once per event, parking any ask for more reach), a refund job module, a one-tool role, and checks with per-rule controls | [s04e05-make-me-another](s04e05-make-me-another/) |

Shared: [shared/agent-service](shared/agent-service/) - a zero-dependency skeleton for a public agent service (pluggable sender check, retry after a failed run, rights file, whole-message log, model budget; 6 tests), extracted from S01E05 for the next Challenges.


Licence: [MIT](LICENSE) for my own code in this repo. Course materials are not included and are not covered.
