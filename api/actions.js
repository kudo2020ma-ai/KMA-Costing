// نظام تكاليف KMA — موزّع الأكشنات (POST /api/actions).
// يستقبل {action, args} من العميل، ويعيد {data: ...} أو {error: {message, code}}.
// - login عام؛ باقي الأكشنات تتطلب Bearer token صالحًا وrev مطابقًا.
// - عند أول دخول وجدول المستخدمين فارغ، يُنشأ مدير النظام 1/1 تلقائيًا
//   (bootstrap) + إعدادات الشركة الافتراضية.
// - منطق التكاليف مطابق تمامًا لنسخة سطح المكتب (kma_costing/logic.py):
//   مجمع غير المباشرة يُوزع بنسبة المباشرة؛ صافي الربح = الإيرادات − التكلفة؛
//   الهامش = الربح ÷ الإيرادات؛ استهلاك الميزانية = التكلفة ÷ الميزانية.
// - حماية الحذف: لا يُحذف مشروع أو بند مرتبط بحركات مسجلة.
const lib = require("./_lib");

const PROJECT_STATUSES = ["نشط", "مكتمل", "متوقف", "ملغي"];

const SUGGESTED_ITEMS = [
  ["مواد ومستلزمات", "مباشر", "وحدة", 0],
  ["أجور عمالة مباشرة", "مباشر", "يوم", 0],
  ["تأجير معدات", "مباشر", "يوم", 0],
  ["نقل ومواصلات", "مباشر", "رحلة", 0],
  ["مقاولو باطن", "مباشر", "عقد", 0],
  ["رواتب إدارية", "غير مباشر", "شهر", 0],
  ["إيجار مكتب", "غير مباشر", "شهر", 0],
  ["كهرباء ومياه", "غير مباشر", "شهر", 0],
  ["مصروفات إدارية وعمومية", "غير مباشر", "شهر", 0],
  ["تسويق وإعلان", "غير مباشر", "حملة", 0],
];

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 400;
  }
}
function bad(message) {
  return new ApiError(message, 400);
}
function notFound(message) {
  return new ApiError(message, 404);
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}
function asNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function cleanStr(v) {
  return typeof v === "string" ? v.trim() : "";
}

