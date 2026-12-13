Live MCP URL: https://learn-mcp-step-03.awaisabbaxi08.workers.dev/mcp

# Step 03 notes: resources and prompts

The step 2 notes server now offers all three MCP building blocks, over the same notes in Workers KV (namespace `learn-mcp-step-03-notes`, bound as `NOTES`):

| Building block | Who decides to use it | What this server offers |
| --- | --- | --- |
| 🔧 Tool | The **model** | `list_notes`, `get_note`, `create_note`, `delete_note` |
| 📄 Resource | The **app or user** attaches it | `note://{id}`: every note, as a resource template; `resources/read` returns the note's text as Markdown |
| 💬 Prompt | The **user** picks it from a menu | `summarize_notes`, with an optional `tag` (e.g. `urgent`) |

Notes also gained optional `tags` (up to 5, lowercase), so `list_notes` can filter by tag and the prompt can summarize one tag.

## The list-changed signal

When `create_note` or `delete_note` changes the notes, the server calls the handler's `notify.resourcesChanged()`, which publishes `notifications/resources/list_changed` to every open `subscriptions/listen` stream that asked for `resourcesListChanged`.

**Why it only reaches clients listening on the same handler.** The handler's event bus lives in the memory of one copy (isolate) of the Worker. A client holding a `subscriptions/listen` stream open on copy A hears changes made through copy A, but not those made through copy B, which Cloudflare may start at any time. Nothing is stored or retried.

**Why that's fine here.** The signal is only a hint that says "the list changed, fetch it again". The notes themselves live in KV, so a client that misses it loses nothing: the next `resources/list` is correct. Delivering it to every copy would need a shared hub such as a Durable Object (step 11), which is more than a notes list needs.

**Seeing it work.** Start the server with `npm run dev` (it prints the port, usually 5173), then run these two commands in Git Bash. The first listens for 15 seconds; run the second in another window while it waits:

```bash
# 1) Listen for resource-list changes
curl -N --max-time 15 http://localhost:5173/mcp \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" \
  -d '{"jsonrpc":"2.0","id":99,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}}}'

# 2) Create a note while (1) is listening
curl http://localhost:5173/mcp \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Price list for Karachi Foods","body":"Ali wants a price list on Friday.","customer":"Karachi Foods","tags":["urgent"]},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}}}'
```

Command 1 first prints `notifications/subscriptions/acknowledged`, then, after command 2, `notifications/resources/list_changed`. This worked locally on 2026-12-13, and against the live Worker the same day (replace `http://localhost:5173/mcp` with the live URL). Live, it works when both requests reach the same copy of the Worker, which is likely but not guaranteed.

**Why the automated test checks less.** Delivery crosses two requests: the listener's, and the one that saves the note. Cloudflare's test runtime refuses that ("Cannot perform I/O on behalf of a different request"), so `npm test` checks only what happens inside one request (the stream opens and confirms it watches resource-list changes). Delivery itself is shown by the demo above.

## Why MCP prompts are rarely used today, and how skills differ

A prompt is a **message template the user picks by hand**, usually from a slash menu. It doesn't run anything: `summarize_notes` only hands the model a well-written request ("call list_notes with tag urgent, group by customer…"). Prompts are still in the MCP spec, but few servers ship them, because:

- **Someone has to know they exist and pick them.** Most users never open the prompt menu, and the model can't choose a prompt by itself.
- **Clients show them differently, or not at all.** Claude offers them in its menu; other clients may not show them, so the same server feels different in each app.
- **They load the whole text up front**, every time, whether or not it's needed.

A **skill served over MCP** (step 10) carries the same kind of know-how ("how to write a weekly notes summary") as a `skill://` resource, but:

| | MCP prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The **user**, by hand | The **model**, when the task needs it (the user can still ask for it) |
| When it loads | Its whole text, as soon as it is picked | Only a short description at first; the full instructions load when the model decides to use it |
| Across clients | Depends on each client's prompt menu | Read like any resource, so any client that reads resources can use it |

So for reusable procedures, a skill reaches more users with less effort. This step keeps one small prompt to learn the building block.

## Tool, resource or prompt?

| Feature | Building block | Why |
| --- | --- | --- |
| Save a note | 🔧 Tool (`create_note`) | It changes data, and the model should decide to do it when the user asks |
| Delete a note | 🔧 Tool (`delete_note`) | It changes data; marked `destructiveHint` so the host can ask first |
| Find notes, filter by customer or tag | 🔧 Tool (`list_notes`) | It takes inputs (filters, paging) and the model uses it to find IDs |
| Read one note | 🔧 Tool (`get_note`) **and** 📄 Resource (`note://{id}`) | The tool lets the model fetch a note when it needs it; the resource lets the **user** attach a chosen note on purpose |
| "Summarize my notes" | 💬 Prompt (`summarize_notes`) | A task a manager repeats and starts by hand |
| "The list changed" | 🔔 Notification | Not a building block: a signal that tells listening clients to refresh |

