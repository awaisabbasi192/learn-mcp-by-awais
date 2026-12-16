// The Better Auth plugins this server uses, in one place.
//
// Shared by the Worker (src/auth.ts) and by Better Auth's CLI (auth-schema.config.ts), which reads
// them to generate the D1 tables. Keeping one list means the tables always match the plugins.
// This file must not import "cloudflare:workers", because the CLI runs in Node.js, not in a Worker.

import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadata } from "./client-metadata.ts";

// Finds the company a user works in (their first one), straight from the membership table.
// Passed in by the Worker, because this file can't reach D1 itself (see above).
export type FirstCompanyOf = (userId: string) => Promise<string | null>;
// Every company the user belongs to (their IDs), for the company picker.
export type CompaniesOf = (userId: string) => Promise<string[]>;

// Limits on sign-in attempts, kept in D1 (the "rateLimit" table) so every copy of the Worker
// counts the same tries; a count kept in one copy's memory would be easy to get around.
// Counted per caller IP address: see ipAddressOptions below.
export const rateLimitOptions = {
	enabled: true,
	storage: "database",
	window: 60,
	max: 100,
	customRules: {
		"/sign-in/email": { window: 60, max: 5 },
		"/sign-up/email": { window: 60, max: 5 },
		"/oauth2/register": { window: 60, max: 10 },
	},
} satisfies BetterAuthOptions["rateLimit"];

// Where Better Auth finds the caller's IP address, for the limits above: Cloudflare puts the real
// address in cf-connecting-ip. This belongs in Better Auth's "advanced" options. In step 4 it was
// put inside rateLimit by mistake, so every caller shared ONE count: five wrong passwords from
// anyone blocked everyone for a minute. The "satisfies" checks now catch a misplaced option.
export const ipAddressOptions = {
	ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
} satisfies BetterAuthOptions["advanced"];

// allowOpenRegistration: whether any app may register itself (Dynamic Client Registration).
// Off on the live server: Claude and ChatGPT identify themselves with a Client ID Metadata
// Document instead, and open registration would let anyone register an app called "Claude"
// that sends a user's sign-in to their own website. On only in local development and tests.
export function authPlugins(mcpResource: string, firstCompanyOf: FirstCompanyOf, companiesOf: CompaniesOf, allowOpenRegistration: boolean) {
	return [
		// Signs the access tokens (JWTs) and publishes the public keys to check them.
		jwt(),
		// Companies (tenants), their members and roles.
		organization({
			// Whoever creates a company is its admin. The roles this server uses are "admin" and "member".
			creatorRole: "admin",
		}),
		// The OAuth server for MCP: discovery metadata, sign-in, consent and tokens bound to /mcp.
		mcp({
			resource: mcpResource,
			loginPage: "/login",
			consentPage: "/consent",
			// The company the user is working in when they connect is fixed into the token here:
			// consentReferenceId picks it (the session's active company, or else the user's first
			// company), and customAccessTokenClaims copies it into the token as org_id.
			// Tools never take a company from the model.
			postLogin: {
				// Someone in two or more companies picks one here, after signing in.
				page: "/choose-company",
				// Should the user be sent to /choose-company first?
				//   one company  → no: there is nothing to choose
				//   2+ companies → yes, until they come BACK from the picker (isContinuation) with an
				//                  active company they really belong to. Checking membership here, not
				//                  trusting the request, is what stops both a forged choice and a loop:
				//                  a valid choice always moves on to consent.
				shouldRedirect: async ({ user, session, isContinuation }) => {
					const companies = await companiesOf(user.id);
					if (companies.length <= 1) return false;
					const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
					return !(isContinuation && active && companies.includes(active));
				},
				consentReferenceId: async ({ user, session }) => {
					// A brand-new account's session can start a moment before its company is created,
					// so fall back to the membership table instead of trusting that order.
					const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
					const orgId = active ?? (await firstCompanyOf(user.id));
					if (!orgId) throw new Error("This account has no company yet. Sign out and sign in again.");
					return orgId;
				},
			},
			customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
			// Dynamic Client Registration: see allowOpenRegistration above.
			allowDynamicClientRegistration: allowOpenRegistration,
			allowUnauthenticatedClientRegistration: allowOpenRegistration,
		}),
		// Client ID Metadata Documents: the preferred way for an app to say who it is.
		// Its client_id is a URL (e.g. https://chatgpt.com/oauth/client.json) that we fetch.
		cimd({
			fetchClientMetadataResource: fetchClientMetadata,
			metadataProfile: "mcp-2026-07-28",
		}),
	];
}
