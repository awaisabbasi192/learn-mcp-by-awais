// The sales queries behind the tools. Every one is FIXED SQL written and reviewed here; the model
// only picks which one to run. It can never send SQL of its own.
//
// Every query takes the company as $1 and filters on org_id = $1, so a company only ever sees its
// own rows. The company comes from the verified token (see src/tenant.ts), never from the model.

import type { ClientBase } from "pg";

type Row = Record<string, string | number | null>;

// ---------------------------------------------------------------- answer_business_question

// $1 = the company, $2 = how many rows to return. Money is rounded to 2 decimals and returned as a
// number (::float8), because pg returns Postgres numeric values as text.
const LINE_TOTAL = "oi.quantity * oi.unit_price";

export const BUSINESS_QUESTIONS = {
	monthly_revenue: {
		description: "Revenue and number of orders for each month, oldest first.",
		sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
		             count(DISTINCT o.order_id)::int AS orders,
		             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
		      FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		      WHERE o.org_id = $1
		      GROUP BY 1 ORDER BY 1 LIMIT $2`,
	},
	top_products: {
		description: "Products that brought in the most revenue.",
		sql: `SELECT p.name AS product, c.name AS category,
		             sum(oi.quantity)::int AS units,
		             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
		      FROM order_items oi
		      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
		      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
		      WHERE oi.org_id = $1
		      GROUP BY p.name, c.name ORDER BY revenue DESC LIMIT $2`,
	},
	top_products_by_units: {
		description: "Products sold in the largest quantities (units), whatever their price.",
		sql: `SELECT p.name AS product, sum(oi.quantity)::int AS units,
		             count(DISTINCT oi.order_id)::int AS orders
		      FROM order_items oi
		      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
		      WHERE oi.org_id = $1
		      GROUP BY p.name ORDER BY units DESC LIMIT $2`,
	},
	best_customers: {
		description: "Customers who spent the most, with their city and number of orders.",
		sql: `SELECT cu.name AS customer, cu.city,
		             count(DISTINCT o.order_id)::int AS orders,
		             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
		      FROM customers cu
		      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
		      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		      WHERE cu.org_id = $1
		      GROUP BY cu.name, cu.city ORDER BY revenue DESC LIMIT $2`,
	},
	revenue_by_category: {
		description: "Revenue and units for each product category.",
		sql: `SELECT c.name AS category, sum(oi.quantity)::int AS units,
		             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
		      FROM order_items oi
		      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
		      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
		      WHERE oi.org_id = $1
		      GROUP BY c.name ORDER BY revenue DESC LIMIT $2`,
	},
	revenue_by_city: {
		description: "Revenue for each customer city.",
		sql: `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
		             round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
		      FROM customers cu
		      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
		      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		      WHERE cu.org_id = $1
		      GROUP BY cu.city ORDER BY revenue DESC LIMIT $2`,
	},
	average_order_value: {
		description: "Number of orders, total revenue and the average value of one order, for each quarter.",
		sql: `SELECT to_char(t.order_date, 'YYYY-"Q"Q') AS quarter,
		             count(*)::int AS orders,
		             round(sum(t.total), 2)::float8 AS revenue,
		             round(avg(t.total), 2)::float8 AS average_order_value
		      FROM (SELECT o.order_id, o.order_date, sum(${LINE_TOTAL}) AS total
		            FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		            WHERE o.org_id = $1
		            GROUP BY o.order_id, o.order_date) AS t
		      GROUP BY 1 ORDER BY 1 LIMIT $2`,
	},
	repeat_customers: {
		description: "Customers ordered by how often they buy, with their first and last order dates.",
		sql: `SELECT cu.name AS customer, count(o.order_id)::int AS orders,
		             to_char(min(o.order_date), 'YYYY-MM-DD') AS first_order,
		             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
		      FROM customers cu
		      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
		      WHERE cu.org_id = $1
		      GROUP BY cu.name ORDER BY orders DESC, cu.name LIMIT $2`,
	},
	quiet_customers: {
		description: "Customers whose most recent order is the oldest: the ones to call first.",
		sql: `SELECT cu.name AS customer, cu.city,
		             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
		             count(o.order_id)::int AS orders
		      FROM customers cu
		      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
		      WHERE cu.org_id = $1
		      GROUP BY cu.name, cu.city ORDER BY max(o.order_date) ASC LIMIT $2`,
	},
	price_changes: {
		description:
			"Products sold at more than one price during the year, with the lowest and highest sale price and today's list price. Shows why each order line keeps its own price.",
		sql: `SELECT p.name AS product,
		             min(oi.unit_price)::float8 AS lowest_sale_price,
		             max(oi.unit_price)::float8 AS highest_sale_price,
		             p.list_price::float8 AS list_price_now
		      FROM order_items oi
		      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
		      WHERE oi.org_id = $1
		      GROUP BY p.name, p.list_price
		      HAVING min(oi.unit_price) <> max(oi.unit_price)
		      ORDER BY p.name LIMIT $2`,
	},
} as const satisfies Record<string, { description: string; sql: string }>;

export type BusinessQuestion = keyof typeof BUSINESS_QUESTIONS;
export const BUSINESS_QUESTION_NAMES = Object.keys(BUSINESS_QUESTIONS) as [BusinessQuestion, ...BusinessQuestion[]];

export async function answerBusinessQuestion(db: ClientBase, orgId: string, question: BusinessQuestion, limit: number): Promise<Row[]> {
	const { rows } = await db.query<Row>(BUSINESS_QUESTIONS[question].sql, [orgId, limit]);
	return rows;
}

// ---------------------------------------------------------------- compare_designs

// The same question asked two ways: of the flat spreadsheet (staging.flat_sales) and of the
// normalized tables. Each comparison returns both answers and the anomalies the flat one shows.
export const COMPARISONS = {
	customer_cities: "Which city is each customer in?",
	category_names: "Which product categories are there?",
	revenue_by_city: "How much revenue came from each city?",
} as const;
export type Comparison = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [Comparison, ...Comparison[]];

export type ComparisonResult = { question: string; flat: Row[]; normalized: Row[]; anomalies: string[] };

export async function compareDesigns(db: ClientBase, orgId: string, which: Comparison): Promise<ComparisonResult> {
	const question = COMPARISONS[which];
	if (which === "customer_cities") {
		const flat = (
			await db.query<Row>(
				// Each city with how many rows say it, e.g. "Karachi (21 rows), Lahore (14 rows)", so the
				// model can report the real numbers instead of guessing them.
				`SELECT customer AS customer,
				        string_agg(city || ' (' || rows || ' rows)', ', ' ORDER BY rows DESC, city) AS cities,
				        count(*)::int AS city_count
				 FROM (SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows
				       FROM staging.flat_sales WHERE org_id = $1
				       GROUP BY customer_name, customer_city) AS per_city
				 GROUP BY customer ORDER BY city_count DESC, customer`,
				[orgId],
			)
		).rows;
		const normalized = (await db.query<Row>(`SELECT name AS customer, city FROM customers WHERE org_id = $1 ORDER BY name`, [orgId])).rows;
		const anomalies = flat
			.filter((r) => Number(r.city_count) > 1)
			.map((r) => `Update anomaly: the spreadsheet gives ${r.customer} ${r.city_count} cities (${r.cities}), because the city is typed again on every row. The customers table stores it once.`);
		return { question, flat, normalized, anomalies };
	}
	if (which === "category_names") {
		const flat = (
			await db.query<Row>(
				`SELECT trim(c) AS category, count(*)::int AS rows
				 FROM staging.flat_sales, unnest(string_to_array(categories, ';')) AS c
				 WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
				[orgId],
			)
		).rows;
		const normalized = (await db.query<Row>(`SELECT name AS category FROM categories WHERE org_id = $1 ORDER BY name`, [orgId])).rows;
		const anomalies =
			flat.length > normalized.length
				? [
						`Update anomaly: the spreadsheet has ${flat.length} category spellings but only ${normalized.length} real categories (for example "Grocery" and "Groceries"), because the name is typed on every row. In the normalized design each category is one row, and products point to it by key.`,
					]
				: [];
		return { question, flat, normalized, anomalies };
	}
	// revenue_by_city. In the spreadsheet, a cell such as "2; 5" can't be multiplied, so those rows
	// can't be added up at all without first fixing the design (1NF).
	const flat = (
		await db.query<Row>(
			`SELECT customer_city AS city, round(sum(quantities::int * unit_prices::numeric), 2)::float8 AS revenue
			 FROM staging.flat_sales
			 WHERE org_id = $1 AND quantities NOT LIKE '%;%'
			 GROUP BY 1 ORDER BY revenue DESC`,
			[orgId],
		)
	).rows;
	const skipped = (
		await db.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM staging.flat_sales WHERE org_id = $1 AND quantities LIKE '%;%'`, [orgId])
	).rows[0]?.rows;
	const normalized = await answerBusinessQuestion(db, orgId, "revenue_by_city", 50);
	const anomalies: string[] = [];
	if (skipped) anomalies.push(`1NF break: ${skipped} spreadsheet rows hold several products in one cell, so their revenue can't be added up and is missing from the flat answer.`);
	const flatCities = new Set(flat.map((r) => r.city));
	const extra = [...flatCities].filter((c) => !normalized.some((r) => r.city === c));
	if (extra.length || flat.length !== normalized.length) {
		anomalies.push(
			`Update anomaly: the spreadsheet splits some customers' sales across more than one city (it lists ${flat.length} cities, the normalized design ${normalized.length}), so revenue lands in the wrong city.`,
		);
	}
	return { question, flat, normalized, anomalies };
}

