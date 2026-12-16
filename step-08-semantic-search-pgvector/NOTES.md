# Step 08 notes: search by meaning with pgvector

**Live server:** https://learn-mcp-step-08.awaisabbaxi08.workers.dev/mcp

- Worker: `learn-mcp-step-08`. Steps 4 to 7 stay live.
- Sign-in: its own D1 database, `learn-mcp-step-08-auth`.
- Business data: Neon branch `step-08`, with the two tenant databases from step 7:
  - `neondb` (shared) through Hyperdrive `b6fe60eb2a7f4f998de652a62710df42`
  - `stockroom_enterprise` (dedicated) through Hyperdrive `abc248bcc9a247b697b4921c4c1b237b`
- Embeddings: Workers AI `@cf/baai/bge-m3` (1,024 numbers) through the `AI` binding.
- Settings cache: KV `learn-mcp-step-08-settings`. Local development uses the branch `step-08-dev`.

**Defence video:** https://youtu.be/szB2heCyToQ (3 min 19 sec: it works in Claude and ChatGPT, `search_sales_policy` end to end, tenant isolation, and the product threshold change)

## How a search works

```
question ──► embed() with bge-m3 (the SAME model as the passages)
         ──► forTenant(ctx): the router picks the company's database, the company is set, RLS is on
               └─ SELECT ... WHERE org_id = $1 ORDER BY embedding <=> $question LIMIT 3
         ──► keep rules with similarity ≥ 0.50 ──► none left? abstained: true
```

## What's new

| Part | File |
| --- | --- |
| pgvector, `policy_documents`, `policy_passages` (one row per rule), product descriptions and their embeddings, HNSW indexes, forced RLS | `db/migrations/008_semantic_search.sql` |
| The embedder: bge-m3 through `env.AI`, failing unless every vector has 1,024 numbers | `src/embedding.ts` |
| Shared code: splitting into rules, the dimension check, the offline test embedder, thresholds | `src/embedding-core.ts` |
| `searchPolicy`, `findProducts`, `replaceDocument` | `src/search.ts` |
| Sample policies for two companies (standard: 10% discount; strict: 5%) | `policies/` |
| `npm run embed`: loads a policy set and embeds product descriptions for one company | `scripts/embed.ts` |
| The question set and its scorer; `npm run eval:retrieval` | `evals/`, `scripts/eval-retrieval.ts` |

## Tools

| Tool | Who | What |
| --- | --- | --- |
| `search_sales_policy` | everyone | up to 3 rules with document, line and similarity, or `abstained: true` |
| `find_products` | everyone | products by what they are for, from their descriptions |
| `add_policy_document` | admins | adds or replaces a policy (old rules removed in the same transaction); `destructiveHint: true` |

No tool takes a company or user ID.

## The question set

`evals/retrieval.json` has 12 questions, 6 per company: 5 the policies answer and 1 off-topic one.

| Embedder | Threshold | Found in top 3 | Correct abstentions |
| --- | --- | --- | --- |
| bge-m3 (real, `npm run eval:retrieval`) | 0.50 | **10/10** | **2/2** |
| test (offline, inside `npm test`, so CI) | 0.20 | **10/10** | **2/2** |

**Tuning (bge-m3):** the off-topic questions scored at most 0.29, and the weakest real match 0.60. Every threshold from 0.50 to 0.60 gives 10/10 and 2/2, so I chose 0.50, the low end. CI fails if either number drops below `evals/baseline.json`.

**Product threshold:** real matches scored 0.61 to 0.70 ("washing clothes" → Laundry Powder, "roti" → Wheat Flour), and unrelated requests about 0.50, so I raised it from 0.45 to 0.55.

## Tests: 70 of 70 pass

The 60 tests from step 7, plus 10 search tests (`test/search.test.ts`):
- the question set at or above the baseline (this is the CI retrieval check)
- answers cite document, line and similarity
- an off-topic question abstains
- **the same question gets each company's own rule** (10% for the shared company, 5% for the enterprise one)
- **one company's search never returns another company's passage**: shared ↔ enterprise, with the `WHERE` removed (RLS), and with `org_id` slipped into the arguments
- `find_products` finds by meaning and returns nothing for something not in the catalogue
- `add_policy_document` replaces the whole old version, refuses text with no numbered rules, and refuses members

