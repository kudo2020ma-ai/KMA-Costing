// نظام تكاليف KMA — فحص الصحة: GET /api/health
const lib = require("./_lib");

module.exports = async (req, res) => {
  if (lib.setCors(req, res)) return;
  if (req.method !== "GET") return lib.sendJson(res, 405, { error: "Method not allowed" });
  const out = { ok: true, system: "kcost", time: new Date().toISOString() };
  try {
    const one = await lib.query("SELECT 1 AS one");
    out.db = one.rows.length === 1 ? "postgres" : "unknown";
    const tables = await lib.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name LIKE 'kcost_%'"
    );
    out.kcost_tables = tables.rows[0].n;
  } catch (e) {
    out.ok = false;
    out.db = "error";
    out.error = String(e && e.message ? e.message : e);
  }
  return lib.sendJson(res, out.ok ? 200 : 500, out);
};