// ---------------------------------------------------------------- describe_schema

export type TableDescription = {
	table: string;
	columns: { name: string; type: string; nullable: boolean }[];
	primaryKey: string[];
	foreignKeys: { columns: string[]; references: string }[];
};

// Reads the design from Postgres's own catalog, so it always matches what the migrations created.
// Only the normalized tables in the public schema; schema_migrations is bookkeeping, not business.
export async function describeSchema(db: ClientBase): Promise<TableDescription[]> {
	const columns = (
		await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
			`SELECT table_name, column_name, data_type, is_nullable
			 FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name NOT IN ('schema_migrations', 'tenants', 'company_settings', 'policy_documents', 'policy_passages')
			 ORDER BY table_name, ordinal_position`,
		)
	).rows;
	const keys = (
		await db.query<{ table_name: string; kind: string; columns: string[]; references: string | null }>(
			`SELECT rel.relname AS table_name, con.contype AS kind,
			        array_agg(att.attname::text ORDER BY k.ord) AS columns,
			        CASE WHEN con.contype = 'f' THEN
			          con.confrelid::regclass::text || ' (' ||
			          (SELECT string_agg(a2.attname, ', ' ORDER BY f.ord)
			           FROM unnest(con.confkey) WITH ORDINALITY AS f(attnum, ord)
			           JOIN pg_attribute a2 ON a2.attrelid = con.confrelid AND a2.attnum = f.attnum) || ')'
			        END AS references
			 FROM pg_constraint con
			 JOIN pg_class rel ON rel.oid = con.conrelid
			 JOIN pg_namespace ns ON ns.oid = rel.relnamespace
			 CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
			 JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
			 WHERE ns.nspname = 'public' AND con.contype IN ('p', 'f') AND rel.relname NOT IN ('schema_migrations', 'tenants', 'company_settings', 'policy_documents', 'policy_passages')
			 GROUP BY rel.relname, con.oid, con.contype, con.confrelid, con.confkey`,
		)
	).rows;
	const tables = [...new Set(columns.map((c) => c.table_name))];
	return tables.map((table) => ({
		table,
		columns: columns.filter((c) => c.table_name === table).map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
		primaryKey: keys.find((k) => k.table_name === table && k.kind === "p")?.columns ?? [],
		foreignKeys: keys.filter((k) => k.table_name === table && k.kind === "f").map((k) => ({ columns: k.columns, references: k.references ?? "" })),
	}));
}

