Live MCP URL: https://learn-mcp-step-04.awaisabbaxi08.workers.dev/mcp

# Step 04 notes: sign-in, companies and roles

The step 3 notes server is now behind sign-in. Every call to `/mcp` carries a token, and the server knows **who** is calling, **which company** they work in and **what role** they have.

```
Claude / ChatGPT ──► /mcp (no token) ──► 401 + "sign in here" (resource metadata)
        │
        └──► /api/auth/oauth2/authorize ──► /login (email + password) ──► /consent (Allow) ──► token 🪪
        │
        └──► /mcp + token ──► check signature, issuer, audience (/mcp), expiry
                          ──► company from the token (org_id), role re-read from D1 ──► tool
```

## What was built

| Part | Where | What it does |
| --- | --- | --- |
| Better Auth | `src/auth.ts`, `src/auth-plugins.ts` | Email and password sign-in, the OAuth server for MCP (`@better-auth/mcp`), signed JWT access tokens, companies and roles (organization plugin), Client ID Metadata Documents (`@better-auth/cimd`) |
| Sign-in database | D1 `learn-mcp-step-04-auth`, `migrations/` | Users, sessions, companies, members, connected apps and tokens; sign-in attempt counts. Auth data only |
| Company in the token | `src/auth-plugins.ts` | A first sign-up creates the user's own company with them as admin. The company is fixed into the token as `org_id` when they connect; no tool takes a company or user ID as input |
| Identity per call | `src/tenant.ts` | Turns the verified token into `{ userId, orgId, role }`. Membership and role are read from D1 on every call, so a removal or demotion works on the next call |
| Per-user notes | `src/notes.ts` | KV keys are `org:<orgId>:user:<userId>:note:<id>`, built in one place. Another user's note ID gives the same "no note with that ID" answer as a missing note |
| Admin-only tool | `list_company_members` in `src/index.ts` | Admins get the company's members; members get a 403 tool error |
| Sign-in pages | `src/pages.ts` | Stockroom-branded `/login` (sign in / create account) and `/consent` (Allow / Deny), with a strict Content Security Policy |
| CIMD fetcher | `src/client-metadata.ts` | Fetches an app's metadata document only from Claude's and ChatGPT's domains, over HTTPS, refusing redirects (301, 302, 303, 307, 308) but passing 304 Not Modified, with a size limit and a timeout |

Removed from step 3: the `resources/list_changed` notification. With many users it would tell one user when another user's notes change.

## Tests

`npm test` runs 22 tests in the Workers runtime. Each test user signs in the way Claude does (register → authorize with PKCE → sign up → Allow → token):

- no token → 401 with the resource-metadata header; a tampered token → 401
- tokens are issued for this server's `/mcp` only and carry the user's company
- calls from claude.ai and chatgpt.com are accepted; other websites → 403
- a 6th wrong password within a minute → 429
- Bob can't read, delete, list or `resources/read` Alice's note
- an admin lists the members; a member demoted in the database is refused on the next call; a removed member gets 403
- the CIMD fetcher refuses other hosts, plain http and every redirect, and passes 304

## Results in Claude and ChatGPT (2026-12-16)

| Client | Result |
| --- | --- |
| Claude (claude.ai) | Connected through the Stockroom sign-in and consent pages. Saved the Karachi Foods note (`claude-create-note.png`), then listed my notes and my company's members, showing me as admin (`claude.png`) |
| ChatGPT | Connected as a custom MCP server with OAuth. Showed the same note and me as admin, because it is the same account and company (`chatgpt.png`) |

Both apps identify themselves with a Client ID Metadata Document (`https://claude.ai/oauth/mcp-oauth-client-metadata` and `https://chatgpt.com/oauth/client.json`), not by registering. Email addresses and other chats are cropped or covered in the screenshots.

## Problems found and fixed

1. **Claude's calls were refused with 403 "Invalid Origin".** `createMcpHandler` accepts browser `Origin` headers only from localhost and the Worker's own address by default. `allowedOriginHostnames` now also lists `claude.ai`, `claude.com`, `chatgpt.com` and `chat.openai.com`. The token is still the lock; this list is an extra check.
2. **One connection attempt from Claude got 401 even though its token looked right.** The next attempt worked and the cause never showed again, so it is not confirmed. Workers Logs are now on (with query strings removed, because OAuth sends codes in them) to trace a repeat.
3. **Deploying a new Worker with a secret.** `cf workers secrets update` can't set a secret before the Worker exists, and `cf deploy` refuses to deploy without it. Fixed by deploying once with `cf deploy --secrets-file` from a temporary, git-ignored file that was deleted straight after.

## Security review (instruction 8)

| Area | Finding |
| --- | --- |
| Token validation | `requireMcpAuth` checks signature (JWKS), issuer, audience (`/mcp` only), expiry and `azp`. Tested with a tampered token |
| Redirect URIs | **Fixed.** Open Dynamic Client Registration let anyone register an app named "Claude" with their own redirect URI, then send users an Allow link that would hand their sign-in to that site (tested on the live server). Claude and ChatGPT use CIMD, so open registration is now off on the live server (`ALLOW_OPEN_CLIENT_REGISTRATION` is `"false"` when deployed) and on only for local development and tests. Live check: registration → 403 |
| Password guessing | **Fixed.** There was no limit (12 wrong passwords all answered 401). Better Auth's rate limiter now allows 5 sign-in or sign-up attempts a minute per IP (`cf-connecting-ip`), stored in D1 so every copy of the Worker shares the count. Live check: `401 401 401 401 401 429 429` |
| Secret handling | `BETTER_AUTH_SECRET` is a Cloudflare secret, set by me; `.dev.vars` is git-ignored and only `.dev.vars.example` is committed. Logs never include headers, tokens or query strings |
| Cookies and CORS | Session cookie is `HttpOnly; Secure; SameSite=Lax`. Other websites get no CORS access to the sign-in endpoints |
| CIMD fetcher | Refuses 301, 302, 303, 307 and 308, passes 304 so Better Auth can revalidate with `If-None-Match`; a test for each |

Not done: email verification (no email service yet) and single sign-on (optional instruction 9, skipped).

## Project defence

Video (unlisted): https://youtu.be/hTyPTPadz0E

It shows the server working in Claude, `list_company_members` end to end (token → company → role → 403 for members), tenant isolation (the per-user KV drawer), and the two security fixes.

## Reflection

- **What I learned:** I learned that a token is like an ID card: it tells the server who the user is and which company they belong to. The company must always come from the token, never from the AI. And 401 means "not signed in", while 403 means "signed in, but not allowed".
- **What was hard and how I got past it:** Claude kept saying "couldn't finish connecting". Then I checked the logs and tried again, and the connection worked.
- **What I will learn next:** In Step 5 I will learn the Neon database and SQL, because the notes now have to move from KV into a real database.
