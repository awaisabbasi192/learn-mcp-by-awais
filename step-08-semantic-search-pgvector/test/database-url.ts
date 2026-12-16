// Where the two test Postgres engines (PGlite, started in test/global-setup.ts) listen. Plain TCP on
// this computer only, with a throwaway password: never a real database.
//   TEST_DATABASE_URL             stands in for the SHARED database (HYPERDRIVE)
//   TEST_ENTERPRISE_DATABASE_URL  stands in for the DEDICATED enterprise database (HYPERDRIVE_ENTERPRISE)
export const TEST_DATABASE_PORT = 54329;
export const TEST_ENTERPRISE_DATABASE_PORT = 54330;
export const TEST_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${TEST_DATABASE_PORT}/postgres`;
export const TEST_ENTERPRISE_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${TEST_ENTERPRISE_DATABASE_PORT}/postgres`;
