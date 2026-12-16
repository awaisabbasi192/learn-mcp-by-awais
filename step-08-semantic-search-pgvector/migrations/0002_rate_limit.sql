-- Sign-in attempt counts for Better Auth's rate limiter (see rateLimitOptions in src/auth-plugins.ts).
-- Kept in D1 so every copy of the Worker counts the same attempts.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
