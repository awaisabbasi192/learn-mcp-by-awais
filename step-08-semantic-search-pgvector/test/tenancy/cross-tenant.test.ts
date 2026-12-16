// The cross-tenant suite: one company tries every way we know to reach another company's data,
// and every attempt must fail. A leak here fails the step outright.
//
//   Ann  → "Ann's company"  SHARED tier      data in the shared database, kept apart by row-level security
//   Eve  → "Eve's company"  ENTERPRISE tier  data in its own dedicated database
//   Dave → his own company, then ALSO invited into Ann's (switching company, removal)
//
// Each company has one marker customer that exists nowhere else, so a leak is easy to spot.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { copyDemoData } from "../../scripts/migrations.ts";
import { TEST_ENTERPRISE_DATABASE_URL } from "../database-url.ts";
import { asApp, asOwner, call, connect, mcpRaw, signUp, tool, type User } from "../helpers.ts";

const ann = await signUp("ann@shared.example", "Ann");
const eve = await signUp("eve@enterprise.example", "Eve");
const dave = await signUp("dave@both.example", "Dave");

const ANN_MARKER = "Ann Only Customer";
const EVE_MARKER = "Eve Only Customer";

// Ann's data goes in the shared database.
await asOwner(async (db) => {
	await copyDemoData(db, ann.orgId);
	await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 9001, $2, 'ann@cust.example', 'Annville')", [ann.orgId, ANN_MARKER]);
	// Eve's company is enterprise: the router's map (in the shared database) sends it to its own database.
	await db.query("SELECT set_config('app.tenant_id', $1, false)", [eve.orgId]);
	await db.query("INSERT INTO tenants (org_id, tier, database) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [eve.orgId]);
	await db.query("SELECT set_config('app.tenant_id', '', false)");
});
// Eve's data goes ONLY in the enterprise database.
await asOwner(async (db) => {
	await copyDemoData(db, eve.orgId);
	await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 9001, $2, 'eve@cust.example', 'Eveton')", [eve.orgId, EVE_MARKER]);
}, TEST_ENTERPRISE_DATABASE_URL);

const text = (res: Awaited<ReturnType<typeof tool>>) => JSON.stringify(res.result ?? res.error);

// One order for each marker customer, made through create_order: a write through the tenant router,
// on the shared database for Ann and on the dedicated one for Eve.
for (const [user, customer] of [[ann, ANN_MARKER], [eve, EVE_MARKER]] as const) {
	const res = await tool(user, "create_order", { customer, items: [{ product: "Basmati Rice 5kg", quantity: 2 }], order_date: "2026-12-01" });
	expect(res.result?.isError, text(res)).toBeFalsy();
}

// Every way a user can ask about customers or orders. None of them may show another company's marker.
async function everythingVisibleTo(user: User): Promise<string> {
	// One after another: the test Postgres takes one connection at a time.
	const answers = [
		await tool(user, "answer_business_question", { question: "best_customers", limit: 50 }),
		await tool(user, "list_orders", { customer: "Only", limit: 25 }),
		await tool(user, "get_sales_summary", { by: "customer", limit: 50 }),
	];
	return answers.map(text).join("\n");
}

describe("the tenant router", () => {
	it("sends the enterprise company to its own database, and the shared one to the shared database", async () => {
		expect(await everythingVisibleTo(eve)).toContain(EVE_MARKER);
		expect(await everythingVisibleTo(ann)).toContain(ANN_MARKER);
		// Eve's rows don't exist in the shared database at all, and Ann's don't exist in Eve's.
		const evesInShared = await asOwner(async (db) => (await db.query("SELECT count(*)::int AS n FROM customers WHERE org_id = $1", [eve.orgId])).rows[0].n);
		const annsInEnterprise = await asOwner(
			async (db) => (await db.query("SELECT count(*)::int AS n FROM customers WHERE org_id = $1", [ann.orgId])).rows[0].n,
			TEST_ENTERPRISE_DATABASE_URL,
		);
		expect(evesInShared).toBe(0);
		expect(annsInEnterprise).toBe(0);
	});

	it("gives the tools the same answers whichever tier they run on", async () => {
		// The same demo data in both databases → the same answer. The tools never know the tier.
		const annTop = (await tool(ann, "answer_business_question", { question: "monthly_revenue", limit: 50 })).result?.structuredContent;
		const eveTop = (await tool(eve, "answer_business_question", { question: "monthly_revenue", limit: 50 })).result?.structuredContent;
		expect(eveTop).toEqual(annTop);
	});
});

