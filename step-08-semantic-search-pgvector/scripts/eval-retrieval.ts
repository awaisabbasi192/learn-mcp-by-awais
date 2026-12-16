// npm run eval:retrieval [-- --embedder test] [-- --tune]
//
// Measures retrieval with the question set (evals/retrieval.json):
//   found in the top three  (of the answerable questions)
//   correct abstentions     (of the off-topic questions)
// and fails (exit code 1) if either drops below evals/baseline.json for that embedder.
// --tune also prints the scores for a range of thresholds, to choose one.
// Default embedder: the real model (bge-m3) through Workers AI; needs .env.workers-ai.

import { readdirSync, readFileSync } from "node:fs";
import { THRESHOLDS } from "../src/embedding-core.ts";
import { type Baseline, type Question, passagesFrom, scoreQuestionSet } from "../evals/run.ts";
import { embedTexts, embedderFromArgs } from "./workers-ai.ts";

const embedder = embedderFromArgs();
const { questions } = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as { questions: Question[] };
const policies: Record<string, string> = {};
for (const set of readdirSync("policies", { withFileTypes: true }).filter((d) => d.isDirectory())) {
	for (const f of readdirSync(`policies/${set.name}`).filter((f) => f.endsWith(".md"))) policies[`${set.name}/${f}`] = readFileSync(`policies/${set.name}/${f}`, "utf8");
}
const passages = passagesFrom(policies);

// Embed once, then score any threshold from the same numbers.
const cache = new Map<string, number[]>();
const texts = [...new Set([...passages.map((p) => p.content), ...questions.map((q) => q.question)])];
(await embedTexts(texts, embedder)).forEach((v, i) => cache.set(texts[i]!, v));
const embed = async (t: string[]) => t.map((x) => cache.get(x)!);

if (process.argv.includes("--tune")) {
	console.log(`threshold  found  abstained   (${embedder})`);
	for (let t = 0.1; t <= 0.81; t += 0.05) {
		const s = await scoreQuestionSet(questions, passages, embed, t);
		console.log(`  ${t.toFixed(2)}     ${s.found}/${s.answerable}     ${s.abstained}/${s.offTopic}`);
	}
}

const threshold = THRESHOLDS[embedder].policy;
const s = await scoreQuestionSet(questions, passages, embed, threshold);
for (const d of s.details) console.log(`${d.ok ? "✅" : "❌"} [${d.company}] ${d.question}\n     best ${d.best} · top: ${d.top.join(", ") || "(none above the threshold)"}`);
console.log(`\n${embedder}, threshold ${threshold}: found in top 3 ${s.found}/${s.answerable} · correct abstentions ${s.abstained}/${s.offTopic}`);

const baseline = (JSON.parse(readFileSync("evals/baseline.json", "utf8")) as Baseline)[embedder];
if (s.found < baseline.found || s.abstained < baseline.abstained) {
	console.error(`❌ Below the baseline (found ${baseline.found}, abstained ${baseline.abstained}).`);
	process.exitCode = 1;
} else console.log(`✅ At or above the baseline (found ${baseline.found}, abstained ${baseline.abstained}).`);
