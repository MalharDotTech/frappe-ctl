---
adr: "029"
title: "30s per-request HTTP timeout and GET-only retry policy"
date: 2026-12-02
status: accepted
frappe_version: "v16"
frappe_ctl_version: "0.3.0"
tags: [http, reliability, timeout, retry]
---

# ADR-029: 30s per-request HTTP timeout and GET-only retry policy

## Decision
Every HTTP request in `src/client.ts` enforces a 30-second default timeout via `AbortSignal.timeout` (overridable via `FRAPPE_CTL_TIMEOUT_MS`), and only `GET` requests retry up to 2 times on HTTP 429/502/503/504 or transient network errors using 500ms/1500ms backoff (honoring `Retry-After`); `POST`, `PUT`, and `DELETE` requests — including `callMethod` — are never retried.

## Context
Previously, `fetch()` calls in `src/client.ts` had no timeout and no retry logic. A stalled Frappe backend, reverse proxy, or dropped TCP connection could hang a CLI invocation or agent tool call indefinitely. Conversely, transient 429 rate-limit responses or 502/503/504 gateway blips caused read queries to fail immediately even when a brief retry would succeed.

Retrying non-idempotent methods (`POST`, `PUT`, `DELETE`) is unsafe in Frappe: `createDoc` would create duplicate documents, `updateDoc` could race, and `callMethod` (`POST /api/method/...`) can trigger arbitrary side effects such as submitting documents, sending emails, or enqueuing background jobs. Restricting retries strictly to `GET` keeps read operations resilient without risking duplicate mutations.

Using native `AbortSignal.timeout()` keeps the zero-dependency guarantee (ADR-003), while `FRAPPE_CTL_TIMEOUT_MS` lets operators raise or lower the per-request ceiling for slow reports or tight CI budgets.

## Consequences
- ✅ Hung connections fail predictably after 30s (or `FRAPPE_CTL_TIMEOUT_MS`) instead of blocking scripts and agents indefinitely
- ✅ Transient 429/502/503/504 and network errors on read (`GET`) operations recover automatically within 2 retries (500ms, 1500ms, or `Retry-After`)
- ✅ Zero risk of duplicate writes or double-invoked Frappe methods because `POST`, `PUT`, and `DELETE` are never retried
- ⚠️ Slow `POST` endpoints (e.g., heavy `report` runs or `listDocTypes`) also hit the 30s timeout unless `FRAPPE_CTL_TIMEOUT_MS` is raised
- ⚠️ Transient gateway errors on `POST`-based read helpers (`countDocs`, `getDocTypeMeta`, `runReport`, `listDocTypes`) are not retried automatically and must be retried by the caller