// ---------------------------------------------------------------- list_orders

// Keyset ("cursor") pagination: each page ends with the date and ID of its last order, and the
// next page starts just after it. Unlike OFFSET, it stays correct when new orders arrive between
// pages, and it never re-reads the rows it skips. The cursor is opaque to the model: it just
// passes it back.
export type OrderFilters = { from?: string; to?: string; customer?: string; product?: string };
type Cursor = { d: string; id: number };

export function encodeCursor(c: Cursor): string {
	return btoa(JSON.stringify(c)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
// Returns null for anything that isn't a cursor this server made, so the tool can say so clearly.
export function decodeCursor(cursor: string): Cursor | null {
	try {
		const c = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/"))) as Cursor;
		return /^\d{4}-\d{2}-\d{2}$/.test(c.d) && Number.isInteger(c.id) ? c : null;
	} catch {
		return null;
	}
}

// "50%_off" typed by a user must match those characters, not act as LIKE wildcards.
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export async function listOrders(db: ClientBase, orgId: string, filters: OrderFilters, limit: number, cursor: Cursor | null) {
	const { rows } = await db.query<Row & { order_id: number; order_date: string }>(
		`SELECT o.order_id, o.order_ref, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.name AS customer,
		        count(*)::int AS lines, round(sum(oi.quantity * oi.unit_price), 2)::float8 AS total
		 FROM orders o
		 JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
		 JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		 WHERE o.org_id = $1
		   AND ($2::date IS NULL OR o.order_date >= $2::date)
		   AND ($3::date IS NULL OR o.order_date <= $3::date)
		   AND ($4::text IS NULL OR cu.name ILIKE $4)
		   AND ($5::text IS NULL OR EXISTS (
		         SELECT 1 FROM order_items x
		         JOIN products p ON p.org_id = x.org_id AND p.product_id = x.product_id
		         WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND p.name ILIKE $5))
		   AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
		 GROUP BY o.order_id, o.order_ref, o.order_date, cu.name
		 ORDER BY o.order_date DESC, o.order_id DESC
		 LIMIT $8`,
		[
			orgId,
			filters.from ?? null,
			filters.to ?? null,
			filters.customer ? likePattern(filters.customer) : null,
			filters.product ? likePattern(filters.product) : null,
			cursor?.d ?? null,
			cursor?.id ?? null,
			limit + 1, // one extra row tells us whether there is a next page
		],
	);
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	const nextCursor = rows.length > limit && last ? encodeCursor({ d: last.order_date, id: last.order_id }) : null;
	return { orders: page, nextCursor };
}

// ---------------------------------------------------------------- get_sales_summary

// Totals grouped by one dimension. The grouping is picked from this fixed list (never pasted from
// the model's input), so the SQL stays fixed and reviewed.
export const SUMMARY_GROUPS = {
	month: "to_char(o.order_date, 'YYYY-MM')",
	product: "p.name",
	customer: "cu.name",
} as const;
export type SummaryGroup = keyof typeof SUMMARY_GROUPS;

export async function salesSummary(db: ClientBase, orgId: string, by: SummaryGroup, range: { from?: string; to?: string }, limit: number) {
	const group = SUMMARY_GROUPS[by];
	const where = `o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)`;
	const joins = `FROM orders o
		 JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		 JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
		 JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id`;
	const params = [orgId, range.from ?? null, range.to ?? null];
	const { rows } = await db.query<Row>(
		`SELECT ${group} AS ${by}, count(DISTINCT o.order_id)::int AS orders, sum(oi.quantity)::int AS units,
		        round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
		 ${joins} WHERE ${where}
		 GROUP BY 1 ORDER BY ${by === "month" ? "1" : "revenue DESC"} LIMIT $4`,
		[...params, limit],
	);
	const totals = (
		await db.query<{ orders: number; units: number; revenue: number; groups: number }>(
			`SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(oi.quantity), 0)::int AS units,
			        coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 AS revenue,
			        count(DISTINCT ${group})::int AS groups
			 ${joins} WHERE ${where}`,
			params,
		)
	).rows[0]!;
	return { rows, totals };
}

// ---------------------------------------------------------------- create_order

// A problem the user can fix (unknown customer, unknown product...). The tool turns it into a
// clear, recoverable error; anything else is a real failure.
export class OrderProblem extends Error {}

export type NewOrder = { customer: string; items: { product: string; quantity: number }[]; orderDate?: string };

// Runs inside forTenant's transaction, so the order and all its lines are saved together or not
// at all. "Not found" reads the same whether a name doesn't exist or belongs to another company:
// row-level security hides the other company's rows, so the server can't even tell the difference.
export async function createOrder(db: ClientBase, orgId: string, order: NewOrder) {
	const customers = (
		await db.query<{ customer_id: number; name: string }>(
			"SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(name) = lower($2)",
			[orgId, order.customer.trim()],
		)
	).rows;
	if (customers.length !== 1) {
		throw new OrderProblem(`No customer named "${order.customer}" was found. Ask the user for the exact name, or look it up with answer_business_question (best_customers).`);
	}
	const customer = customers[0]!;

	const names = order.items.map((i) => i.product.trim().toLowerCase());
	if (new Set(names).size !== names.length) {
		throw new OrderProblem("The same product is listed twice. Put it once, with the total quantity.");
	}
	const products = (
		await db.query<{ product_id: number; name: string; list_price: number }>(
			"SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])",
			[orgId, names],
		)
	).rows;
	const missing = order.items.filter((i) => !products.some((p) => p.name.toLowerCase() === i.product.trim().toLowerCase()));
	if (missing.length) {
		throw new OrderProblem(`No product named ${missing.map((m) => `"${m.product}"`).join(", ")} was found. Use the exact product name (top_products lists them).`);
	}

	const orderId = Number((await db.query<{ id: string }>("SELECT nextval('order_id_seq') AS id")).rows[0]!.id);
	const orderRef = `WEB-${orderId}`;
	const orderDate = order.orderDate ?? new Date().toISOString().slice(0, 10);
	await db.query("INSERT INTO orders (org_id, order_id, order_ref, customer_id, order_date) VALUES ($1, $2, $3, $4, $5)", [
		orgId,
		orderId,
		orderRef,
		customer.customer_id,
		orderDate,
	]);
	const lines = order.items.map((item) => {
		const product = products.find((p) => p.name.toLowerCase() === item.product.trim().toLowerCase())!;
		// The copy on purpose (step 5): today's list price is stored on the line, so a later price
		// change never rewrites what this order cost.
		return { product: product.name, product_id: product.product_id, quantity: item.quantity, unit_price: product.list_price };
	});
	for (const line of lines) {
		await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)", [
			orgId,
			orderId,
			line.product_id,
			line.quantity,
			line.unit_price,
		]);
	}
	const total = Math.round(lines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0) * 100) / 100;
	return {
		order_ref: orderRef,
		order_date: orderDate,
		customer: customer.name,
		lines: lines.map(({ product, quantity, unit_price }) => ({ product, quantity, unit_price })),
		total,
	};
}
