---
adr: "030"
title: "Strict rejection of unknown and wrong-verb CLI flags"
date: 2026-12-02
status: accepted
frappe_version: "v16"
frappe_ctl_version: "0.3.0"
tags: [cli, validation, breaking-change]
---

# ADR-030: Strict rejection of unknown and wrong-verb CLI flags

## Decision
`src/cli.ts` validates every parsed CLI flag against a per-verb flag registry and an explicit `BOOLEAN_FLAGS` set, rejecting any unknown flag or flag inapplicable to the chosen verb with an error on stderr and exit code 1.

## Context
Previously, the hand-rolled argument parser in `src/cli.ts` silently ignored unrecognized flags and flags passed to verbs that did not support them. A typo like `--fliter` instead of `--filter`, or passing `--limit` to a verb that ignores it, would execute with unintended defaults instead of failing fast. Worse, without an explicit `BOOLEAN_FLAGS` set, passing an unknown boolean-like flag could consume the next positional argument as its value and corrupt parsing.

For both humans and AI agents, silent flag ignoring is hazardous: agents rely on deterministic error feedback to self-correct on retry, and a silently dropped `--filter` or `--dry-run` typo can widen the scope of a query or mutation.

## Consequences
- ✅ Flag typos and wrong-verb flags fail immediately with exit code 1 before any API call is made
- ✅ Explicit `BOOLEAN_FLAGS` prevents flag parsing from swallowing adjacent positional arguments
- ✅ Every new flag must be registered in the per-verb registry in `src/cli.ts`, keeping CLI surface area explicit and auditable
- ⚠️ Breaking change for any caller or script that previously relied on extra/unrecognized flags being silently ignored
