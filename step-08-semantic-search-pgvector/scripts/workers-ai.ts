// Embeds texts from YOUR computer (npm run embed, npm run eval:retrieval), through the Workers AI
// REST API, with the same model the Worker uses (bge-m3): the question and the passages must come
// from the same model, or their numbers can't be compared.
//
// The token lives in a git-ignored file, .env.workers-ai:
//   WORKERS_AI_ACCOUNT_ID=<your account ID>
//   WORKERS_AI_API_TOKEN=<a token made from the "Workers AI" template>
// Not named CLOUDFLARE_API_TOKEN on purpose: cf would find a variable of that name (in the
// environment or a .env file) and use it for deploys too.
//
// With --embedder test, the deterministic offline embedder is used instead: no network, no token.

import { existsSync, readFileSync } from "node:fs";
import { type EmbedderName, MODEL, checkEmbeddings, testEmbed } from "../src/embedding-core.ts";

export function embedderFromArgs(): EmbedderName {
	const i = process.argv.indexOf("--embedder");
	return i > -1 && process.argv[i + 1] === "test" ? "test" : "bge-m3";
}

function credentials(): { accountId: string; token: string } {
	const file = ".env.workers-ai";
	if (!existsSync(file)) throw new Error(`No ${file}. Create it with WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN (see scripts/workers-ai.ts), or use --embedder test.`);
	const text = readFileSync(file, "utf8");
	const get = (name: string) => text.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1]?.trim();
	const accountId = get("WORKERS_AI_ACCOUNT_ID");
	const token = get("WORKERS_AI_API_TOKEN");
	if (!accountId || !token) throw new Error(`${file} needs both WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN.`);
	return { accountId, token };
}

export async function embedTexts(texts: string[], embedder: EmbedderName): Promise<number[][]> {
	if (embedder === "test") return checkEmbeddings(testEmbed(texts), texts.length);
	const { accountId, token } = credentials();
	const out: number[][] = [];
	// In batches, to keep each request small.
	for (let i = 0; i < texts.length; i += 50) {
		const batch = texts.slice(i, i + 50);
		const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify({ text: batch }),
		});
		const body = (await res.json().catch(() => ({}))) as { success?: boolean; result?: { data?: unknown }; errors?: { message: string }[] };
		// Never print the token: only the status and Cloudflare's error messages.
		if (!res.ok || !body.success) throw new Error(`Workers AI refused the request (HTTP ${res.status}): ${body.errors?.map((e) => e.message).join("; ") ?? "no details"}`);
		out.push(...checkEmbeddings(body.result?.data, batch.length));
	}
	return out;
}
