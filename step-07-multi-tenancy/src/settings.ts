// Per-company settings: currency, the month the fiscal year starts, and a sales threshold.
//
//   Neon (company_settings, row-level security)  the source of truth
//   Workers KV (SETTINGS_CACHE)                   a cache, under org:<orgId>:settings
//
//   get    → KV hit?  yes → return it
//                     no  → read Neon (forTenant) → put it in KV for 5 minutes → return it
//   update → write Neon (forTenant) → delete the KV entry, so the next read fetches the new values
//
// The KV key comes from tenantKey(ctx, "settings"), built from the verified company, so one
// company's cached settings can never be served to another. KV is eventually consistent: another
// Cloudflare location may serve the old cached copy for up to about a minute after an update.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db.ts";
import { type TenantContext, tenantKey } from "./tenant.ts";

export const Settings = z.object({
	currency: z.string().regex(/^[A-Z]{3}$/).describe("ISO 4217 code, e.g. PKR, USD, AED"),
	fiscalYearStart: z.number().int().min(1).max(12).describe("The month the fiscal year starts: 1 = January … 12 = December"),
	salesThreshold: z.number().min(0).max(1_000_000_000).describe("Orders at or above this total count as large orders"),
});
export type Settings = z.infer<typeof Settings>;

// What a company gets before anyone changes anything (the same as the column defaults).
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscalYearStart: 7, salesThreshold: 0 };
const CACHE_SECONDS = 300;

type Ctx = Pick<TenantContext, "orgId" | "userId" | "database" | "tier" | "requestId">;

export async function getSettings(ctx: Ctx): Promise<{ settings: Settings; from: "cache" | "database" }> {
	const key = tenantKey(ctx, "settings");
	const cached = Settings.safeParse(await env.SETTINGS_CACHE.get(key, "json"));
	if (cached.success) return { settings: cached.data, from: "cache" };

	const settings = await forTenant(ctx, async (db) => {
		const { rows } = await db.query<{ currency: string; fiscal_year_start: number; sales_threshold: string }>(
			"SELECT currency, fiscal_year_start, sales_threshold FROM company_settings WHERE org_id = $1",
			[ctx.orgId],
		);
		const row = rows[0];
		return row ? { currency: row.currency, fiscalYearStart: row.fiscal_year_start, salesThreshold: Number(row.sales_threshold) } : DEFAULT_SETTINGS;
	});
	await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
	return { settings, from: "database" };
}

// Saves only the fields given; the rest keep their current values.
export async function updateSettings(ctx: Ctx, changes: Partial<Settings>): Promise<Settings> {
	const settings = await forTenant(ctx, async (db) => {
		const { rows } = await db.query<{ currency: string; fiscal_year_start: number; sales_threshold: string }>(
			`INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
			 VALUES ($1, COALESCE($2, 'PKR'), COALESCE($3, 7), COALESCE($4, 0), $5)
			 ON CONFLICT (org_id) DO UPDATE SET
			   currency          = COALESCE($2, company_settings.currency),
			   fiscal_year_start = COALESCE($3, company_settings.fiscal_year_start),
			   sales_threshold   = COALESCE($4, company_settings.sales_threshold),
			   updated_at = now(), updated_by = $5
			 RETURNING currency, fiscal_year_start, sales_threshold`,
			[ctx.orgId, changes.currency ?? null, changes.fiscalYearStart ?? null, changes.salesThreshold ?? null, ctx.userId],
		);
		const row = rows[0]!;
		return { currency: row.currency, fiscalYearStart: row.fiscal_year_start, salesThreshold: Number(row.sales_threshold) };
	});
	// After the database write succeeded: drop the stale copy.
	await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings"));
	return settings;
}
