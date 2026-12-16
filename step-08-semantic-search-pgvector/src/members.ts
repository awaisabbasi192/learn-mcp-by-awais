// Company membership: who is in which company, invitations, and removals. All of it lives in D1
// (Better Auth's member, invitation and organization tables), written through Better Auth's own
// database adapter so the rows have exactly the shape its organization plugin expects.
//
// Every function takes the company from the tenant context (the verified token), never from input.
// The admin check is done by the tool before it calls any of these.

import { env } from "cloudflare:workers";
import { auth, baseURL } from "./auth.ts";
import { type TenantContext, toRole } from "./tenant.ts";

const INVITATION_DAYS = 7;

// Every company the user belongs to: for list_my_companies.
export async function companiesOf(userId: string): Promise<{ id: string; name: string; role: "admin" | "member" }[]> {
	const { results } = await env.AUTH_DB.prepare(
		`SELECT o."id" AS id, o."name" AS name, m."role" AS role
		 FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
		 WHERE m."userId" = ? ORDER BY m."createdAt" ASC`,
	)
		.bind(userId)
		.all<{ id: string; name: string; role: string }>();
	return results.map((r) => ({ id: r.id, name: r.name, role: toRole(r.role) }));
}

export class MemberProblem extends Error {}

// Invites an email address to the caller's company. Returns the link to pass on: this server sends
// no email. Only someone signed in WITH that email can accept (Better Auth checks it).
export async function inviteMember(ctx: Pick<TenantContext, "orgId" | "userId">, email: string, role: "admin" | "member") {
	const normalized = email.trim().toLowerCase();
	const already = await env.AUTH_DB.prepare(
		`SELECT 1 FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ? AND lower(u."email") = ? LIMIT 1`,
	)
		.bind(ctx.orgId, normalized)
		.first();
	if (already) throw new MemberProblem(`${normalized} is already a member of this company.`);

	const { adapter } = await auth.$context;
	// One pending invitation per email per company: an earlier one is cancelled, so only the newest link works.
	await adapter.updateMany({
		model: "invitation",
		where: [
			{ field: "organizationId", value: ctx.orgId },
			{ field: "email", value: normalized },
			{ field: "status", value: "pending" },
		],
		update: { status: "canceled" },
	});
	const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
	const invitation = await adapter.create<Record<string, unknown>, { id: string }>({
		model: "invitation",
		data: { organizationId: ctx.orgId, email: normalized, role, status: "pending", expiresAt, createdAt: new Date(), inviterId: ctx.userId },
	});
	return { email: normalized, role, expiresAt: expiresAt.toISOString(), link: `${baseURL}/accept-invitation?id=${encodeURIComponent(invitation.id)}` };
}

// Removes a person from the caller's company by email. Their next /mcp call is refused, because
// the lock re-reads membership on every request; their sign-in itself still works for their
// other companies.
export async function removeMember(ctx: Pick<TenantContext, "orgId" | "userId">, email: string) {
	const normalized = email.trim().toLowerCase();
	const target = await env.AUTH_DB.prepare(
		`SELECT m."id" AS id, m."userId" AS userId FROM "member" m JOIN "user" u ON u."id" = m."userId"
		 WHERE m."organizationId" = ? AND lower(u."email") = ? LIMIT 1`,
	)
		.bind(ctx.orgId, normalized)
		.first<{ id: string; userId: string }>();
	if (!target) throw new MemberProblem(`No member with the email ${normalized} in this company. Use list_company_members to see who is in it.`);
	// Removing yourself could leave the company with no admin to manage it.
	if (target.userId === ctx.userId) throw new MemberProblem("You can't remove yourself. Ask another admin of the company to do it.");

	const { adapter } = await auth.$context;
	await adapter.delete({ model: "member", where: [{ field: "id", value: target.id }, { field: "organizationId", value: ctx.orgId }] });
	return { email: normalized };
}
