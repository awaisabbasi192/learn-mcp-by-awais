# Tenancy design: Stockroom sales server (step 7)

A **tenant** is one customer company of Stockroom. Every request works for exactly one tenant, and no tenant can ever read or change another tenant's data. This page records how, and why.

## 1. Three isolation models

| | **Pool**: shared tables, row-level security | **Bridge**: a schema per company | **Silo**: a database per company |
| --- | --- | --- | --- |
| **Isolation** | Logical. Every row carries `org_id`; Postgres row-level security (forced, fail-closed) hides other companies' rows. One bug in a policy could expose everyone, so the policies are tested. | Better: a wrong query only sees its own schema, if `search_path` is set right on every connection. | Strongest. Another company's rows are in another database the connection can't even name. |
| **Cost** | Lowest. One Neon branch, one Hyperdrive config, for any number of companies. | One database, but N copies of every table and index. | Highest. A database (and a Hyperdrive config, and a binding) per company. |
| **Migrations** | Once. | N times, one per schema; a half-finished run leaves schemas out of step. | N times, one per database (`npm run db:migrate:all`). |
| **Noisy neighbour** | One heavy company slows everyone sharing the compute. | The same: one database, shared compute. | None between silos (each Neon database here shares the branch's compute; a separate project or branch would separate compute too). |
| **Backup and restore** | Whole-database only: restoring one company means copying its rows out of a restored branch. | Per schema is possible (`pg_dump -n`). | Per company: restore just its database. |
| **Compliance** | Hard to promise "your data is in its own place". | Partly. | Easy to promise: its own database, deletable as a whole. |
| **Onboarding** | Instant: a new company is a new `org_id`. | Create a schema, run migrations. | Create a database, run migrations, create a Hyperdrive config, add a binding, deploy. |

## 2. The decision

**Pool for most companies, silo for an enterprise tier.** The bridge model is not used.

- **Shared tier (pool):** every company that signs up. Cheap, instant, and the guard is already built and tested (step 6): `org_id` in every key, row-level security forced on every business table, the company set per transaction, a connector role without `BYPASSRLS`.
- **Enterprise tier (silo):** a client who pays for its own database (for a contract, a regulator, or heavy load) gets `stockroom_enterprise`, a separate Neon database behind its own Hyperdrive config (`HYPERDRIVE_ENTERPRISE`). Row-level security runs there too, as defence in depth.
- **Why not bridge:** it costs nearly the migration work of a silo (N schemas to keep in step), and gives less than a silo in return (shared compute, shared backups, and isolation that depends on `search_path` being right).

## 3. The tenant context: resolved once per request

`src/tenant.ts` and the `/mcp` lock in `src/index.ts` build it before any tool runs:

| Field | From | Checked |
| --- | --- | --- |
| `userId` | the token's `sub` | the token's signature, issuer, audience and expiry (Better Auth) |
| `orgId` | the token's `org_id`, fixed when the user connected | **membership re-read in D1 on every request** |
| `role` | D1 `member.role` (owner and admin → `admin`) | on every request, so a demotion counts on the next call |
| `tier`, `database` | Neon `tenants` table (no row → shared) | on every request |
| `requestId` | a new UUID | – |

**No tool, resource or prompt takes a company or user ID.** Extra arguments such as `org_id` are dropped by the tools' Zod schemas, and the test suite tries it.

**Switching company = reconnecting.** Someone in two or more companies is shown `/choose-company` after sign-in (`postLogin` in `src/auth-plugins.ts`). Their choice becomes the token's `org_id` for that connection's whole life. To work in another company, they reconnect and choose again. The picker checks that the chosen company is really one of theirs before it moves on; that check is also what stops a redirect loop. `list_my_companies` tells the user this.

## 4. Every place the server touches company data

| Where | Store | How it's kept to one company |
| --- | --- | --- |
| Sales tables (`customers`, `categories`, `products`, `orders`, `order_items`) | Neon, via the router | `forTenant`: the router picks the database, then `set_config('app.tenant_id', orgId, true)` in the transaction; row-level security plus `org_id = $1` in every query |
| `company_settings` | Neon, via the router | as above, plus forced row-level security |
| `tenants` (the router's map) | Neon, shared database | row-level security; the Worker may only `SELECT` its own row, never change its tier |
| Settings cache | Workers KV `SETTINGS_CACHE` | key `org:<orgId>:settings` from `tenantKey`, which refuses `:` in any part |
| Users, companies, members, invitations | D1 | every query filters on the company from the token; the admin check comes first |
| Logs | Workers logs | `org`, `tier`, `database` and `requestId` only; never rows, tokens or SQL errors' messages |
| Durable Objects, queues, Workflows (later steps) | – | `tenantObjectName(ctx)` → `org:<orgId>:user:<userId>`; `tenantEnvelope(ctx)` → `{ orgId, userId, requestId }` on every message |

## 5. The tenant router

`src/db.ts` is the only file that opens a database connection. `forTenant(ctx, fn)` maps `ctx.database` to a Hyperdrive binding:

```
HYPERDRIVE             → neondb                (shared database, most companies)
HYPERDRIVE_ENTERPRISE  → stockroom_enterprise  (dedicated database)
```

The `database` column can only hold one of those two names (a `CHECK` constraint), so a row can never point the router at something the Worker doesn't have. Tools call `forTenant` and never know the tier: the cross-tenant suite checks that the same question gives the same answer on both tiers.

**Migrations run on every tenant database:** `npm run db:migrate:all` creates any missing dedicated database and applies the same numbered files to each (the list is in `scripts/tenant-databases.ts`).

**Moving a company to another tier:** copy its rows to the new database, compare the counts, run `npm run db:set-tier -- <companyId> enterprise`, then delete the old rows. Until the copy is checked, the old rows stay.

## 6. Settings and members

- **Settings** (currency, fiscal year start, sales threshold): Neon is the source of truth; KV caches them for 5 minutes. `update_company_settings` (admins) writes Neon, then deletes the KV entry. KV is eventually consistent, so another Cloudflare location may serve the old copy for up to about a minute after a change.
- **Invitations** (`invite_member`, admins): the server sends no email. The tool returns a link valid for 7 days that the admin passes on. Only the newest invitation for an email works (older ones are cancelled). The invitee must sign in, or create an account, **with that email** on `/accept-invitation`; Better Auth refuses anyone else. Since email addresses aren't verified yet (no email service), someone could sign up with another person's address before they do. A client project would turn on email verification before relying on invitations.
- **Removal** (`remove_member`, admins): deletes the membership row. The person's existing token stops working for that company on their next request, because the lock re-reads membership every time. Admins can't remove themselves, so a company always keeps an admin.

## 7. Proof: the cross-tenant suite

`test/tenancy/` runs with two real Postgres engines (one shared, one enterprise) and three users: Ann (shared), Eve (enterprise) and Dave (his own company, then invited into Ann's).

| Attack | Result |
| --- | --- |
| Read the other company's customers through every read tool | refused: never shown |
| Guess another company's customer name in `create_order` | the same "not found" as a made-up name |
| Slip `org_id`, `orgId`, `company` or `tenant` into a tool's arguments | ignored: own company only |
| Read another company's KV key, or plant a poisoned entry under it | each company reads only its own key |
| A query with its `WHERE` clause removed | row-level security still returns only the caller's rows, in both databases |
| A shared company inserts itself into `tenants` as enterprise | permission denied |
| Accept an invitation meant for another email | 403 |
| Choose, on the company picker, a company you don't belong to | 403 |
| A member calls the admin tools | 403 message, nothing changed |
| Removed from a company, then call with the old token | 403 "no longer a member"; their other company still works |

**Planted bugs, to check that the suite catches leaks:**

| Planted bug | Caught by |
| --- | --- |
| The router ignores the tier (everyone sent to the shared database) | the cross-tenant suite fails: Eve's data isn't found |
| The settings cache key without the company | 3 tests fail (arguments, cache keys, cache clearing) |

## 8. Not done yet

- **Single sign-on per company** (`@better-auth/sso`, OIDC or SAML, linked to a company's organization): left for a client who asks for it, because it needs a real identity provider to test against.
- **Email verification and invitation emails**: needed before invitations can be trusted in production (see section 6).
