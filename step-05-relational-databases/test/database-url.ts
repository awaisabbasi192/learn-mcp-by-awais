// Where the test Postgres (PGlite, started in test/global-setup.ts) listens. Plain TCP on this
// computer only, with a throwaway password: never a real database.
export const TEST_DATABASE_PORT = 54329;
export const TEST_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${TEST_DATABASE_PORT}/postgres`;
