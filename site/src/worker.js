// Agent Gauge public landing & installer Cloudflare Worker.
// Hosts the marketing/docs page (site/public/index.html) plus cross-platform
// one-line installers (/install.sh, /install.ps1) and skill doc (/SKILL.md).

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function withHeaders(response, extra = {}) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) {
    headers.set(k, v);
  }
  return new Response(response.body, { status: response.status, headers });
}

async function serveTextAsset(request, env, assetPath, contentType, origin) {
  let text = null;
  if (env.ASSETS) {
    const res = await env.ASSETS.fetch(new Request(new URL(assetPath, origin), { method: "GET" }));
    if (res.ok) text = await res.text();
  }
  if (text === null && env.GITHUB_RAW_BASE) {
    const base = String(env.GITHUB_RAW_BASE).replace(/\/+$/, "");
    const res = await fetch(`${base}${assetPath}`, { redirect: "error" });
    if (res.ok) text = await res.text();
  }
  if (text === null) {
    return new Response(`Asset ${assetPath} not found.\n`, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS } });
  }
  const rendered = text.replaceAll("https://<your-site>", origin);
  return new Response(rendered, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=300",
      ...SECURITY_HEADERS,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: SECURITY_HEADERS });
    }

    if (pathname === "/health" || pathname === "/api/health") {
      return new Response(JSON.stringify({ ok: true, service: "agent-gauge-site" }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS },
      });
    }

    if (pathname === "/install.sh") {
      return serveTextAsset(request, env, "/install.sh", "text/x-shellscript; charset=utf-8", url.origin);
    }
    if (pathname === "/install.ps1") {
      return serveTextAsset(request, env, "/install.ps1", "text/plain; charset=utf-8", url.origin);
    }
    if (pathname === "/skill" || pathname === "/SKILL.md") {
      return serveTextAsset(request, env, "/SKILL.md", "text/markdown; charset=utf-8", url.origin);
    }

    if (env.ASSETS) {
      const assetResponse = await env.ASSETS.fetch(request);
      if (assetResponse.status !== 404) {
        const ct = assetResponse.headers.get("content-type") ?? "";
        if (ct.includes("text/html")) {
          const html = (await assetResponse.text())
            .replaceAll("https://raw.githubusercontent.com/Hamza-Labs-Core/t3code-usage-dashboard/main/install.sh", `${url.origin}/install.sh`)
            .replaceAll("https://raw.githubusercontent.com/Hamza-Labs-Core/t3code-usage-dashboard/main/install.ps1", `${url.origin}/install.ps1`);
          return withHeaders(new Response(html, { status: assetResponse.status, headers: assetResponse.headers }), {
            "Cache-Control": "public, max-age=300",
          });
        }
        return withHeaders(assetResponse);
      }
    }

    return new Response(
      "Agent Gauge site landing page (site/public/index.html) has not been generated yet.\n" +
        "Installers are live at /install.sh (macOS/Linux) and /install.ps1 (Windows).\n",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS } },
    );
  },
};
