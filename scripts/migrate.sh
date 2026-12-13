#!/usr/bin/env bash
# =============================================================================
#  مایگریشن دیتابیس «باشگاه مشتریان کافه» (D1)
# -----------------------------------------------------------------------------
#  این اسکریپت ساختار دیتابیس را با نسخهٔ فعلی کد هم‌تراز می‌کند، بدون این‌که
#  داده‌ای را پاک کند. همهٔ دستورها تکرارپذیر (idempotent) هستند: بار دوم که
#  اجرا شوند خطا نمی‌دهند و چیزی را خراب نمی‌کنند.
#
#  طرز استفاده:
#      bash scripts/migrate.sh              # نسخهٔ محلی (توسعه)
#      bash scripts/migrate.sh --remote     # دیتابیس ابری Cloudflare
#      bash scripts/migrate.sh --remote cafe-club-db
#
#  کاری که می‌کند:
#    ۱) جدول‌های جدید را می‌سازد (کد ورود، محدودسازی نرخ، گزارش اقدامات مدیران)
#    ۲) ستون‌های جدید جدول‌های موجود را اضافه می‌کند
#    ۳) ایندکس‌ها را می‌سازد
#    ۴) شمارنده‌های موجود مشتریان را بازنویسی نمی‌کند
#
#  ⚠️ پیش از اجرا روی نسخهٔ ابری، بکاپ بگیرید:
#      npx wrangler d1 export cafe-club-db --remote --output backup-$(date +%F).sql
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

MODE="--local"
DB_NAME=""

for arg in "$@"; do
  case "$arg" in
    --remote) MODE="--remote" ;;
    --local)  MODE="--local" ;;
    -*)       ;;
    *)        DB_NAME="$arg" ;;
  esac
done

DB_NAME="${DB_NAME:-${DB_NAME_ENV:-cafe-club-db}}"

info() { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "Node.js نصب نیست."
command -v npm  >/dev/null 2>&1 || die "npm نصب نیست."

WRANGLER=(npx --yes wrangler)

# یک دستور SQL را اجرا می‌کند؛ اگر از قبل اعمال شده باشد، فقط اطلاع می‌دهد.
APPLIED=0
SKIPPED=0
FAILED=0

apply() {
  local sql="$1"
  local label="$2"
  local out
  if out="$("${WRANGLER[@]}" d1 execute "$DB_NAME" "$MODE" --command "$sql" 2>&1)"; then
    APPLIED=$((APPLIED + 1))
    ok "$label"
  else
    if printf '%s' "$out" | grep -qiE "duplicate column|already exists|UNIQUE constraint failed: sqlite_master"; then
      SKIPPED=$((SKIPPED + 1))
      printf '   • %s (از قبل موجود بود)\n' "$label"
    else
      FAILED=$((FAILED + 1))
      printf '   ✘ %s\n' "$label"
      printf '%s\n' "$out" | tail -5 | sed 's/^/     /'
    fi
  fi
}

info "مایگریشن دیتابیس «$DB_NAME» ($MODE)"

# --- ۱) جدول‌های جدید ---------------------------------------------------------
apply "CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)" "جدول کدهای ورود مشتری (otp_codes)"

apply "CREATE INDEX IF NOT EXISTS idx_otp_codes_phone ON otp_codes (phone, created_at)" \
  "ایندکس کدهای ورود"

apply "CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  reset_at TEXT NOT NULL
)" "جدول محدودسازی نرخ (rate_limits)"

apply "CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER,
  admin_name TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)" "جدول گزارش اقدامات مدیران (admin_logs)"

apply "CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at DESC)" \
  "ایندکس زمان گزارش اقدامات"

apply "CREATE INDEX IF NOT EXISTS idx_admin_logs_action ON admin_logs(action)" \
  "ایندکس نوع گزارش اقدامات"

# --- ۲) ستون‌های جدید users ---------------------------------------------------
apply "ALTER TABLE users ADD COLUMN referral_code TEXT" \
  "ستون referral_code (سازگاری نسخه‌های قدیمی)"
apply "CREATE UNIQUE INDEX IF NOT EXISTS ux_users_referral_code ON users(referral_code) WHERE referral_code IS NOT NULL" \
  "یکتایی کد معرف بدون دستکاری سوابق تکراری"

apply "ALTER TABLE users ADD COLUMN lifetime_points INTEGER NOT NULL DEFAULT 0" \
  "ستون lifetime_points (مبنای سطح)"

apply "ALTER TABLE users ADD COLUMN sms_opt_in INTEGER NOT NULL DEFAULT 1" \
  "ستون sms_opt_in (رضایت پیامک)"

apply "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0" \
  "ستون token_version (ابطال نشست)"

# --- ۳) ستون‌های جدید invoices ------------------------------------------------
apply "ALTER TABLE invoices ADD COLUMN visit_day TEXT" \
  "ستون visit_day (روز امتیاز حضور)"

