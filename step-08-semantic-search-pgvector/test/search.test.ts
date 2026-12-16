/// <reference types="vite-plus/client" />
// Search by meaning: the question set (CI's retrieval check), then the three tools, through /mcp,
// for a shared company (Ann, standard policies) and an enterprise company (Eve, strict policies,
// its own database). Embeddings come from the deterministic test embedder (EMBEDDER=test).
import { describe, expect, it } from "vite-plus/test";
import { THRESHOLDS, testEmbed, toVectorLiteral } from "../src/embedding-core.ts";
import baseline from "../evals/baseline.json";
import questionSet from "../evals/retrieval.json";
import { type Question, passagesFrom, scoreQuestionSet } from "../evals/run.ts";
import { copyDemoData } from "../scripts/migrations.ts";
import { TEST_ENTERPRISE_DATABASE_URL } from "./database-url.ts";
import { asApp, asOwner, signUp, tool } from "./helpers.ts";

// The policy files, read at build time by Vite (the Workers test runtime has no file system).
const policyFiles = import.meta.glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const policies = (set: string) => Object.fromEntries(Object.entries(policyFiles).filter(([p]) => p.includes(`/${set}/`)));

describe("the question set (CI fails if retrieval gets worse)", () => {
	it("finds the expected rule in the top three, and abstains off-topic, at least as well as the baseline", async () => {
		const score = await scoreQuestionSet(questionSet.questions as Question[], passagesFrom(policyFiles), async (t) => testEmbed(t), THRESHOLDS.test.policy);
		expect(score.answerable).toBe(10);
		expect(score.offTopic).toBe(2);
		expect(score.found, JSON.stringify(score.details, null, 1)).toBeGreaterThanOrEqual(baseline.test.found);
		expect(score.abstained).toBeGreaterThanOrEqual(baseline.test.abstained);
	});
});

const ann = await signUp("ann@search.example", "Ann");
const eve = await signUp("eve@search.example", "Eve");

// Ann: shared tier, demo data in the shared database. Eve: enterprise, her own database.
await asOwner(async (db) => {
	await copyDemoData(db, ann.orgId);
	await db.query("SELECT set_config('app.tenant_id', $1, false)", [eve.orgId]);
	await db.query("INSERT INTO tenants (org_id, tier, database) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [eve.orgId]);
	await db.query("SELECT set_config('app.tenant_id', '', false)");
});
await asOwner((db) => copyDemoData(db, eve.orgId), TEST_ENTERPRISE_DATABASE_URL);

// Product description embeddings, as npm run embed makes them (here with the test embedder).
async function embedProducts(orgId: string, url?: string) {
	await asOwner(async (db) => {
		const { rows } = await db.query("SELECT product_id, description FROM products WHERE org_id = $1", [orgId]);
		const vectors = testEmbed(rows.map((r) => r.description));
		for (const [i, r] of rows.entries()) {
			await db.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [orgId, r.product_id, toVectorLiteral(vectors[i]!)]);
		}
	}, url);
}
await embedProducts(ann.orgId);
await embedProducts(eve.orgId, TEST_ENTERPRISE_DATABASE_URL);

// The policies are loaded through the admin tool itself: each company gets its own set.
for (const [user, set] of [[ann, "standard"], [eve, "strict"]] as const) {
	for (const [path, text] of Object.entries(policies(set))) {
		const id = path.split("/").pop()!.replace(/\.md$/, "");
		const res = await tool(user, "add_policy_document", { document_id: id, text });
		expect(res.result?.isError, JSON.stringify(res.result)).toBeFalsy();
	}
}

const search = (user: typeof ann, question: string) => tool(user, "search_sales_policy", { question });