## EXPLAIN, indexes and cost

- **EXPLAIN on Neon (13 rules for the company):** Postgres did **not** use the HNSW index. It found the company's rows through the primary key (`org_id` first) and sorted those few rows by exact distance. At this size that is exact and fast.
- **When HNSW matters:** when one company has thousands of passages, sorting them all gets slow. HNSW is approximate, and with many companies in one table its results are filtered by company *after* the index scan, so it can return fewer than 3 hits. Then you raise `hnsw.ef_search`, or give a big company its own database (the step 7 enterprise tier).
- **Storage:** about 4.1 KB per vector (1,024 × 4 bytes), so about 4 MB per thousand passages, plus a similar amount for the HNSW index.
- **Workers AI cost:** one embedding call per search, and one per rule when loading. Check the current bge-m3 price on Cloudflare's Workers AI pricing page; the free daily allowance covers this project's use.
- **Search by words (hybrid):** not added. The step suggests trying it for product codes, but this catalogue has no codes, and the question set already scores 10/10 by meaning alone. I'd add it when the question set shows a miss that matching words would fix.

## Testing in Claude and ChatGPT

Claude uses the first account (**Awais Madni's company**, shared tier, standard policies). ChatGPT uses the second (**Awais AbbaXi's company**, enterprise tier, strict policies, its own database).

| # | Where | Question | Result | Screenshot |
| --- | --- | --- | --- | --- |
| 1 | Claude | Can I give 8% off without my manager? | **Yes**, up to 10% (discounts, line 1) | `claude-1-discount-question.png`, `claude.png` |
| 2 | ChatGPT | the same question | **No**, above 5% needs the regional director (discounts, lines 1–2) | `chatgpt.png` |
| 3 | Claude | What is the capital of France? Check our policy | the tool abstained ✅ | `claude-2-abstain.png` |
| 4 | Claude | Something for washing clothes | Laundry Powder 2kg | `claude-3-find-products.png` |
| 5 | Claude | Anything for keeping vaccines cold? | Claude said nothing in the catalogue fits | `claude-4-…`, `claude-5-…` |
| 6 | ChatGPT | What happens if a customer pays late? | blocked until paid (credit-terms, line 4) | `chatgpt-1-late-payment.png` |
| 7 | ChatGPT | What does our policy say about delivery charges for Karachi? | abstained: the policies don't cover it ✅ | `chatgpt-2-abstain.png` |

### What the live tests showed

- **Abstaining is only half the job.** In test 3 the tool abstained, but Claude still answered "Paris" from its own knowledge, clearly labelled as not from the policy. A tool's message can guide the model, but it can't force it.
- **A threshold can't always separate.** In test 5 Claude searched for "something for keeping vaccines cold", and Tissue Box scored 0.586, above the 0.55 threshold (the weakest real match is 0.611). Claude still said it wasn't related. Next time: add product questions to the question set, and tune the product threshold from that instead of a handful of checks.

## Problems I hit

- Neon wouldn't let me create `step-08-dev` from `step-08` (it would have gone one level too deep), so I made it from `step-07`. The migration script brings both branches to the same state.
- The test Postgres (PGlite) needs pgvector as a separate package, `@electric-sql/pglite-pgvector`.
- The first product threshold (0.45) let unrelated products through; the real model's scores showed it.

## Reflection

- **What I learned:** I learned that an embedding turns text into numbers (a vector), and texts with the same meaning are also close to each other in numbers.
- **What was hard:** The hard part was that searching for "vaccines" gave a wrong result like a Tissue Box. Then I understood that setting a threshold (the lowest similarity allowed) is necessary, so that the tool itself rejects weak matches.
- **What I'll learn next:** Next, in Step 9, I'll learn React widgets (MCP Apps), that is, how to show a UI inside the chat.
