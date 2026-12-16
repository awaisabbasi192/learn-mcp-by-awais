// Scores the question set: for each question, rank the company's passages by cosine similarity
// (exactly what pgvector's <=> does in search_sales_policy) and check the top three.
//
//   found      an answerable question whose expected rule is in the top three, above the threshold
//   abstained  an off-topic question whose best match is BELOW the threshold (the right answer)
//
// Pure code, no database or network: given the embeddings, it runs in a unit test (CI, test
// embedder) and in npm run eval:retrieval (your computer, the real model).

import { type EmbedderName, cosineSimilarity, splitIntoPassages } from "../src/embedding-core.ts";

export interface Question {
	company: string;
	question: string;
	expect: { document: string; line: number } | "abstain";
}
export interface Passage {
	company: string;
	document: string;
	line: number;
	content: string;
}
export interface Score {
	found: number;
	answerable: number;
	abstained: number;
	offTopic: number;
	details: { question: string; company: string; ok: boolean; top: string[]; best: number }[];
}

// policies: { "standard/discounts.md": "<text>", ... }
export function passagesFrom(policies: Record<string, string>): Passage[] {
	return Object.entries(policies).flatMap(([path, text]) => {
		const [company, file] = path.split("/").slice(-2) as [string, string];
		return splitIntoPassages(text).passages.map((p) => ({ company, document: file.replace(/\.md$/, ""), ...p }));
	});
}

export async function scoreQuestionSet(
	questions: Question[],
	passages: Passage[],
	embed: (texts: string[]) => Promise<number[][]>,
	threshold: number,
): Promise<Score> {
	const pv = await embed(passages.map((p) => p.content));
	const qv = await embed(questions.map((q) => q.question));
	const score: Score = { found: 0, answerable: 0, abstained: 0, offTopic: 0, details: [] };
	questions.forEach((q, qi) => {
		// Only the asking company's passages: the same scoping the database does.
		const ranked = passages
			.map((p, pi) => ({ p, sim: cosineSimilarity(qv[qi]!, pv[pi]!) }))
			.filter(({ p }) => p.company === q.company)
			.sort((a, b) => b.sim - a.sim);
		const top = ranked.slice(0, 3).filter((r) => r.sim >= threshold);
		const best = ranked[0]?.sim ?? 0;
		let ok: boolean;
		if (q.expect === "abstain") {
			score.offTopic++;
			ok = top.length === 0;
			if (ok) score.abstained++;
		} else {
			score.answerable++;
			const e = q.expect;
			ok = top.some((r) => r.p.document === e.document && r.p.line === e.line);
			if (ok) score.found++;
		}
		score.details.push({ question: q.question, company: q.company, ok, top: top.map((r) => `${r.p.document}:${r.p.line} (${r.sim.toFixed(3)})`), best: Math.round(best * 1000) / 1000 });
	});
	return score;
}

// The numbers CI must not fall below, per embedder (evals/baseline.json).
export type Baseline = Record<EmbedderName, { found: number; abstained: number }>;
