// The Worker's embedder: text → 1,024 numbers, through the Workers AI binding (env.AI).
// In unit tests and CI, EMBEDDER is "test" and the deterministic offline stand-in is used instead.

import { env } from "cloudflare:workers";
import { DIMENSIONS, type EmbedderName, EmbeddingError, MODEL, checkEmbeddings, testEmbed } from "./embedding-core.ts";

export function embedderName(): EmbedderName {
	// The generated type knows only the deployed value ("bge-m3"); the tests set "test".
	return (env.EMBEDDER as string) === "test" ? "test" : "bge-m3";
}

export async function embed(texts: string[]): Promise<number[][]> {
	if (texts.length === 0) return [];
	if (embedderName() === "test") return checkEmbeddings(testEmbed(texts), texts.length);
	// bge-m3 takes a batch of texts and returns one vector per text, in the same order.
	const result = (await env.AI.run(MODEL, { text: texts })) as { data?: unknown; shape?: number[] };
	if (result.shape && result.shape[1] !== DIMENSIONS) throw new EmbeddingError(`The model returned vectors of ${result.shape[1]} numbers, not ${DIMENSIONS}.`);
	return checkEmbeddings(result.data, texts.length);
}
