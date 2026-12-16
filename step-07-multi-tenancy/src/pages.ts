// The pages a person sees while connecting Claude or ChatGPT, or joining a company:
//
//   /login              sign in, or create an account (email and password)
//   /choose-company     only for someone in 2+ companies: which company this connection is for
//   /consent            "Allow <app> to use your Stockroom data?"
//   /accept-invitation  join a company you were invited to (signed in, with the invited email)
//
// Both are plain HTML with a little JavaScript that calls Better Auth's endpoints.
// Better Auth signs the OAuth request it sends to these pages (the `sig` in the address);
// the script hands that signed query back as `oauth_query`, so nobody can alter it on the way.
//
// Safety: nothing from the address is written into the HTML on the server. The script reads it
// and shows it with textContent, so it can't inject markup. The Content-Security-Policy allows
// only this page's own script (by nonce) and forbids framing, so the consent button can't be
// hidden under another site (clickjacking).

const styles = `
:root{--bg:#f4f5f7;--card:#fff;--ink:#14161a;--muted:#5d6470;--line:#dfe2e7;--brand:#1f5eff;--brand-ink:#fff;--danger:#c62828;--ok:#1b7f3b;--focus:rgba(31,94,255,.25)}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a20;--ink:#eceef2;--muted:#9aa2ae;--line:#2a2f38;--brand:#5b8cff;--brand-ink:#0b0d12;--danger:#ff8a80;--ok:#6fdc8c;--focus:rgba(91,140,255,.3)}}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;display:flex;align-items:center;justify-content:center;padding:24px}
.wrap{width:100%;max-width:400px}
.brand{display:flex;align-items:center;gap:10px;justify-content:center;margin-bottom:20px;font-weight:700;font-size:18px;letter-spacing:-.01em}
.logo{width:34px;height:34px;border-radius:9px;background:var(--brand);color:var(--brand-ink);display:grid;place-items:center;font-size:17px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;box-shadow:0 1px 2px rgba(0,0,0,.04),0 8px 24px rgba(0,0,0,.06)}
h1{font-size:21px;margin:0 0 6px;letter-spacing:-.01em}
.sub{color:var(--muted);margin:0 0 22px}
.tabs{display:grid;grid-template-columns:1fr 1fr;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:3px;margin-bottom:20px}
.tabs button{border:0;background:transparent;color:var(--muted);font:inherit;font-weight:600;padding:8px;border-radius:8px;cursor:pointer}
.tabs button[aria-selected=true]{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.08)}
label{display:block;font-weight:600;font-size:13px;margin:14px 0 6px}
input{width:100%;font:inherit;color:var(--ink);background:var(--card);border:1px solid var(--line);border-radius:9px;padding:10px 12px;outline:none}
input:focus{border-color:var(--brand);box-shadow:0 0 0 4px var(--focus)}
.hint{color:var(--muted);font-size:12px;margin-top:5px}
.btn{width:100%;margin-top:20px;border:0;border-radius:9px;padding:11px 14px;font:inherit;font-weight:650;cursor:pointer;background:var(--brand);color:var(--brand-ink)}
.btn:disabled{opacity:.6;cursor:progress}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line);margin-top:10px}
.msg{margin-top:14px;font-size:13px;min-height:1em}.msg.err{color:var(--danger)}.msg.ok{color:var(--ok)}
.app{display:flex;align-items:center;gap:12px;padding:14px;border:1px solid var(--line);border-radius:10px;margin-bottom:18px}
.app .icon{width:38px;height:38px;border-radius:9px;background:var(--bg);display:grid;place-items:center;font-size:18px}
.app b{display:block}.app span{color:var(--muted);font-size:13px;word-break:break-all}
ul.perm{list-style:none;padding:0;margin:0 0 6px}
ul.perm li{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}
ul.perm li:last-child{border-bottom:0}
.lead{margin:0 0 8px;font-weight:600}
.foot{text-align:center;color:var(--muted);font-size:12px;margin-top:18px}
[hidden]{display:none!important}
`;

function page(title: string, nonce: string, body: string, script: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} · Stockroom</title>
<style nonce="${nonce}">${styles}</style>
</head>
<body>
<main class="wrap">
<div class="brand"><div class="logo" aria-hidden="true">▦</div>Stockroom</div>
${body}
<p class="foot">Stockroom sales · secured sign-in</p>
</main>
<script nonce="${nonce}">
// Better Auth signed this page's query. Hand it back unchanged as oauth_query.
const oauthQuery = location.search.slice(1);
async function post(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong. Please try again.");
  return data;
}
function go(data, fallback) {
  const next = data && (data.url || data.uri || (data.redirect_uri));
  if (next) { location.href = next; return true; }
  fallback && fallback();
  return false;
}
${script}
</script>
</body>
</html>`;
}

const loginBody = `
<div class="card">
  <h1 id="title">Sign in to Stockroom</h1>
  <p class="sub" id="subtitle">Connect your AI assistant to your sales data.</p>
  <div class="tabs" role="tablist">
    <button type="button" role="tab" id="tab-in" aria-selected="true">Sign in</button>
    <button type="button" role="tab" id="tab-up" aria-selected="false">Create account</button>
  </div>
  <form id="form" novalidate>
    <div id="name-row" hidden>
      <label for="name">Full name</label>
      <input id="name" name="name" autocomplete="name" maxlength="100">
    </div>
    <label for="email">Work email</label>
    <input id="email" name="email" type="email" autocomplete="email" required maxlength="200">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128">
    <p class="hint" id="pw-hint" hidden>At least 8 characters.</p>
    <button class="btn" id="submit" type="submit">Sign in</button>
    <p class="msg" id="msg" role="status" aria-live="polite"></p>
  </form>
