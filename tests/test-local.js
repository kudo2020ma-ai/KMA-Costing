// نظام تكاليف KMA — الاختبار الكامل على قاعدة Postgres محلية فارغة.
// الاستخدام:
//   KCOST_TEST_PG=postgres://postgres:postgres@127.0.0.1:5432/kcost_test \
//   JWT_SECRET=test-secret node tests/test-local.js
// يبدأ خادمًا محليًا داخل العملية ويختبر عبر HTTP، ويعيد إنشاء جداول kcost_*
// من الصفر في كل تشغيل. لا يمس أي جداول أخرى.
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-local-tests-only";
process.env.POSTGRES_URL = process.env.KCOST_TEST_PG || "postgres://postgres:postgres@127.0.0.1:5432/kcost_test";

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const { createServer } = require("../local-server");

const ROOT = path.join(__dirname, "..");
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("PASS  " + name);
  } else {
    fail++;
    failures.push(name + (extra ? " — " + extra : ""));
    console.log("FAIL  " + name + (extra ? " — " + extra : ""));
  }
}
function approx(a, b, eps) {
  return Math.abs(Number(a) - Number(b)) <= (eps === undefined ? 1e-9 : eps);
}

async function main() {
  // --- إعداد قاعدة الاختبار: إنشاء قاعدة kcost_test إن لم توجد، ثم تصفير جداول kcost_* ---
  const url = new URL(process.env.POSTGRES_URL);
  const dbName = url.pathname.replace(/^\//, "") || "kcost_test";
  url.pathname = "/postgres";
  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`).catch(() => {});
  await admin.end();

  const db = new Client({ connectionString: process.env.POSTGRES_URL });
  await db.connect();
  await db.query(
    "DROP TABLE IF EXISTS kcost_cost_entries, kcost_revenues, kcost_cost_items, kcost_projects, kcost_settings, kcost_users CASCADE"
  );
  const schema = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8");
  await db.query(schema);
  await db.end();

  // --- بدء الخادم المحلي ---
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log("test server on " + base);

  async function get(p) {
    const res = await fetch(base + p);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  }
  async function act(action, args, t) {
    const headers = { "Content-Type": "application/json" };
    if (t) headers.Authorization = "Bearer " + t;
    const res = await fetch(base + "/api/actions", {
      method: "POST",
      headers,
      body: JSON.stringify({ action, args: args || {} }),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  // --- الصحة والصفحة الرئيسية ---
  let r = await get("/api/health");
  check("health ok", r.json && r.json.ok === true && r.json.system === "kcost" && r.json.db === "postgres", JSON.stringify(r.json));
  check("health kcost_tables = 6", r.json && r.json.kcost_tables === 6, JSON.stringify(r.json));
  r = await get("/");
  check("homepage 200 + title", r.status === 200 && r.text.includes("نظام تكاليف KMA"));
  r = await get("/nope-404");
  check("unknown path 404", r.status === 404);

  // --- فحوص تخطيط الجوال (ثابتة) ---
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  check("viewport meta", html.includes('name="viewport"'));
  check("mobile media query", html.includes("@media (max-width:640px)"));
  check("table horizontal scroll wrapper", html.includes("overflow-x:auto") && html.includes("table-wrap"));
  check("login eye button", html.includes('id="togglePw"'));

  // --- الدخول ---
  r = await act("login", { username: "1", password: "خطأ" });
  check("wrong password 401", r.status === 401, JSON.stringify(r.json));
  r = await act("login", { username: "1", password: "1" });
  check("login 1/1 ok + token", r.status === 200 && !!r.json.data.token && r.json.data.user.username === "1", JSON.stringify(r.json).slice(0, 200));
  const token = r.json.data.token;
  check("login user is مدير النظام", r.json.data.user.fullName === "مدير النظام");

  r = await act("getDashboard", {});
  check("no token 401", r.status === 401);
  r = await act("me", {}, token);
  check("me returns user", r.status === 200 && r.json.data.user.username === "1");
  r = await act("getSettings", {}, token);
  check("settings company", r.json.data.settings.company_name === "شركة بصمة المشاعر المتطورة");

  // --- دورة كاملة بالأرقام المرجعية ---
  r = await act("createProject", { name: "مشروع الاختبار الأول", client: "عميل اختبار", contract_value: 30000, estimated_budget: 50000, status: "نشط" }, token);
  check("create project P-0001", r.status === 200 && r.json.data.project.number === "P-0001", JSON.stringify(r.json));
  const p1 = r.json.data.project.id;
  r = await act("createProject", { name: "مشروع الاختبار الثاني", client: "عميل ثانٍ", contract_value: 40000, estimated_budget: 60000, status: "نشط" }, token);
  check("create project P-0002", r.status === 200 && r.json.data.project.number === "P-0002");
  const p2 = r.json.data.project.id;
  r = await act("createProject", { name: "   " }, token);
  check("empty project name 400", r.status === 400);

  r = await act("addSuggestedItems", {}, token);
  check("suggested items first time = 10", r.status === 200 && r.json.data.added === 10, JSON.stringify(r.json));
  r = await act("addSuggestedItems", {}, token);
  check("suggested items second time = 0", r.json.data.added === 0);
  r = await act("createCostItem", { name: "حديد تسليح", kind: "مباشر", unit: "طن", default_cost: 0 }, token);
  check("create direct item CI-0011", r.status === 200 && r.json.data.item.code === "CI-0011", JSON.stringify(r.json));
  const directItem = r.json.data.item.id;
  r = await act("createCostItem", { name: "إيجار مستودع", kind: "غير مباشر", unit: "شهر", default_cost: 0 }, token);
  check("create indirect item CI-0012", r.json.data.item.code === "CI-0012");
  const indirectItem = r.json.data.item.id;
  r = await act("createCostItem", { name: "بند خاطئ", kind: "نوع غريب" }, token);
  check("bad item kind 400", r.status === 400);

  r = await act("createCostEntry", { project_id: p1, item_id: directItem, description: "حديد للمشروع الأول", quantity: 10, unit_cost: 100, supplier: "مورد اختبار", reference_no: "REF-1" }, token);
  check("direct entry amount = 10x100 = 1000", r.status === 200 && approx(r.json.data.entry.amount, 1000), JSON.stringify(r.json));
  const e1 = r.json.data.entry.id;
  r = await act("createCostEntry", { project_id: p1, item_id: indirectItem, description: "إيجار مستودع", quantity: 5, unit_cost: 100 }, token);
  check("indirect entry amount = 5x100 = 500", r.json.data.entry.amount === 500);
  const e2 = r.json.data.entry.id;
  r = await act("createCostEntry", { project_id: p1, item_id: directItem, quantity: 0, unit_cost: 100 }, token);
  check("entry qty 0 rejected 400", r.status === 400);
  r = await act("createRevenue", { project_id: p1, description: "دفعة أولى", amount: 30000 }, token);
  check("revenue 30000 created", r.status === 200 && approx(r.json.data.revenue.amount, 30000));
  const rev1 = r.json.data.revenue.id;
  r = await act("createRevenue", { project_id: p1, amount: 0 }, token);
  check("revenue 0 rejected 400", r.status === 400);

  r = await act("getReport", {}, token);
  const row1 = (r.json.data.rows || []).find((x) => x.number === "P-0001");
  check("report P-0001 direct 1000", row1 && approx(row1.direct, 1000), JSON.stringify(row1));
  check("report P-0001 indirect share 500", row1 && approx(row1.indirect_share, 500), JSON.stringify(row1));
  check("report P-0001 total cost 1500", row1 && approx(row1.total_cost, 1500), JSON.stringify(row1));
  check("report P-0001 profit 28500", row1 && approx(row1.profit, 28500), JSON.stringify(row1));
  check("report P-0001 margin 95%", row1 && approx(row1.margin, 0.95), JSON.stringify(row1));
  check("report P-0001 budget use 3%", row1 && approx(row1.budget_use, 0.03), JSON.stringify(row1));

  // --- توزيع المجمع بين مشروعين: مباشرة p2 = 3000، المجمع 500 → حصتان 125 / 375 ---
  r = await act("createCostEntry", { project_id: p2, item_id: directItem, description: "حديد للمشروع الثاني", quantity: 30, unit_cost: 100 }, token);
  check("p2 direct entry 3000", r.json.data.entry.amount === 3000);
  r = await act("getReport", {}, token);
  const rp1 = (r.json.data.rows || []).find((x) => x.number === "P-0001");
  const rp2 = (r.json.data.rows || []).find((x) => x.number === "P-0002");
  check("distribution p1 share 125", rp1 && approx(rp1.indirect_share, 125), JSON.stringify(rp1));
  check("distribution p2 share 375", rp2 && approx(rp2.indirect_share, 375), JSON.stringify(rp2));
  check("distribution p2 total 3375", rp2 && approx(rp2.total_cost, 3375), JSON.stringify(rp2));

  // --- شاشة «تقارير البيانات» الشاملة (getDataReports) ---
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  r = await act("getDataReports", {}, token);
  check("dataReports ok", r.status === 200 && !!r.json.data, JSON.stringify(r.json).slice(0, 150));
  const dr = r.json.data;
  const dp1 = (dr.profitability.rows || []).find((x) => x.number === "P-0001");
  check("dataReports P-0001 gross 29000", dp1 && approx(dp1.gross_profit, 29000), JSON.stringify(dp1));
  check("dataReports P-0001 gross margin 96.67%", dp1 && approx(dp1.gross_margin, 29000 / 30000, 1e-4), JSON.stringify(dp1));
  check("dataReports P-0001 profit 28875", dp1 && approx(dp1.profit, 28875), JSON.stringify(dp1));
  check("dataReports P-0001 budget use 2.25%", dp1 && approx(dp1.budget_use, 0.0225), JSON.stringify(dp1));
  const dv1 = (dr.variance || []).find((x) => x.number === "P-0001");
  check("variance P-0001 actual 1125", dv1 && approx(dv1.actual_cost, 1125), JSON.stringify(dv1));
  check("variance P-0001 variance -48875", dv1 && approx(dv1.variance, -48875), JSON.stringify(dv1));
  check("variance P-0001 pct -97.75%", dv1 && approx(dv1.variance_pct, -0.9775), JSON.stringify(dv1));
  check("variance P-0001 flag ضمن الموازنة", dv1 && dv1.flag === "ضمن الموازنة", JSON.stringify(dv1));
  const dv2 = (dr.variance || []).find((x) => x.number === "P-0002");
  check("variance P-0002 variance -56625", dv2 && approx(dv2.variance, -56625), JSON.stringify(dv2));
  const itemIron = (dr.costByItem || []).find((x) => x.name === "حديد تسليح");
  check("costByItem حديد = 4000", itemIron && approx(itemIron.amount, 4000), JSON.stringify(itemIron));
  const itemRent = (dr.costByItem || []).find((x) => x.name === "إيجار مستودع");
  check("costByItem إيجار = 500", itemRent && approx(itemRent.amount, 500), JSON.stringify(itemRent));
  const sup = (dr.costBySupplier || []).find((x) => x.supplier === "مورد اختبار");
  check("costBySupplier مورد اختبار = 1000", sup && approx(sup.amount, 1000) && sup.count === 1, JSON.stringify(sup));
  check("allocation pool 500", dr.allocation && approx(dr.allocation.pool, 500), JSON.stringify(dr.allocation));
  check("allocation allocated = pool", dr.allocation && approx(dr.allocation.allocated_total, 500) && approx(dr.allocation.unallocated, 0), JSON.stringify(dr.allocation));
  const al1 = (dr.allocation.rows || []).find((x) => x.number === "P-0001");
  check("allocation p1 share 125 pct 25%", al1 && approx(al1.share, 125) && approx(al1.pct, 0.25), JSON.stringify(al1));
  const cf1 = (dr.cashflow.by_project || []).find((x) => x.number === "P-0001");
  check("cashflow p1 net 28500", cf1 && approx(cf1.inflow, 30000) && approx(cf1.outflow, 1500) && approx(cf1.net, 28500), JSON.stringify(cf1));
  const cf2 = (dr.cashflow.by_project || []).find((x) => x.number === "P-0002");
  check("cashflow p2 net -3000", cf2 && approx(cf2.inflow, 0) && approx(cf2.outflow, 3000) && approx(cf2.net, -3000), JSON.stringify(cf2));
  check("cashflow totals net 25500", dr.cashflow && approx(dr.cashflow.totals.net, 25500), JSON.stringify(dr.cashflow.totals));
  check("dataReports totals profit 25500", dr.totals && approx(dr.totals.total_profit, 25500) && approx(dr.totals.direct, 4000), JSON.stringify(dr.totals));
  const revP1 = (dr.revenuesByProject || []).find((x) => x.number === "P-0001");
  check("revenuesByProject p1 = 30000", revP1 && approx(revP1.amount, 30000), JSON.stringify(revP1));

  // كشف حساب مشروع + الفلاتر
  r = await act("getDataReports", { project_id: p1 }, token);
  check("statement p1 = 3 moves", r.json.data.statement && r.json.data.statement.length === 3, JSON.stringify(r.json.data.statement));
  const lastMove = (r.json.data.statement || [])[(r.json.data.statement || []).length - 1];
  check("statement p1 final balance 28500", lastMove && approx(lastMove.balance, 28500), JSON.stringify(lastMove));
  check("statement filter rows = 1 project", (r.json.data.profitability.rows || []).length === 1);
  r = await act("getDataReports", { from: today, to: today }, token);
  check("period filter today direct 4000", r.json.data.totals && approx(r.json.data.totals.direct, 4000), JSON.stringify(r.json.data.totals));
  r = await act("getDataReports", { from: tomorrow }, token);
  check("period filter tomorrow empty", r.json.data.totals && approx(r.json.data.totals.direct, 0) && r.json.data.totals.entries_count === 0, JSON.stringify(r.json.data.totals));
  r = await act("getDataReports", { supplier: "مورد اختبار" }, token);
  check("supplier filter entries = 1 direct 1000", r.json.data.totals && r.json.data.totals.entries_count === 1 && approx(r.json.data.totals.direct, 1000), JSON.stringify(r.json.data.totals));

  // حد القوائم + فلاتر التاريخ في القوائم
  r = await act("listCostEntries", {}, token);
  check("listCostEntries total = 3", r.json.data.total === 3 && (r.json.data.entries || []).length === 3, JSON.stringify(r.json.data.total));
  r = await act("listCostEntries", { from: tomorrow }, token);
  check("listCostEntries from tomorrow = 0", r.json.data.total === 0 && (r.json.data.entries || []).length === 0);

  // فحوص ثابتة لواجهة تقارير البيانات
  check("reports tab renamed تقارير البيانات", html.includes("تقارير البيانات"));
  check("reports subtabs present", html.includes("انحراف الموازنة") && html.includes("توزيع غير المباشرة") && html.includes("التدفق النقدي") && html.includes("كشف حساب مشروع"));
  check("reports print button + print CSS", html.includes('id="repPrintBtn"') && html.includes("@media print"));
  check("reports filters present", html.includes('id="repFrom"') && html.includes('id="repSupplier"') && html.includes("getDataReports"));

  // --- تحديث حركة يعيد حساب المبلغ ---
  r = await act("updateCostEntry", { id: e1, project_id: p1, item_id: directItem, description: "حديد معدل", quantity: 20, unit_cost: 100 }, token);
  check("update entry amount = 20x100 = 2000", r.status === 200 && approx(r.json.data.entry.amount, 2000), JSON.stringify(r.json));
  await act("updateCostEntry", { id: e1, project_id: p1, item_id: directItem, description: "حديد للمشروع الأول", quantity: 10, unit_cost: 100 }, token);

  // --- التصفية والبحث ---
  r = await act("listCostEntries", { project_id: p1 }, token);
  check("filter entries by project p1 = 2", (r.json.data.entries || []).length === 2, JSON.stringify(r.json.data.entries || []).length);
  r = await act("listCostEntries", { term: "مستودع" }, token);
  check("search entries term مستودع = 1", (r.json.data.entries || []).length === 1);
  r = await act("listRevenues", { project_id: p1 }, token);
  check("list revenues p1 = 1", (r.json.data.revenues || []).length === 1);

  // --- لوحة القيادة ---
  r = await act("getDashboard", {}, token);
  check("dashboard projects = 2", r.json.data.projects === 2);
  check("dashboard total profit = 28875 + (-3375) = 25500", approx(r.json.data.total_profit, 25500), JSON.stringify(r.json.data));
  check("dashboard indirect pool = 500", approx(r.json.data.indirect_pool, 500));

  // --- حماية الحذف ---
  r = await act("deleteProject", { id: p1 }, token);
  check("delete linked project blocked 400", r.status === 400 && /لا يمكن حذف/.test(r.json.error.message), JSON.stringify(r.json));
  r = await act("deleteCostItem", { id: directItem }, token);
  check("delete linked item blocked 400", r.status === 400 && /لا يمكن حذف/.test(r.json.error.message), JSON.stringify(r.json));
  r = await act("deleteCostEntry", { id: e2 }, token);
  check("delete indirect entry ok", r.status === 200 && r.json.data.ok === true);
  r = await act("deleteCostItem", { id: indirectItem }, token);
  check("delete now-unlinked item ok", r.status === 200 && r.json.data.ok === true);
  r = await act("deleteCostEntry", { id: e1 }, token);
  check("delete direct entry ok", r.status === 200);
  r = await act("deleteRevenue", { id: rev1 }, token);
  check("delete revenue ok", r.status === 200);
  r = await act("deleteProject", { id: p1 }, token);
  check("delete now-unlinked project ok", r.status === 200 && r.json.data.ok === true);
  r = await act("listProjects", {}, token);
  check("projects left = 1 (P-0002)", (r.json.data.projects || []).length === 1 && r.json.data.projects[0].number === "P-0002");

  // --- تحديث مشروع ---
  r = await act("updateProject", { id: p2, name: "مشروع الاختبار الثاني (معدل)", client: "عميل ثانٍ", contract_value: 40000, estimated_budget: 60000, status: "مكتمل" }, token);
  check("update project status مكتمل", r.status === 200 && r.json.data.project.status === "مكتمل");

  // --- أكشن غير معروف ---
  r = await act("noSuchAction", {}, token);
  check("unknown action 404", r.status === 404);

  server.close();
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  if (fail) {
    console.log("failures:\n- " + failures.join("\n- "));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("TEST RUN ERROR:", e);
  process.exit(2);
});
