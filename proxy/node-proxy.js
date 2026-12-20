/**
 * Minimal zero-dependency CORS proxy for foundry-yandex-music (Node.js 18+).
 * Restricts forwarding strictly to Yandex Music / Yandex CDN domains.
 *
 * Usage:
 *   PORT=8787 node proxy/node-proxy.js
 */

import http from "node:http";
import { Readable } from "node:stream";

const PORT = Number(process.env.PORT || 8787);
const ALLOWED_HOST_PATTERN = /(^|\.)(music\.yandex\.(net|ru)|yandex\.net|yandex\.ru)$/i;

function isAllowedTarget(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return ALLOWED_HOST_PATTERN.test(parsed.hostname);
  } catch {
    return false;
  }
}

function setCorsHeaders(res, req) {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Range, X-Yandex-Music-Client, Accept"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Accept-Ranges, Content-Type"
  );
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res, req);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const targetUrl = reqUrl.searchParams.get("url");

  if (!targetUrl || !isAllowedTarget(targetUrl)) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid or disallowed target URL." }));
    return;
  }

  try {
    const forwardHeaders = {};
    for (const key of ["authorization", "content-type", "accept", "range", "x-yandex-music-client"]) {
      if (req.headers[key]) forwardHeaders[key] = req.headers[key];
    }

    let body;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }

    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body
    });

    const responseHeaders = {};
    for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const value = upstream.headers.get(key);
      if (value) responseHeaders[key] = value;
    }

    res.writeHead(upstream.status, responseHeaders);

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: `Upstream request failed: ${err.message}` }));
  }
});

server.listen(PORT, () => {
  console.log(`foundry-yandex-music CORS proxy listening on http://localhost:${PORT}`);
});