</div>`;

const loginScript = `
let mode = "in";
const $ = (id) => document.getElementById(id);
function setMode(next) {
  mode = next;
  const up = mode === "up";
  $("tab-in").setAttribute("aria-selected", String(!up));
  $("tab-up").setAttribute("aria-selected", String(up));
  $("name-row").hidden = !up;
  $("pw-hint").hidden = !up;
  $("password").autocomplete = up ? "new-password" : "current-password";
  $("title").textContent = up ? "Create your Stockroom account" : "Sign in to Stockroom";
  $("submit").textContent = up ? "Create account" : "Sign in";
  $("msg").textContent = "";
}
$("tab-in").onclick = () => setMode("in");
$("tab-up").onclick = () => setMode("up");
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("email").value.trim(), password = $("password").value, name = $("name").value.trim();
  const msg = $("msg"); msg.className = "msg"; msg.textContent = "";
  if (!email || !password) { msg.className = "msg err"; msg.textContent = "Enter your email and password."; return; }
  if (mode === "up" && password.length < 8) { msg.className = "msg err"; msg.textContent = "Use a password of at least 8 characters."; return; }
  $("submit").disabled = true;
  try {
    const data = mode === "up"
      ? await post("/sign-up/email", { email, password, name: name || email.split("@")[0] })
      : await post("/sign-in/email", { email, password });
    go(data, () => { msg.className = "msg ok"; msg.textContent = "You're signed in. You can close this tab and go back to your AI app."; });
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
  } finally { $("submit").disabled = false; }
};
`;

const consentBody = `
<div class="card">
  <h1>Allow access?</h1>
  <p class="sub">An AI app wants to use your Stockroom account.</p>
  <div class="app"><div class="icon" aria-hidden="true">🤖</div><div><b id="app-name">AI app</b><span id="app-id"></span></div></div>
  <p class="lead">It will be able to:</p>
  <ul class="perm">
    <li>📊 <span>Read <b>your company's</b> sales data, and add orders</span></li>
    <li>🏢 <span>Act in your company with your role</span></li>
    <li>🔄 <span>Stay connected until you remove the connector</span></li>
  </ul>
  <button class="btn" id="allow" type="button">Allow</button>
  <button class="btn ghost" id="deny" type="button">Deny</button>
  <p class="msg" id="msg" role="status" aria-live="polite"></p>
</div>`;

const consentScript = `
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const clientId = params.get("client_id") || "";
try {
  const u = new URL(clientId);
  $("app-name").textContent = u.hostname.replace(/^www\\./, "");
  $("app-id").textContent = clientId;
} catch { $("app-id").textContent = clientId ? "Client " + clientId.slice(0, 24) : ""; }
async function answer(accept) {
  $("allow").disabled = $("deny").disabled = true;
  const msg = $("msg"); msg.className = "msg"; msg.textContent = accept ? "Connecting…" : "Cancelling…";
  try {
    const data = await post("/oauth2/consent", { accept });
    go(data, () => { msg.textContent = accept ? "Done. You can close this tab." : "Access denied. You can close this tab."; });
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
    $("allow").disabled = $("deny").disabled = false;
  }
}
$("allow").onclick = () => answer(true);
$("deny").onclick = () => answer(false);
`;

function htmlResponse(html: string, nonce: string): Response {
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
			"x-frame-options": "DENY",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
		},
	});
}

export function loginPage(): Response {
	const nonce = crypto.randomUUID().replaceAll("-", "");
	return htmlResponse(page("Sign in", nonce, loginBody, loginScript), nonce);
}

export function consentPage(): Response {
	const nonce = crypto.randomUUID().replaceAll("-", "");
	return htmlResponse(page("Allow access", nonce, consentBody, consentScript), nonce);
}

// ---------------------------------------------------------------- /choose-company
//
// Shown after sign-in, only to someone who belongs to two or more companies (see postLogin in
// src/auth-plugins.ts). The choice becomes the session's active company, and the connection's
// token then speaks for that company for its whole life. To work in another company, the user
// connects again and picks it here: no tool can change the company a token speaks for.
const chooseBody = `
<div class="card">
  <h1>Which company?</h1>
  <p class="sub">You belong to more than one company. Choose the one this AI connection will work in.</p>
  <ul class="perm" id="companies"><li><span>Loading your companies…</span></li></ul>
  <p class="msg" id="msg" role="status" aria-live="polite"></p>
