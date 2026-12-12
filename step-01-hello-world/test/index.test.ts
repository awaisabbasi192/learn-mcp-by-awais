// These tests run inside the real Workers runtime (Cloudflare's Vitest plugin),
// calling the Worker exactly as Claude or ChatGPT would: JSON-RPC over HTTP at /mcp.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// Since the 2026-07-28 spec there is no handshake: every request carries its own
// protocol version and client details in `_meta`.
const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

type JsonRpcResponse = {
	id: number;
	result?: {
		tools?: { name: string }[];
		isError?: boolean;
		content?: { type: string; text: string }[];
		structuredContent?: Record<string, unknown>;
	};
	error?: { message: string };
};

async function mcp(id: number, method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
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
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
	});
	expect(response.status).toBe(200);
	return (await response.json()) as JsonRpcResponse;
}

const callTool = (id: number, name: string, args: Record<string, unknown>) =>
	mcp(id, "tools/call", { name, arguments: args });

describe("learn-mcp-step-01", () => {
	it("lists both tools", async () => {
		const res = await mcp(1, "tools/list", {});
		expect(res.result?.tools?.map((t) => t.name).sort()).toEqual(["get_time", "greet"]);
	});

	it("greet returns a greeting with the name", async () => {
		const res = await callTool(1, "greet", { name: "Awais" });
		expect(res.result?.structuredContent).toEqual({
			greeting: "Hello, Awais! Welcome to Stockroom's MCP server.",
		});
	});

	it("get_time answers for a valid time zone and refuses an invalid one clearly", async () => {
		const ok = await callTool(1, "get_time", { timezone: "Asia/Karachi" });
		expect(ok.result?.structuredContent?.timezone).toBe("Asia/Karachi");

		const bad = await callTool(2, "get_time", { timezone: "Mars/Olympus" });
		expect(bad.result?.isError).toBe(true);
		expect(bad.result?.content?.[0]?.text).toContain("not a valid IANA time zone");
	});

	// The key test of Step 1: the server keeps no state between requests.
	// If one McpServer were shared at module level, concurrent calls could mix up names.
	it("keeps 20 concurrent greet calls separate", async () => {
		const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);
		const replies = await Promise.all(names.map((name, i) => callTool(i + 1, "greet", { name })));
		replies.forEach((reply, i) => {
			expect(reply.id).toBe(i + 1);
			expect(reply.result?.structuredContent?.greeting).toBe(
				`Hello, ${names[i]}! Welcome to Stockroom's MCP server.`,
			);
		});
	});
});
