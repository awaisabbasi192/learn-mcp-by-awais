// The parts of search by meaning that don't need Cloudflare, shared by the Worker (src/embedding.ts),
// the scripts (npm run embed) and the question set (npm run eval:retrieval):
//
//   splitIntoPassages  a policy document → one passage per numbered rule, with its line number
//   checkEmbeddings    every vector must have exactly 1,024 numbers, or we stop
//   testEmbed          a deterministic, offline stand-in for the model, for unit tests and CI
//   cosineSimilarity   1 = same direction (same meaning), 0 = unrelated
//   THRESHOLDS         the lowest similarity a search accepts, per embedder
//
// The question and the passages MUST be embedded by the same model: each model has its own
// "coordinate system", so numbers from two different models can't be compared.

export const MODEL = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024;
export type EmbedderName = "bge-m3" | "test";

// Below this similarity, a search abstains: "the policies don't cover this".
// Tuned with the question set (npm run eval:retrieval); see evals/README.md.
export const THRESHOLDS: Record<EmbedderName, { policy: number; product: number }> = {
	"bge-m3": { policy: 0.5, product: 0.55 },
	test: { policy: 0.2, product: 0.15 },
};

export class EmbeddingError extends Error {}

export function checkEmbeddings(vectors: unknown, expected: number): number[][] {
	if (!Array.isArray(vectors) || vectors.length !== expected) {
		throw new EmbeddingError(`The model returned ${Array.isArray(vectors) ? vectors.length : "no"} embeddings for ${expected} texts.`);
	}
	for (const v of vectors) {
		if (!Array.isArray(v) || v.length !== DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
			throw new EmbeddingError(`An embedding has ${Array.isArray(v) ? v.length : 0} numbers, not ${DIMENSIONS}. Is it the right model?`);
		}
	}
	return vectors as number[][];
}

export interface Passage {
	line: number;
	content: string;
}

// A policy document is a title line, then numbered rules ("1. ...", "2. ..."). Each rule becomes
// one passage, so a search can cite "returns, line 2". A rule may run over several lines.
export function splitIntoPassages(text: string): { title: string; passages: Passage[] } {
	const lines = text.replace(/\r/g, "").split("\n");
	const title = (lines.find((l) => l.trim() && !/^\s*\d+[.)]\s/.test(l)) ?? "").replace(/^#+\s*/, "").trim();
	const passages: Passage[] = [];
	for (const raw of lines) {
		const rule = raw.match(/^\s*(\d+)[.)]\s+(.*)$/);
		if (rule) passages.push({ line: Number(rule[1]), content: rule[2]!.trim() });
		else if (passages.length && raw.trim() && raw.trim() !== title) passages[passages.length - 1]!.content += ` ${raw.trim()}`;
	}
	return { title, passages };
}

// ---------------------------------------------------------------- the test embedder
//
// NOT a language model: it hashes words (and a few common synonyms onto one word) into 1,024
// buckets, so texts that share words point the same way. Good enough to test the plumbing
// (dimensions, tenant scoping, ranking, abstaining) without a network; the real measurement uses
// bge-m3. Same input → same numbers, every time.

const STOP = new Set("a an and are as at be by can do does for from has have how i if in is it its may of on or our the their them this to we what when which who will with you your".split(" "));
// A handful of synonyms, so the test set's paraphrases still meet their rule.
const SAME_AS: Record<string, string> = {
	refund: "return", returned: "return", returns: "return", back: "return", send: "return",
	broken: "damag", damaged: "damag", damage: "damag",
	discounts: "discount", reduction: "discount", off: "discount", percent: "discount",
	credit: "pay", payment: "pay", pay: "pay", paid: "pay", invoice: "pay", owe: "pay",
	days: "day", manager: "approv", approval: "approv", approve: "approv",
};

function stem(word: string): string {
	const w = SAME_AS[word] ?? word;
	return w.length > 5 ? w.replace(/(ing|ed|es|s)$/, "") : w;
}

function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return h >>> 0;
}

export function testEmbed(texts: string[]): number[][] {
	return texts.map((text) => {
		const v = new Array<number>(DIMENSIONS).fill(0);
		const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
		for (const word of words) {
			if (STOP.has(word)) continue;
			const s = stem(word);
			v[hash(s) % DIMENSIONS]! += 1;
			v[hash(`#${s}`) % DIMENSIONS]! += 0.5;
		}
		const norm = Math.hypot(...v) || 1;
		return v.map((x) => x / norm);
	});
}

export function cosineSimilarity(a: number[], b: number[]): number {
	let dot = 0, na = 0, nb = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i]! * b[i]!;
		na += a[i]! * a[i]!;
		nb += b[i]! * b[i]!;
	}
	return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

// pgvector reads a vector written as '[0.1,0.2,...]'.
export function toVectorLiteral(v: number[]): string {
	return `[${v.join(",")}]`;
}
