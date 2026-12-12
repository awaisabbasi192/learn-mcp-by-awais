// Step 01: a minimal remote MCP server on Cloudflare Workers.
//
// How it works:
// - The handler below is created ONCE, when the Worker starts. It holds no request data.
// - For EVERY request, the handler calls `buildServer`, which creates a brand-new
//   McpServer, registers the tools and answers that one request.
// - Nothing about a request is kept in module scope, so two users calling at the
//   same moment can never see each other's data (the test in test/ proves it).

import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ---- Schemas (Zod 4): one schema gives the TypeScript type, the runtime check and the JSON Schema the model sees.

const GreetInput = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The name of the person to greet, for example 'Awais'."),
});
const GreetOutput = z.object({
	greeting: z.string().describe("The friendly greeting."),
});

const GetTimeInput = z.object({
	timezone: z
		.string()
		.max(64)
		.optional()
		.describe("An IANA time zone such as 'Asia/Karachi' or 'Europe/London'. Leave it out for UTC."),
});
const GetTimeOutput = z.object({
	timezone: z.string().describe("The time zone used."),
	time: z.string().describe("The current date and time in that zone, readable by a person."),
	iso: z.string().describe("The same moment in ISO 8601 UTC format."),
});

// ---- The factory: called once per request, so every request gets its own fresh server.

function buildServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			// Tool descriptions are written for the model: say what it does and when to use it.
			description:
				"Return a friendly greeting for a person by name. Use this when the user asks you to greet, welcome or say hello to someone.",
			inputSchema: GreetInput,
			outputSchema: GreetOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ name }) => {
			const output = { greeting: `Hello, ${name}! Welcome to Stockroom's MCP server.` };
			// Return a short text summary AND structured content.
			return { content: [{ type: "text", text: output.greeting }], structuredContent: output };
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Return the current date and time, in a given IANA time zone (for example 'Asia/Karachi') or in UTC if none is given. Use this when the user asks what time or date it is somewhere.",
			inputSchema: GetTimeInput,
			outputSchema: GetTimeOutput,
			// Not idempotent: the answer changes every second.
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ timezone }) => {
			const zone = timezone ?? "UTC";
			const now = new Date();
			let time: string;
			try {
				time = new Intl.DateTimeFormat("en-GB", {
					timeZone: zone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
			} catch {
				// A clear, recoverable error the model can act on, instead of a crash.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${zone}" is not a valid IANA time zone. Try a name like "Asia/Karachi", "America/New_York" or leave it out for UTC.`,
						},
					],
				};
			}
			const output = { timezone: zone, time, iso: now.toISOString() };
			return { content: [{ type: "text", text: `It is ${time} (${zone}).` }], structuredContent: output };
		},
	);

	return server;
}

// ---- Created once at module level. It keeps no request data, only the recipe (the factory).
const mcpHandler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx) {
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;
