// These tests run inside the real Workers runtime (Cloudflare's Vitest plugin), with a local,
// simulated D1 database and a real local Postgres (PGlite) for the sales data. Each test user signs in the way Claude or ChatGPT does:
// register the app → authorize (PKCE) → sign up on /login → Allow on /consent → token → /mcp.
import { exports, env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import pg from "pg";
import { copyDemoData } from "../scripts/migrations.ts";
import { fetchClientMetadata } from "../src/client-metadata.ts";
import { TEST_DATABASE_URL } from "./database-url.ts";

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

	it("slows down password guessing per caller: a 6th wrong sign-in within a minute is refused with 429", async () => {
		const tryWrongPassword = (ip = "203.0.113.7") =>
			call("/api/auth/sign-in/email", {
				method: "POST",
				headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
				body: JSON.stringify({ email: "alice@example.com", password: "not-alices-password" }),
			});
		for (let i = 0; i < 5; i++) expect((await tryWrongPassword()).status).toBe(401);
		expect((await tryWrongPassword()).status).toBe(429);
		// The count is per caller: someone at another IP address is not blocked by those guesses.
		expect((await tryWrongPassword("198.51.100.9")).status).toBe(401);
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

// Opens a connection to the test Postgres from inside a test, to set up each company's data.
async function onTestDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
	const db = new pg.Client({ connectionString: TEST_DATABASE_URL });
	db.on("error", () => {});
	await db.connect();
	try {
		return await fn(db);
	} finally {
		await db.end();
	}
}

// Alice's company gets the demo sales. Bob's company gets one customer of its own, so the
// isolation tests can check that neither ever sees the other's rows.
await onTestDb(async (db) => {
	await copyDemoData(db, alice.orgId);
	await db.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Bob Only Category')", [bob.orgId]);
	await db.query("INSERT INTO products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, 'Bob Only Product', 99)", [bob.orgId]);
	await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Bob Only Customer', 'only@bob.example', 'Bobtown')", [bob.orgId]);
	await db.query("INSERT INTO orders (org_id, order_id, order_ref, customer_id, order_date) VALUES ($1, 1, 'BOB-1', 1, '2026-03-01')", [bob.orgId]);
	await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 7, 99)", [bob.orgId]);
});

describe("sales tools, per company", () => {
	it("lists the four read-only tools", async () => {
		const res = await mcp(alice, "tools/list", {});
		const tools = Object.fromEntries((res.result?.tools ?? []).map((t) => [t.name, t.annotations]));
		expect(Object.keys(tools).sort()).toEqual(["answer_business_question", "compare_designs", "describe_schema", "list_company_members"]);
		for (const annotations of Object.values(tools)) expect(annotations?.readOnlyHint).toBe(true);
	});

	it("describes the normalized tables with the company in every key", async () => {
		const res = await tool(alice, "describe_schema");
		const tables = res.result?.structuredContent.tables as { table: string; primaryKey: string[]; foreignKeys: { columns: string[] }[] }[];
		expect(tables.map((t) => t.table).sort()).toEqual(["categories", "customers", "order_items", "orders", "products"]);
		for (const t of tables) {
			expect(t.primaryKey[0]).toBe("org_id");
			for (const fk of t.foreignKeys) expect(fk.columns).toContain("org_id");
		}
	});

	it("answers all ten business questions from fixed queries", async () => {
		for (const question of ["monthly_revenue", "top_products", "top_products_by_units", "best_customers", "revenue_by_category", "revenue_by_city", "average_order_value", "repeat_customers", "quiet_customers", "price_changes"]) {
			const res = await tool(alice, "answer_business_question", { question, limit: 5 });
			expect(res.result?.isError, question).toBeFalsy();
			expect(res.result?.structuredContent.rows.length, question).toBeGreaterThan(0);
		}
		const months = await tool(alice, "answer_business_question", { question: "monthly_revenue", limit: 50 });
		expect(months.result?.structuredContent.rows).toHaveLength(12);
	});

	it("refuses a question that isn't on the list (the model can't send SQL)", async () => {
		const res = await tool(alice, "answer_business_question", { question: "SELECT * FROM customers" });
		expect(res.result?.isError === true || res.error !== undefined).toBe(true);
	});

	it("shows the anomalies the flat spreadsheet causes", async () => {
		const cities = await tool(alice, "compare_designs", { question: "customer_cities" });
		expect(cities.result?.structuredContent.anomalies.join(" ")).toContain("Karachi Foods");
		// The real counts, so the model doesn't have to guess them.
		expect(cities.result?.structuredContent.anomalies.join(" ")).toMatch(/Karachi \(\d+ rows\), Lahore \(\d+ rows\)/);
		expect(cities.result?.structuredContent.normalized.find((r: { customer: string }) => r.customer === "Karachi Foods").city).toBe("Karachi");
		const categories = await tool(alice, "compare_designs", { question: "category_names" });
		expect(categories.result?.structuredContent.flat.map((r: { category: string }) => r.category)).toContain("Groceries");
		expect(categories.result?.structuredContent.normalized).toHaveLength(5);
		const revenue = await tool(alice, "compare_designs", { question: "revenue_by_city" });
		expect(revenue.result?.structuredContent.anomalies.join(" ")).toContain("1NF");
	});

	it("never shows one company's sales to another company", async () => {
		const alices = JSON.stringify((await tool(alice, "answer_business_question", { question: "best_customers", limit: 50 })).result?.structuredContent);
		expect(alices).toContain("Karachi Foods");
		expect(alices).not.toContain("Bob Only");
		const bobs = (await tool(bob, "answer_business_question", { question: "best_customers", limit: 50 })).result?.structuredContent.rows;
		expect(bobs).toEqual([expect.objectContaining({ customer: "Bob Only Customer" })]);
		const bobsCompare = JSON.stringify((await tool(bob, "compare_designs", { question: "customer_cities" })).result?.structuredContent);
		expect(bobsCompare).not.toContain("Karachi Foods");
	});

	it("keeps the price at the time of sale on each order line (the copy on purpose)", async () => {
		const res = await tool(alice, "answer_business_question", { question: "price_changes", limit: 50 });
		const rice = res.result?.structuredContent.rows.find((r: { product: string }) => r.product === "Basmati Rice 5kg");
		expect(rice).toEqual(expect.objectContaining({ lowest_sale_price: 1800, highest_sale_price: 1950, list_price_now: 1950 }));
	});

	it("enforces the design with constraints, not just with code", async () => {
		await onTestDb(async (db) => {
			// A line pointing at another company's order is refused by the composite foreign key.
			await expect(db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, 1)", ["no-such-company"])).rejects.toThrow(/foreign key/);
			await expect(db.query("UPDATE order_items SET quantity = 0 WHERE org_id = $1", [bob.orgId])).rejects.toThrow(/check constraint/);
			await expect(db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 2, 'Dup', 'only@bob.example', 'X')", [bob.orgId])).rejects.toThrow(/unique|duplicate/);
		});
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
		expect((await tool(carol, "describe_schema")).result?.isError).toBeFalsy();
	});

	it("refuses everything once a user is removed from the company", async () => {
		const dan = await signUp("dan@example.com", "Dan");
		await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(dan.userId).run();
		const res = await mcpRaw(dan, "tools/call", { name: "describe_schema", arguments: {} });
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