**Suggestions:**

- **Keep `get_note` and the resource side by side.** Clients that don't show resources (see below) still reach notes through the tool.
- **Move the summary procedure to a skill in step 10.** The model could then load it whenever someone asks for a summary, not only when the user finds the prompt.
- **A rep's or customer's whole history could become one resource** (for example `customer://karachi-foods/notes`), so a rep can attach everything about one account at once.

## Run, test and deploy

| Command | What it does |
| --- | --- |
| `npm install` | Installs the libraries |
| `npm run dev` | Runs the server locally (the port it prints, usually 5173), with a local KV |
| `npm test` | 13 tests: the tools, resources, the prompt, tags and the listen stream |
| `npm run typecheck` | Generates Worker types and type-checks |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-03` |

## How each client shows resources and prompts

- **Claude (checked 2026-12-13, claude.ai, Free plan):** the **prompt shows**: **+ → Plugins** lists "Summarize my customer notes", marked with the connector's icon. Picking it with the tag `urgent` attached the server's message as `summarize_notes_text`, and sending it made Claude call `list_notes` and then `get_note` twice, and write a summary of both urgent notes grouped by customer, with the next actions most urgent first, as the prompt asked. **Resources don't show**: **+ → Plugins → Connectors** lists only the connector with an on/off switch and "Tool access", with no notes to attach, although `resources/list` on the live server returns both notes. So Claude reaches the notes through the tools here, too.
  - **An old chat kept the old tool list.** The first try ran in a chat started while the connector served step 2, and `list_notes` "failed": Claude said its `list_notes` had no tag option (that was step 2's tool). After checking the connector's URL was step 3's and switching it back on, the prompt worked. Lesson: after changing a server's tools, start a new chat (and re-add the connector if needed), because a chat may keep the tool list it started with.
- **ChatGPT (checked 2026-12-13, ChatGPT Plugins):** the **+** menu lists "Stockroom Step 03" only as a whole app, next to Web search, Canva and others. It shows **no individual notes to attach** (no resources) and **no "Summarize my customer notes"** (no prompt). With the app picked, ChatGPT still reached the note through the **tools**: it found "Price list for Karachi Foods", tagged urgent, and said it saw no option to attach it. So in ChatGPT today, this server works through its tools; resources and prompts don't appear. That is why `get_note` stays beside the `note://{id}` resource. The tools worked: "Save a note for Lahore Traders… Tag it urgent" called `create_note` with the tag, and "Summarize my urgent customer notes" called `list_notes` with `tag: urgent` and summarized both urgent notes (Lahore Traders and Karachi Foods) with their deadlines; `list_notes` on the live server confirmed both notes carry the `urgent` tag. Without the prompt, the user had to type the request themselves.
- **MCP Inspector (v2.19.0, checked 2026-12-13, against the live URL):** used because neither app lists resources. The **Resources** tab shows **URIs (2)**, the two notes, and **Templates (1)**, "Customer note" (the `note://{id}` template). Clicking "Price list for Karachi Foods" sent `resources/read` for its `note://` URI and showed the note as `text/markdown`: customer, tag, created date and body. This shows the resources work; the apps just don't list them yet.

## Screenshots

- `claude.png`: Claude running the `summarize_notes` prompt (attached as `summarize_notes_text`) and calling `list_notes` and `get_note`
- `claude-summary.png`: the summary of both urgent notes, with next actions
- `claude-prompt-menu.png`: **+ → Plugins** showing "Summarize my customer notes"
- `claude-prompt-text.png`: the prompt's message from the server, with the tag `urgent`
- `claude-connectors-menu.png`: **Connectors** showing only the connector switch and "Tool access", no notes to attach
- `claude-old-tools-failed.png`: the first try, in an old chat that still had step 2's `list_notes`
- `inspector-resources.png`: the Inspector listing both notes and the "Customer note" template
- `inspector-read-note.png`: the Inspector reading the Karachi Foods note through `resources/read`
- `chatgpt.png`: ChatGPT's **+** menu, showing Stockroom Step 03 as an app but no notes to attach and no prompt (cropped)
- `chatgpt-no-attach.png`: ChatGPT reaching the note through the tools and saying it has no option to attach it
- `chatgpt-create-note.png`: ChatGPT saving the Lahore Traders note with the `urgent` tag
- `chatgpt-summary.png`: ChatGPT summarizing the two urgent notes through the tools

## Reflection

- What I learned: A resource is like a file the AI can read, a prompt is like a ready-made template, and a tool is like an action the AI takes. Claude and ChatGPT show them in different ways.
- What was hard, and how I got past it: I couldn't see the notes as attachments in Claude's + menu. Then I checked the resources in the Inspector, and they were working fine.
- What I will learn next on my own: How each user will get their own notes, because sign-in comes in Step 4.
