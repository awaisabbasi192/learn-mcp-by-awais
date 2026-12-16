// Fetching an app's Client ID Metadata Document (its "ID card") safely.
//
// When ChatGPT connects, its client_id is a URL such as https://chatgpt.com/oauth/client.json.
// Our auth server fetches that URL to learn the app's name and redirect addresses.
// Fetching a URL that someone else chose is risky (it could point at something it shouldn't),
// so this fetcher:
//   1. only fetches HTTPS URLs on hosts we expect AI apps to use (an allowlist),
//   2. never follows redirects (301, 302, 303, 307, 308), so the allowlist can't be dodged,
//   3. still lets 304 Not Modified through, because Better Auth revalidates a cached document,
//   4. gives up after a few seconds and refuses very large documents.
//
// A Worker can only reach the public internet, never a private network, which covers the
// "resolve the address once and reject private ranges" part of the spec's advice.

// Hosts whose apps may identify themselves with a metadata document.
// An app on another host can still connect through Dynamic Client Registration.
export const ALLOWED_METADATA_HOSTS = ["chatgpt.com", "openai.com", "claude.ai", "claude.com", "anthropic.com"];

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function isAllowedMetadataUrl(url: URL): boolean {
	if (url.protocol !== "https:") return false;
	if (url.username || url.password) return false;
	const host = url.hostname.toLowerCase();
	return ALLOWED_METADATA_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

// `doFetch` is the network call. It is a parameter only so tests can stand in for the internet.
export async function fetchClientMetadata(
	input: RequestInfo | URL,
	init?: RequestInit,
	doFetch: typeof fetch = fetch,
): Promise<Response> {
	const url = new URL(input instanceof Request ? input.url : input.toString());
	if (!isAllowedMetadataUrl(url)) {
		throw new Error(`Refusing to fetch client metadata from ${url.origin}: not an allowed AI app host.`);
	}

	const response = await doFetch(url, {
		...init,
		redirect: "manual",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});

	if (REDIRECT_STATUSES.has(response.status)) {
		throw new Error(`Refusing to follow a ${response.status} redirect from ${url.origin} for client metadata.`);
	}
	// 304 has no body: Better Auth keeps using the copy it already checked.
	if (response.status === 304) return response;

	const length = Number(response.headers.get("content-length") ?? "0");
	if (length > MAX_BYTES) throw new Error(`Client metadata from ${url.origin} is too large.`);
	const body = await response.arrayBuffer();
	if (body.byteLength > MAX_BYTES) throw new Error(`Client metadata from ${url.origin} is too large.`);
	return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
