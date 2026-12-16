// Shared by the test files: connecting a user the way Claude or ChatGPT does, calling /mcp, and
// opening the two test databases (shared and enterprise) as the owner or as stockroom_app.
import { exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import pg from "pg";
import { setTenant } from "../scripts/migrations.ts";
import { TEST_DATABASE_URL } from "./database-url.ts";

export const BASE = "http://localhost";
export const REDIRECT = "http://127.0.0.1:9999/callback";

// Since the 2026-07-28 spec there is no handshake: every request carries its own
// protocol version and client details in `_meta`.
export const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

export type JsonRpcResponse = {
	id: number;
	result?: {
		tools?: { name: string; annotations?: Record<string, boolean> }[];
		isError?: boolean;
		content?: { type: string; text: string }[];
		structuredContent?: any; // eslint-disable-line -- each tool returns a different shape; tests check fields directly
		resources?: { uri: string; name: string }[];
		contents?: { uri: string; text: string }[];
		prompts?: { name: string; arguments?: { name: string; required?: boolean }[] }[];
		messages?: { role: string; content: { type: string; text: string } }[];
	};
	error?: { code: number; message: string };
};

// Calls the Worker directly. A real request always has a Host header; the MCP handler checks it.
export function call(path: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	if (!headers.has("host")) headers.set("host", "localhost");
	return exports.default.fetch(`${BASE}${path}`, { redirect: "manual", ...init, headers });
}

export function base64url(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export type User = { token: string; userId: string; orgId: string };

// Connects a user the way Claude or ChatGPT does, through the full OAuth flow, and returns the token:
//   register the app → authorize (PKCE) → /login (sign up, or sign in) → [/choose-company] → /consent → token
// chooseCompany: for someone in 2+ companies, which company to pick on /choose-company.
export async function connect(email: string, name: string, opts: { signIn?: boolean; chooseCompany?: string } = {}): Promise<User> {
	const reg = await call("/api/auth/oauth2/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Vitest client",
			application_type: "native",
			redirect_uris: [REDIRECT],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		}),
	});
	expect(reg.status).toBe(201);
	const { client_id } = (await reg.json()) as { client_id: string };

	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
	const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
	const authorize = new URL(`${BASE}/api/auth/oauth2/authorize`);
	for (const [k, v] of Object.entries({
		response_type: "code",
		client_id,
		redirect_uri: REDIRECT,
		scope: "openid profile email offline_access",
		state: "s",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
	}))
		authorize.searchParams.set(k, v);
	const toLogin = (await (await call(authorize.pathname + authorize.search, { headers: { accept: "application/json" } })).json()) as { url: string };
	expect(new URL(toLogin.url, BASE).pathname).toBe("/login");

	// The login page's script sends the signed query back as oauth_query.
	const loginQuery = new URL(toLogin.url, BASE).search.slice(1);
	const loginRes = await call(opts.signIn ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json", origin: BASE },
		body: JSON.stringify({ email, password: "correct-horse-42", ...(opts.signIn ? {} : { name }), oauth_query: loginQuery }),
	});
	expect(loginRes.status).toBe(200);
	const cookie = loginRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
	let next = new URL(((await loginRes.json()) as { url: string }).url, BASE);

	if (next.pathname === "/choose-company") {
		// What the /choose-company page's script does: make the choice active, then continue.
		expect(opts.chooseCompany, "this user is in 2+ companies, so the test must say which to pick").toBeTruthy();
		const headers = { "content-type": "application/json", accept: "application/json", origin: BASE, cookie };
		const set = await call("/api/auth/organization/set-active", { method: "POST", headers, body: JSON.stringify({ organizationId: opts.chooseCompany }) });
		expect(set.status).toBe(200);
		const cont = await call("/api/auth/oauth2/continue", { method: "POST", headers, body: JSON.stringify({ postLogin: true, oauth_query: next.search.slice(1) }) });
		expect(cont.status).toBe(200);
		next = new URL(((await cont.json()) as { url: string }).url, BASE);
	}
	expect(next.pathname).toBe("/consent");

	const consent = await call("/api/auth/oauth2/consent", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json", origin: BASE, cookie },
		body: JSON.stringify({ accept: true, oauth_query: next.search.slice(1) }),
	});
	const { url } = (await consent.json()) as { url: string };
	const code = new URL(url).searchParams.get("code");
	expect(code).toBeTruthy();

	const tokenRes = await call("/api/auth/oauth2/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ grant_type: "authorization_code", code: code!, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: `${BASE}/mcp` }),
	});
	expect(tokenRes.status).toBe(200);
	const { access_token } = (await tokenRes.json()) as { access_token: string };
	const claims = JSON.parse(atob(access_token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { sub: string; org_id: string };
	return { token: access_token, userId: claims.sub, orgId: claims.org_id };
}

// A brand-new user, who gets their own company as its admin.
export const signUp = (email: string, name: string): Promise<User> => connect(email, name);

let nextId = 1;
export async function mcpRaw(user: User | null, method: string, params: Record<string, unknown>, token = user?.token): Promise<Response> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-method": method,
	};
	if (typeof params.name === "string") headers["mcp-name"] = params.name;
	if (typeof params.uri === "string") headers["mcp-name"] = params.uri;
	if (token) headers.authorization = `Bearer ${token}`;
	return call("/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: META } }) });
}
export async function mcp(user: User, method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
	const res = await mcpRaw(user, method, params);
	expect(res.status).toBe(200);
	return (await res.json()) as JsonRpcResponse;
}
export const tool = (user: User, name: string, args: Record<string, unknown> = {}) => mcp(user, "tools/call", { name, arguments: args });

// Opens a connection to the test Postgres from inside a test. The test database normally acts as
// stockroom_app (see test/global-setup.ts), exactly like the Worker.
export async function onTestDb<T>(fn: (db: pg.Client) => Promise<T>, url = TEST_DATABASE_URL): Promise<T> {
	const db = new pg.Client({ connectionString: url });
	db.on("error", () => {});
	await db.connect();
	try {
		return await fn(db);
	} finally {
		await db.end();
	}
}

// As the OWNER (a superuser here, so it bypasses row-level security, like neondb_owner on Neon):
// for setting up data, and for the query check that must see past row-level security.
// It always switches back to stockroom_app, because the session is shared with the Worker.
export function asOwner<T>(fn: (db: pg.Client) => Promise<T>, url = TEST_DATABASE_URL): Promise<T> {
	return onTestDb(async (db) => {
		await db.query("RESET ROLE");
		try {
			return await fn(db);
		} finally {
			await db.query("SET ROLE stockroom_app");
		}
	}, url);
}

// As stockroom_app with a company set for one transaction, exactly what forTenant does
// (orgId null = no company set). The transaction is always rolled back: nothing is kept.
export function asApp<T>(orgId: string | null, fn: (db: pg.Client) => Promise<T>, url = TEST_DATABASE_URL): Promise<T> {
	return onTestDb(async (db) => {
		await db.query("BEGIN");
		try {
			if (orgId) await setTenant(db, orgId);
			return await fn(db);
		} finally {
			await db.query("ROLLBACK");
		}
	}, url);
}

