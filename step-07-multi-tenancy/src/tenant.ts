// The tenant module: "who is calling, for which company, and where does that company's data live?"
// Worked out ONCE per request, by the /mcp lock, and handed to every tool as the tenant context.
//
//   token (already checked: signature, issuer, audience = our /mcp, not expired)
//     ├─ sub     → userId    "who"
//     └─ org_id  → orgId     "which company": chosen when the user connected, fixed for the token's life
//   + membership row in D1   → role   ("admin" or "member"), read again on EVERY request, so a removed
//                                       member or a demoted admin loses access on their very next call
//   + tenants row in Neon    → tier   ("shared" or "enterprise") and which database (src/db.ts)
//
// Membership decides WHICH company's data a call may touch; the role decides WHAT it may do there.
// The company and user never come from tool arguments: the model could get them wrong, and a prompt
// injection could try to change them. No tool's input has an org_id or user_id.

import type { JWTPayload } from "jose";

export type Role = "admin" | "member";
export type Tier = "shared" | "enterprise";
// The Hyperdrive bindings a company's data can live behind (see cloudflare.config.ts).
export type TenantDatabase = "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";

export interface TenantContext {
	orgId: string;
	userId: string;
	role: Role;
	tier: Tier;
	database: TenantDatabase;
	// One ID per request, so its log lines (and later its background work) can be tied together.
	requestId: string;
}

// What every queue message, Workflow run, task and event will carry (steps 12 to 15), so the
// handler knows whose work it is, and re-checks that person's membership before acting.
export interface TenantEnvelope {
	orgId: string;
	userId: string;
	requestId: string;
}

// Why a request was refused, in words a person (and the model) can act on.
export class AccessDenied extends Error {}

// Better Auth's organization plugin also knows "owner". This server treats it like admin.
export function toRole(stored: string): Role {
	const roles = stored.split(",").map((r) => r.trim());
	return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

// Step 1 of resolving the tenant: the token's user and company, and the CURRENT membership.
export async function resolveMembership(db: D1Database, claims: JWTPayload): Promise<Pick<TenantContext, "userId" | "orgId" | "role">> {
	const userId = typeof claims.sub === "string" ? claims.sub : undefined;
	const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
	if (!userId || !orgId) {
		throw new AccessDenied("This sign-in has no company attached. Remove the connector, add it again and sign in.");
	}
	const member = await db
		.prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1`)
		.bind(userId, orgId)
		.first<{ role: string }>();
	if (!member) {
		throw new AccessDenied("You are no longer a member of this company, so this connector can't use its data.");
	}
	return { userId, orgId, role: toRole(member.role) };
}

// ---------------------------------------------------------------- tenant-scoped names

// One part of a name: letters, digits, "_" and "-" only. In particular no ":", so a part can never
// pretend to be the next level of the name (for example "x:org:<another company>").
function checkPart(part: string): string {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(part)) throw new Error(`Not allowed in a tenant-scoped name: "${part}"`);
	return part;
}

// A Workers KV key that always starts with the caller's company: org:<orgId>:<parts...>.
//   tenantKey(ctx, "settings") → "org:abc123:settings"
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
	if (parts.length === 0) throw new Error("Say what the key is for, e.g. tenantKey(ctx, \"settings\").");
	return ["org", checkPart(ctx.orgId), ...parts.map(checkPart)].join(":");
}

// A Durable Object name (step 11): one object per person per company, or one per company.
//   tenantObjectName(ctx)            → "org:abc123:user:u42"
//   tenantObjectName(ctx, "company") → "org:abc123"
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
	const base = `org:${checkPart(ctx.orgId)}`;
	return scope === "company" ? base : `${base}:user:${checkPart(ctx.userId)}`;
}

// The envelope for background work started by this request.
export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
	return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}
