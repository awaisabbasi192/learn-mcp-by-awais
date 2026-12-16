// Step 08: search by meaning — policy passages and product descriptions with pgvector, cited or abstained.
//
//   /mcp            🔒 needs a valid token: no token → 401 "sign in here"
//   /login          sign in or create an account (email and password)
//   /choose-company   only for someone in 2+ companies: which company this connection is for
//   /consent        "Allow <app> to use your Stockroom data?"
//   /accept-invitation  join a company you were invited to
//   /api/auth/*     Better Auth: sign-in, OAuth authorize and token, signing keys
//   /.well-known/*  discovery: where Claude and ChatGPT find the sign-in server
//
//   D1   (AUTH_DB)       sign-in data only: users, companies, roles, connected apps
//   Neon                 business data and company settings, through Hyperdrive as stockroom_app,
//                        with row-level security. The tenant router (src/db.ts) picks the database:
//                        HYPERDRIVE (shared, most companies) or HYPERDRIVE_ENTERPRISE (dedicated)
//   KV (SETTINGS_CACHE)  a cache of each company's settings, under org:<orgId>:settings
//
// Tools (all scoped to the caller's company, every query through forTenant in src/db.ts):
//   describe_schema            the tables, columns and keys
//   answer_business_question   one of ten named questions, each a fixed query
//   compare_designs            the same question asked of the flat spreadsheet and the 3NF tables
//   list_orders                orders, newest first, with filters and cursor pagination
//   get_sales_summary          totals by month, product or customer
//   create_order               the one write: an order and its lines in one transaction
//   list_company_members       admins only (from step 4)
//   list_my_companies          the user's companies; switching means reconnecting (step 7)
//   get_company_settings       currency, fiscal year start, sales threshold (step 7)
//   update_company_settings    admins only (step 7)
//   invite_member              admins only: a link to pass on (step 7)
//   remove_member              admins only (step 7)
//   search_sales_policy        the company's policy rules by meaning: cites, or abstains (step 8)
//   find_products              products by what they are for (step 8)
//   add_policy_document        admins only: add or replace a policy (step 8)
//
// The company comes only from the verified token, never from the model's arguments, and the model
// never sends SQL: it picks a named question, and the server runs SQL written in src/sales.ts.
// Same stateless shape as before: a fresh McpServer for every request, nothing kept in memory.

import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { auth, baseURL, mcpResource } from "./auth.ts";
import { forTenant, lookupTier } from "./db.ts";
import { MemberProblem, companiesOf, inviteMember, removeMember } from "./members.ts";
import { acceptInvitationPage, chooseCompanyPage, consentPage, loginPage } from "./pages.ts";
import { Settings, getSettings, updateSettings } from "./settings.ts";
import { DocumentProblem, MAX_DOCUMENT_CHARS, findProducts, replaceDocument, searchPolicy } from "./search.ts";
import { EmbeddingError } from "./embedding-core.ts";
import {
	BUSINESS_QUESTIONS,
	BUSINESS_QUESTION_NAMES,
	COMPARISONS,
	COMPARISON_NAMES,
	OrderProblem,
	SUMMARY_GROUPS,
	type SummaryGroup,
	answerBusinessQuestion,
	compareDesigns,
	createOrder,
	decodeCursor,
	describeSchema,
	listOrders,
	salesSummary,
} from "./sales.ts";
import { AccessDenied, type TenantContext, resolveMembership } from "./tenant.ts";

// A recoverable error: tells the model what went wrong AND what to do next, instead of throwing.
function toolError(message: string) {
	return { isError: true, content: [{ type: "text" as const, text: message }] };
}

// The tenant context, put on the request by the /mcp lock (bottom of this file) after the token
// was verified, the membership re-checked and the tier looked up. Tools read it from here, never
// from their arguments.
type Ctx = { http?: { authInfo?: { extra?: Record<string, unknown> } } };
function who(ctx: Ctx): TenantContext {
	const tenant = ctx.http?.authInfo?.extra?.tenant as TenantContext | undefined;
	// Can't happen behind the lock; refusing is safer than guessing.
	if (!tenant) throw new AccessDenied("Not signed in.");
	return tenant;
}