apply "ALTER TABLE invoices ADD COLUMN client_request_id TEXT" \
  "ستون client_request_id (ضد ثبت تکراری)"

apply "ALTER TABLE invoices ADD COLUMN voided_at TEXT" \
  "ستون voided_at (ابطال فاکتور)"

apply "ALTER TABLE invoices ADD COLUMN voided_by INTEGER" \
  "ستون voided_by (ابطان فاکتور)"

# --- ۳.۵) ستون‌های پرداخت و شیفت در invoices ---------------------------------
apply "ALTER TABLE invoices ADD COLUMN void_reason TEXT" \
  "ستون void_reason (دلیل ابطال)"

apply "ALTER TABLE invoices ADD COLUMN payment_method TEXT" \
  "ستون payment_method (روش پرداخت)"

apply "ALTER TABLE invoices ADD COLUMN paid_cash INTEGER NOT NULL DEFAULT 0" \
  "ستون paid_cash (پرداخت نقد)"

apply "ALTER TABLE invoices ADD COLUMN paid_card INTEGER NOT NULL DEFAULT 0" \
  "ستون paid_card (پرداخت کارتی)"

apply "ALTER TABLE invoices ADD COLUMN paid_online INTEGER NOT NULL DEFAULT 0" \
  "ستون paid_online (پرداخت آنلاین)"

apply "ALTER TABLE invoices ADD COLUMN change_amount INTEGER NOT NULL DEFAULT 0" \
  "ستون change_amount (باقیمانده)"

apply "ALTER TABLE invoices ADD COLUMN shift_id INTEGER" \
  "ستون shift_id (اتصال فاکتور به شیفت)"

apply "ALTER TABLE invoices ADD COLUMN replaces_invoice_id INTEGER" \
  "ستون replaces_invoice_id (اصلاح فاکتور)"

# --- ۳.۶) جدول‌های شیفت صندوق -------------------------------------------------
apply "CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER,
  staff_name TEXT NOT NULL,
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  opening_cash INTEGER NOT NULL DEFAULT 0,
  counted_cash INTEGER,
  expected_cash INTEGER,
  difference INTEGER,
  status TEXT NOT NULL DEFAULT 'open',
  closed_by INTEGER,
  closed_by_name TEXT,
  notes TEXT,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  cash_sales INTEGER NOT NULL DEFAULT 0,
  card_sales INTEGER NOT NULL DEFAULT 0,
  online_sales INTEGER NOT NULL DEFAULT 0,
  total_sales INTEGER NOT NULL DEFAULT 0,
  void_count INTEGER NOT NULL DEFAULT 0
)" "جدول شیفت‌ها (shifts)"

apply "CREATE TABLE IF NOT EXISTS cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER
)" "جدول دریافت/پرداخت نقدی (cash_movements)"

apply "CREATE INDEX IF NOT EXISTS idx_shifts_status ON shifts (status, opened_at)" "ایندکس وضعیت شیفت"
apply "CREATE INDEX IF NOT EXISTS idx_shifts_staff ON shifts (staff_id, opened_at)" "ایندکس شیفت کارمند"
apply "CREATE UNIQUE INDEX IF NOT EXISTS ux_shifts_open_staff ON shifts (staff_id) WHERE status = 'open' AND staff_id IS NOT NULL" "ایندکس یکتا: یک صندوق باز برای هر کارمند"
apply "CREATE INDEX IF NOT EXISTS idx_cash_movements_shift ON cash_movements (shift_id, created_at)" "ایندکس تراکنش‌های نقدی"

# --- ۴) ایندکس‌ها -------------------------------------------------------------
apply "CREATE INDEX IF NOT EXISTS idx_invoices_voided ON invoices (voided_at)" \
  "ایندکس فاکتورهای باطل‌شده"

apply "CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_visit_day
  ON invoices (user_id, visit_day) WHERE visit_day IS NOT NULL" \
  "ایندکس یکتا: یک امتیاز حضور در هر روز"

apply "CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_client_request
  ON invoices (client_request_id) WHERE client_request_id IS NOT NULL" \
  "ایندکس یکتا: هر درخواست یک فاکتور"

apply "CREATE INDEX IF NOT EXISTS idx_invoices_payment ON invoices (payment_method, created_at)" \
  "ایندکس روش پرداخت"

apply "CREATE INDEX IF NOT EXISTS idx_invoices_shift ON invoices (shift_id)" \
  "ایندکس شیفت فاکتور"

apply "CREATE INDEX IF NOT EXISTS idx_invoices_staff_day ON invoices (registered_by, created_at)" \
  "ایندکس صندوق‌دار و تاریخ"

# Additive fallback outbox; same SQL also included in the fresh schema.
if out="$("${WRANGLER[@]}" d1 execute "$DB_NAME" "$MODE" --file=migrations/0005_sms_fallback.sql 2>&1)"; then
  APPLIED=$((APPLIED + 1)); ok "صف پایدار ارسال جایگزین پیامک"
