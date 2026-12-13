// ⚠️ A DELIBERATELY BADLY DESIGNED TOOL, for comparison only (see TOOL-DESIGN.md).
// It is never imported by src/index.ts, so it is never deployed.
//
// Compare it with create_note in src/index.ts.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		// ❌ Vague name: no word a user would say ("note", "save", "customer").
		"handle_data",
		{
			// ❌ No title, and a description that says nothing about WHAT or WHEN.
			description: "Handles data.",
			// ❌ Loose schema: any string for the action, no limits, every field optional.
			inputSchema: z.object({
				action: z.string().optional(),
				data: z.string().optional(),
			}),
			// ❌ No output schema and no annotations: the host can't tell it may delete data.
		},
		async ({ action, data }) => {
			// ❌ One tool doing three jobs, chosen by a free-text "action".
			if (action === "add") await kv.put(`note:${crypto.randomUUID()}`, data ?? "");
			else if (action === "remove") await kv.delete(`note:${data}`);
			// ❌ An opaque error: the model can't tell what went wrong or what to try next.
			else throw new Error("bad");
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
