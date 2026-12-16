# Step 07 notes: multi-tenancy

**Live server:** https://learn-mcp-step-07.awaisabbaxi08.workers.dev/mcp

- Worker: `learn-mcp-step-07`. Steps 4 to 6 stay live.
- Sign-in: its own D1 database, `learn-mcp-step-07-auth`.
- Business data: Neon branch `step-07` (production), with two tenant databases:
  - `neondb` (shared, row-level security) through Hyperdrive `c101efbe1709400593c6f33e57e13ac7`
  - `stockroom_enterprise` (dedicated) through Hyperdrive `525c587eae6740758c8c41037d060be6`
  - both connect as `stockroom_app`, with query caching off
- Settings cache: Workers KV `learn-mcp-step-07-settings`.
- Local development uses the branch `step-07-dev`, which has the same two databases.

The design and the reasons for it are in [TENANCY.md](TENANCY.md).

## The shape of it

```
token (sub, org_id) ──► /mcp lock
                          ├─ membership + role  → D1, read on EVERY request
                          ├─ tier + database    → tenants table (shared database)
                          └─ TenantContext { orgId, userId, role, tier, database, requestId }
                                   │
                         tool ──► forTenant(ctx)  ← the tenant router, the only door to Neon
                                   ├─ shared     → HYPERDRIVE            → neondb (RLS)
                                   └─ enterprise → HYPERDRIVE_ENTERPRISE → stockroom_enterprise (RLS too)
```

## What's new in this step

| Part | File |
| --- | --- |
| Tenant context, `tenantKey`, `tenantObjectName`, `TenantEnvelope` | `src/tenant.ts` |
| Tenant router (`forTenant`, `lookupTier`) | `src/db.ts` |
| Settings: Neon is the source of truth, KV caches under `org:<orgId>:settings` | `src/settings.ts` |
| Invitations and removal, through Better Auth's adapter | `src/members.ts` |
| `/choose-company` (company picker) and `/accept-invitation` pages | `src/pages.ts` |
| `tenants` and `company_settings` tables, with forced RLS | `db/migrations/007_tenants_and_settings.sql` |
| Migrations on every tenant database; moving a company's tier | `scripts/migrate-all.ts`, `scripts/set-tier.ts` |

## Tools

| Tool | Who | What |
| --- | --- | --- |
| `list_my_companies` | everyone | your companies, and which one this connection is for. Switching means reconnecting |
| `get_company_settings` | everyone | currency, fiscal year start, sales threshold |
| `update_company_settings` | admins | saves the change in Neon and clears the KV cache |
| `invite_member` | admins | returns a 7-day link; only the invited email can accept it |
| `remove_member` | admins | the person is blocked on their next call (`destructiveHint: true`) |

None of the tools takes a company or user ID as input. The steps 5 and 6 tools are unchanged; they now go through the router.

## Tests: 60 of 60 pass

- `test/index.test.ts`: the 38 tests from step 6, still passing.
- `test/tenancy/tenant-module.test.ts`: 7 unit tests (names, roles, a token with no company, a company you're not in).
- `test/tenancy/cross-tenant.test.ts`: 15 attack tests, using two real Postgres engines (shared and enterprise). The full list is in TENANCY.md section 7.

### Planted bugs

| Bug | Caught by |
| --- | --- |
| The router ignores the tier | the cross-tenant suite fails (Eve's data can't be found) |
| The cache key has no company | 3 tests fail |

## Testing in Claude and ChatGPT

There are two accounts: Claude uses the first one (**Awais Madni's company**, shared tier), and ChatGPT uses the second one (**Awaiis's company**, enterprise tier, with its own database). Both companies have the same demo data, 136 orders each, in different databases.

| # | Where | What happened | Screenshot |
| --- | --- | --- | --- |
| 1 | Claude | One company, admin | `claude-1-companies.png` |
| 2 | Claude | Changed the settings to USD with a threshold of 5000 | `claude-2-update-settings.png` |
| 3 | Claude | Read the settings back: USD, July, 5000 | `claude-3-settings.png` |
| 4 | ChatGPT | The enterprise company still shows PKR and 0: Claude's change didn't reach it | `chatgpt-1-enterprise-still-pkr.png` |
| 5 | ChatGPT | Asked for the other company's orders by its ID: "Access unavailable" | `chatgpt-2-other-company-refused.png` |
| 6 | Browser | Accepted the invitation with the invited email | `chatgpt-3-accept-invitation.png` |
| 7 | Browser | Reconnecting showed "Which company?" with two buttons, and there was no loop after choosing | `chatgpt-4-choose-company.png` |
| 8 | ChatGPT | Now connected to Awais Madni's company as a member | `chatgpt-5-switched.png` |
| 9 | ChatGPT | As a member, sees the new company's settings (USD, 5000) | `chatgpt-6-member-sees-usd.png` |
| 10 | Claude | Removed that member | `claude.png` |
| 11 | ChatGPT | The same connection's next call: "no longer a member" | `chatgpt.png` |

## Problems I hit

- The first time, I typed "Which company? page appears" as a chat message instead of reconnecting the connector. The picker only shows during sign-in, so I disconnected and connected again.
- Right after the deploy, the new pages gave 404 for a short time, while the new Worker was still spreading. A retry fixed it.
- PGlite (the test Postgres) takes only one connection at a time, so tests that sent three calls at once failed. I made them run one after another.

## Reflection

- **What I learned:** I learned that a tenant is a company, and its company ID comes only from the token, never from a tool or the AI.
- **What was hard:** The hard part was that the company picker didn't appear at first. Then I typed the company's name in the chat, and later I understood that the picker only appears when you belong to more than one company.
- **What I'll learn next:** Next, in Step 8, I'll learn pgvector, that is, how search by meaning works.