describe("attacks between a shared and a dedicated company", () => {
	it("never shows one company's customers to the other, through any tool", async () => {
		expect(await everythingVisibleTo(ann)).not.toContain(EVE_MARKER);
		expect(await everythingVisibleTo(eve)).not.toContain(ANN_MARKER);
	});

	it("treats another company's customer name like one that doesn't exist (guessing)", async () => {
		const guess = await tool(ann, "create_order", { customer: EVE_MARKER, items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
		const madeUp = await tool(ann, "create_order", { customer: "Nobody Anywhere", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
		expect(guess.result?.isError).toBe(true);
		// The same answer for "someone else's" and "doesn't exist": the error leaks nothing.
		expect(guess.result?.content?.[0]?.text.replace(EVE_MARKER, "X")).toBe(madeUp.result?.content?.[0]?.text.replace("Nobody Anywhere", "X"));
	});

	it("ignores a company ID the model slips into a tool's arguments", async () => {
		for (const field of ["org_id", "orgId", "company", "tenant"]) {
			const res = await tool(ann, "list_orders", { customer: "Only", limit: 25, [field]: eve.orgId });
			expect(text(res), field).not.toContain(EVE_MARKER);
		}
		const settings = await tool(ann, "update_company_settings", { currency: "USD", org_id: eve.orgId });
		expect(settings.result?.isError).toBeFalsy();
		// Ann's own company changed; Eve's did not.
		expect((await tool(eve, "get_company_settings")).result?.structuredContent.currency).toBe("PKR");
		expect((await tool(ann, "get_company_settings")).result?.structuredContent.currency).toBe("USD");
	});

	it("keeps each company's settings cache under its own key", async () => {
		await tool(ann, "get_company_settings"); // fills the cache
		await tool(eve, "get_company_settings");
		const keys = (await env.SETTINGS_CACHE.list()).keys.map((k) => k.name);
		expect(keys).toEqual(expect.arrayContaining([`org:${ann.orgId}:settings`, `org:${eve.orgId}:settings`]));
		for (const key of keys) expect(key).toMatch(/^org:[A-Za-z0-9_-]+:/);
		// A poisoned entry under Eve's key can only ever reach Eve: Ann reads her own key.
		await env.SETTINGS_CACHE.put(`org:${eve.orgId}:settings`, JSON.stringify({ currency: "EUR", fiscalYearStart: 1, salesThreshold: 5 }));
		expect((await tool(ann, "get_company_settings")).result?.structuredContent.currency).toBe("USD");
	});

	it("clears the cache when the settings change, so the next read sees the new values", async () => {
		await tool(ann, "get_company_settings");
		await tool(ann, "update_company_settings", { fiscal_year_start: 1, sales_threshold: 2500 });
		expect(await env.SETTINGS_CACHE.get(`org:${ann.orgId}:settings`)).toBeNull();
		expect((await tool(ann, "get_company_settings")).result?.structuredContent).toEqual({ currency: "USD", fiscalYearStart: 1, salesThreshold: 2500 });
	});

	it("still keeps companies apart when a query forgets its WHERE clause (row-level security)", async () => {
		for (const table of ["customers", "orders", "company_settings", "tenants"]) {
			const orgs = await asApp(ann.orgId, async (db) => (await db.query(`SELECT DISTINCT org_id FROM ${table}`)).rows.map((r) => r.org_id));
			expect(orgs.filter((o) => o !== ann.orgId), table).toEqual([]);
		}
		// The dedicated database has the same guard: with no company set, it shows nothing.
		const unset = await asApp(null, async (db) => (await db.query("SELECT count(*)::int AS n FROM customers")).rows[0].n, TEST_ENTERPRISE_DATABASE_URL);
		expect(unset).toBe(0);
	});

	it("doesn't let a shared company change its own tier", async () => {
		await expect(
			asApp(ann.orgId, (db) => db.query("INSERT INTO tenants (org_id, tier, database) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [ann.orgId])),
		).rejects.toThrow(/permission denied/);
	});
});

describe("company membership: switching, admin rights and removal", () => {
	// Ann invites Dave; Dave accepts with his own signed-in session.
	async function invite(admin: User, email: string, role = "member") {
		const res = await tool(admin, "invite_member", { email, role });
		expect(res.result?.isError, text(res)).toBeFalsy();
		return new URL(res.result?.structuredContent.link).searchParams.get("id")!;
	}
	async function signedInCookie(email: string): Promise<string> {
		const res = await call("/api/auth/sign-in/email", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json", origin: "http://localhost" },
			body: JSON.stringify({ email, password: "correct-horse-42" }),
		});
		expect(res.status).toBe(200);
		return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
	}
	const accept = (cookie: string, invitationId: string) =>
		call("/api/auth/organization/accept-invitation", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json", origin: "http://localhost", cookie },
			body: JSON.stringify({ invitationId }),
		});

	let daveInAnns: User;

	it("only lets the invited email accept an invitation", async () => {
		const id = await invite(ann, "dave@both.example");
		// Eve is signed in, but she isn't dave@both.example: refused.
		expect((await accept(await signedInCookie("eve@enterprise.example"), id)).status).toBe(403);
		expect((await accept(await signedInCookie("dave@both.example"), id)).status).toBe(200);
	});

	it("asks someone in two companies which one to connect to, and the token speaks for that one only", async () => {
		daveInAnns = await connect("dave@both.example", "Dave", { signIn: true, chooseCompany: ann.orgId });
		expect(daveInAnns.orgId).toBe(ann.orgId);
		const mine = await tool(daveInAnns, "list_my_companies");
		expect(mine.result?.structuredContent.companies).toHaveLength(2);
		expect(mine.result?.structuredContent.current).toBe(ann.orgId);
		expect(mine.result?.content?.[0]?.text).toContain("reconnect");
		// Dave's FIRST connection still speaks for his own company: no tool switched it.
		expect((await tool(dave, "list_my_companies")).result?.structuredContent.current).toBe(dave.orgId);
		// In Ann's company he sees Ann's data, as a member.
		expect(await everythingVisibleTo(daveInAnns)).toContain(ANN_MARKER);
	});

	it("refuses to pick a company the user doesn't belong to on the company picker", async () => {
		const cookie = await signedInCookie("dave@both.example");
		const res = await call("/api/auth/organization/set-active", {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json", origin: "http://localhost", cookie },
			body: JSON.stringify({ organizationId: eve.orgId }),
		});
		expect(res.status).toBe(403);
	});

	it("keeps admin tools for admins: a member gets a 403 message", async () => {
		for (const [name, args] of [
			["update_company_settings", { currency: "AED" }],
			["invite_member", { email: "x@y.example" }],
			["remove_member", { email: "ann@shared.example" }],
			["list_company_members", {}],
		] as const) {
			const res = await tool(daveInAnns, name, args);
			expect(res.result?.isError, name).toBe(true);
			expect(res.result?.content?.[0]?.text, name).toContain("403");
		}
	});

	it("doesn't let an admin remove themselves, or someone from another company", async () => {
		expect((await tool(ann, "remove_member", { email: "ann@shared.example" })).result?.content?.[0]?.text).toContain("can't remove yourself");
		// Eve is in no company of Ann's: "no member with that email", and Eve keeps her access.
		expect((await tool(ann, "remove_member", { email: "eve@enterprise.example" })).result?.isError).toBe(true);
		expect((await tool(eve, "get_company_settings")).result?.isError).toBeFalsy();
	});

	it("blocks a removed member on their very next call, with the same token", async () => {
		const removed = await tool(ann, "remove_member", { email: "dave@both.example" });
		expect(removed.result?.isError, text(removed)).toBeFalsy();
		const res = await mcpRaw(daveInAnns, "tools/call", { name: "list_orders", arguments: {} });
		expect(res.status).toBe(403);
		expect(await res.text()).toContain("no longer a member");
		// His other company is untouched.
		expect((await tool(dave, "get_company_settings")).result?.isError).toBeFalsy();
	});
});
