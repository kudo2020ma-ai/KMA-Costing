// نظام تكاليف KMA — أدوات مشتركة للـ API.
// - كلمات مرور scrypt (الصيغة scrypt:<salt hex>:<hash hex>) وتوكنات
//   JWT (HMAC، 7 أيام) وCORS.
// - companyId = "kcost-default"، وجداول النظام في Neon مسبوقة بـ kcost_.
// - الاتصال بقاعدة البيانات عبر `pg` Pool من POSTGRES_URL (أو DATABASE_URL
//   كبديل في بيئة الاختبار المحلية). لـ Neon يُفعَّل TLS مع قبول الشهادة
//   (rejectUnauthorized: false) لأن سلاسل Neon المجمّعة تتطلبه في pg.
// - لا يطبع هذا الملف أي سر ولا يسجله.
const crypto = require("node:crypto");
const { hashPassword, verifyPassword } = require("./kcost-crypto");

if (!process.env.POSTGRES_URL && process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

const COMPANY_ID = "kcost-default";

let _pool = null;
function getPool() {
  if (_pool) return _pool;
  const { Pool } = require("pg");
  const connStr = process.env.POSTGRES_URL;
  if (!connStr) throw new Error("POSTGRES_URL is not configured");
  const needsSsl = /sslmode=require/i.test(connStr) || /neon\.tech/i.test(connStr);
  _pool = new Pool({
    connectionString: connStr,
    ssl: needsSsl ? { rejectUnauthorized: false } : false,
    max: 5,
  });
  _pool.on("error", () => {});
  return _pool;
}

async function query(text, params) {
  const pool = getPool();
  return pool.query(text, params || []);
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not configured");
  return secret;
}

function base64url(input) {
  return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function base64urlDecode(input) {
  const pad = (4 - (input.length % 4)) % 4;
  return Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad), "base64");
}

function createToken(user, companyId) {
  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: user.username,
    username: user.username,
    fullName: user.fullName,
    role: user.role,
    userId: user.userId,
    companyId: companyId || COMPANY_ID,
    rev: user.rev ?? 1,
    jti: crypto.randomBytes(12).toString("hex"),
    iat: now,
    exp: now + 7 * 24 * 60 * 60,
  };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const signature = crypto.createHmac("sha256", getJwtSecret()).update(encodedHeader + "." + encodedPayload).digest();
  return encodedHeader + "." + encodedPayload + "." + base64url(signature);
}

function verifyToken(token) {
  if (!token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, signature] = parts;
  const expected = crypto.createHmac("sha256", getJwtSecret()).update(encodedHeader + "." + encodedPayload).digest();
  let actual;
  try {
    actual = base64urlDecode(signature);
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(base64urlDecode(encodedPayload).toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || payload.exp * 1000 < Date.now()) return null;
  return payload;
}

function readBearerToken(req) {
  const h = req.headers.authorization || req.headers.Authorization;
  if (!h || typeof h !== "string") return null;
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

function setCors(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}
function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
}

module.exports = {
  COMPANY_ID,
  hashPassword,
  verifyPassword,
  createToken,
  verifyToken,
  readBearerToken,
  setCors,
  sendJson,
  readJsonBody,
  getPool,
  query,
  round2,
  round4,
  num,
};