// A database problem becomes a clear, recoverable tool error, and the details go to the log only
// (they can name tables or hosts, which the model and the user don't need).
async function fromDb<T>(work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
	try {
		return await work();
	} catch (error) {
		// Only the error code and the table/constraint name, never the message: Postgres messages and
		// details can quote row values (another company's, even), and rows never go into logs.
		const e = error as { code?: string; table?: string; constraint?: string };
		console.error(JSON.stringify({ event: "db_error", code: e.code ?? "unknown", table: e.table, constraint: e.constraint }));
		return toolError("The sales database didn't answer just now. Try again in a moment; if it keeps failing, tell the user the data is temporarily unavailable.");
	}
}

// Like fromDb, plus a clear message when the embeddings model fails (Workers AI unavailable or
// a wrong-sized vector): the search can't run, so say so instead of guessing.
async function fromSearch<T>(work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
	try {
		return await fromDb(work);
	} catch (error) {
		console.error(JSON.stringify({ event: "embedding_error", message: error instanceof EmbeddingError ? error.message : "unknown" }));
		return toolError("The search model didn't answer just now, so nothing was searched. Try again in a moment; don't answer from general knowledge.");
	}
}

// Rows are shown to the model as a small Markdown table, next to the same rows as structured data.
function asTable(rows: Record<string, unknown>[]): string {
	if (rows.length === 0) return "(no rows)";
	const cols = Object.keys(rows[0]!);
	const line = (cells: unknown[]) => `| ${cells.map((c) => String(c ?? "")).join(" | ")} |`;
	return [line(cols), line(cols.map(() => "---")), ...rows.map((r) => line(cols.map((c) => r[c])))].join("\n");
}

