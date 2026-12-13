# Bad tool vs good tool

The model never reads our code. It chooses a tool, and fills in its inputs, only from the tool's **name**, **description** and **input schema**, plus the **annotations** the host (Claude or ChatGPT) reads. So these four things *are* the tool, as far as the model is concerned.

This compares `handle_data` in [`src/bad-design-example.ts`](src/bad-design-example.ts) (never deployed) with `create_note` and `delete_note` in [`src/index.ts`](src/index.ts).

| | ❌ `handle_data` | ✅ `create_note` / `delete_note` |
| --- | --- | --- |
| **Name** | No word a user would say, so a client that searches tools by the user's words (claude.ai does) may never find it | "note", "create", "delete": the user's own words |
| **Description** | "Handles data." Says neither *what* it does nor *when* to use it | Says what it does, when to use it, and gives an example ("Called Ali at Karachi Foods…") |
| **Inputs** | `action` and `data`: any string, all optional, no limits. The model has to guess that `action` should be `"add"` | Named fields (`title`, `body`, `customer`), required where needed, with length limits and descriptions |
| **One job per tool** | One tool does add *and* remove, switched by free text | One clear job each, so the model picks by purpose |
| **Annotations** | None, so the host can't tell it may delete data and won't warn the user | `delete_note` has `destructiveHint: true`, so the host can ask "are you sure?"; read tools have `readOnlyHint: true` |
| **Output** | `"ok"` only | A short text summary for the user **and** structured content (the note's ID, title and date) the model can use in its next call |
| **Errors** | Throws `"bad"`: the model can't recover | `No note has the ID …. Call list_notes to see the notes and their IDs.`: says what went wrong and what to do next |

## Why the good version gets called correctly more often

1. **It can be found.** When a user says "save a note about Karachi Foods", the words *save* and *note* match `create_note`'s name and description. Nothing about `handle_data` matches.
2. **It can be filled in.** The schema tells the model exactly which fields exist, which are required and how long they may be, so the first call is usually valid. A bad call fails early with a clear message instead of saving junk.
3. **It is safe.** Annotations let the host ask before a destructive call, so a misunderstanding doesn't silently delete a customer's note.
4. **It recovers.** Errors say what to do next, so the model fixes its own mistake (for example, by calling `list_notes` to find the right ID) instead of giving up.
