// Unit tests for src/tenant.ts: the tenant context and the tenant-scoped names built from it.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { AccessDenied, resolveMembership, tenantEnvelope, tenantKey, tenantObjectName, toRole } from "../../src/tenant.ts";

const ctx = { orgId: "orgA", userId: "u1", requestId: "r1" };

describe("tenant-scoped names", () => {
	it("starts every KV key with the company", () => {
		expect(tenantKey(ctx, "settings")).toBe("org:orgA:settings");
		expect(tenantKey(ctx, "report", "2026-12")).toBe("org:orgA:report:2026-12");
	});

	it("refuses a part that could fake another company's prefix", () => {
		// "x:org:orgB" would otherwise build org:orgA:x:org:orgB, which looks like it belongs to orgB.
		expect(() => tenantKey(ctx, "x:org:orgB")).toThrow(/Not allowed/);
		expect(() => tenantKey(ctx, "")).toThrow(/Not allowed/);
		expect(() => tenantKey({ orgId: "orgA:evil" }, "settings")).toThrow(/Not allowed/);
		expect(() => tenantKey(ctx)).toThrow(/Say what the key is for/);
	});

	it("names Durable Objects per person per company, or per company", () => {
		expect(tenantObjectName(ctx)).toBe("org:orgA:user:u1");
		expect(tenantObjectName(ctx, "company")).toBe("org:orgA");
		// The same person in another company gets a different object.
		expect(tenantObjectName({ ...ctx, orgId: "orgB" })).not.toBe(tenantObjectName(ctx));
	});

	it("puts the company, user and request on every background envelope", () => {
		expect(tenantEnvelope({ ...ctx, role: "admin" } as never)).toEqual({ orgId: "orgA", userId: "u1", requestId: "r1" });
	});
});

describe("resolving the tenant from the token", () => {
	it("maps Better Auth's roles to admin or member", () => {
		expect(toRole("owner")).toBe("admin");
		expect(toRole("admin")).toBe("admin");
		expect(toRole("member,admin")).toBe("admin");
		expect(toRole("member")).toBe("member");
		expect(toRole("anything-else")).toBe("member");
	});

	it("refuses a token with no company or no user in it", async () => {
		await expect(resolveMembership(env.AUTH_DB, { sub: "u1" })).rejects.toThrow(AccessDenied);
		await expect(resolveMembership(env.AUTH_DB, { org_id: "orgA" })).rejects.toThrow(AccessDenied);
	});

	it("refuses a company the user isn't a member of, whatever the token says", async () => {
		await expect(resolveMembership(env.AUTH_DB, { sub: "nobody", org_id: "orgA" })).rejects.toThrow(/no longer a member/);
	});
});
