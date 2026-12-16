// These tests run inside the real Workers runtime (Cloudflare's Vitest plugin), with a local,
// simulated KV namespace and D1 database. Each test user signs in the way Claude or ChatGPT does:
// register the app → authorize (PKCE) → sign up on /login → Allow on /consent → token → /mcp.
import { exports, env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { fetchClientMetadata } from "../src/client-metadata.ts";

const BASE = "http://localhost";
const REDIRECT = "http://127.0.0.1:9999/callback";

// Since the 2026-07-28 spec there is no handshake: every request carries its own
// protocol version and client details in `_meta`.
const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

type JsonRpcResponse = {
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
function call(path: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	if (!headers.has("host")) headers.set("host", "localhost");
	return exports.default.fetch(`${BASE}${path}`, { redirect: "manual", ...init, headers });
}

function base64url(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

type User = { token: string; userId: string; orgId: string };

// Signs a new user up through the full OAuth flow and returns their access token.
async function signUp(email: string, name: string): Promise<User> {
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
	const signUpRes = await call("/api/auth/sign-up/email", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json", origin: BASE },
		body: JSON.stringify({ email, password: "correct-horse-42", name, oauth_query: new URL(toLogin.url, BASE).search.slice(1) }),
	});
	expect(signUpRes.status).toBe(200);
	const cookie = signUpRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
	const toConsent = (await signUpRes.json()) as { url: string };
	expect(new URL(toConsent.url, BASE).pathname).toBe("/consent");

	const consent = await call("/api/auth/oauth2/consent", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json", origin: BASE, cookie },
		body: JSON.stringify({ accept: true, oauth_query: new URL(toConsent.url, BASE).search.slice(1) }),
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

let nextId = 1;
async function mcpRaw(user: User | null, method: string, params: Record<string, unknown>, token = user?.token): Promise<Response> {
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
async function mcp(user: User, method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
	const res = await mcpRaw(user, method, params);
	expect(res.status).toBe(200);
	return (await res.json()) as JsonRpcResponse;
}
const tool = (user: User, name: string, args: Record<string, unknown> = {}) => mcp(user, "tools/call", { name, arguments: args });

// A few users, signed in once and shared by the tests below.
const alice = await signUp("alice@example.com", "Alice");
const bob = await signUp("bob@example.com", "Bob");

describe("the lock on /mcp", () => {
	it("answers 401 without a token, pointing clients at the sign-in discovery document", async () => {
		const res = await mcpRaw(null, "tools/list", {});
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
	});

	it("accepts calls from Claude's and ChatGPT's web apps and refuses other websites", async () => {
		const from = (origin: string) =>
			call("/mcp", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-protocol-version": "2026-07-28",
					"mcp-method": "tools/list",
					authorization: `Bearer ${alice.token}`,
					origin,
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: { _meta: META } }),
			});
		expect((await from("https://claude.ai")).status).toBe(200);
		expect((await from("https://chatgpt.com")).status).toBe(200);
		expect((await from("https://evil.example")).status).toBe(403);
	});

	it("slows down password guessing: a 6th wrong sign-in within a minute is refused with 429", async () => {
		const tryWrongPassword = () =>
			call("/api/auth/sign-in/email", {
				method: "POST",
				headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "203.0.113.7" },
				body: JSON.stringify({ email: "alice@example.com", password: "not-alices-password" }),
			});
		for (let i = 0; i < 5; i++) expect((await tryWrongPassword()).status).toBe(401);
		expect((await tryWrongPassword()).status).toBe(429);
	});

	it("refuses a token whose signature was changed", async () => {
		const res = await mcpRaw(alice, "tools/list", {}, alice.token.slice(0, -4) + "AAAA");
		expect(res.status).toBe(401);
	});

	it("publishes where to sign in, with PKCE and Client ID Metadata Documents", async () => {
		const prm = (await (await call("/.well-known/oauth-protected-resource/mcp")).json()) as { resource: string; authorization_servers: string[] };
		expect(prm.resource).toBe(`${BASE}/mcp`);
		const as = (await (await call("/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
		expect(as.issuer).toBe(`${BASE}/api/auth`);
		expect(as.client_id_metadata_document_supported).toBe(true);
		expect(as.code_challenge_methods_supported).toContain("S256");
	});

	it("issues tokens for this server's /mcp only, carrying the user's company", () => {
		const claims = JSON.parse(atob(alice.token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { aud: string | string[] };
		expect([claims.aud].flat()).toContain(`${BASE}/mcp`);
		expect(alice.orgId).toBeTruthy();
		expect(alice.orgId).not.toBe(bob.orgId);
	});
});

describe("notes tools, per user", () => {
	it("lists the five tools with the right annotations", async () => {
		const res = await mcp(alice, "tools/list", {});
		const tools = Object.fromEntries((res.result?.tools ?? []).map((t) => [t.name, t.annotations]));
		expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
		expect(tools.list_notes?.readOnlyHint).toBe(true);
		expect(tools.delete_note?.destructiveHint).toBe(true);
		expect(tools.list_company_members?.readOnlyHint).toBe(true);
	});

	it("saves a note under the caller's company and user in KV", async () => {
		const res = await tool(alice, "create_note", { title: "Price list for Karachi Foods", body: "Send by Friday", customer: "Karachi Foods", tags: ["urgent", "urgent"] });
		const note = res.result?.structuredContent.note;
		expect(note.tags).toEqual(["urgent"]);
		const stored = await env.NOTES.get(`org:${alice.orgId}:user:${alice.userId}:note:${note.id}`);
		expect(stored).not.toBeNull();
		const read = await tool(alice, "get_note", { id: note.id });
		expect(read.result?.structuredContent.note.body).toBe("Send by Friday");
	});

	it("never lets one user read, list or delete another user's note", async () => {
		const secret = (await tool(alice, "create_note", { title: "Alice's secret", body: "Private" })).result?.structuredContent.note;
		const read = await tool(bob, "get_note", { id: secret.id });
		expect(read.result?.isError).toBe(true);
		const del = await tool(bob, "delete_note", { id: secret.id });
		expect(del.result?.isError).toBe(true);
		const bobsList = await tool(bob, "list_notes");
		expect(JSON.stringify(bobsList.result?.structuredContent)).not.toContain(secret.id);
		const resource = await mcp(bob, "resources/read", { uri: `note://${secret.id}` });
		expect(resource.error?.code).toBe(-32602);
		// Still there for Alice.
		expect((await tool(alice, "get_note", { id: secret.id })).result?.isError).toBeFalsy();
	});

	it("filters by tag and refuses a badly formed tag", async () => {
		const tagged = await tool(alice, "list_notes", { tag: "urgent" });
		expect(tagged.result?.structuredContent.notes.every((n: { tags?: string[] }) => n.tags?.includes("urgent"))).toBe(true);
		const bad = await tool(alice, "create_note", { title: "x", body: "y", tags: ["not a tag!"] });
		expect(bad.result?.isError === true || bad.error !== undefined).toBe(true);
	});

	it("offers each user's own notes as resources, and the summarize_notes prompt", async () => {
		const list = await mcp(bob, "resources/list", {});
		expect(list.result?.resources?.length).toBe(0);
		const mine = await mcp(alice, "resources/list", {});
		expect(mine.result?.resources?.length).toBeGreaterThan(0);
		const prompt = await mcp(alice, "prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } });
		expect(prompt.result?.messages?.[0]?.content.text).toContain('Call list_notes with tag "urgent"');
	});
});

describe("roles, checked on every call", () => {
	it("lets an admin list the company's members", async () => {
		const res = await tool(alice, "list_company_members");
		expect(res.result?.isError).toBeFalsy();
		expect(res.result?.structuredContent.members).toEqual([expect.objectContaining({ email: "alice@example.com", role: "admin" })]);
	});

	it("refuses the admin tool as soon as a user is demoted to member", async () => {
		const carol = await signUp("carol@example.com", "Carol");
		expect((await tool(carol, "list_company_members")).result?.isError).toBeFalsy();
		await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`).bind(carol.userId).run();
		// Same token as before: the role is read from the database, not from the token.
		const res = await tool(carol, "list_company_members");
		expect(res.result?.isError).toBe(true);
		expect(res.result?.content?.[0]?.text).toContain("Only company admins");
		// Members keep their normal tools.
		expect((await tool(carol, "list_notes")).result?.isError).toBeFalsy();
	});

	it("refuses everything once a user is removed from the company", async () => {
		const dan = await signUp("dan@example.com", "Dan");
		await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(dan.userId).run();
		const res = await mcpRaw(dan, "tools/call", { name: "list_notes", arguments: {} });
		expect(res.status).toBe(403);
	});
});

describe("fetching an app's Client ID Metadata Document safely", () => {
	const ok = () => Promise.resolve(new Response('{"client_name":"x"}', { status: 200 }));
	const status = (s: number) => () => Promise.resolve(new Response(null, { status: s, headers: { location: "https://evil.example/" } }));

	it("fetches from an allowed AI app host", async () => {
		const res = await fetchClientMetadata("https://chatgpt.com/oauth/client.json", {}, ok);
		expect(res.status).toBe(200);
	});

	it("refuses other hosts and plain http, without fetching", async () => {
		let fetched = false;
		const spy = () => {
			fetched = true;
			return ok();
		};
		await expect(fetchClientMetadata("https://evil.example/client.json", {}, spy)).rejects.toThrow(/not an allowed/);
		await expect(fetchClientMetadata("http://chatgpt.com/oauth/client.json", {}, spy)).rejects.toThrow(/not an allowed/);
		expect(fetched).toBe(false);
	});

	for (const code of [301, 302, 303, 307, 308]) {
		it(`refuses to follow a ${code} redirect`, async () => {
			await expect(fetchClientMetadata("https://chatgpt.com/oauth/client.json", {}, status(code))).rejects.toThrow(/redirect/);
		});
	}

	it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
		const res = await fetchClientMetadata("https://chatgpt.com/oauth/client.json", { headers: { "if-none-match": '"v1"' } }, status(304));
		expect(res.status).toBe(304);
	});
});
