"""Puppy Stardew Server + HostGuard end-to-end test bench (spec section 6, M1).

The package is split so that everything that does not need a live server
(scenario parsing, judging, reporting, staleness checks) can be unit tested
offline. Only ``transport``, ``ipc``, ``netproc``, ``bot`` and ``runner`` talk to a
server, and they do so exclusively through the contract in
docs/hostguard/architecture.md (state file, events.jsonl, command files).
"""

BENCH_VERSION = "0.1.0"