describe("search_sales_policy", () => {
	it("answers with cited rules: document, line and similarity", async () => {
		const res = await search(ann, "How long does a customer have to send unopened goods back?");
		const top = res.result?.structuredContent.passages[0];
		expect(res.result?.structuredContent.abstained).toBe(false);
		expect(top).toEqual(expect.objectContaining({ document: "returns", line: 1, title: "Returns policy" }));
		expect(top.similarity).toBeGreaterThan(THRESHOLDS.test.policy);
		expect(res.result?.content?.[0]?.text).toContain("(returns, line 1");
	});

	it("abstains when the policies don't cover the question", async () => {
		const res = await search(ann, "What is the capital of France?");
		expect(res.result?.structuredContent).toEqual(expect.objectContaining({ passages: [], abstained: true }));
		expect(res.result?.content?.[0]?.text).toContain("ABSTAINED");
	});

	it("gives each company its own rule for the same question", async () => {
		const q = "Can I give a customer 8% off without asking anyone?";
		const annRule = (await search(ann, q)).result?.structuredContent.passages[0];
		const eveRule = (await search(eve, q)).result?.structuredContent.passages[0];
		expect(annRule.content).toContain("10%");
		expect(eveRule.content).toContain("5%");
	});

	it("never returns another company's passage (shared ↔ enterprise, and under row-level security)", async () => {
		// Strict-only wording asked by Ann, and standard-only wording asked by Eve.
		for (const [user, foreign] of [[ann, "regional director"], [eve, "sales manager"]] as const) {
			for (const q of ["Who approves a bigger discount?", "regional director approval", "sales manager approval"]) {
				expect(JSON.stringify((await search(user, q)).result), q).not.toContain(foreign);
			}
		}
		// With the WHERE clause gone, row-level security still shows Ann only her own passages.
		const orgs = await asApp(ann.orgId, async (db) => (await db.query("SELECT DISTINCT org_id FROM policy_passages")).rows.map((r) => r.org_id));
		expect(orgs).toEqual([ann.orgId]);
		// Eve's passages are in her own database only.
		const evesInShared = await asOwner(async (db) => (await db.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1", [eve.orgId])).rows[0].n);
		expect(evesInShared).toBe(0);
	});

	it("ignores a company ID slipped into the arguments", async () => {
		const res = await tool(ann, "search_sales_policy", { question: "Who approves a bigger discount?", org_id: eve.orgId });
		expect(JSON.stringify(res.result)).not.toContain("regional director");
	});
});

describe("find_products", () => {
	it("finds products by what they are for", async () => {
		const res = await tool(ann, "find_products", { looking_for: "washing powder for stains on clothes" });
		expect(res.result?.structuredContent.products[0].product).toBe("Laundry Powder 2kg");
	});

	it("returns nothing for something the catalogue doesn't have", async () => {
		const res = await tool(eve, "find_products", { looking_for: "vaccine refrigerator" });
		expect(res.result?.structuredContent.products).toEqual([]);
	});
});

describe("add_policy_document", () => {
	it("replaces the whole previous version of a document", async () => {
		await tool(ann, "add_policy_document", { document_id: "delivery", text: "Delivery policy\n1. Orders above PKR 10,000 are delivered free.\n2. Delivery takes two working days." });
		await tool(ann, "add_policy_document", { document_id: "delivery", text: "Delivery policy\n1. All orders are delivered free within the city." });
		const lines = await asApp(ann.orgId, async (db) => (await db.query("SELECT line, content FROM policy_passages WHERE document_id = 'delivery'")).rows);
		expect(lines).toEqual([{ line: 1, content: "All orders are delivered free within the city." }]);
	});

	it("refuses members, and documents with no numbered rules", async () => {
		const bad = await tool(ann, "add_policy_document", { document_id: "notes", text: "Just some text without rules." });
		expect(bad.result?.content?.[0]?.text).toContain("No numbered rules");
		await asOwner((db) => db.query("SELECT 1")); // keep the order of connections simple
		const { env } = await import("cloudflare:workers");
		await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`).bind(ann.userId).run();
		const res = await tool(ann, "add_policy_document", { document_id: "returns", text: "Returns\n1. Anything goes." });
		expect(res.result?.isError).toBe(true);
		expect(res.result?.content?.[0]?.text).toContain("403");
	});
});
