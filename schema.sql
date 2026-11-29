-- نظام تكاليف KMA — جداول Neon Postgres (قاعدة neondb).
-- تُنفَّذ مرة واحدة (idempotent). كل الجداول مسبوقة بـ kcost_ ومنفصلة تمامًا
-- عن mrg_* وmshry_records وkma_records وnzm1_* — لا تقرأ ولا تكتب فيها.
-- كلمات المرور مجزأة scrypt في kcost_users.password_hash (لا نص صريح أبدًا)،
-- والصيغة scrypt:<salt hex>:<hash hex>.
-- النظام يبدأ فارغًا (0 صفوف): الجداول تُنشأ فقط، والبيانات يدخلها المستخدم.
-- حساب مدير النظام 1/1 يُنشأ تلقائيًا عند أول محاولة دخول (bootstrap في
-- api/actions.js) إن كان جدول المستخدمين فارغًا.

CREATE TABLE IF NOT EXISTS kcost_users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kcost_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS kcost_projects (
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  client TEXT NOT NULL DEFAULT '',
  contract_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  estimated_budget NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'نشط',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kcost_cost_items (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('مباشر', 'غير مباشر')),
  unit TEXT NOT NULL DEFAULT 'وحدة',
  default_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kcost_cost_entries (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES kcost_projects(id),
  item_id INTEGER NOT NULL REFERENCES kcost_cost_items(id),
  description TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(14,3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  supplier TEXT NOT NULL DEFAULT '',
  reference_no TEXT NOT NULL DEFAULT '',
  date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kcost_revenues (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES kcost_projects(id),
  description TEXT NOT NULL DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kcost_entries_project_idx ON kcost_cost_entries (project_id);
CREATE INDEX IF NOT EXISTS kcost_entries_item_idx ON kcost_cost_entries (item_id);
CREATE INDEX IF NOT EXISTS kcost_revenues_project_idx ON kcost_revenues (project_id);
-- فهارس أُضيفت مع شاشة «تقارير بيانات» (v1.1) لتصفية الحركات والإيرادات
-- بالفترة والمورد دون مسح كامل للجداول. إضافات متوافقة فقط (IF NOT EXISTS)
-- ولا تغيّر أي جدول أو بيانات؛ تُطبَّق بإعادة تنفيذ هذا الملف مرة واحدة.
CREATE INDEX IF NOT EXISTS kcost_entries_date_idx ON kcost_cost_entries (date);
CREATE INDEX IF NOT EXISTS kcost_entries_supplier_idx ON kcost_cost_entries (supplier);
CREATE INDEX IF NOT EXISTS kcost_revenues_date_idx ON kcost_revenues (date);

INSERT INTO kcost_settings (key, value, description) VALUES
  ('company_name', 'شركة بصمة المشاعر المتطورة', 'اسم الشركة'),
  ('system_name', 'نظام تكاليف KMA', 'اسم النظام'),
  ('currency', 'ر.س', 'العملة')
ON CONFLICT (key) DO NOTHING;
