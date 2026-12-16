// npm run embed -- <companyId> <standard|strict> [--env-file .env.step-08] [--embedder test]
//
// Loads one set of sample policies (policies/<set>/*.md) into one company, and embeds that
// company's product descriptions. Each rule becomes one passage with its own embedding. Run it
// again any time: each document is replaced as a whole (old rules removed), in one transaction.
// It writes to the database the tenant router uses for that company (shared or enterprise).

import { readdirSync, readFileSync } from "node:fs";
import { setTenant } from "./migrations.ts";
import { connectToCompanyDatabase } from "./tenant-databases.ts";
import { embedTexts, embedderFromArgs } from "./workers-ai.ts";
import { splitIntoPassages, toVectorLiteral } from "../src/embedding-core.ts";

const [orgId, set] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !["--env-file", "--embedder"].includes(all[i - 1]!));
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || (set !== "standard" && set !== "strict")) {
	console.error("Usage: npm run embed -- <companyId> <standard|strict> [--env-file .env.step-08] [--embedder test]");
	process.exit(1);
}
const embedder = embedderFromArgs();

const documents = readdirSync(`policies/${set}`)
	.filter((f) => f.endsWith(".md"))
	.map((f) => ({ id: f.replace(/\.md$/, ""), ...splitIntoPassages(readFileSync(`policies/${set}/${f}`, "utf8")) }));
const passages = documents.flatMap((d) => d.passages.map((p) => ({ document: d.id, ...p })));
console.log(`Embedding ${passages.length} rules from ${documents.length} documents with ${embedder}...`);
const vectors = await embedTexts(passages.map((p) => p.content), embedder);

const db = await connectToCompanyDatabase(orgId);
try {
	await db.query("BEGIN");
	await setTenant(db, orgId);
	for (const d of documents) {
		await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, d.id]);
		await db.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'npm run embed')", [orgId, d.id, d.title]);
	}
	for (const [i, p] of passages.entries()) {
		await db.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
			orgId, p.document, p.line, p.content, toVectorLiteral(vectors[i]!),
		]);
	}
	// The company's product descriptions (copied from the demo data by npm run db:seed).
	const { rows } = await db.query<{ product_id: number; description: string }>(
		"SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
		[orgId],
	);
	const productVectors = await embedTexts(rows.map((r) => r.description), embedder);
	for (const [i, r] of rows.entries()) {
		await db.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [orgId, r.product_id, toVectorLiteral(productVectors[i]!)]);
	}
	await db.query("COMMIT");
	console.log(`✅ ${orgId}: ${passages.length} policy rules and ${rows.length} product descriptions embedded.`);
} catch (error) {
	await db.query("ROLLBACK").catch(() => {});
	throw error;
} finally {
	await db.end();
}
