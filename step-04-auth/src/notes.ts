// Storage for notes in Workers KV, now one private drawer per user.
//
//   org:<orgId>:user:<userId>:note:<noteId>
//   └ company ┘ └── person ──┘ └── note ──┘
//
// Every function takes the caller's Identity (from the verified token), never IDs from the model,
// so a note ID guessed from another user can only ever be looked up in the caller's own drawer.
//
// Why KV and not a variable in memory? Cloudflare runs many copies of this Worker
// and throws them away at any time, so a note kept in memory would vanish or be
// visible to only one copy. KV is shared by every copy.
//
// KV is "eventually consistent": a new or deleted note can take up to about a
// minute to show everywhere. That's fine for notes; business data moves to
// Postgres in step 5.

import { z } from "zod";
import type { Identity } from "./tenant.ts";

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

// The caller's drawer. The only place a KV key is built, so no code path can forget the prefix.
const drawer = (who: Identity) => `org:${who.orgId}:user:${who.userId}:note:`;
const key = (who: Identity, id: string) => `${drawer(who)}${id}`;

export function toSummary(note: Note): NoteSummary {
	const { body: _body, ...summary } = note;
	return summary;
}

// The note's address as an MCP resource, e.g. note://3f2a9c1e-...
// It stays short: the server adds the caller's drawer when the resource is read.
export const noteUri = (id: string) => `note://${id}`;

export async function saveNote(kv: KVNamespace, who: Identity, input: Omit<Note, "id" | "createdAt">): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...input };
	// The summary goes in the key's metadata, so list_notes can show titles without reading every note.
	await kv.put(key(who, note.id), JSON.stringify(note), { metadata: toSummary(note) });
	return note;
}

export async function readNote(kv: KVNamespace, who: Identity, id: string): Promise<Note | null> {
	const raw = await kv.get(key(who, id));
	return raw === null ? null : Note.parse(JSON.parse(raw));
}

export async function removeNote(kv: KVNamespace, who: Identity, id: string): Promise<void> {
	await kv.delete(key(who, id));
}

// Returns the caller's notes, newest first. A notes demo stays well under KV's 1,000 keys per list call.
export async function listNoteSummaries(kv: KVNamespace, who: Identity): Promise<NoteSummary[]> {
	const { keys } = await kv.list<NoteSummary>({ prefix: drawer(who) });
	return keys
		.map((k) => k.metadata)
		.filter((m): m is NoteSummary => m !== undefined && m !== null)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
