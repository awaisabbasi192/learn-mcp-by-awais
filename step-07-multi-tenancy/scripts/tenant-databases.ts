// Every tenant database on a Neon branch, and the Worker binding that reaches each one.
// Add a line here (and a Hyperdrive binding in cloudflare.config.ts) for each new dedicated database.
//
//   neondb                the SHARED database: most companies, kept apart by row-level security
//   stockroom_enterprise  a DEDICATED database for one enterprise company

export const TENANT_DATABASES = [
	{ database: "neondb", binding: "HYPERDRIVE" },
	{ database: "stockroom_enterprise", binding: "HYPERDRIVE_ENTERPRISE" },
] as const;