</div>`;

const chooseScript = `
const $ = (id) => document.getElementById(id);
const msg = $("msg");
async function call(method, path, body) {
  const res = await fetch("/api/auth" + path, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong. Please try again.");
  return data;
}
async function choose(org, button) {
  for (const b of document.querySelectorAll("#companies button")) b.disabled = true;
  msg.className = "msg"; msg.textContent = "Switching to " + org.name + "…";
  try {
    // 1. This session now works in the chosen company.
    await call("POST", "/organization/set-active", { organizationId: org.id });
    // 2. Carry on with the same signed OAuth request: Better Auth asks shouldRedirect again,
    //    sees a valid choice, and moves on to the consent page.
    const data = await call("POST", "/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
    go(data, () => { msg.textContent = "Done. You can close this tab."; });
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
    for (const b of document.querySelectorAll("#companies button")) b.disabled = false;
  }
}
(async () => {
  try {
    const orgs = await call("GET", "/organization/list");
    const list = $("companies"); list.textContent = "";
    for (const org of orgs) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.className = "btn"; b.type = "button";
      b.textContent = "🏢 " + org.name; // textContent: a company name can't inject markup
      b.onclick = () => choose(org, b);
      li.appendChild(b); list.appendChild(li);
    }
  } catch (err) { msg.className = "msg err"; msg.textContent = err.message; }
})();
`;

export function chooseCompanyPage(): Response {
	const nonce = crypto.randomUUID().replaceAll("-", "");
	return htmlResponse(page("Choose a company", nonce, chooseBody, chooseScript), nonce);
}

// ---------------------------------------------------------------- /accept-invitation?id=…
//
// An admin's invite_member tool gives them this link to pass on (the server sends no email).
// The invitee signs in, or creates an account, with the invited email address, then accepts.
// Better Auth's organization plugin checks the invitation: still pending, not expired, and for
// the signed-in user's email. Anyone else is refused.
const inviteBody = `
<div class="card">
  <h1>Join a company on Stockroom</h1>
  <p class="sub">Sign in, or create an account, with the email address the invitation was sent to.</p>
  <div class="tabs" role="tablist">
    <button type="button" role="tab" id="tab-in" aria-selected="true">Sign in</button>
    <button type="button" role="tab" id="tab-up" aria-selected="false">Create account</button>
  </div>
  <form id="form" novalidate>
    <div id="name-row" hidden>
      <label for="name">Full name</label>
      <input id="name" name="name" autocomplete="name" maxlength="100">
    </div>
    <label for="email">Invited email</label>
    <input id="email" name="email" type="email" autocomplete="email" required maxlength="200">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128">
    <button class="btn" id="submit" type="submit">Sign in and join</button>
    <p class="msg" id="msg" role="status" aria-live="polite"></p>
  </form>
</div>`;

const inviteScript = `
let mode = "in";
const $ = (id) => document.getElementById(id);
const invitationId = new URLSearchParams(location.search).get("id") || "";
async function call(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || "Something went wrong. Please try again.");
  return data;
}
function setMode(next) {
  mode = next;
  const up = mode === "up";
  $("tab-in").setAttribute("aria-selected", String(!up));
  $("tab-up").setAttribute("aria-selected", String(up));
  $("name-row").hidden = !up;
  $("password").autocomplete = up ? "new-password" : "current-password";
  $("submit").textContent = up ? "Create account and join" : "Sign in and join";
}
$("tab-in").onclick = () => setMode("in");
$("tab-up").onclick = () => setMode("up");
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const msg = $("msg"); msg.className = "msg"; msg.textContent = "";
  const email = $("email").value.trim(), password = $("password").value, name = $("name").value.trim();
  if (!invitationId) { msg.className = "msg err"; msg.textContent = "This link has no invitation in it. Ask your admin for the full link."; return; }
  $("submit").disabled = true;
  try {
    if (mode === "up") await call("/sign-up/email", { email, password, name: name || email.split("@")[0] });
    else await call("/sign-in/email", { email, password });
    await call("/organization/accept-invitation", { invitationId });
    msg.className = "msg ok";
    msg.textContent = "You've joined the company. Connect Stockroom in Claude or ChatGPT again and choose it when asked.";
  } catch (err) {
    msg.className = "msg err"; msg.textContent = err.message;
  } finally { $("submit").disabled = false; }
};
`;

export function acceptInvitationPage(): Response {
	const nonce = crypto.randomUUID().replaceAll("-", "");
	return htmlResponse(page("Join a company", nonce, inviteBody, inviteScript), nonce);
}
