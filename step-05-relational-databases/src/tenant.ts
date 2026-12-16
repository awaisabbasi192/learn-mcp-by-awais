// Who is calling? Turning a verified token into an identity the tools can trust.
//
//   token (already checked: signature, issuer, audience = our /mcp, not expired)
//     ├─ sub     → userId    "who"
//     └─ org_id  → orgId     "which company", fixed when the user connected
//   + membership row in D1 → role ("admin" or "member"), looked up again on EVERY request,
//     so removing or demoting someone takes effect on their very next call.
//
// The company and user never come from tool arguments: the model could get them wrong,
// and a prompt injection could try to change them.

import type { JWTPayload } from "jose";

export type Role = "admin" | "member";

export interface Identity {
	userId: string;
	orgId: string;
	role: Role;
}

// Why a request was refused, in words a person (and the model) can act on.
export class AccessDenied extends Error {}

// Better Auth's organization plugin also knows "owner". This server treats it like admin.
function toRole(stored: string): Role {
	const roles = stored.split(",").map((r) => r.trim());
	return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export async function resolveIdentity(db: D1Database, claims: JWTPayload): Promise<Identity> {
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
