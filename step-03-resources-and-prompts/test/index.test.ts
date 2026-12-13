// These tests run inside the real Workers runtime (Cloudflare's Vitest plugin), with a
// local, simulated KV namespace, calling the Worker as Claude or ChatGPT would: JSON-RPC at /mcp.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// Since the 2026-07-28 spec there is no handshake: every request carries its own
// protocol version and client details in `_meta`.
const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

type Tool = { name: string; annotations?: Record<string, boolean> };
type NoteSummary = { id: string; title: string; customer?: string; createdAt: string };
type JsonRpcResponse = {
	id: number;
	result?: {
		tools?: Tool[];
		isError?: boolean;
		content?: { type: string; text: string }[];
		structuredContent?: any; // eslint-disable-line -- each tool returns a different shape; tests check fields directly
		resources?: { uri: string; name: string; title?: string }[];
		contents?: { uri: string; text: string }[];
		prompts?: { name: string; arguments?: { name: string; required?: boolean }[] }[];
		messages?: { role: string; content: { type: string; text: string } }[];
	};
	error?: { code: number; message: string };
};

let nextId = 1;
async function mcp(method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
	const headers: Record<string, string> = {
		// A real network request always carries a Host header; calling the Worker directly doesn't,
		// and the handler refuses requests without an allowed Host (DNS rebinding protection).
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": "2026-07-28",
		"Mcp-Method": method,
	};
	if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
	if (typeof params.uri === "string") headers["Mcp-Name"] = params.uri;
	const id = nextId++;
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
	});
	expect(response.status).toBe(200);
	return (await response.json()) as JsonRpcResponse;
}

const call = (name: string, args: Record<string, unknown>) => mcp("tools/call", { name, arguments: args });

// An invalid input may come back as a tool error or a JSON-RPC error; either way the call must fail clearly.
const failedClearly = (res: JsonRpcResponse) => res.result?.isError === true || res.error !== undefined;

async function create(title: string, customer?: string) {
	const res = await call("create_note", { title, body: `Body of ${title}`, customer });
	expect(res.result?.isError).toBeFalsy();
	return res.result?.structuredContent.note as NoteSummary & { body: string };
}

describe("notes toolset", () => {
	it("lists exactly the four notes tools, with the right annotations", async () => {
		const res = await mcp("tools/list", {});
		const tools = Object.fromEntries((res.result?.tools ?? []).map((t) => [t.name, t.annotations]));
		expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
		expect(tools.list_notes?.readOnlyHint).toBe(true);
		expect(tools.get_note?.readOnlyHint).toBe(true);
		expect(tools.create_note?.readOnlyHint).toBe(false);
		expect(tools.create_note?.destructiveHint).toBe(false);
		expect(tools.delete_note?.destructiveHint).toBe(true);
	});

	it("creates a note, then reads it back from KV", async () => {
		const note = await create("Price list for Karachi Foods", "Karachi Foods");
		const res = await call("get_note", { id: note.id });
		expect(res.result?.structuredContent.note).toMatchObject({
			id: note.id,
			title: "Price list for Karachi Foods",
			body: "Body of Price list for Karachi Foods",
			customer: "Karachi Foods",
		});
	});

	it("lists notes without their full text, filters by customer and pages", async () => {
		await create("Lahore visit", "Lahore Traders");
		await create("Lahore follow-up", "Lahore Traders");
		await create("Quetta call", "Quetta Supplies");

		const filtered = await call("list_notes", { customer: "lahore" });
		const notes = filtered.result?.structuredContent.notes as Record<string, unknown>[];
		expect(notes.length).toBe(2);
		expect(notes.every((n) => n.customer === "Lahore Traders" && !("body" in n))).toBe(true);

		const page1 = await call("list_notes", { limit: 1 });
		expect(page1.result?.structuredContent.notes.length).toBe(1);
		expect(page1.result?.structuredContent.nextOffset).toBe(1);
	});

	it("deletes a note, after which reading it returns a recoverable error", async () => {
		const note = await create("To delete");
		const del = await call("delete_note", { id: note.id });
		expect(del.result?.structuredContent.deleted.id).toBe(note.id);

		const after = await call("get_note", { id: note.id });
		expect(after.result?.isError).toBe(true);
		expect(after.result?.content?.[0]?.text).toContain("Call list_notes");
	});

	it("refuses bad input clearly instead of crashing", async () => {
		expect(failedClearly(await call("get_note", { id: "not-a-real-id" }))).toBe(true);
		expect(failedClearly(await call("create_note", { title: "", body: "x" }))).toBe(true);
		expect(failedClearly(await call("create_note", { title: "x".repeat(121), body: "x" }))).toBe(true);
		expect(failedClearly(await call("list_notes", { limit: 500 }))).toBe(true);
	});

	// Same lesson as step 1: the server keeps nothing between requests, so concurrent calls never mix up.
	it("keeps 20 concurrent create_note calls separate", async () => {
		const titles = Array.from({ length: 20 }, (_, i) => `Concurrent note ${i + 1}`);
		const notes = await Promise.all(titles.map((t) => create(t)));
		notes.forEach((n, i) => expect(n.title).toBe(titles[i]));
		expect(new Set(notes.map((n) => n.id)).size).toBe(20);
	});
});

