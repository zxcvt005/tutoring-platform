#!/usr/bin/env node
/**
 * Узкий HTTPS-шлюз Неодин → api.telegram.org.
 * Проксирует только /bot<token>/<method> из allowlist.
 * Не является открытым прокси: нужен Bearer + (опционально) IP allowlist.
 */
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PORT || 8443);
const BIND = process.env.BIND || "0.0.0.0";
const UPSTREAM = "api.telegram.org";
const GATEWAY_TOKEN = String(process.env.GATEWAY_TOKEN || "").trim();
const TLS_CERT = process.env.TLS_CERT || "/etc/neodin-tg-gateway/tls/cert.pem";
const TLS_KEY = process.env.TLS_KEY || "/etc/neodin-tg-gateway/tls/key.pem";
const ALLOW_CIDRS = String(process.env.GATEWAY_ALLOW_CIDRS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 20_000);

const ALLOWED_METHODS = new Set([
  "getMe",
  "setWebhook",
  "getWebhookInfo",
  "sendMessage",
  "answerCallbackQuery",
]);

const BOT_PATH_RE = /^\/bot([^/]+)\/([A-Za-z0-9_]+)$/;

function log(level, fields) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    ...fields,
  });
  if (level === "error") console.error(line);
  else console.log(line);
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function parseBearer(req) {
  const h = String(req.headers.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : "";
}

function ipv4ToInt(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]) >>> 0;
}

function ipInCidr(ip, cidr) {
  if (!cidr.includes("/")) return ip === cidr;
  const [base, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const ipN = ipv4ToInt(ip);
  const baseN = ipv4ToInt(base);
  if (ipN === null || baseN === null) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipN & mask) === (baseN & mask);
}

function clientIp(req) {
  const raw = String(req.socket.remoteAddress || "");
  if (raw.startsWith("::ffff:")) return raw.slice(7);
  return raw;
}

function authorize(req) {
  if (!GATEWAY_TOKEN) {
    return { ok: false, status: 500, error: "gateway_misconfigured" };
  }
  const token = parseBearer(req);
  if (!token || !safeEqual(token, GATEWAY_TOKEN)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  if (ALLOW_CIDRS.length > 0) {
    const ip = clientIp(req);
    if (ip !== "127.0.0.1" && ip !== "::1" && !ALLOW_CIDRS.some((c) => ipInCidr(ip, c))) {
      return { ok: false, status: 403, error: "ip_denied" };
    }
  }
  return { ok: true };
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("body_too_large"), { code: "BODY_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function proxyToTelegram(method, botToken, bodyBuf, contentType) {
  return new Promise((resolve, reject) => {
    const path = `/bot${botToken}/${method}`;
    const req = https.request(
      {
        hostname: UPSTREAM,
        port: 443,
        path,
        method: "POST",
        headers: {
          "Content-Type": contentType || "application/json",
          "Content-Length": bodyBuf.length,
          Host: UPSTREAM,
          Connection: "close",
        },
        servername: UPSTREAM,
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(Object.assign(new Error("upstream_timeout"), { code: "UPSTREAM_TIMEOUT" }));
    });
    req.on("error", reject);
    req.write(bodyBuf);
    req.end();
  });
}

async function handleRequest(req, res) {
  const started = Date.now();
  const ip = clientIp(req);

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "neodin-tg-gateway" }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "method_not_allowed" }));
    return;
  }

  const auth = authorize(req);
  if (!auth.ok) {
    log("warn", { event: "auth_fail", ip, status: auth.status, error: auth.error });
    res.writeHead(auth.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: auth.error }));
    return;
  }

  const urlPath = String(req.url || "").split("?")[0];
  const match = BOT_PATH_RE.exec(urlPath);
  if (!match) {
    log("warn", { event: "bad_path", ip });
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
    return;
  }

  const botToken = match[1];
  const method = match[2];
  if (!ALLOWED_METHODS.has(method)) {
    log("warn", { event: "method_denied", ip, method });
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "method_not_allowed" }));
    return;
  }

  let bodyBuf;
  try {
    bodyBuf = await readBody(req);
  } catch (err) {
    const code = err && err.code === "BODY_TOO_LARGE" ? 413 : 400;
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "bad_body" }));
    return;
  }

  if (bodyBuf.length === 0) {
    bodyBuf = Buffer.from("{}");
  }

  try {
    const upstream = await proxyToTelegram(
      method,
      botToken,
      bodyBuf,
      req.headers["content-type"] || "application/json"
    );
    log("info", {
      event: "proxy_ok",
      ip,
      method,
      status: upstream.status,
      ms: Date.now() - started,
    });
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers["content-type"] || "application/json",
      "Cache-Control": "no-store",
    });
    res.end(upstream.body);
  } catch (err) {
    const code = err && err.code ? String(err.code) : "UPSTREAM_ERROR";
    log("error", {
      event: "proxy_fail",
      ip,
      method,
      code,
      ms: Date.now() - started,
    });
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "upstream_unavailable", code }));
  }
}

function main() {
  if (!GATEWAY_TOKEN || GATEWAY_TOKEN.length < 24) {
    console.error("GATEWAY_TOKEN must be set (min 24 chars)");
    process.exit(1);
  }
  const cert = fs.readFileSync(TLS_CERT);
  const key = fs.readFileSync(TLS_KEY);
  const server = https.createServer({ cert, key }, (req, res) => {
    handleRequest(req, res).catch((err) => {
      log("error", { event: "handler_crash", message: String(err && err.message) });
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "internal" }));
      }
    });
  });

  // HTTP health on localhost only (systemd / curl without -k)
  const localHealth = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  localHealth.listen(18080, "127.0.0.1");

  server.listen(PORT, BIND, () => {
    log("info", {
      event: "listen",
      bind: BIND,
      port: PORT,
      allowCidrs: ALLOW_CIDRS.length,
      methods: [...ALLOWED_METHODS],
    });
  });
}

main();
