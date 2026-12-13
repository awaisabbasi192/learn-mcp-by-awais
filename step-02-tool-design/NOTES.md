Live MCP URL: https://learn-mcp-step-02.awaisabbaxi08.workers.dev/mcp

# Step 02 notes: Designing good tools

Stockroom's sales reps get a notes toolset, stored in Workers KV (namespace `learn-mcp-step-02-notes`, bound as `NOTES`):

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes newest first (ID, title, customer, date; no full text), filters by customer, pages with `limit`/`offset` | `readOnlyHint` |
| `get_note` | Reads one note in full by ID | `readOnlyHint` |
| `create_note` | Saves a note (title, body, optional customer) | adds data, not destructive |
| `delete_note` | Permanently deletes one note by ID | `destructiveHint` |

Every tool returns a short text summary plus structured content, and errors say what to do next (for example, "Call list_notes to see the notes and their IDs"). [TOOL-DESIGN.md](TOOL-DESIGN.md) compares a deliberately bad tool (`src/bad-design-example.ts`, never deployed) with these.

There is no sign-in until step 4, so anyone with the URL can read or delete these notes: only test data goes in.

## Run, test and deploy

| Command | What it does |
| --- | --- |
| `npm install` | Installs the libraries |
| `npm run dev` | Runs the server locally at `http://localhost:5173/mcp`, with a local KV |
| `npm test` | Runs 6 tests in the Workers runtime against a simulated KV |
| `npm run typecheck` | Generates Worker types and type-checks |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-02` |

## Tool-selection prompts (worded like a user, naming no tool)

| Prompt | Expected tool |
| --- | --- |
| "Remember that I called Ali at Karachi Foods and he wants a price list on Friday." | `create_note` |
| "What notes do I have about Karachi Foods?" | `list_notes` (customer filter) |
| "Show me the full text of the Karachi Foods price list note." | `list_notes`, then `get_note` |
| "I've sent the price list, so remove that note." | `delete_note` (the app should ask first) |
| "What have I written down so far?" | `list_notes` |

## What happened in Claude (2026-12-13)

| Prompt | Tool Claude used | Right? |
| --- | --- | --- |
| "Remember that I called Ali…" | Claude's own **memory** feature, not `create_note` | ❌ at first; after "use with mcp" it called `create_note` |
| "What notes do I have about Karachi Foods?" | `list_notes` ("List customer notes") | ✅ |
| "Show me the full text of that note." | `get_note` ("Read a customer note") | ✅ |
| "I've sent the price list, so remove that note." | `delete_note` ("Delete a customer note") | ✅ tool, but no confirmation was shown |
| "What have I written down so far?" | `list_notes`, which replied "There are no notes yet" | ✅ |

Findings:

- **The word "remember" competes with the host's own memory.** Claude has a built-in memory, so "Remember that…" matched it before our tool. A user who means a customer note needs words like "save a note" or "note for Karachi Foods", or the tool's name and the start of its description should lean harder on "customer note" and "sales rep".
- **`destructiveHint` is a hint, not a guarantee.** Claude deleted the note without asking. The host decides whether to confirm; a server that must never delete without consent needs its own confirmation (elicitation, step 16).

## What happened in ChatGPT (2026-12-13)

With Stockroom Step 02 picked in the chat, "Remember that I called Ali at Karachi Foods…" went straight to the server ("Used Stockroom Step 02 integration", "Saved in Stockroom"), and `list_notes` on the live server then showed the note "Price list for Ali at Karachi Foods". Picking the integration in the chat left the model no built-in memory to compete with.

## Screenshots

- `claude.png`: Claude calling `create_note` (through the MCP integration) and `list_notes`
- `claude-get-note.png`, `claude-delete-note.png`: Claude choosing `get_note` and `delete_note`
- `claude-memory-vs-tool.png`: Claude's memory catching "Remember that…" before the notes tool
- `chatgpt.png`: ChatGPT choosing the right notes tool

## Reflection

- What I learned: The AI doesn't read the code; it chooses a tool only from its name and description.
- What was hard, and how I got past it: In Claude, when I said "Remember...", it went to its own memory instead of my tool; then I wrote "use with mcp" and it called `create_note`.
- What I will learn next on my own: How to add a confirmation before a delete, because `destructiveHint` is only a hint.