describe("resources: every note at note://{id}", () => {
	it("lists notes as resources and reads a note's text", async () => {
		const note = await create("Resource note", "Karachi Foods");
		const list = await mcp("resources/list", {});
		const found = list.result?.resources?.find((r) => r.uri === `note://${note.id}`);
		expect(found?.name).toBe("Resource note");

		const read = await mcp("resources/read", { uri: `note://${note.id}` });
		expect(read.result?.contents?.[0]?.text).toContain("Body of Resource note");
		expect(read.result?.contents?.[0]?.text).toContain("Customer: Karachi Foods");
	});

	it("answers an unknown note address with a clear error", async () => {
		const res = await mcp("resources/read", { uri: "note://00000000-0000-4000-8000-000000000000" });
		expect(res.error?.message).toContain("Call resources/list");
	});
});

describe("prompt: summarize_notes", () => {
	it("is listed with an optional tag argument", async () => {
		const res = await mcp("prompts/list", {});
		const prompt = res.result?.prompts?.find((p) => p.name === "summarize_notes");
		expect(prompt?.arguments?.map((a) => [a.name, a.required ?? false])).toEqual([["tag", false]]);
	});

	it("points the model at the notes tools, filtered by the tag when one is given", async () => {
		const all = await mcp("prompts/get", { name: "summarize_notes", arguments: {} });
		expect(all.result?.messages?.[0]?.content.text).toContain("Call list_notes to find them");

		const urgent = await mcp("prompts/get", { name: "summarize_notes", arguments: { tag: "Urgent" } });
		expect(urgent.result?.messages?.[0]?.content.text).toContain('Call list_notes with tag "urgent"');
	});
});

describe("tags", () => {
	it("saves tags and filters list_notes by tag", async () => {
		await create("Tagged note", "Tag Co");
		const res = await call("create_note", { title: "Urgent call", body: "Call back today", tags: ["Urgent", "urgent"] });
		expect(res.result?.structuredContent.note.tags).toEqual(["urgent"]);

		const urgent = await call("list_notes", { tag: "urgent" });
		const titles = (urgent.result?.structuredContent.notes as NoteSummary[]).map((n) => n.title);
		expect(titles).toContain("Urgent call");
		expect(titles).not.toContain("Tagged note");
	});

	it("refuses a badly formed tag", async () => {
		expect(failedClearly(await call("create_note", { title: "x", body: "x", tags: ["has spaces"] }))).toBe(true);
	});
});

// The list-changed signal. A client holds subscriptions/listen open and the server publishes
// notifications/resources/list_changed to it when a note is created or deleted. Delivery happens
// across two requests (the listener's and the one that saves the note), which Cloudflare's test
// runtime forbids ("Cannot perform I/O on behalf of a different request"), so this test checks the
// part inside one request: the stream opens and confirms it is watching resource-list changes.
// Delivery itself is shown by the two-command demo in NOTES.md, run against npm run dev and the live Worker.
describe("list-changed notification", () => {
	it("opens a subscriptions/listen stream that watches resource-list changes", async () => {
		const listen = await exports.default.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				Host: "localhost",
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": "2026-07-28",
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 999,
				method: "subscriptions/listen",
				params: { notifications: { resourcesListChanged: true }, _meta: META },
			}),
		});
		expect(listen.headers.get("content-type")).toContain("text/event-stream");
		const reader = listen.body!.getReader();
		const decoder = new TextDecoder();
		let received = "";
		while (!received.includes("notifications/subscriptions/acknowledged")) {
			const { value, done } = await reader.read();
			if (done) break;
			received += decoder.decode(value, { stream: true });
		}
		await reader.cancel();
		expect(received).toContain('"resourcesListChanged":true');
	});
});
