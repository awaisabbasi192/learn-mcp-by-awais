// Storage for notes in Workers KV.
//
// Why KV and not a variable in memory? Cloudflare runs many copies of this Worker
// and throws them away at any time, so a note kept in memory would vanish or be
// visible to only one copy. KV is shared by every copy.
//
// KV is "eventually consistent": a new or deleted note can take up to about a
// minute to show everywhere. That's fine for notes; business data moves to
// Postgres in step 5.

import { z } from "zod";

export const Note = z.object({
	id: z.string().describe("The note's ID, used by get_note and delete_note."),
	title: z.string(),
	body: z.string(),
	customer: z.string().optional().describe("The customer the note is about, if any."),
	tags: z.array(z.string()).optional().describe("Lowercase labels such as 'urgent' or 'follow-up'."),
	createdAt: z.string().describe("When the note was created, in ISO 8601 UTC."),
});
export type Note = z.infer<typeof Note>;

// A short version for lists: no body, so a long list stays small in the model's context.
export const NoteSummary = Note.omit({ body: true });
export type NoteSummary = z.infer<typeof NoteSummary>;

const key = (id: string) => `note:${id}`;

export function toSummary(note: Note): NoteSummary {
	const { body: _body, ...summary } = note;
	return summary;
}

// The note's address as an MCP resource, e.g. note://3f2a9c1e-...
export const noteUri = (id: string) => `note://${id}`;

export async function saveNote(kv: KVNamespace, input: Omit<Note, "id" | "createdAt">): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...input };
	// The summary goes in the key's metadata, so list_notes can show titles without reading every note.
	const summary = toSummary(note);
	await kv.put(key(note.id), JSON.stringify(note), { metadata: summary });
	return note;
}

export async function readNote(kv: KVNamespace, id: string): Promise<Note | null> {
	const raw = await kv.get(key(id));
	return raw === null ? null : Note.parse(JSON.parse(raw));
}

export async function removeNote(kv: KVNamespace, id: string): Promise<void> {
	await kv.delete(key(id));
}

// Returns notes newest first. A notes demo stays well under KV's 1,000 keys per list call.
export async function listNoteSummaries(kv: KVNamespace): Promise<NoteSummary[]> {
	const { keys } = await kv.list<NoteSummary>({ prefix: "note:" });
	return keys
		.map((k) => k.metadata)
		.filter((m): m is NoteSummary => m !== undefined && m !== null)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
