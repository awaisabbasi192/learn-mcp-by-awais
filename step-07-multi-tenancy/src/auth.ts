// Better Auth: the "reception desk" of this server.
//
// It signs people in (email and password), keeps users, sessions, companies and roles in D1,
// and is the OAuth server that Claude and ChatGPT talk to when someone adds the connector.
//
//   Claude/ChatGPT ──► /mcp (no token) ──► 401 "sign in here"
//          │
//          └──► /api/auth/oauth2/authorize ──► /login ──► /consent ──► token 🪪
//
// Created once at module level: it holds configuration only, never one person's data.

import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { authPlugins, ipAddressOptions, rateLimitOptions } from "./auth-plugins.ts";

// The public address of this Worker, e.g. https://learn-mcp-step-07.<you>.workers.dev
export const baseURL: string = env.BETTER_AUTH_URL;
// The MCP endpoint is the "resource": every token is issued for exactly this URL,
// so a token meant for another server (even one of ours) is refused.
export const mcpResource: string = `${baseURL}/mcp`;

// The user's first company, read from D1. Used when a session starts and when a token is issued.
async function firstCompanyOf(userId: string): Promise<string | null> {
	const row = await env.AUTH_DB.prepare(`SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC LIMIT 1`)
		.bind(userId)
		.first<{ organizationId: string }>();
	return row?.organizationId ?? null;
}

// Every company the user belongs to, for the company picker.
async function companiesOf(userId: string): Promise<string[]> {
	const { results } = await env.AUTH_DB.prepare(`SELECT "organizationId" FROM "member" WHERE "userId" = ?`).bind(userId).all<{ organizationId: string }>();
	return results.map((r) => r.organizationId);
}

export const auth = betterAuth({
	baseURL,
	secret: env.BETTER_AUTH_SECRET,
	// D1 is Cloudflare's SQLite database. Better Auth talks to it directly.
	database: env.AUTH_DB,
	emailAndPassword: {
		enabled: true,
		minPasswordLength: 8,
		// A learning project has no email service yet, so addresses aren't verified.
		// A client project would turn this on before going live.
		requireEmailVerification: false,
	},
	rateLimit: rateLimitOptions,
	advanced: ipAddressOptions,
	plugins: authPlugins(mcpResource, firstCompanyOf, companiesOf, env.ALLOW_OPEN_CLIENT_REGISTRATION === "true"),
	databaseHooks: {
		user: {
			create: {
				// A first sign-up creates the person's own company, with them as its admin.
				after: async (user) => {
					await auth.api.createOrganization({
						body: {
							name: `${user.name || user.email.split("@")[0]}'s company`,
							slug: `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16)}`,
							userId: user.id,
						},
					});
				},
			},
		},
		session: {
			create: {
				// Every new session starts in the user's (first) company, so the token can carry it.
				before: async (session) => {
					return { data: { ...session, activeOrganizationId: await firstCompanyOf(session.userId) } };
				},
			},
		},
	},
});