const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function buildServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-08", version: "1.0.0" });

	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Describe how the signed-in user's sales database is designed: its tables (customers, categories, products, orders, order_items), each table's columns and types, its primary key and its foreign keys. Use this when the user asks how the data is organized, what a table holds, how tables relate, or why the design is normalized. It returns the design, not the data.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				tables: z.array(
					z.object({
						table: z.string(),
						columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
						primaryKey: z.array(z.string()),
						foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string() })),
					}),
				),
			}),
			annotations: READ_ONLY,
		},
		async (_args, ctx) => {
			const identity = who(ctx); // the design is the same for every company, but every query still goes through forTenant
			return fromDb(async () => {
				const tables = await forTenant(identity, (db) => describeSchema(db));
				const text = tables
					.map(
						(t) =>
							`${t.table}: ${t.columns.map((c) => c.name).join(", ")}\n  primary key (${t.primaryKey.join(", ")})` +
							t.foreignKeys.map((f) => `\n  (${f.columns.join(", ")}) → ${f.references}`).join(""),
					)
					.join("\n");
				return {
					content: [
						{
							type: "text" as const,
							text: `The sales data is in third normal form: each fact is stored once, in the table it describes. Every key starts with org_id (the company), so no row can point at another company's row. order_items.unit_price is a copy on purpose: it keeps the price at the time of sale.\n\n${text}`,
						},
					],
					structuredContent: { tables },
				};
			});
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Answer one of ten common sales questions from the signed-in user's company data, using a fixed, reviewed query. Pick the question that matches what the user asks: " +
				Object.entries(BUSINESS_QUESTIONS)
					.map(([name, q]) => `${name} (${q.description})`)
					.join("; ") +
				". If the user's question isn't one of these, say so instead of guessing. Amounts are in Pakistani rupees (PKR).",
			inputSchema: z.object({
				question: z.enum(BUSINESS_QUESTION_NAMES).describe("Which question to answer."),
				limit: z.number().int().min(1).max(50).default(10).describe("How many rows to return (1 to 50, default 10)."),
			}),
			outputSchema: z.object({ question: z.string(), description: z.string(), rows: z.array(Row) }),
			annotations: READ_ONLY,
		},
		async ({ question, limit }, ctx) => {
			const identity = who(ctx);
			return fromDb(async () => {
				const rows = await forTenant(identity, (db) => answerBusinessQuestion(db, identity.orgId, question, limit));
				const { description } = BUSINESS_QUESTIONS[question];
				const text =
					rows.length === 0
						? "Your company has no sales data yet, so there is nothing to answer from."
						: `${description}\n\n${asTable(rows)}`;
				return { content: [{ type: "text" as const, text }], structuredContent: { question, description, rows } };
			});
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare the spreadsheet with the normalized design",
			description:
				"Ask the same question of the original flat sales spreadsheet and of the normalized (3NF) tables, and list the anomalies the spreadsheet causes, such as a customer with two cities or a category spelled two ways. Use this when the user asks why the data was redesigned, why the old spreadsheet gave wrong or inconsistent answers, or what normalization fixed. Questions: " +
				Object.entries(COMPARISONS)
					.map(([name, q]) => `${name} ("${q}")`)
					.join("; ") +
				".",
			inputSchema: z.object({ question: z.enum(COMPARISON_NAMES).describe("Which question to ask of both designs.") }),
			outputSchema: z.object({ question: z.string(), flat: z.array(Row), normalized: z.array(Row), anomalies: z.array(z.string()) }),
			annotations: READ_ONLY,
		},
		async ({ question }, ctx) => {
			const identity = who(ctx);
			return fromDb(async () => {
				const result = await forTenant(identity, (db) => compareDesigns(db, identity.orgId, question));
				const text = [
					result.question,
					"",
					"From the flat spreadsheet:",
					asTable(result.flat),
					"",
					"From the normalized tables:",
					asTable(result.normalized),
					"",
					result.anomalies.length ? `Anomalies:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}` : "No anomalies for this question.",
				].join("\n");
				return { content: [{ type: "text" as const, text }], structuredContent: result };
			});
		},
	);

	// A date the model sends, checked strictly: "2026-03-01", nothing else.
	const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine((d) => !Number.isNaN(Date.parse(d)), "Not a real date.");

	server.registerTool(
		"list_orders",
		{
			title: "List orders",
			description:
				"List the signed-in user's company orders, newest first, a page at a time, with each order's reference, date, customer, number of lines and total (PKR). Optional filters: a date range (from, to), part of a customer name, part of a product name. If the result has a nextCursor, more orders match: call again with the same filters and that cursor to get the next page. Only fetch more pages when the user wants them; for totals use get_sales_summary instead.",
			inputSchema: z.object({
				from: isoDate.optional().describe("First order date to include, YYYY-MM-DD."),
				to: isoDate.optional().describe("Last order date to include, YYYY-MM-DD."),
				customer: z.string().trim().min(1).max(80).optional().describe("Part of the customer's name, e.g. 'Karachi'."),
				product: z.string().trim().min(1).max(80).optional().describe("Part of a product name; only orders containing it are listed."),
				limit: z.number().int().min(1).max(25).default(10).describe("Orders per page (1 to 25, default 10)."),
				cursor: z.string().max(200).optional().describe("The nextCursor from the previous page. Leave out for the first page."),
			}),
			outputSchema: z.object({ orders: z.array(Row), nextCursor: z.string().nullable() }),
			annotations: READ_ONLY,
		},
		async ({ cursor, limit, ...filters }, ctx) => {
			const identity = who(ctx);
			const position = cursor ? decodeCursor(cursor) : null;
			if (cursor && !position) return toolError("That cursor isn't valid. Start again from the first page by leaving cursor out.");
			if (filters.from && filters.to && filters.from > filters.to) return toolError("'from' is after 'to'. Swap the two dates.");
			return fromDb(async () => {
				const page = await forTenant(identity, (db) => listOrders(db, identity.orgId, filters, limit, position));
				const text =
					page.orders.length === 0
						? "No orders match these filters."
						: `${asTable(page.orders)}\n\n${page.nextCursor ? `More orders match. To see the next page, call list_orders again with the same filters and cursor "${page.nextCursor}".` : "That is the last page."}`;
				return { content: [{ type: "text" as const, text }], structuredContent: page };
			});
		},
	);

	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Total orders, units and revenue (PKR) for the signed-in user's company, grouped by month, product or customer, optionally for a date range, plus the overall totals. Use it for questions like 'sales by month this year', 'which products sold best in March' or 'how much did each customer spend'. It returns a short summary, not every order.",
			inputSchema: z.object({
				by: z.enum(Object.keys(SUMMARY_GROUPS) as [SummaryGroup, ...SummaryGroup[]]).describe("Group the totals by month, product or customer."),
				from: isoDate.optional().describe("First order date to include, YYYY-MM-DD."),
				to: isoDate.optional().describe("Last order date to include, YYYY-MM-DD."),
				limit: z.number().int().min(1).max(50).default(12).describe("How many groups to return (1 to 50, default 12); the totals always cover everything."),
			}),
			outputSchema: z.object({
				by: z.string(),
				rows: z.array(Row),
				totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number(), groups: z.number() }),
			}),
			annotations: READ_ONLY,
		},
		async ({ by, from, to, limit }, ctx) => {
			const identity = who(ctx);
			if (from && to && from > to) return toolError("'from' is after 'to'. Swap the two dates.");
			return fromDb(async () => {
				const summary = await forTenant(identity, (db) => salesSummary(db, identity.orgId, by, { from, to }, limit));
				const { totals } = summary;
				const shown = summary.rows.length < totals.groups ? ` (top ${summary.rows.length} of ${totals.groups} ${by}s shown)` : "";
				const text =
					totals.orders === 0
						? "No sales in this period."
						: `Totals: ${totals.orders} orders, ${totals.units} units, PKR ${totals.revenue.toLocaleString("en-US")}${shown}.\n\n${asTable(summary.rows)}`;
				return { content: [{ type: "text" as const, text }], structuredContent: { by, ...summary } };
			});
		},
	);

	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Create a new sales order for the signed-in user's company: one existing customer and one or more existing products with quantities. Each line is charged at the product's current list price, which is saved on the line. The order and all its lines are saved together, or not at all. Use the exact customer and product names (answer_business_question can list them). Confirm the customer, products and quantities with the user before calling, because each call creates a new order.",
			inputSchema: z.object({
				customer: z.string().trim().min(1).max(120).describe("The customer's exact name, e.g. 'Karachi Foods'."),
				items: z
					.array(
						z.object({
							product: z.string().trim().min(1).max(120).describe("The product's exact name, e.g. 'Basmati Rice 5kg'."),
							quantity: z.number().int().min(1).max(10000).describe("How many units (a whole number, 1 to 10,000)."),
						}),
					)
					.min(1)
					.max(20)
					.describe("The order lines: 1 to 20 different products."),
				order_date: isoDate.optional().describe("The order date, YYYY-MM-DD. Leave out for today."),
			}),
			outputSchema: z.object({
				order_ref: z.string(),
				order_date: z.string(),
				customer: z.string(),
				lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
				total: z.number(),
			}),
			// It adds data (not read-only), never changes or deletes existing rows (not destructive),
			// and calling it twice makes two orders (not idempotent).
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ customer, items, order_date }, ctx) => {
			const identity = who(ctx);
			try {
				const order = await forTenant(identity, (db) => createOrder(db, identity.orgId, { customer, items, orderDate: order_date }));
				const lines = order.lines.map((l) => `- ${l.quantity} × ${l.product} at PKR ${l.unit_price}`).join("\n");
				return {
					content: [{ type: "text" as const, text: `Created order ${order.order_ref} for ${order.customer} on ${order.order_date}:\n${lines}\nTotal: PKR ${order.total.toLocaleString("en-US")}` }],
					structuredContent: order,
				};
			} catch (error) {
				// Nothing was saved: the transaction rolled back.
				if (error instanceof OrderProblem) return toolError(`${error.message} Nothing was saved.`);
				return fromDb(() => Promise.reject(error));
			}
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members (admins only)",
			description:
				"List the people in the signed-in user's company, with each person's name, email and role (admin or member). Only company admins may use this; for anyone else it returns an error saying so. Use it when an admin asks who is in their team or company.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				members: z.array(
					z.object({
						name: z.string(),
						email: z.string(),
						role: z.string().describe("admin or member"),
						joinedAt: z.string(),
					}),
				),
			}),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (_args, ctx) => {
			const me = who(ctx);
			// The role check runs on the server on every call. Hiding the tool wouldn't be enough:
			// anyone who knows its name could still call it.
			if (me.role !== "admin") {
				return toolError("Only company admins can list the company's members (403 Forbidden). Ask an admin of your company if you need this.");
			}
			const { results } = await env.AUTH_DB.prepare(
				`SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
				 FROM "member" m JOIN "user" u ON u."id" = m."userId"
				 WHERE m."organizationId" = ? ORDER BY m."createdAt" ASC LIMIT 200`,
			)
				.bind(me.orgId)
				.all<{ name: string; email: string; role: string; joinedAt: string | number }>();
			const members = results.map((r) => ({
				name: r.name,
				email: r.email,
				role: r.role.includes("admin") || r.role.includes("owner") ? "admin" : "member",
				joinedAt: new Date(r.joinedAt).toISOString(),
			}));
			const text = `Your company has ${members.length} member(s):\n` + members.map((m) => `- ${m.name} <${m.email}>, ${m.role}`).join("\n");
			return { content: [{ type: "text", text }], structuredContent: { members } };
		},
	);

	// ---------------------------------------------------------------- step 7: companies and settings

	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List every company the signed-in user belongs to, with their role in each, and say which one this connection is working in. A connection works in exactly one company, chosen when the user connected; no tool can switch it. To work in another company, the user removes and re-adds (or reconnects) the Stockroom connector and picks that company on the sign-in page. Use this when the user asks which companies they have, or asks to switch company.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				current: z.string().describe("The ID of the company this connection works in"),
				companies: z.array(z.object({ id: z.string(), name: z.string(), role: z.enum(["admin", "member"]), current: z.boolean() })),
			}),
			annotations: READ_ONLY,
		},
		async (_args, ctx) => {
			const me = who(ctx);
			const companies = (await companiesOf(me.userId)).map((c) => ({ ...c, current: c.id === me.orgId }));
			const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? "  ← this connection" : ""}`);
			const tail =
				companies.length > 1
					? "\n\nTo work in another company: reconnect the Stockroom connector and choose it on the sign-in page. A connection can't switch company by itself."
					: "";
			return { content: [{ type: "text", text: `You belong to ${companies.length} company(ies):\n${lines.join("\n")}${tail}` }], structuredContent: { current: me.orgId, companies } };
		},
	);

	server.registerTool(
		"get_company_settings",
		{
			title: "Get company settings",
			description:
				"Get the signed-in user's company settings: currency (ISO code such as PKR), the month the fiscal year starts (1–12), and the sales threshold above which an order counts as large. Use these when presenting money, fiscal years or 'large orders' to the user. Anyone in the company can read them.",
			inputSchema: z.object({}),
			outputSchema: Settings,
			annotations: READ_ONLY,
		},
		async (_args, ctx) => {
			const me = who(ctx);
			return fromDb(async () => {
				const { settings, from } = await getSettings(me);
				console.log(JSON.stringify({ event: "settings_read", org: me.orgId, from, requestId: me.requestId }));
				return {
					content: [{ type: "text", text: `Currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStart}, large orders from ${settings.salesThreshold} ${settings.currency}.` }],
					structuredContent: settings,
				};
			});
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Update company settings (admins only)",
			description:
				"Change one or more of the company's settings: currency (3-letter ISO code, e.g. USD), fiscal_year_start (month 1–12) or sales_threshold (a number, 0 or more). Give only the fields to change. Only company admins may do this; anyone else gets an error saying so. Confirm the new values with the user before calling.",
			inputSchema: z.object({
				currency: Settings.shape.currency.optional(),
				fiscal_year_start: Settings.shape.fiscalYearStart.optional(),
				sales_threshold: Settings.shape.salesThreshold.optional(),
			}),
			outputSchema: Settings,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ currency, fiscal_year_start, sales_threshold }, ctx) => {
			const me = who(ctx);
			if (me.role !== "admin") return toolError("Only company admins can change the company's settings (403 Forbidden). Ask an admin of your company.");
			if (currency === undefined && fiscal_year_start === undefined && sales_threshold === undefined) {
				return toolError("Nothing to change. Give currency, fiscal_year_start or sales_threshold.");
			}
			return fromDb(async () => {
				const settings = await updateSettings(me, { currency, fiscalYearStart: fiscal_year_start, salesThreshold: sales_threshold });
				return {
					content: [{ type: "text", text: `Saved. Currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStart}, large orders from ${settings.salesThreshold}.` }],
					structuredContent: settings,
				};
			});
		},
	);

	server.registerTool(
		"invite_member",
		{
			title: "Invite a member (admins only)",
			description:
				"Invite someone to the signed-in user's company by email, as 'member' (default) or 'admin'. Returns a link valid for 7 days that the admin must send to the person themselves: this server sends no email. The person opens the link, signs in or creates an account WITH THAT EMAIL, and joins. Only company admins may invite.",
			inputSchema: z.object({
				email: z.email().max(200),
				role: z.enum(["member", "admin"]).default("member"),
			}),
			outputSchema: z.object({ email: z.string(), role: z.enum(["member", "admin"]), expiresAt: z.string(), link: z.string() }),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ email, role }, ctx) => {
			const me = who(ctx);
			if (me.role !== "admin") return toolError("Only company admins can invite people (403 Forbidden). Ask an admin of your company.");
			try {
				const invite = await inviteMember(me, email, role);
				return {
					content: [{ type: "text", text: `Invitation for ${invite.email} (${invite.role}), valid until ${invite.expiresAt}. Send them this link yourself; they must sign in with that email:\n${invite.link}` }],
					structuredContent: invite,
				};
			} catch (error) {
				if (error instanceof MemberProblem) return toolError(error.message);
				throw error;
			}
		},
	);

	server.registerTool(
		"remove_member",
		{
			title: "Remove a member (admins only)",
			description:
				"Remove a person from the signed-in user's company, by their email. They lose access to the company's data on their very next request, even if their AI app is still connected. Admins can't remove themselves. Only company admins may do this. This is hard to undo (they'd need a new invitation): confirm the email with the user before calling.",
			inputSchema: z.object({ email: z.email().max(200) }),
			outputSchema: z.object({ email: z.string() }),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ email }, ctx) => {
			const me = who(ctx);
			if (me.role !== "admin") return toolError("Only company admins can remove people (403 Forbidden). Ask an admin of your company.");
			try {
				const removed = await removeMember(me, email);
				return { content: [{ type: "text", text: `${removed.email} was removed from the company. Their next request will be refused.` }], structuredContent: removed };
			} catch (error) {
				if (error instanceof MemberProblem) return toolError(error.message);
				throw error;
			}
		},
	);

	// ---------------------------------------------------------------- step 8: search by meaning

	server.registerTool(
		"search_sales_policy",
		{
			title: "Search the company's sales policies",
			description:
				"Search the signed-in user's company sales policies (discounts, returns, credit terms and any others the company added) by meaning, for a question in the user's own words, e.g. 'can I give 8% off?' or 'what if the goods arrive broken?'. Returns up to three rules, each with its document, line number and similarity (0 to 1). Answer ONLY from the returned rules and cite each one you use as (document, line N). If abstained is true, no rule is close enough: tell the user the company's policies don't cover this, and don't answer from general knowledge.",
			inputSchema: z.object({
				question: z.string().trim().min(3).max(500).describe("The user's question, in their own words."),
			}),
			outputSchema: z.object({
				passages: z.array(z.object({ document: z.string(), title: z.string(), line: z.number(), content: z.string(), similarity: z.number() })),
				abstained: z.boolean(),
				threshold: z.number().describe("The lowest similarity accepted"),
			}),
			annotations: READ_ONLY,
		},
		async ({ question }, ctx) => {
			const me = who(ctx);
			return fromSearch(async () => {
				const r = await searchPolicy(me, question);
				// Which rules were found and how close, without the question or the rules: never row data in logs.
				console.log(JSON.stringify({ event: "policy_search", org: me.orgId, hits: r.passages.length, closest: r.closest, abstained: r.abstained, requestId: me.requestId }));
				const text = r.abstained
					? "ABSTAINED: none of the company's policy rules is close enough to this question. Tell the user the company's policies don't cover it; don't answer from general knowledge."
					: `Matching rules (cite them as document, line):\n${r.passages.map((p) => `- (${p.document}, line ${p.line}, similarity ${p.similarity}) ${p.content}`).join("\n")}`;
				return { content: [{ type: "text", text }], structuredContent: { passages: r.passages, abstained: r.abstained, threshold: r.threshold } };
			});
		},
	);

	server.registerTool(
		"find_products",
		{
			title: "Find products by meaning",
			description:
				"Find the signed-in user's company products by what they are for, from their descriptions, e.g. 'something for washing clothes' or 'a snack for a party'. Returns the closest products with category, description, list price and similarity. Use the exact product names it returns when creating an order. If it returns no products, say nothing in the catalogue matches; don't suggest products that aren't listed.",
			inputSchema: z.object({
				looking_for: z.string().trim().min(3).max(300).describe("What the user wants, in their own words."),
				limit: z.number().int().min(1).max(10).default(5),
			}),
			outputSchema: z.object({
				products: z.array(z.object({ product: z.string(), category: z.string(), description: z.string(), listPrice: z.number(), similarity: z.number() })),
				threshold: z.number(),
			}),
			annotations: READ_ONLY,
		},
		async ({ looking_for, limit }, ctx) => {
			const me = who(ctx);
			return fromSearch(async () => {
				const r = await findProducts(me, looking_for, limit);
				const text = r.products.length
					? r.products.map((p) => `- ${p.product} (${p.category}, ${p.listPrice}): ${p.description} [similarity ${p.similarity}]`).join("\n")
					: "No product in the company's catalogue matches that closely enough.";
				return { content: [{ type: "text", text }], structuredContent: r };
			});
		},
	);

	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a policy document (admins only)",
			description:
				"Add a sales policy document to the signed-in user's company, or replace the existing one with the same document_id. The text is a title line followed by numbered rules ('1. ...', '2. ...'); each rule becomes one searchable passage. Replacing removes every rule of the old version. Only company admins may do this. Show the user the document_id and the rules and get their OK before calling.",
			inputSchema: z.object({
				document_id: z.string().regex(/^[a-z0-9-]{1,40}$/).describe("A short lowercase ID such as 'returns' or 'delivery-charges'."),
				text: z.string().min(10).max(MAX_DOCUMENT_CHARS).describe("Title on the first line, then one numbered rule per line."),
			}),
			outputSchema: z.object({ document_id: z.string(), title: z.string(), rules: z.number() }),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ document_id, text }, ctx) => {
			const me = who(ctx);
			if (me.role !== "admin") return toolError("Only company admins can add or change policy documents (403 Forbidden). Ask an admin of your company.");
			return fromSearch(async () => {
				try {
					const r = await replaceDocument(me, document_id, text);
					return {
						content: [{ type: "text", text: `Saved "${r.title}" as ${document_id} with ${r.rules} rule(s). It is searchable now.` }],
						structuredContent: { document_id, ...r },
					};
				} catch (error) {
					if (error instanceof DocumentProblem) return toolError(error.message);
					throw error;
				}
			});
		},
	);

	return server;
}

// Created once at module level. It keeps no request data, only the recipe (the factory).
// The web apps that may call /mcp with a browser Origin header. The default list has only
// localhost and this server's own address, which made Claude's and ChatGPT's calls fail with
// 403 "Invalid Origin". Every call still needs a valid signed token, so this list is not the lock.
const ALLOWED_ORIGIN_HOSTS = [
	"localhost",
	"127.0.0.1",
	"[::1]",
	new URL(baseURL).hostname,
	"claude.ai",
	"claude.com",
	"chatgpt.com",
	"chat.openai.com",
];
const mcpHandler = createMcpHandler(buildServer, { route: "/mcp", allowedOriginHostnames: ALLOWED_ORIGIN_HOSTS });

// A 403 in JSON-RPC shape: the token was fine, but this person may not use this company's data.
function forbidden(message: string): Response {
	return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
}

// 🔒 The lock on /mcp. requireMcpAuth checks the token's signature, issuer, audience (it must be
// for THIS server's /mcp) and expiry. Without a valid token it answers 401 with a WWW-Authenticate
// header pointing at /.well-known/oauth-protected-resource, which is how Claude and ChatGPT
// discover where to sign in.
// Its type is written out because the Worker's Env type is generated from this file's exports.
const protectedMcp: (request: Request) => Promise<Response> = requireMcpAuth(
	auth,
	async (request, claims) => {
		// The tenant context, built once for this request:
		//   membership and role → D1, read NOW (a removed member or demoted admin is caught here)
		//   tier and database   → the tenants table in the shared database
		let tenant: TenantContext;
		try {
			const membership = await resolveMembership(env.AUTH_DB, claims);
			const { tier, database } = await lookupTier(membership.orgId);
			tenant = { ...membership, tier, database, requestId: crypto.randomUUID() };
		} catch (error) {
			if (error instanceof AccessDenied) return forbidden(error.message);
			throw error;
		}
		const token = request.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
		const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "unknown";
		const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
		return mcpHandler.fetch(request, {
			authInfo: {
				token,
				clientId,
				scopes,
				expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
				resource: new URL(mcpResource),
				extra: { tenant },
			},
		});
	},
	{ resource: mcpResource },
);

const worker: ExportedHandler<Env> = {
	async fetch(request: Request): Promise<Response> {
		const response = await route(request);
		// One short log line per request: method, path, MCP method and status. Never headers,
		// tokens, cookies or query strings, which carry secrets during sign-in.
		const { pathname } = new URL(request.url);
		console.log(
			JSON.stringify({ method: request.method, path: pathname, mcpMethod: request.headers.get("mcp-method") ?? undefined, status: response.status }),
		);
		return response;
	},
};

function route(request: Request): Promise<Response> | Response {
	const { pathname } = new URL(request.url);
	if (pathname === "/mcp") return protectedMcp(request);
	// Better Auth answers its own endpoints and the discovery documents.
	if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) return auth.handler(request);
	if (request.method === "GET" && pathname === "/login") return loginPage();
	if (request.method === "GET" && pathname === "/consent") return consentPage();
	if (request.method === "GET" && pathname === "/choose-company") return chooseCompanyPage();
	if (request.method === "GET" && pathname === "/accept-invitation") return acceptInvitationPage();
	if (request.method === "GET" && pathname === "/") return Response.redirect(new URL("/login", request.url).toString(), 302);
	return new Response("Not found", { status: 404 });
}

export default worker;
