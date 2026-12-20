/**
 * Cloudflare Worker CORS proxy for foundry-yandex-music.
 * Deploy with: npx wrangler deploy
 */

const ALLOWED_HOST_PATTERN = /(^|\.)(music\.yandex\.(net|ru)|yandex\.net|yandex\.ru)$/i;

function isAllowedTarget(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && ALLOWED_HOST_PATTERN.test(parsed.hostname);
  } catch {
    return false;
  }
}

function buildCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Range, X-Yandex-Music-Client, Accept",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Accept-Ranges, Content-Type"
  };
}

export default {
  async fetch(request) {
    const corsHeaders = buildCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const targetUrl = url.searchParams.get("url");

    if (!targetUrl || !isAllowedTarget(targetUrl)) {
      return new Response(JSON.stringify({ error: "Invalid or disallowed target URL." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const forwardHeaders = new Headers();
    for (const key of ["Authorization", "Content-Type", "Accept", "Range", "X-Yandex-Music-Client"]) {
      const value = request.headers.get(key);
      if (value) forwardHeaders.set(key, value);
    }

    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body
    });

    const outHeaders = new Headers(corsHeaders);
    for (const key of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
      const value = upstream.headers.get(key);
      if (value) outHeaders.set(key, value);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders
    });
  }
};
