// Search by meaning, always inside the signed-in company.
//
//   question ──► embed() ──► forTenant(ctx): company set, row-level security on
//                               └─ ORDER BY embedding <=> question   (cosine distance: smaller = closer)
//                                  LIMIT 3
//            ──► keep passages at or above the threshold ──► none left? abstain
//
// The company comes from the tenant context (the verified token), never from the tool's input.
// Each query ALSO filters on org_id = $1 (two guards, as in step 6), and runs in whichever tenant
// database the router picks: the shared one or the enterprise company's own.

import { forTenant } from "./db.ts";
import { THRESHOLDS, splitIntoPassages, toVectorLiteral } from "./embedding-core.ts";
import { embed, embedderName } from "./embedding.ts";
import type { TenantContext } from "./tenant.ts";

type Ctx = Pick<TenantContext, "orgId" | "userId" | "database" | "tier" | "requestId">;

export interface PolicyHit {
	document: string;
	title: string;
	line: number;
	content: string;
	similarity: number;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export async function searchPolicy(ctx: Ctx, question: string): Promise<{ passages: PolicyHit[]; abstained: boolean; threshold: number; closest: number | null }> {
	const [vector] = await embed([question]);
	const threshold = THRESHOLDS[embedderName()].policy;
	const rows = await forTenant(ctx, async (db) => {
		const { rows } = await db.query<{ document: string; title: string; line: number; content: string; similarity: number }>(
			`SELECT p.document_id AS document, d.title, p.line, p.content,
			        1 - (p.embedding <=> $2::vector) AS similarity
			 FROM policy_passages p
			 JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
			 WHERE p.org_id = $1
			 ORDER BY p.embedding <=> $2::vector
			 LIMIT 3`,
			[ctx.orgId, toVectorLiteral(vector!)],
		);
		return rows;
	});
	const passages = rows.filter((r) => r.similarity >= threshold).map((r) => ({ ...r, similarity: round(r.similarity) }));
	return { passages, abstained: passages.length === 0, threshold, closest: rows[0] ? round(rows[0].similarity) : null };
}

export interface ProductHit {
	product: string;
	category: string;
	description: string;
	listPrice: number;
	similarity: number;
}

export async function findProducts(ctx: Ctx, wanted: string, limit: number): Promise<{ products: ProductHit[]; threshold: number }> {
	const [vector] = await embed([wanted]);
	const threshold = THRESHOLDS[embedderName()].product;
	const rows = await forTenant(ctx, async (db) => {
		const { rows } = await db.query<{ product: string; category: string; description: string; list_price: string; similarity: number }>(
			`SELECT p.name AS product, c.name AS category, p.description, p.list_price,
			        1 - (p.description_embedding <=> $2::vector) AS similarity
			 FROM products p
			 JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
			 WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL
			 ORDER BY p.description_embedding <=> $2::vector
			 LIMIT $3`,
			[ctx.orgId, toVectorLiteral(vector!), limit],
		);
		return rows;
	});
	return {
		products: rows
			.filter((r) => r.similarity >= threshold)
			.map((r) => ({ product: r.product, category: r.category, description: r.description, listPrice: Number(r.list_price), similarity: round(r.similarity) })),
		threshold,
	};
}

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 50;
export class DocumentProblem extends Error {}

// Replaces one policy document for the company: split into rules, embed them (outside the
// transaction, so no database connection waits on the model), then delete the old version and
// insert the new one in ONE transaction. Readers see either the old document or the new one.
export async function replaceDocument(ctx: Ctx, documentId: string, text: string): Promise<{ title: string; rules: number }> {
	if (text.length > MAX_DOCUMENT_CHARS) throw new DocumentProblem(`The document is ${text.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into smaller documents.`);
	const { title, passages } = splitIntoPassages(text);
	if (!title) throw new DocumentProblem("The document needs a title on its first line, e.g. 'Returns policy'.");
	if (passages.length === 0) throw new DocumentProblem("No numbered rules found. Write each rule on its own line, starting '1. ', '2. ' and so on.");
	if (passages.length > MAX_RULES) throw new DocumentProblem(`The document has ${passages.length} rules; the limit is ${MAX_RULES}.`);
	if (new Set(passages.map((p) => p.line)).size !== passages.length) throw new DocumentProblem("Two rules have the same number. Number the rules 1, 2, 3 and so on.");
	if (passages.some((p) => p.content.length > 1000)) throw new DocumentProblem("A rule is longer than 1,000 characters. Split it into shorter rules.");

	const vectors = await embed(passages.map((p) => p.content));
	await forTenant(ctx, async (db) => {
		await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [ctx.orgId, documentId]);
		await db.query("INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)", [ctx.orgId, documentId, title.slice(0, 120), ctx.userId]);
		for (const [i, p] of passages.entries()) {
			await db.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
				ctx.orgId,
				documentId,
				p.line,
				p.content,
				toVectorLiteral(vectors[i]!),
			]);
		}
	});
	return { title, rules: passages.length };
}