async function nextNumber(prefix, table, column) {
  const { rows } = await lib.query(
    `SELECT ${column} FROM ${table} WHERE ${column} LIKE $1`,
    [prefix + "-%"]
  );
  const used = new Set();
  for (const r of rows) {
    const n = parseInt(String(r[column]).split("-")[1], 10);
    if (Number.isFinite(n)) used.add(n);
  }
  let n = 1;
  while (used.has(n)) n++;
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

// ---------- التسلسل والتحويل ----------
function serProject(r) {
  return {
    id: r.id,
    number: r.number,
    name: r.name,
    client: r.client,
    contract_value: asNum(r.contract_value),
    estimated_budget: asNum(r.estimated_budget),
    status: r.status,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}
function serItem(r) {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    unit: r.unit,
    default_cost: asNum(r.default_cost),
    created_at: r.created_at,
  };
}
function serEntry(r) {
  return {
    id: r.id,
    project_id: r.project_id,
    item_id: r.item_id,
    description: r.description,
    quantity: asNum(r.quantity),
    unit_cost: asNum(r.unit_cost),
    amount: asNum(r.amount),
    supplier: r.supplier,
    reference_no: r.reference_no,
    date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date,
    project_no: r.project_no,
    project_name: r.project_name,
    item_code: r.item_code,
    item_name: r.item_name,
    item_kind: r.item_kind,
    created_at: r.created_at,
  };
}
function serRevenue(r) {
  return {
    id: r.id,
    project_id: r.project_id,
    description: r.description,
    amount: asNum(r.amount),
    date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : r.date,
    project_no: r.project_no,
    project_name: r.project_name,
    created_at: r.created_at,
  };
}

// ---------- التقارير ----------
async function computeReport() {
  const projects = (await lib.query("SELECT * FROM kcost_projects ORDER BY id")).rows;
  const directRows = (
    await lib.query(
      `SELECT e.project_id, COALESCE(SUM(e.amount),0) AS s FROM kcost_cost_entries e
       JOIN kcost_cost_items i ON i.id = e.item_id
       WHERE i.kind = 'مباشر' GROUP BY e.project_id`
    )
  ).rows;
  const poolRow = (
    await lib.query(
      `SELECT COALESCE(SUM(e.amount),0) AS s FROM kcost_cost_entries e
       JOIN kcost_cost_items i ON i.id = e.item_id
       WHERE i.kind = 'غير مباشر'`
    )
  ).rows[0];
  const revRows = (
    await lib.query("SELECT project_id, COALESCE(SUM(amount),0) AS s FROM kcost_revenues GROUP BY project_id")
  ).rows;

  const direct = {};
  for (const r of directRows) direct[r.project_id] = asNum(r.s);
  const indirectPool = lib.round2(poolRow ? poolRow.s : 0);
  const totalDirect = Object.values(direct).reduce((a, b) => a + b, 0);
  const revenues = {};
  for (const r of revRows) revenues[r.project_id] = asNum(r.s);

  const rows = projects.map((p) => {
    const d = lib.round2(direct[p.id] || 0);
    const share = totalDirect > 0 ? lib.round2((indirectPool * d) / totalDirect) : 0;
    const totalCost = lib.round2(d + share);
    const rev = lib.round2(revenues[p.id] || 0);
    const profit = lib.round2(rev - totalCost);
    const margin = rev > 0 ? lib.round4(profit / rev) : 0;
    const budget = asNum(p.estimated_budget);
    const budgetUse = budget > 0 ? lib.round4(totalCost / budget) : 0;
    return {
      id: p.id,
      number: p.number,
      name: p.name,
      client: p.client,
      status: p.status,
      contract_value: asNum(p.contract_value),
      estimated_budget: budget,
      direct: d,
      indirect_share: share,
      total_cost: totalCost,
      revenue: rev,
      profit,
      margin,
      budget_use: budgetUse,
    };
  });

  const totals = {
    indirect_pool: indirectPool,
    total_revenue: lib.round2(rows.reduce((a, r) => a + r.revenue, 0)),
    total_cost: lib.round2(rows.reduce((a, r) => a + r.total_cost, 0)),
    total_profit: lib.round2(rows.reduce((a, r) => a + r.profit, 0)),
  };
  return { rows, totals };
}

// ---------- المعالجات ----------
async function ensureBootstrap() {
  const { rows } = await lib.query("SELECT count(*)::int AS n FROM kcost_users");
  if (rows[0].n === 0) {
    const hash = lib.hashPassword("1");
    await lib.query(
      "INSERT INTO kcost_users (username, password_hash, full_name, role) VALUES ('1', $1, 'مدير النظام', 'admin')",
      [hash]
    );
  }
  await lib.query(
    `INSERT INTO kcost_settings (key, value, description) VALUES
       ('company_name', 'شركة بصمة المشاعر المتطورة', 'اسم الشركة'),
       ('system_name', 'نظام تكاليف KMA', 'اسم النظام'),
       ('currency', 'ر.س', 'العملة')
     ON CONFLICT (key) DO NOTHING`
  );
}

const handlers = {
  async login(args) {
    const username = cleanStr(args.username);
    const password = String(args.password || "");
    if (!username || !password) throw new ApiError("اسم المستخدم أو كلمة المرور غير صحيحة", 401);
    await ensureBootstrap();
    const { rows } = await lib.query("SELECT * FROM kcost_users WHERE username = $1", [username]);
    const row = rows[0];
    if (!row || !row.active || !lib.verifyPassword(row.password_hash, password)) {
      throw new ApiError("اسم المستخدم أو كلمة المرور غير صحيحة", 401);
    }
    const user = { id: row.id, username: row.username, fullName: row.full_name, role: row.role };
    const token = lib.createToken(
      { username: row.username, fullName: row.full_name, role: row.role, userId: row.id, rev: row.rev },
      lib.COMPANY_ID
    );
    return { user, token };
  },

  async me(args, ctx) {
    return { user: { id: ctx.user.id, username: ctx.user.username, fullName: ctx.user.name, role: ctx.user.role } };
  },

  async getSettings() {
    const { rows } = await lib.query("SELECT key, value FROM kcost_settings");
    const out = {};
    for (const r of rows) out[r.key] = r.value;
    return { settings: out };
  },

  async getDashboard() {
    const { rows, totals } = await computeReport();
    const totalRevenue = totals.total_revenue;
    const totalProfit = totals.total_profit;
    return {
      projects: rows.length,
      active_projects: rows.filter((r) => r.status === "نشط").length,
      total_revenue: totalRevenue,
      total_direct: lib.round2(rows.reduce((a, r) => a + r.direct, 0)),
      indirect_pool: totals.indirect_pool,
      total_cost: totals.total_cost,
      total_profit: totalProfit,
      avg_margin: totalRevenue > 0 ? lib.round4(totalProfit / totalRevenue) : 0,
      top_projects: rows.slice(0, 5),
    };
  },

  async getReport() {
    return computeReport();
  },

  // ----- المشاريع -----
  async listProjects() {
    const { rows } = await lib.query("SELECT * FROM kcost_projects ORDER BY id");
    return { projects: rows.map(serProject) };
  },

  async createProject(args) {
    const name = cleanStr(args.name);
    if (!name) throw bad("اسم المشروع إلزامي");
    const status = cleanStr(args.status) || "نشط";
    if (!PROJECT_STATUSES.includes(status)) throw bad("حالة المشروع غير صحيحة");
    const number = await nextNumber("P", "kcost_projects", "number");
    const { rows } = await lib.query(
      `INSERT INTO kcost_projects (number, name, client, contract_value, estimated_budget, status)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [number, name, cleanStr(args.client), lib.num(args.contract_value), lib.num(args.estimated_budget), status]
    );
    return { project: serProject(rows[0]) };
  },

  async updateProject(args) {
    const name = cleanStr(args.name);
    if (!name) throw bad("اسم المشروع إلزامي");
    const status = cleanStr(args.status) || "نشط";
    if (!PROJECT_STATUSES.includes(status)) throw bad("حالة المشروع غير صحيحة");
    const { rows } = await lib.query(
      `UPDATE kcost_projects SET name=$1, client=$2, contract_value=$3, estimated_budget=$4,
       status=$5, updated_at=now() WHERE id=$6 RETURNING *`,
      [name, cleanStr(args.client), lib.num(args.contract_value), lib.num(args.estimated_budget), status, args.id]
    );
    if (!rows[0]) throw notFound("المشروع غير موجود");
    return { project: serProject(rows[0]) };
  },

  async deleteProject(args) {
    const { rows } = await lib.query("SELECT * FROM kcost_projects WHERE id = $1", [args.id]);
    const row = rows[0];
    if (!row) throw notFound("المشروع غير موجود");
    const nE = (await lib.query("SELECT count(*)::int AS n FROM kcost_cost_entries WHERE project_id = $1", [args.id])).rows[0].n;
    const nR = (await lib.query("SELECT count(*)::int AS n FROM kcost_revenues WHERE project_id = $1", [args.id])).rows[0].n;
    if (nE || nR) {
      throw bad(
        `لا يمكن حذف المشروع «${row.name}» (${row.number}) لأنه مرتبط بـ ${nE} حركة تكلفة و${nR} إيراد مسجل. احذف الحركات المرتبطة أولًا.`
      );
    }
    await lib.query("DELETE FROM kcost_projects WHERE id = $1", [args.id]);
    return { ok: true };
  },

  // ----- بنود التكلفة -----
  async listCostItems(args) {
    const kind = cleanStr(args.kind);
    const { rows } =
      kind === "مباشر" || kind === "غير مباشر"
        ? await lib.query("SELECT * FROM kcost_cost_items WHERE kind = $1 ORDER BY id", [kind])
        : await lib.query("SELECT * FROM kcost_cost_items ORDER BY kind, id");
    return { items: rows.map(serItem) };
  },

  async createCostItem(args) {
    const name = cleanStr(args.name);
    if (!name) throw bad("اسم البند إلزامي");
    const kind = cleanStr(args.kind) || "مباشر";
    if (kind !== "مباشر" && kind !== "غير مباشر") throw bad("نوع البند يجب أن يكون مباشر أو غير مباشر");
    const code = await nextNumber("CI", "kcost_cost_items", "code");
    const { rows } = await lib.query(
      `INSERT INTO kcost_cost_items (code, name, kind, unit, default_cost)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [code, name, kind, cleanStr(args.unit) || "وحدة", lib.num(args.default_cost)]
    );
    return { item: serItem(rows[0]) };
  },

  async updateCostItem(args) {
    const name = cleanStr(args.name);
    if (!name) throw bad("اسم البند إلزامي");
    const kind = cleanStr(args.kind) || "مباشر";
    if (kind !== "مباشر" && kind !== "غير مباشر") throw bad("نوع البند يجب أن يكون مباشر أو غير مباشر");
    const { rows } = await lib.query(
      `UPDATE kcost_cost_items SET name=$1, kind=$2, unit=$3, default_cost=$4 WHERE id=$5 RETURNING *`,
      [name, kind, cleanStr(args.unit) || "وحدة", lib.num(args.default_cost), args.id]
    );
    if (!rows[0]) throw notFound("البند غير موجود");
    return { item: serItem(rows[0]) };
  },

  async deleteCostItem(args) {
    const { rows } = await lib.query("SELECT * FROM kcost_cost_items WHERE id = $1", [args.id]);
    const row = rows[0];
    if (!row) throw notFound("البند غير موجود");
    const n = (await lib.query("SELECT count(*)::int AS n FROM kcost_cost_entries WHERE item_id = $1", [args.id])).rows[0].n;
    if (n) {
      throw bad(`لا يمكن حذف البند «${row.name}» (${row.code}) لأنه مرتبط بـ ${n} حركة تكلفة مسجلة. احذف الحركات المرتبطة أولًا.`);
    }
    await lib.query("DELETE FROM kcost_cost_items WHERE id = $1", [args.id]);
    return { ok: true };
  },

  async addSuggestedItems() {
    let added = 0;
    for (const [name, kind, unit, cost] of SUGGESTED_ITEMS) {
      const { rows } = await lib.query("SELECT 1 FROM kcost_cost_items WHERE name = $1 AND kind = $2", [name, kind]);
      if (!rows[0]) {
        const code = await nextNumber("CI", "kcost_cost_items", "code");
        await lib.query(
          "INSERT INTO kcost_cost_items (code, name, kind, unit, default_cost) VALUES ($1, $2, $3, $4, $5)",
          [code, name, kind, unit, cost]
        );
        added++;
      }
    }
    return { added };
  },

  // ----- سجل التكاليف -----
  async listCostEntries(args) {
    const conds = [];
    const params = [];
    if (args.project_id) {
      params.push(args.project_id);
      conds.push(`e.project_id = $${params.length}`);
    }
    if (args.item_id) {
      params.push(args.item_id);
      conds.push(`e.item_id = $${params.length}`);
    }
    const term = cleanStr(args.term);
    if (term) {
      params.push(`%${term}%`);
      conds.push(`(e.description ILIKE $${params.length} OR e.supplier ILIKE $${params.length} OR e.reference_no ILIKE $${params.length})`);
    }
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";
    const { rows } = await lib.query(
      `SELECT e.*, p.number AS project_no, p.name AS project_name,
              i.code AS item_code, i.name AS item_name, i.kind AS item_kind
       FROM kcost_cost_entries e
       JOIN kcost_projects p ON p.id = e.project_id
       JOIN kcost_cost_items i ON i.id = e.item_id
       ${where} ORDER BY e.date DESC, e.id DESC`,
      params
    );
    return { entries: rows.map(serEntry) };
  },

  async createCostEntry(args) {
    const projectId = lib.num(args.project_id, null);
    const itemId = lib.num(args.item_id, null);
    const p = (await lib.query("SELECT 1 FROM kcost_projects WHERE id = $1", [projectId])).rows[0];
    if (!p) throw bad("اختر مشروعًا صحيحًا");
    const it = (await lib.query("SELECT 1 FROM kcost_cost_items WHERE id = $1", [itemId])).rows[0];
    if (!it) throw bad("اختر بند تكلفة صحيحًا");
    const qty = lib.num(args.quantity);
    const uc = lib.num(args.unit_cost);
    if (qty <= 0) throw bad("الكمية يجب أن تكون أكبر من صفر");
    if (uc < 0) throw bad("تكلفة الوحدة لا تكون سالبة");
    const amount = lib.round2(qty * uc);
    const { rows } = await lib.query(
      `INSERT INTO kcost_cost_entries (project_id, item_id, description, quantity, unit_cost, amount, supplier, reference_no, date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [projectId, itemId, cleanStr(args.description), qty, uc, amount, cleanStr(args.supplier), cleanStr(args.reference_no), cleanStr(args.date) || todayStr()]
    );
    return { entry: serEntry(rows[0]) };
  },

  async updateCostEntry(args) {
    const qty = lib.num(args.quantity);
    const uc = lib.num(args.unit_cost);
    if (qty <= 0) throw bad("الكمية يجب أن تكون أكبر من صفر");
    if (uc < 0) throw bad("تكلفة الوحدة لا تكون سالبة");
    const amount = lib.round2(qty * uc);
    const { rows } = await lib.query(
      `UPDATE kcost_cost_entries SET project_id=$1, item_id=$2, description=$3, quantity=$4,
       unit_cost=$5, amount=$6, supplier=$7, reference_no=$8, date=$9 WHERE id=$10 RETURNING *`,
      [args.project_id, args.item_id, cleanStr(args.description), qty, uc, amount, cleanStr(args.supplier), cleanStr(args.reference_no), cleanStr(args.date) || todayStr(), args.id]
    );
    if (!rows[0]) throw notFound("الحركة غير موجودة");
    return { entry: serEntry(rows[0]) };
  },

  async deleteCostEntry(args) {
    await lib.query("DELETE FROM kcost_cost_entries WHERE id = $1", [args.id]);
    return { ok: true };
  },

  // ----- الإيرادات -----
  async listRevenues(args) {
    const { rows } = args.project_id
      ? await lib.query(
          `SELECT r.*, p.number AS project_no, p.name AS project_name
           FROM kcost_revenues r JOIN kcost_projects p ON p.id = r.project_id
           WHERE r.project_id = $1 ORDER BY r.date DESC, r.id DESC`,
          [args.project_id]
        )
      : await lib.query(
          `SELECT r.*, p.number AS project_no, p.name AS project_name
           FROM kcost_revenues r JOIN kcost_projects p ON p.id = r.project_id
           ORDER BY r.date DESC, r.id DESC`
        );
    return { revenues: rows.map(serRevenue) };
  },

  async createRevenue(args) {
    const projectId = lib.num(args.project_id, null);
    const p = (await lib.query("SELECT 1 FROM kcost_projects WHERE id = $1", [projectId])).rows[0];
    if (!p) throw bad("اختر مشروعًا صحيحًا");
    const amt = lib.num(args.amount);
    if (amt <= 0) throw bad("مبلغ الإيراد يجب أن يكون أكبر من صفر");
    const { rows } = await lib.query(
      `INSERT INTO kcost_revenues (project_id, description, amount, date) VALUES ($1, $2, $3, $4) RETURNING *`,
      [projectId, cleanStr(args.description), amt, cleanStr(args.date) || todayStr()]
    );
    return { revenue: serRevenue(rows[0]) };
  },

  async updateRevenue(args) {
    const amt = lib.num(args.amount);
    if (amt <= 0) throw bad("مبلغ الإيراد يجب أن يكون أكبر من صفر");
    const { rows } = await lib.query(
      `UPDATE kcost_revenues SET project_id=$1, description=$2, amount=$3, date=$4 WHERE id=$5 RETURNING *`,
      [args.project_id, cleanStr(args.description), amt, cleanStr(args.date) || todayStr(), args.id]
    );
    if (!rows[0]) throw notFound("الإيراد غير موجود");
    return { revenue: serRevenue(rows[0]) };
  },

  async deleteRevenue(args) {
    await lib.query("DELETE FROM kcost_revenues WHERE id = $1", [args.id]);
    return { ok: true };
  },
};

// ---------- الموزّع ----------
async function handle(req, res) {
  if (lib.setCors(req, res)) return;
  if (req.method !== "POST") return lib.sendJson(res, 405, { error: { message: "Method not allowed" } });

  const body = await lib.readJsonBody(req);
  if (body === null) return lib.sendJson(res, 400, { error: { message: "Invalid JSON body", code: "invalid_json" } });
  const { action, args } = body || {};
  const fn = handlers[action];
  if (!fn) return lib.sendJson(res, 404, { error: { message: "Unknown action: " + String(action), code: "unknown_action" } });

  // login: عام، بلا توكن
  if (action === "login") {
    try {
      const result = await fn(args || {});
      return lib.sendJson(res, 200, { data: result });
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      return lib.sendJson(res, status, { error: { message: (e && e.message) || "خطأ داخلي", code: "internal" } });
    }
  }

  // باقي الأكشنات: توكن + rev + نشط
  const token = lib.readBearerToken(req);
  const payload = lib.verifyToken(token);
  if (!payload) return lib.sendJson(res, 401, { error: { message: "انتهت الجلسة — سجّل الدخول من جديد", code: "unauthorized" } });
  const { rows } = await lib.query("SELECT id, username, full_name, role, rev, active FROM kcost_users WHERE username = $1", [payload.username]);
  const row = rows[0];
  if (!row || row.rev !== payload.rev || !row.active) {
    return lib.sendJson(res, 401, { error: { message: "انتهت الجلسة — سجّل الدخول من جديد", code: "unauthorized" } });
  }
  const ctx = { user: { id: row.id, username: row.username, name: row.full_name, role: row.role } };

  try {
    const result = await fn.call(null, args || {}, ctx);
    return lib.sendJson(res, 200, { data: result });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    console.error("kcost action error", action, e && e.message ? e.message : e);
    return lib.sendJson(res, status, { error: { message: (e && e.message) || "خطأ داخلي", code: "internal" } });
  }
}

module.exports = handle;
