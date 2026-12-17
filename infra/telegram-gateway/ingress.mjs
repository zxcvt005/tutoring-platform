#!/usr/bin/env node
/**
 * Входящий ingress: Telegram → VPS → Неодин webhook.
 * Не является открытым прокси: только POST на фиксированный path,
 * upstream зашит в env, тело не логируется.
 */
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

const LISTEN_PORT = Number(process.env.INGRESS_PORT || 8080);
const LISTEN_HOST = process.env.INGRESS_BIND || "127.0.0.1";
const UPSTREAM_URL = String(
  process.env.INGRESS_UPSTREAM_URL ||
    "https://neodinschool.ru/api/telegram/webhook"
).trim();
const PATH = String(process.env.INGRESS_PATH || "/api/telegram/webhook").trim();
const UPSTREAM_TIMEOUT_MS = Number(process.env.INGRESS_UPSTREAM_TIMEOUT_MS || 20_000);
const MAX_BODY = Number(process.env.INGRESS_MAX_BODY || 1_000_000);

function log(level, fields) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: "neodin-tg-ingress",
    ...fields,
  });
  if (level === "error") console.error(line);
  else console.log(line);
}

function clientIp(req) {
  const raw = String(req.socket.remoteAddress || "");
  return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
}

function readBody(req, limit) {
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

function forwardToNeodin(headers, bodyBuf) {
  const u = new URL(UPSTREAM_URL);
  if (u.protocol !== "https:") {
    return Promise.reject(
      Object.assign(new Error("upstream_must_be_https"), { code: "BAD_UPSTREAM" })
    );
  }

  const outHeaders = {
    "Content-Type": headers["content-type"] || "application/json",
    "Content-Length": String(bodyBuf.length),
    Accept: "application/json",
    Connection: "close",
    "User-Agent": "neodin-tg-ingress/1.0",
  };
  const secret = headers["x-telegram-bot-api-secret-token"];
  if (secret) {
    outHeaders["X-Telegram-Bot-Api-Secret-Token"] = secret;
  }

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method: "POST",
        headers: outHeaders,
        servername: u.hostname,
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 502,
            body: Buffer.concat(chunks),
            contentType: res.headers["content-type"] || "text/plain",
          });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(
        Object.assign(new Error("upstream_timeout"), { code: "UPSTREAM_TIMEOUT" })
      );
    });
    req.on("error", reject);
    req.write(bodyBuf);
    req.end();
  });
}

async function handle(req, res) {
  const started = Date.now();
  const ip = clientIp(req);
  const urlPath = String(req.url || "").split("?")[0];

  if (req.method === "GET" && (urlPath === "/health" || urlPath === "/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "neodin-tg-ingress" }));
    return;
  }

  if (req.method !== "POST" || urlPath !== PATH) {
    log("warn", { event: "reject", ip, method: req.method, path: urlPath });
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
    return;
  }

  let bodyBuf;
  try {
    bodyBuf = await readBody(req, MAX_BODY);
  } catch (err) {
    const code = err && err.code === "BODY_TOO_LARGE" ? 413 : 400;
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "bad_body" }));
    return;
  }

  try {
    const upstream = await forwardToNeodin(req.headers, bodyBuf);
    log("info", {
      event: "forward_ok",
      ip,
      status: upstream.status,
      ms: Date.now() - started,
      bytes: bodyBuf.length,
      hasSecret: Boolean(req.headers["x-telegram-bot-api-secret-token"]),
    });
    res.writeHead(upstream.status, {
      "Content-Type": upstream.contentType,
      "Cache-Control": "no-store",
    });
    res.end(upstream.body);
  } catch (err) {
    const code = err && err.code ? String(err.code) : "UPSTREAM_ERROR";
    log("error", {
      event: "forward_fail",
      ip,
      code,
      ms: Date.now() - started,
    });
    // 502 → Telegram повторит доставку
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "upstream_unavailable", code }));
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    log("error", { event: "handler_crash", message: String(err && err.message) });
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "internal" }));
    }
  });
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  log("info", {
    event: "listen",
    host: LISTEN_HOST,
    port: LISTEN_PORT,
    path: PATH,
    upstreamHost: (() => {
      try {
        return new URL(UPSTREAM_URL).host;
      } catch {
        return "invalid";
      }
    })(),
  });
});