else
  FAILED=$((FAILED + 1)); printf '%s\n' "$out"; warn "ساخت صف Fallback ناموفق بود"
fi

# Customer workflow v6 (each addition is independently repeat-safe through apply).
apply "ALTER TABLE users ADD COLUMN nickname TEXT NOT NULL DEFAULT ''" "لقب اختیاری مشتری"
apply "ALTER TABLE users ADD COLUMN permissions TEXT DEFAULT NULL" "مجوزهای انتخابی کارمند"
apply "ALTER TABLE sms_logs ADD COLUMN fallback_ids TEXT NOT NULL DEFAULT '[]'" "پیوند ارسال پیامک به مقصد ادمین"
apply "ALTER TABLE sms_logs ADD COLUMN delivery_kind TEXT NOT NULL DEFAULT 'legacy'" "تفکیک ارسال آزمایشی و پذیرش پنل"

apply "ALTER TABLE users ADD COLUMN staff_role TEXT DEFAULT NULL" "دسترسی پرسنلی مستقل برای عضو باشگاه"
apply "ALTER TABLE users ADD COLUMN staff_active INTEGER NOT NULL DEFAULT 1" "وضعیت دسترسی پرسنلی مستقل"

apply "CREATE TABLE IF NOT EXISTS operation_assertions(valid INTEGER NOT NULL CHECK(valid=1))" "حفاظ تراکنش مالی"
apply "ALTER TABLE fallback_jobs ADD COLUMN handoff_key TEXT" "گروه تحویل دستی"
apply "ALTER TABLE fallback_jobs ADD COLUMN manual_sent_at TEXT" "ثبت ارسال دستی"
apply "ALTER TABLE fallback_jobs ADD COLUMN manual_sent_by INTEGER" "ثبت‌کننده ارسال دستی"

apply "CREATE TABLE IF NOT EXISTS campaign_progress(job TEXT PRIMARY KEY,day TEXT NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,queued INTEGER NOT NULL DEFAULT 0,scanned INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'running',error TEXT,context TEXT,until_ms INTEGER NOT NULL DEFAULT 0,owner TEXT,updated_at TEXT NOT NULL DEFAULT (datetime('now')))" "ادامه کمپین‌های ادمین"

apply "CREATE INDEX IF NOT EXISTS idx_fallback_handoff ON fallback_jobs(handoff_key,manual_sent_at)" "جستجوی سریع کارهای دستی"

if out="$("${WRANGLER[@]}" d1 execute "$DB_NAME" "$MODE" --file=migrations/0009_delivery_reliability.sql 2>&1)"; then
  APPLIED=$((APPLIED + 1)); ok "بازیابی رسید و گزارش مشتری مشکل‌دار کمپین"
else
  FAILED=$((FAILED + 1)); printf '%s\n' "$out"; warn "ساخت صف بازیابی رسید ناموفق بود"
fi

apply "CREATE TABLE IF NOT EXISTS broadcasts(id TEXT PRIMARY KEY,created_by INTEGER NOT NULL,message TEXT NOT NULL,destinations TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'running',max_user_id INTEGER NOT NULL,audience INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,queued INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,error TEXT,owner TEXT,until_ms INTEGER NOT NULL DEFAULT 0,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT (datetime('now')),updated_at TEXT NOT NULL DEFAULT (datetime('now')))" "پیام همگانی ادامه‌پذیر"
apply "CREATE INDEX IF NOT EXISTS idx_broadcasts_work ON broadcasts(status,until_ms,updated_at)" "ایندکس پیام همگانی"
apply "ALTER TABLE fallback_jobs ADD COLUMN broadcast_id TEXT" "پیوند صف به پیام همگانی"
apply "CREATE INDEX IF NOT EXISTS idx_fallback_broadcast ON fallback_jobs(broadcast_id,status)" "ایندکس صف همگانی"

# --- ۵) پر کردن داده‌های قدیمی ------------------------------------------------
# Never overwrite an existing lifetime counter. For very old DB baseline use the backed-up browser upgrade.

printf '\n────────────────────────────────────────────────────────────\n'
printf 'اعمال‌شده: %d   از قبل موجود: %d   خطا: %d\n' "$APPLIED" "$SKIPPED" "$FAILED"

if [[ "$FAILED" -gt 0 ]]; then
  printf '\033[1;31m✘ بعضی مراحل خطا دادند؛ خروجی بالا را بررسی کنید.\033[0m\n'
  exit 1
fi

if [[ "$MODE" == "--remote" ]]; then
  printf '✅ ساختار دیتابیس ابری به‌روز است.\n'
else
  printf '✅ ساختار دیتابیس محلی به‌روز است.\n'
fi
printf '────────────────────────────────────────────────────────────\n'
