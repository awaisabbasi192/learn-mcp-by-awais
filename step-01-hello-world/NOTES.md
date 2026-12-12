Live MCP URL: https://learn-mcp-step-01.awaisabbaxi08.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two tools:

- `greet(name)`: returns a friendly greeting.
- `get_time(timezone?)`: returns the current time in an IANA time zone (UTC if left out), with a clear error for an invalid zone.

The handler (`createMcpHandler` from `agents/mcp/server`) is created once; for every request it calls a factory that builds a fresh `McpServer` (MCP SDK v2, `@modelcontextprotocol/server` 2.4.0), so no request data is shared between users.

## Run, test and deploy

Run these from this folder (`step-01-hello-world/`):

| Command | What it does |
| --- | --- |
| `npm install` | Installs the libraries |
| `npm run dev` | Runs the server locally at `http://localhost:5173/mcp` |
| `npx @modelcontextprotocol/inspector` | Opens the MCP Inspector: choose Streamable HTTP, paste the `/mcp` URL, Connect, then List Tools |
| `npm test` | Runs the tests in the Workers runtime, including 20 concurrent `greet` calls that must not mix up names |
| `npm run typecheck` | Generates Worker types and type-checks with TypeScript |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-01` to Cloudflare |

## What happened along the way

- The first test run failed with **403**: the handler refuses requests without an allowed `Host` header (DNS rebinding protection). Calling the Worker directly in a test sends no `Host`, so the test now sets `Host: localhost`. The server's protection stays on.
- The first deploy stopped because the account had no `workers.dev` subdomain yet; it was set in the Cloudflare dashboard.
- The new subdomain's HTTPS certificate took about 2 to 3 minutes before the live URL answered.

## Screenshots

- `claude.png`: Claude calling `greet`
- `chatgpt.png`: ChatGPT calling `greet`

## Reflection

- What I learned: An MCP server gives an AI new tools (like `greet`), and by deploying it on Cloudflare, both Claude and ChatGPT connected to it through the same URL.
- What was hard, and how I got past it: The test failed the first time with a 403 error because the Host header was missing (a security check); I added the header and then the test passed.
- What I will learn next on my own: How to write good tool descriptions, so the AI picks the right tool.
