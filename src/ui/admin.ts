/**
 * ----------------------------------------------------------------------------
 *  پنل ادمین: داشبورد، مشتریان، جزئیات مشتری و فاکتورها
 * ----------------------------------------------------------------------------
 */
import type { AppSettings, CouponRow, InvoiceRow, ShiftRow, UserRow, Role } from '../types';
import type {
  CustomerListItem,
  DashboardStats,
  InvoiceListItem,
  ListCustomersParams,
} from '../lib/db';
import { customerActivityStatus, tierLabel } from '../lib/db';
import type { WeatherInfo } from '../lib/sms';
import { TIER_META } from '../lib/settings';
import {
  escapeHtml,
  formatJalali,
  formatJalaliDateTime,
  formatMoney,
  formatNumberFa,
  toPersianDigits,
} from '../lib/utils';
import { appShell, emptyState, icon, jsonForScript, pageHeader } from './layout';

/* ==========================================================================
 *  اجزای مشترک
 * ========================================================================== */

function tierBadge(tier: string, settings: AppSettings): string {
  const meta = TIER_META[tier] ?? TIER_META.bronze;
  return `<span class="badge ${meta.badge}">${meta.icon} ${escapeHtml(tierLabel(tier, settings))}</span>`;
}

function statCard(options: {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
  iconName: string;
  accent?: 'gold' | 'emerald' | 'rose' | 'sky';
}): string {
  const accents: Record<string, string> = {
    gold: 'bg-gold/10 border-gold/25 text-gold',
    emerald: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
    rose: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
    sky: 'bg-sky-500/10 border-sky-500/25 text-sky-300',
  };
  return `<div class="glass rounded-2xl p-4 sm:p-5 card-hover">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="text-[11px] text-cream/45 mb-1.5">${escapeHtml(options.label)}</div>
        <div class="text-xl sm:text-2xl font-extrabold tracking-tight">
          ${options.value}
          ${options.unit ? `<span class="text-[10px] font-normal text-cream/40 ms-1">${escapeHtml(options.unit)}</span>` : ''}
        </div>
        ${options.hint ? `<div class="text-[10px] text-cream/35 mt-1.5">${options.hint}</div>` : ''}
      </div>
      <div class="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${accents[options.accent ?? 'gold']}">
        ${icon(options.iconName, 'w-5 h-5')}
      </div>
    </div>
  </div>`;
}

function panel(options: {
  title: string;
  iconName: string;
  actions?: string;
  body: string;
  className?: string;
}): string {
  return `<section class="glass rounded-3xl overflow-hidden ${options.className ?? ''}">
    <div class="px-5 py-4 border-b border-white/10 flex items-center gap-2">
      <span class="w-8 h-8 rounded-xl bg-gold/10 border border-gold/20 text-gold flex items-center justify-center">${icon(options.iconName, 'w-4 h-4')}</span>
      <h2 class="font-bold text-sm">${escapeHtml(options.title)}</h2>
      ${options.actions ? `<div class="me-auto flex items-center gap-2">${options.actions}</div>` : ''}
    </div>
    ${options.body}
  </section>`;
}

/* ==========================================================================
 * ۱) داشبورد
 * ========================================================================== */

export type JobRunMap = Record<string, { date: string; at: string } | null>;

export function adminDashboardPage(input: {
  settings: AppSettings;
  userName: string;
  stats: DashboardStats;
  weather: WeatherInfo;
  jobRuns: JobRunMap;
  monthLabel: string;
  todayLabel: string;
  defaultPassword?: boolean;
  openShifts?: ShiftRow[];
}): string {
  const { settings, userName, stats, weather, jobRuns, monthLabel, todayLabel } = input;
  const defaultPassword = input.defaultPassword === true;
  const openShifts = input.openShifts ?? [];

  const shiftStrip = openShifts.length
    ? `<div class="glass rounded-2xl px-4 py-3 mb-4 flex flex-wrap items-center gap-2 border border-emerald-500/25">
        <span class="badge tone-success">${icon('wallet', 'w-3 h-3')} ${formatNumberFa(openShifts.length)} صندوق باز</span>
        <div class="flex flex-wrap gap-1.5">
          ${openShifts
            .map(
              (shift) =>
                `<span class="badge tone-muted">${escapeHtml(shift.staff_name)} · اولیه ${formatNumberFa(shift.opening_cash)}</span>`
            )
            .join('')}
        </div>
        <a href="/admin/shifts" class="btn btn-ghost btn-sm me-auto">${icon('chart', 'w-4 h-4')} گزارش صندوق‌ها</a>
      </div>`
    : `<div class="glass rounded-2xl px-4 py-3 mb-4 flex flex-wrap items-center gap-2">
        <span class="badge tone-muted">${icon('lock', 'w-3 h-3')} هیچ صندوقی باز نیست</span>
        <span class="text-[10.5px] text-cream/35">برای کنترل نقد و اختلاف صندوق، صندوق‌دار شیفت را باز کند.</span>
        <a href="/admin/shifts" class="btn btn-ghost btn-sm me-auto">${icon('chart', 'w-4 h-4')} گزارش صندوق‌ها</a>
      </div>`;

  const maxSale = Math.max(...stats.salesSeries.map((d) => d.total), 1);
  const bars = stats.salesSeries
    .map((point) => {
      const height = Math.max(3, Math.round((point.total / maxSale) * 100));
      return `<div class="bar-col">
        <div class="bar-fill" style="height:${height}%">
          <span class="bar-tip">${formatNumberFa(point.total)} تومان</span>
        </div>
        <span class="text-[9.5px] text-cream/35 whitespace-nowrap">${formatJalali(point.date, false)}</span>
      </div>`;
    })
    .join('');

  const jobs: Array<{ key: string; title: string; desc: string; iconName: string }> = [
    { key: 'churn', title: 'یادآوری دیدار', desc: 'بررسی مشتریان واجد شرایط', iconName: 'trending' },
    { key: 'birthday', title: 'تبریک تولد', desc: 'کد تخفیف اختصاصی', iconName: 'gift' },
    { key: 'weather', title: 'آب‌وهوا', desc: 'آماده‌سازی پیام مطابق روش ذخیره‌شده', iconName: 'sun' },
    { key: 'maintenance', title: 'نگهداری', desc: 'بازمحاسبه و پاک‌سازی', iconName: 'refresh' },
    { key: 'monthly', title: 'گزارش ماهانه', desc: 'برای ادمین‌ها', iconName: 'chart' },
  ];

  const jobsHtml = jobs
    .map((job) => {
      const run = jobRuns[job.key];
      return `<div class="flex items-center gap-3 px-4 py-3 border-b border-white/5 last:border-0">
        <div class="w-8 h-8 rounded-lg bg-white/5 border border-white/10 text-gold flex items-center justify-center shrink-0">
          ${icon(job.iconName, 'w-4 h-4')}
        </div>
        <div class="min-w-0 flex-1">
          <div class="text-[12px] font-medium">${job.title}</div>
          <div class="text-[10px] text-cream/35">
            ${run && run.at ? `آخرین اجرا: ${formatJalaliDateTime(run.at)}` : job.desc}
          </div>
        </div>
        <button type="button" data-job="${job.key}" class="run-job btn btn-ghost btn-sm !px-2.5" title="اجرای دستی"><span>اجرا</span>
          ${icon('refresh', 'w-3.5 h-3.5')}
        </button>
      </div>`;
    })
    .join('');

  const body = `
  <div class="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
    ${pageHeader({
      title: 'داشبورد',
      subtitle: `امروز ${todayLabel} — ${monthLabel}`,
      iconName: 'chart',
      actions: `<a href="/admin/launch" class="btn btn-ghost btn-sm">${icon('shield','w-4 h-4')} راه‌اندازی و انتشار</a><a href="/staff" class="btn btn-primary btn-sm">${icon('receipt', 'w-4 h-4')} ثبت فاکتور</a>
        <a href="/admin/settings" class="btn btn-ghost btn-sm">${icon('settings', 'w-4 h-4')} تنظیمات</a>`,
    })}

    ${shiftStrip}

    ${
      defaultPassword
        ? `<div class="mb-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <span class="w-9 h-9 shrink-0 rounded-xl bg-rose-500/15 text-rose-300 flex items-center justify-center">${icon('shield', 'w-4 h-4')}</span>
            <div class="flex-1 min-w-0">
              <div class="text-[13px] font-bold text-rose-200">رمز عبور پیش‌فرض شما هنوز فعال است</div>
              <div class="text-[11px] text-rose-200/60 leading-6 mt-0.5">این رمز در مستندات پروژه عمومی است؛ لطفاً همین حالا آن را تغییر دهید.</div>
            </div>
            <a href="/admin/staff" class="btn btn-danger btn-sm shrink-0">تغییر رمز</a>
          </div>`
        : ''
    }

    <section id="financial-checks" class="glass rounded-2xl p-4 mb-4"><h2 class="font-bold text-sm">سلامت اصلاح فاکتورها</h2><p id="financial-checks-state" class="hint">در حال بررسی خواندنی…</p><div id="financial-checks-items" class="space-y-2"></div></section>
    <section class="glass rounded-3xl p-5 mb-4 flex flex-wrap items-center gap-3"><div class="flex-1"><h2 class="font-bold">امروز از کجا شروع کنیم؟</h2><p class="hint">کارهای روزمره دم دست؛ تنظیمات فقط وقتی لازم دارید.</p></div><a href="/admin/fallback" class="btn btn-primary">میز پیام‌ها، همگانی و ارسال دستی</a><a href="/staff" class="btn btn-ghost">ثبت خرید</a><a href="/admin/customers" class="btn btn-ghost">مشتریان</a></section>
    <div class="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4 mb-4">
      ${statCard({
        label: 'کل مشتریان',
        value: formatNumberFa(stats.totalCustomers),
        hint: `${formatNumberFa(stats.newCustomers30d)} عضو جدید در ۳۰ روز`,
        iconName: 'users',
        accent: 'gold',
      })}
      ${statCard({
        label: 'فروش امروز',
        value: formatNumberFa(stats.todaySales),
        unit: 'تومان',
        hint: `${formatNumberFa(stats.todayInvoices)} فاکتور`,
        iconName: 'wallet',
        accent: 'emerald',
      })}
      ${statCard({
        label: 'مشتریان خوابیده',
        value: formatNumberFa(stats.sleepingCustomers),
        hint: 'نیازمند پیامک دلتنگی',
        iconName: 'trending',
        accent: 'rose',
      })}
      ${statCard({
        label: `فروش ${monthLabel}`,
        value: formatNumberFa(stats.monthSales),
        unit: 'تومان',
        hint: `${formatNumberFa(stats.pointsOutstanding)} امتیاز در گردش`,
        iconName: 'chart',
        accent: 'sky',
      })}
    </div>

    <div class="grid xl:grid-cols-3 gap-4 mb-4">
      ${panel({
        title: 'فروش هفت روز گذشته',
        iconName: 'chart',
        className: 'xl:col-span-2',
        actions: `<span class="badge tone-muted">${formatNumberFa(stats.salesSeries.reduce((sum, d) => sum + d.total, 0))} تومان</span>`,
        body: `<div class="p-5">
          <div class="bar-track">${bars}</div>
          <div class="mt-4 pt-4 border-t border-white/5 grid grid-cols-3 gap-3 text-center">
            <div>
              <div class="text-[10px] text-cream/35 mb-1">مشتریان فعال ۳۰ روز</div>
              <div class="text-sm font-bold">${formatNumberFa(stats.activeCustomers30d)}</div>
            </div>
            <div>
              <div class="text-[10px] text-cream/35 mb-1">پیامک امروز</div>
              <div class="text-sm font-bold">${formatNumberFa(stats.smsSentToday)}</div>
            </div>
            <div>
              <div class="text-[10px] text-cream/35 mb-1">کل فاکتورها</div>
              <div class="text-sm font-bold">${formatNumberFa(stats.totalInvoices)}</div>
            </div>
          </div>
        </div>`,
      })}

      ${panel({
        title: 'وضعیت آب‌وهوا',
        iconName: 'sun',
        actions: `<a href="/admin/settings#integrations" class="text-[10.5px] text-gold hover:underline">تنظیمات</a>`,
        body: `<div class="p-5">
          ${
            weather.ok
              ? `<div class="text-center py-2">
                  <div class="text-5xl mb-3">${weather.emoji}</div>
                  <div class="text-3xl font-extrabold gold-text mb-1">${toPersianDigits(weather.temp)}°</div>
                  <div class="text-[12px] text-cream/60 mb-1">${escapeHtml(weather.label)}</div>
                  <div class="text-[10.5px] text-cream/35">${escapeHtml(weather.city)}</div>
                  <div class="mt-4 text-[10.5px] text-cream/45 leading-6 bg-white/[0.03] border border-white/5 rounded-xl p-3">${escapeHtml(weather.advice)}</div>
                </div>`
              : `<div class="text-center py-6">
                  <div class="text-4xl mb-3 opacity-40">🌤️</div>
                  <div class="text-[12px] font-medium mb-1.5">آب‌وهوا؛ بررسی در صورت نیاز</div>
                  <p class="text-[10.5px] text-cream/40 leading-6 mb-4">${escapeHtml(weather.error ?? 'کلید API را تنظیم کنید')}</p>
                  <button id="dashboard-weather-check" type="button" class="btn btn-ghost btn-sm">بررسی آب‌وهوا</button><p id="dashboard-weather-result" class="hint whitespace-pre-line" role="status"></p>
                </div>`
          }
        </div>`,
      })}
    </div>

    <div class="grid xl:grid-cols-3 gap-4 mb-4">
      ${panel({
        title: 'آخرین فاکتورها',
        iconName: 'receipt',
        className: 'xl:col-span-2',
        actions: `<a href="/admin/invoices" class="text-[10.5px] text-gold hover:underline">همه فاکتورها</a>`,
        body:
          stats.recentInvoices.length === 0
            ? emptyState({ title: 'هنوز فاکتوری ثبت نشده', message: 'از پنل کارمند اولین فاکتور را ثبت کنید.', iconName: 'receipt' })
            : `<div class="table-wrap">
                <table class="data">
                  <thead><tr><th>مشتری</th><th>مبلغ</th><th>تاریخ</th></tr></thead>
                  <tbody>
                    ${stats.recentInvoices
                      .map(
                        (invoice) => `<tr>
                          <td><a href="/admin/customers/${invoice.customer_id}" class="hover:text-gold transition text-[12.5px]">${escapeHtml(invoice.customer_name)}</a></td>
                          <td class="font-bold text-amber-200 whitespace-nowrap text-[12.5px]">${formatNumberFa(invoice.amount)}</td>
                          <td class="text-[10.5px] text-cream/40 whitespace-nowrap">${formatJalaliDateTime(invoice.created_at)}</td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`,
      })}

      ${panel({
        title: 'جاب‌های خودکار',
        iconName: 'refresh',
        body: `<div>${jobsHtml}</div><p id="job-run-result" class="hint px-4 py-3" role="status" aria-live="polite">نتیجهٔ اجرای دستی اینجا نمایش داده می‌شود.</p>
          <div class="px-4 py-3 text-[9.5px] text-cream/30 leading-5 border-t border-white/5">
            اجرای خودکار فقط با Cron فعال است. اجرای دستی از تنظیمات ذخیره‌شده استفاده می‌کند؛ آماده‌سازی ادمین با تحویل به مشتری متفاوت است. وضعیت صف را در میز پیام‌ها بررسی کنید.
          </div>`,
      })}
    </div>

    ${panel({
      title: 'مشتریان برتر',
      iconName: 'star',
      body:
        stats.topCustomers.length === 0
          ? emptyState({ title: 'هنوز مشتری فعالی نیست', message: 'با ثبت فاکتور، امتیاز مشتریان شروع می‌شود.', iconName: 'users' })
          : `<div class="grid sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-white/5">
              ${stats.topCustomers
                .map(
                  (customer, index) => `<a href="/admin/customers/${customer.id}" class="p-4 flex items-center gap-3 hover:bg-white/[0.03] transition">
                    <div class="relative">
                      <div class="w-10 h-10 rounded-full bg-gradient-to-br from-amber-300 to-amber-800 text-coffee-950 font-bold flex items-center justify-center">
                        ${escapeHtml(customer.name.slice(0, 1))}
                      </div>
                      <span class="absolute -top-1 -right-1 w-4 h-4 rounded-full gold-bg text-coffee-950 text-[9px] font-extrabold flex items-center justify-center">${toPersianDigits(index + 1)}</span>
                    </div>
                    <div class="min-w-0">
                      <div class="text-[12px] font-medium truncate">${escapeHtml(customer.name)}</div>
                      <div class="text-[10px] text-cream/40">${formatNumberFa(customer.points)} امتیاز</div>
                    </div>
                  </a>`
                )
                .join('')}
            </div>`,
    })}
  </div>
  `;

  const scripts = `
  (function(){
    async function check(){try{var data=await api('/api/admin/system/checks');$('#financial-checks-state').textContent=data.corrections.length?'اصلاح نیمه‌کاره نیازمند بررسی مدیر است.':'اصلاح نیمه‌کاره‌ای در بررسی فعلی پیدا نشد.';var box=$('#financial-checks-items');box.textContent='';data.corrections.forEach(function(item){var b=document.createElement('button');b.className='btn btn-ghost btn-sm';b.textContent='بررسی و تکمیل #'+fa(item.original_id)+' ← #'+fa(item.replacement_id);b.addEventListener('click',async function(){if(!await confirmAction({title:'تکمیل اصلاح متوقف‌شده',message:'اصل فاکتور #'+item.original_id+' با مبلغ '+moneyFa(item.old_amount)+' باطل و جایگزین #'+item.replacement_id+' با مبلغ '+moneyFa(item.new_amount)+' حفظ شود؟ این کار روی امتیاز و گزارش صندوق بسته هم اثر می‌گذارد.',confirmText:'تأیید و تکمیل'}))return;setLoading(b,true);try{await api('/api/admin/invoices/'+item.original_id+'/complete-correction',{method:'POST',body:{confirm:true,allowClosedShift:true}});toast('اصلاح تکمیل شد؛ صفحه را برای تازه‌شدن آمار بازخوانی کنید.','success');await check();}catch(e){toast(e.message,'error');}finally{setLoading(b,false);}});box.appendChild(b);});}catch{ $('#financial-checks-state').textContent='بررسی انجام نشد؛ صفحه را بازخوانی کنید. این به معنی سالم‌بودن همهٔ داده‌ها نیست.';}}
    check();
  })();
  (function(){var b=document.getElementById('dashboard-weather-check');if(b)b.addEventListener('click',async function(){setLoading(b,true);try{var r=await api('/api/admin/weather');document.getElementById('dashboard-weather-result').textContent=r.message;}catch(e){document.getElementById('dashboard-weather-result').textContent=e.message;}finally{setLoading(b,false);}});})();
  (function () {
    $$('.run-job').forEach(function (button) {
      button.addEventListener('click', async function () {
        var job = button.dataset.job;
        if(!await confirmAction({title:'اجرای دستی کار خودکار',message:'این کار از تنظیمات ذخیره‌شده استفاده می‌کند و بسته به نوع کار ممکن است کوپن بسازد یا پیام آماده/ارسال کند. در حالت SMS ممکن است هزینه داشته باشد. اجرا شود؟',confirmText:'بله، اجرا شود'}))return;
        setLoading(button, true, '');
        try {
          var result = await api('/api/admin/jobs/' + encodeURIComponent(job), { method: 'POST' });
          document.getElementById('job-run-result').textContent=result.message+' — برای آخرین وضعیت صف، میز پیام‌ها را باز کنید؛ آمار صفحه با بازخوانی تازه می‌شود.';
          toast(result.message, result.ok ? 'success' : 'error');
          setLoading(button,false);
        } catch (error) {
          toast(error.message, 'error');
          setLoading(button, false);
        }
      });
    });
  })();
  `;

  return appShell({
    title: 'داشبورد',
    role: 'admin' as Role,
    userName,
    active: 'dashboard',
    body,
    scripts,
    cafeName: settings.cafe_name,
  });
}

/* ==========================================================================
 * ۲) فهرست مشتریان
 * ========================================================================== */

export function adminCustomersPage(input: {
  settings: AppSettings;
  userName: string;
  customers: CustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
  params: ListCustomersParams;
}): string {
  const { settings, userName, customers, total, page, pageSize, params } = input;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const queryString = (newPage: number): string => {
    const search = new URLSearchParams();
    if (params.q) search.set('q', params.q);
    if (params.tier) search.set('tier', params.tier);
    if (params.status) search.set('status', params.status);
    if (params.sort) search.set('sort', params.sort);
    search.set('page', String(newPage));
    return `/admin/customers?${search.toString()}`;
  };

  const rows = customers
    .map((customer) => {
      const status = customerActivityStatus(customer, settings.churn_grace_days, settings.churn_min_visits);
      return `<tr>
        <td>
          <a href="/admin/customers/${customer.id}" class="flex items-center gap-2.5 group">
            <span class="w-8 h-8 rounded-full bg-gradient-to-br from-amber-300 to-amber-800 text-coffee-950 text-[12px] font-bold flex items-center justify-center shrink-0">${escapeHtml(customer.name.slice(0, 1))}</span>
            <span class="min-w-0">
              <span class="block text-[12.5px] font-medium group-hover:text-gold transition truncate">${escapeHtml(customer.name)}${customer.nickname ? ' · '+escapeHtml(customer.nickname) : ''}</span>
              <span class="block text-[10.5px] text-cream/35 font-mono" dir="ltr">${escapeHtml(customer.phone)}</span>
            </span>
          </a>
        </td>
        <td>${tierBadge(customer.tier, settings)}</td>
        <td class="font-bold text-amber-200">${formatNumberFa(customer.points)}</td>
        <td class="text-[12px]">${formatNumberFa(customer.visits)}</td>
        <td class="text-[12px] text-cream/60">${formatNumberFa(customer.total_spent)}</td>
        <td class="text-[11px] text-cream/45 whitespace-nowrap">${customer.last_visit_date ? formatJalali(customer.last_visit_date) : '—'}</td>
        <td><span class="badge tone-${status.tone}">${status.label}</span></td>
        <td>
          <a href="/admin/customers/${customer.id}" class="btn btn-ghost btn-sm !px-2" title="جزئیات">
            ${icon('left', 'w-3.5 h-3.5')}
          </a>
        </td>
      </tr>`;
    })
    .join('');

  const cards = customers
    .map((customer) => {
      const status = customerActivityStatus(customer, settings.churn_grace_days, settings.churn_min_visits);
      return `<a href="/admin/customers/${customer.id}" class="block glass rounded-2xl p-4 active:scale-[.99] transition">
        <div class="flex items-start gap-3">
          <span class="w-10 h-10 rounded-full bg-gradient-to-br from-amber-300 to-amber-800 text-coffee-950 font-bold flex items-center justify-center shrink-0">${escapeHtml(customer.name.slice(0, 1))}</span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-2">
              <div class="text-[13px] font-semibold truncate">${escapeHtml(customer.name)}${customer.nickname ? ' · '+escapeHtml(customer.nickname) : ''}</div>
              ${tierBadge(customer.tier, settings)}
            </div>
            <div class="text-[11px] text-cream/40 font-mono mt-0.5" dir="ltr">${escapeHtml(customer.phone)}</div>
            <div class="flex items-center gap-3 mt-2.5 text-[10.5px] text-cream/45">
              <span>${formatNumberFa(customer.points)} امتیاز</span>
              <span>${formatNumberFa(customer.visits)} خرید</span>
              <span class="badge tone-${status.tone} !text-[9.5px] !py-0.5">${status.label}</span>
            </div>
          </div>
        </div>
      </a>`;
    })
    .join('');

  const pagination = `<div class="flex items-center justify-between gap-3 px-4 py-3 border-t border-white/10">
    <div class="text-[11px] text-cream/40">صفحه ${toPersianDigits(page)} از ${toPersianDigits(totalPages)} — ${formatNumberFa(total)} مشتری</div>
    <div class="flex items-center gap-1.5">
      <a href="${queryString(Math.max(1, page - 1))}" class="btn btn-ghost btn-sm ${page <= 1 ? 'opacity-40 pointer-events-none' : ''}">${icon('right', 'w-3.5 h-3.5')} قبلی</a>
      <a href="${queryString(Math.min(totalPages, page + 1))}" class="btn btn-ghost btn-sm ${page >= totalPages ? 'opacity-40 pointer-events-none' : ''}">بعدی ${icon('left', 'w-3.5 h-3.5')}</a>
    </div>
  </div>`;

  const body = `
  <div class="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
    ${pageHeader({
      title: 'مشتریان',
      subtitle: 'جستجو، فیلتر و مدیریت اعضای باشگاه',
      iconName: 'users',
      actions: `<a href="/admin/export/customers.csv" class="btn btn-ghost btn-sm">${icon('download', 'w-4 h-4')} خروجی CSV</a>
        <button type="button" id="open-add" class="btn btn-primary btn-sm">${icon('plus', 'w-4 h-4')} مشتری جدید</button>`,
    })}

    <form method="get" action="/admin/customers" class="glass rounded-2xl p-4 mb-4">
      <div class="grid sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto] gap-2.5">
        <div class="relative">
          <span class="absolute right-3 top-1/2 -translate-y-1/2 text-cream/30">${icon('search', 'w-4 h-4')}</span>
          <input type="search" name="q" value="${escapeHtml(params.q ?? '')}" class="field !pr-10" placeholder="نام، شماره موبایل یا کد معرف…" />
        </div>
        <select name="tier" class="field sm:w-auto" onchange="this.form.submit()" aria-label="سطح مشتری">
          <option value="">همه سطح‌ها</option>
          ${['bronze', 'silver', 'gold', 'vip']
            .map(
              (tier) =>
                `<option value="${tier}" ${params.tier === tier ? 'selected' : ''}>${escapeHtml(tierLabel(tier, settings))}</option>`
            )
            .join('')}
        </select>
        <select name="status" class="field sm:w-auto" onchange="this.form.submit()" aria-label="وضعیت">
          <option value="">همه وضعیت‌ها</option>
          <option value="active" ${params.status === 'active' ? 'selected' : ''}>فعال</option>
          <option value="sleeping" ${params.status === 'sleeping' ? 'selected' : ''}>در خطر ریزش</option>
          <option value="no_visit" ${params.status === 'no_visit' ? 'selected' : ''}>بدون خرید</option>
        </select>
        <select name="sort" class="field sm:w-auto" onchange="this.form.submit()" aria-label="ترتیب نمایش">
          <option value="">آخرین خرید</option>
          <option value="points" ${params.sort === 'points' ? 'selected' : ''}>بیشترین امتیاز</option>
          <option value="created" ${params.sort === 'created' ? 'selected' : ''}>تازه‌ترین عضویت</option>
          <option value="name" ${params.sort === 'name' ? 'selected' : ''}>نام (الفبا)</option>
        </select>
        <button type="submit" class="btn btn-primary btn-sm">${icon('filter', 'w-4 h-4')} اعمال</button>
      </div>
    </form>

    <div class="hidden md:block glass rounded-3xl overflow-hidden">
      ${
        customers.length === 0
          ? emptyState({
              title: 'مشتری‌ای پیدا نشد',
              message: 'فیلترها را تغییر دهید یا مشتری جدید اضافه کنید.',
              iconName: 'users',
              action: `<button type="button" onclick="document.getElementById('open-add').click()" class="btn btn-primary btn-sm">${icon('plus', 'w-4 h-4')} مشتری جدید</button>`,
            })
          : `<div class="table-wrap">
              <table class="data">
                <thead><tr><th>مشتری</th><th>سطح</th><th>امتیاز</th><th>خریدها</th><th>مجموع خرید</th><th>آخرین خرید</th><th>وضعیت</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
            ${pagination}`
      }
    </div>

    <div class="md:hidden space-y-2.5">
      ${customers.length === 0 ? `<div class="glass rounded-2xl py-10 text-center text-xs text-cream/40">مشتری‌ای پیدا نشد.</div>` : cards}
      ${customers.length === 0 ? '' : pagination}
    </div>
  </div>

  <!-- Add customer modal -->
  <div id="add-modal" class="hidden modal-backdrop">
    <div class="modal-panel glass-strong rounded-3xl max-w-md w-full p-6 max-h-[90vh] overflow-y-auto">
      <div class="flex items-center justify-between mb-5">
        <h2 class="text-lg font-bold">مشتری جدید</h2>
        <button type="button" id="close-add" aria-label="بستن پنجره" class="w-8 h-8 rounded-lg text-cream/40 hover:text-cream hover:bg-white/5 flex items-center justify-center">${icon('close', 'w-4 h-4')}</button>
      </div>
      <form id="add-form" class="space-y-4">
        <div>
          <label class="label">نام و نام خانوادگی</label>
          <input id="add-name" type="text" class="field" maxlength="60" placeholder="مثلاً علی رضایی" required />
        </div>
        <div>
          <label class="label">شماره موبایل</label>
          <input id="add-phone" type="tel" inputmode="numeric" dir="ltr" class="field text-left tracking-wider" placeholder="09xxxxxxxxx" maxlength="13" required />
        </div>
        <div>
          <label class="flex gap-2 text-xs"><input id="add-birth-known" type="checkbox" /> تاریخ تولد معلوم است (اختیاری)</label>
          <div class="grid grid-cols-3 gap-2">
            <select id="add-day" class="field" aria-label="روز تولد مشتری"></select>
            <select id="add-month" class="field" aria-label="ماه تولد مشتری">
              ${['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند']
                .map((m, i) => `<option value="${i + 1}">${m}</option>`)
                .join('')}
            </select>
            <select id="add-year" class="field" aria-label="سال تولد مشتری"></select>
          </div>
        </div>
        <div><label class="label" for="add-nickname">لقب (اختیاری)</label><input id="add-nickname" class="field" maxlength="40" /></div>
        <label class="flex gap-2 text-sm"><input id="add-invoice-now" type="checkbox" checked /> پس از ثبت، ادامه به فاکتور همین مشتری</label>
        <div>
          <label class="label">کد معرف <span class="text-cream/30">(اختیاری)</span></label>
          <input id="add-referral" type="text" dir="ltr" class="field text-left tracking-wider" placeholder="REF-XXXXXX" maxlength="30" />
        </div>
        <div class="flex gap-2 pt-1">
          <button type="button" id="cancel-add" class="btn btn-ghost flex-1">انصراف</button>
          <button type="submit" id="add-submit" class="btn btn-primary flex-1">${icon('plus', 'w-4 h-4')} افزودن</button>
        </div>
      </form>
    </div>
  </div>
  `;

  const scripts = `
  (function () {
    var modal = $('#add-modal');
    initJalaliPickers($('#add-day'), $('#add-month'), $('#add-year'), '', 90);
    function addBirthState(){['day','month','year'].forEach(function(key){$('#add-'+key).disabled=!$('#add-birth-known').checked;});}
    $('#add-birth-known').addEventListener('change',addBirthState);addBirthState();

    $('#open-add').addEventListener('click', function () { modal.classList.remove('hidden'); $('#add-name').focus(); });
    $('#close-add').addEventListener('click', function () { modal.classList.add('hidden'); });
    $('#cancel-add').addEventListener('click', function () { modal.classList.add('hidden'); });
    modal.addEventListener('click', function (event) { if (event.target === modal) modal.classList.add('hidden'); });

    function normalizePhone(value) {
      var v = String(value || '').replace(/[۰-۹]/g, function (d) { return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); });
      v = v.replace(/[\\s\\-()]/g, '');
      if (v.indexOf('+98') === 0) v = '0' + v.slice(3);
      else if (v.indexOf('0098') === 0) v = '0' + v.slice(4);
      else if (v.indexOf('98') === 0 && v.length === 12) v = '0' + v.slice(2);
      else if (v.indexOf('9') === 0 && v.length === 10) v = '0' + v;
      return v;
    }

    $('#add-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var name = $('#add-name').value.trim();
      var phone = normalizePhone($('#add-phone').value);
      var birth = $('#add-birth-known').checked ? readJalaliPickers($('#add-day'), $('#add-month'), $('#add-year')) : '';
      var referral = $('#add-referral').value.trim();
      if (name.length < 2) { toast('نام را کامل وارد کنید.', 'error'); return; }
      if (!/^09\\d{9}$/.test(phone)) { toast('شماره موبایل معتبر نیست.', 'error'); return; }

      var btn = $('#add-submit');
      setLoading(btn, true, 'در حال ثبت…');
      try {
        await api('/api/admin/customers', { method: 'POST', body: { name: name, phone: phone, birth_date: birth, referral: referral, nickname: $('#add-nickname').value.trim() } });
        toast('مشتری با موفقیت اضافه شد.', 'success');
        modal.classList.add('hidden');
        if ($('#add-invoice-now').checked) window.location.href='/staff?phone='+encodeURIComponent(phone);
        else setTimeout(function () { window.location.reload(); }, 900);
      } catch (error) {
        toast(error.message, 'error');
        setLoading(btn, false);
      }
    });
  })();
  `;

  return appShell({
    title: 'مشتریان',
    role: 'admin' as Role,
    userName,
    active: 'customers',
    body,
    scripts,
    cafeName: settings.cafe_name,
  });
}

/* ==========================================================================
 * ۳) جزئیات مشتری
 * ========================================================================== */

export function adminCustomerDetailPage(input: {
  settings: AppSettings;
  userName: string;
  user: UserRow;
  invoices: InvoiceRow[];
  coupons: CouponRow[];
  referrer: { id: number; name: string; phone: string } | null;
  referrals: Array<{ id: number; name: string; created_at: string; rewarded: boolean }>;
  totalSpent: number;
  visitCount: number;
}): string {
  const { settings, userName, user, invoices, coupons, referrer, referrals, totalSpent, visitCount } = input;
  const status = customerActivityStatus(
    { ...user, visits: visitCount },
    settings.churn_grace_days,
    settings.churn_min_visits
  );

  const body = `
  <div class="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto">
    <a href="/admin/customers" class="inline-flex items-center gap-1.5 text-[11.5px] text-cream/45 hover:text-gold mb-4 transition">
      ${icon('right', 'w-3.5 h-3.5')} بازگشت به فهرست مشتریان
    </a>

    <div class="glass rounded-3xl p-5 sm:p-6 mb-4 relative overflow-hidden">
      <div class="absolute -top-24 -left-16 w-64 h-64 rounded-full bg-gold/10 blur-3xl"></div>
      <div class="relative flex flex-col sm:flex-row items-start sm:items-center gap-4">
        <div class="w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-300 to-amber-800 text-coffee-950 text-2xl font-extrabold flex items-center justify-center shadow-lg shadow-amber-900/30">
          ${escapeHtml(user.name.slice(0, 1))}
        </div>
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h1 class="text-xl font-extrabold">${escapeHtml(user.name)}</h1>
            ${tierBadge(user.tier, settings)}
            <span class="badge tone-${status.tone}">${status.label}</span>
            ${user.is_active === 0 ? '<span class="badge tone-danger">غیرفعال</span>' : ''}
          </div>
          <div class="flex items-center gap-4 mt-1.5 text-[11.5px] text-cream/45 flex-wrap">
            <span class="font-mono" dir="ltr">${escapeHtml(user.phone)}</span>
            <span>عضو از ${formatJalali(user.created_at)}</span>
            <span class="font-mono" dir="ltr">${escapeHtml(user.referral_code ?? '—')}</span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="open-coupon" class="btn btn-ghost btn-sm">${icon('gift', 'w-4 h-4')} کد تخفیف</button>
          ${
            user.is_active === 1
              ? `<button type="button" id="deactivate" class="btn btn-ghost btn-sm">${icon('close', 'w-4 h-4')} غیرفعال</button>`
              : `<button type="button" id="activate" class="btn btn-primary btn-sm">${icon('check', 'w-4 h-4')} فعال‌سازی</button>`
          }
          <button type="button" id="delete-customer" class="btn btn-danger btn-sm">${icon('trash', 'w-4 h-4')} بایگانی</button>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
      ${statCard({ label: 'امتیاز فعلی', value: formatNumberFa(user.points), iconName: 'star', accent: 'gold' })}
      ${statCard({ label: 'مجموع خرید', value: formatNumberFa(totalSpent), unit: 'تومان', iconName: 'wallet', accent: 'emerald' })}
      ${statCard({ label: 'تعداد خرید', value: formatNumberFa(visitCount), iconName: 'receipt', accent: 'sky' })}
      ${statCard({
        label: 'میانگین فاصله خرید',
        value: user.avg_visit_interval > 0 ? `${toPersianDigits(user.avg_visit_interval)}` : '—',
        unit: user.avg_visit_interval > 0 ? 'روز' : undefined,
        iconName: 'clock',
        accent: 'rose',
      })}
    </div>

    <div class="grid lg:grid-cols-[1.1fr_.9fr] gap-4 mb-4">
      ${panel({
        title: 'ویرایش اطلاعات',
        iconName: 'edit',
        body: `<form id="edit-form" class="p-5 space-y-4">
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="label">نام و نام خانوادگی</label>
              <input id="e-name" type="text" class="field" maxlength="60" value="${escapeHtml(user.name)}" />
            </div>
            <div>
              <label class="label">شماره موبایل</label>
              <input id="e-phone" type="tel" dir="ltr" class="field text-left tracking-wider" maxlength="13" value="${escapeHtml(user.phone)}" />
            </div>
          </div>
          <div><label class="label" for="e-nickname">لقب (اختیاری)</label><input id="e-nickname" class="field" maxlength="40" value="${escapeHtml(user.nickname ?? '')}" /></div>
          <div>
            <label class="flex gap-2 text-xs"><input id="e-birth-known" type="checkbox" ${user.birth_date ? 'checked' : ''} /> تاریخ تولد معلوم است (اختیاری)</label>
            <div class="grid grid-cols-3 gap-2">
              <select id="e-day" class="field" aria-label="روز تولد مشتری"></select>
              <select id="e-month" class="field" aria-label="ماه تولد مشتری">
                ${['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند']
                  .map((m, i) => `<option value="${i + 1}">${m}</option>`)
                  .join('')}
              </select>
              <select id="e-year" class="field" aria-label="سال تولد مشتری"></select>
            </div>
          </div>
          <div class="flex justify-end">
            <button type="submit" id="save-btn" class="btn btn-primary btn-sm">${icon('check', 'w-4 h-4')} ذخیره تغییرات</button>
          </div>
        </form>`,
      })}

      ${panel({
        title: 'تنظیم امتیاز',
        iconName: 'star',
        body: `<form id="points-form" class="p-5 space-y-4">
          <div>
            <label class="label">تغییر امتیاز</label>
            <div class="flex gap-2">
              <input id="p-delta" type="number" class="field text-left" dir="ltr" placeholder="مثلاً 100 یا -50" />
              <button type="submit" id="points-btn" class="btn btn-primary btn-sm shrink-0">اعمال</button>
            </div>
            <p class="hint">عدد مثبت برای افزودن و عدد منفی برای کسر امتیاز. امتیاز منفی اعمال نمی‌شود.</p>
          </div>
          <div class="rounded-xl bg-black/25 border border-white/10 p-3 text-[11px] text-cream/50 leading-6">
            سطح فعلی: <span class="text-cream font-semibold">${escapeHtml(tierLabel(user.tier, settings))}</span>
            — پس از تنظیم، سطح به‌صورت خودکار بازمحاسبه می‌شود.
          </div>
          <div class="text-[11px] text-cream/40 leading-6">
            ${referrer ? `معرف: <a href="/admin/customers/${referrer.id}" class="text-gold hover:underline">${escapeHtml(referrer.name)}</a>` : 'بدون معرف'}
          </div>
        </form>`,
      })}
    </div>

    ${panel({
      title: 'فاکتورها',
      iconName: 'receipt',
      actions: `<span class="badge tone-muted">${toPersianDigits(visitCount)} فاکتور</span>`,
      body:
        invoices.length === 0
          ? emptyState({ title: 'فاکتوری ثبت نشده', message: 'این مشتری هنوز خریدی ثبت نکرده است.', iconName: 'receipt' })
          : `<div class="table-wrap max-h-[420px] overflow-y-auto">
              <table class="data">
                <thead><tr><th>#</th><th>مبلغ</th><th>تخفیف</th><th>امتیاز</th><th>کد</th><th>تاریخ</th><th>وضعیت</th><th></th></tr></thead>
                <tbody>
                  ${invoices
                    .map(
                      (invoice) => `<tr>
                        <td class="text-cream/35 text-[11px]">${toPersianDigits(invoice.id)}</td>
                        <td class="font-bold text-amber-200 whitespace-nowrap">${formatNumberFa(invoice.amount)}</td>
                        <td class="text-[11px] text-emerald-300/70">${invoice.discount > 0 ? formatNumberFa(invoice.discount) : '—'}</td>
                        <td class="text-[11px]">+${toPersianDigits(invoice.points_earned)}</td>
                        <td class="text-[10.5px] text-cream/40 font-mono" dir="ltr">${escapeHtml(invoice.coupon_code ?? '—')}</td>
                        <td class="text-[10.5px] text-cream/40 whitespace-nowrap">${formatJalaliDateTime(invoice.created_at)}</td>
                        <td>${
                          invoice.voided_at
                            ? `<span class="badge tone-danger" title="ابطان: ${escapeHtml(invoice.voided_at)}">باطل‌شده</span>`
                            : `<span class="badge tone-success">معتبر</span>`
                        }</td>
                        <td class="text-left">${
                          invoice.voided_at
                            ? ''
                            : `<button type="button" data-void-id="${invoice.id}" class="btn btn-danger btn-sm whitespace-nowrap">${icon('close', 'w-3.5 h-3.5')} ابطال</button>`
                        }</td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`,
    })}

    <div class="grid lg:grid-cols-2 gap-4 mt-4">
      ${panel({
        title: 'کدهای تخفیف',
        iconName: 'gift',
        body:
          coupons.length === 0
            ? `<p class="text-[11px] text-cream/35 text-center py-6">کد تخفیفی ندارد.</p>`
            : `<div class="divide-y divide-white/5 max-h-[300px] overflow-y-auto">
                ${coupons
                  .map((coupon) => {
                    const expired = coupon.expires_at ? Date.parse(`${coupon.expires_at.replace(' ', 'T')}Z`) < Date.now() : false;
                    const inactive = coupon.is_active === 0 || expired || coupon.used_count >= coupon.max_uses;
                    return `<div class="px-4 py-3 flex items-center justify-between gap-2">
                      <div>
                        <div class="font-mono text-[11.5px] tracking-wider" dir="ltr">${escapeHtml(coupon.code)}</div>
                        <div class="text-[10px] text-cream/35 mt-0.5">
                          ${coupon.kind === 'percent' ? `${toPersianDigits(coupon.value)}٪ تخفیف` : `${formatNumberFa(coupon.value)} تومان`}
                          · ${toPersianDigits(coupon.used_count)}/${toPersianDigits(coupon.max_uses)} استفاده
                          ${coupon.expires_at ? ` · تا ${formatJalali(coupon.expires_at)}` : ''}
                        </div>
                      </div>
                      <span class="badge ${inactive ? 'tone-muted' : 'tone-success'}">${inactive ? 'استفاده‌شده' : 'فعال'}</span>
                    </div>`;
                  })
                  .join('')}
              </div>`,
      })}

      ${panel({
        title: 'معرفی‌ها',
        iconName: 'users',
        body:
          referrals.length === 0
            ? `<p class="text-[11px] text-cream/35 text-center py-6">هنوز کسی را معرفی نکرده است.</p>`
            : `<div class="divide-y divide-white/5">
                ${referrals
                  .map(
                    (referral) => `<a href="/admin/customers/${referral.id}" class="px-4 py-3 flex items-center justify-between gap-2 hover:bg-white/[0.03] transition">
                      <div class="text-[12px]">${escapeHtml(referral.name)}</div>
                      <div class="flex items-center gap-2">
                        <span class="badge ${referral.rewarded ? 'tone-success' : 'tone-muted'}">${referral.rewarded ? 'پاداش داده شد' : 'در انتظار خرید'}</span>
                        <span class="text-[10px] text-cream/30">${formatJalali(referral.created_at)}</span>
                      </div>
                    </a>`
                  )
                  .join('')}
              </div>`,
      })}
    </div>
  </div>

  <!-- Coupon modal -->
  <div id="coupon-modal" class="hidden modal-backdrop">
    <div class="modal-panel glass-strong rounded-3xl max-w-sm w-full p-6">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-bold">کد تخفیف جدید</h2>
        <button type="button" id="close-coupon" aria-label="بستن پنجره" class="w-8 h-8 rounded-lg text-cream/40 hover:text-cream hover:bg-white/5 flex items-center justify-center">${icon('close', 'w-4 h-4')}</button>
      </div>
      <div class="space-y-4">
        <div>
          <label class="label">نوع</label>
          <select id="cp-kind" class="field">
            <option value="percent">درصدی</option>
            <option value="amount">مبلغ ثابت (تومان)</option>
          </select>
        </div>
        <div>
          <label class="label">مقدار</label>
          <input id="cp-value" type="number" class="field text-left" dir="ltr" value="10" min="1" />
        </div>
        <div>
          <label class="label">اعتبار (روز)</label>
          <input id="cp-days" type="number" class="field text-left" dir="ltr" value="30" min="1" max="365" />
        </div>
        <div>
          <label class="label">حداکثر استفاده</label>
          <input id="cp-max" type="number" class="field text-left" dir="ltr" value="1" min="1" max="100" />
        </div>
        <button type="button" id="create-coupon" class="btn btn-primary w-full">${icon('gift', 'w-4 h-4')} ساخت کد</button>
      </div>
    </div>
  </div>
  `;

  const scripts = `
  (function () {
    var userId = ${user.id};
    initJalaliPickers($('#e-day'), $('#e-month'), $('#e-year'), ${jsonForScript(user.birth_date ?? '')}, 90);
    function eBirthState(){['day','month','year'].forEach(function(key){$('#e-'+key).disabled=!$('#e-birth-known').checked;});}
    $('#e-birth-known').addEventListener('change',eBirthState);eBirthState();

    $('#edit-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var name = $('#e-name').value.trim();
      var phone = $('#e-phone').value.trim();
      var birth = $('#e-birth-known').checked ? readJalaliPickers($('#e-day'), $('#e-month'), $('#e-year')) : '';
      if (name.length < 2) { toast('نام را کامل وارد کنید.', 'error'); return; }
      var btn = $('#save-btn');
      setLoading(btn, true, 'در حال ذخیره…');
      try {
        await api('/api/admin/customers/' + userId, { method: 'PUT', body: { name: name, phone: phone, birth_date: birth, nickname: $('#e-nickname').value.trim() } });
        toast('اطلاعات ذخیره شد.', 'success');
        setTimeout(function () { window.location.reload(); }, 800);
      } catch (error) {
        toast(error.message, 'error');
        setLoading(btn, false);
      }
    });

    $('#points-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var delta = Number($('#p-delta').value);
      if (!delta) { toast('مقدار تغییر را وارد کنید.', 'error'); return; }
      var btn = $('#points-btn');
      setLoading(btn, true, '');
      try {
        var result = await api('/api/admin/customers/' + userId + '/points', { method: 'POST', body: { delta: delta } });
        toast('امتیاز جدید: ' + fa(result.points), 'success');
        setTimeout(function () { window.location.reload(); }, 800);
      } catch (error) {
        toast(error.message, 'error');
        setLoading(btn, false);
      }
    });

    function toggleActive(action) {
      return async function () {
        var ok = await confirmAction({
          title: action === 'deactivate' ? 'غیرفعال کردن مشتری' : 'فعال‌سازی مشتری',
          message: action === 'deactivate' ? 'این مشتری دیگر پیامک دریافت نمی‌کند و امتیازش حفظ می‌شود.' : 'مشتری دوباره فعال می‌شود.',
          confirmText: action === 'deactivate' ? 'غیرفعال کن' : 'فعال کن',
          danger: action === 'deactivate'
        });
        if (!ok) return;
        try {
          await api('/api/admin/customers/' + userId + '/' + action, { method: 'POST' });
          toast('وضعیت مشتری به‌روزرسانی شد.', 'success');
          setTimeout(function () { window.location.reload(); }, 700);
        } catch (error) {
          toast(error.message, 'error');
        }
      };
    }
    if ($('#deactivate')) $('#deactivate').addEventListener('click', toggleActive('deactivate'));
    if ($('#activate')) $('#activate').addEventListener('click', toggleActive('activate'));

    // حذف کامل مشتری — فقط با تأیید صریح مدیر
    var deleteBtn = $('#delete-customer');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async function () {
        if (!confirm('این مشتری و تمام فاکتورها، کدهای تخفیف و لاگ پیامک‌هایش برای همیشه حذف شود؟ این کار برگشت‌پذیر نیست.')) return;
        if (!confirm('مطمئن هستید؟ پیشنهاد می‌کنیم پیش از حذف، خروجی پشتیبان بگیرید.')) return;

        setLoading(deleteBtn, true, 'در حال حذف…');
        try {
          await api('/api/admin/customers/' + userId, { method: 'DELETE' });
          toast('مشتری بایگانی شد؛ خریدها حفظ شدند.', 'success');
          setTimeout(function () { location.href = '/admin/customers'; }, 700);
        } catch (error) {
          toast(error.message, 'error');
          setLoading(deleteBtn, false);
        }
      });
    }

    var modal = $('#coupon-modal');
    $('#open-coupon').addEventListener('click', function () { modal.classList.remove('hidden'); });
    $('#close-coupon').addEventListener('click', function () { modal.classList.add('hidden'); });
    modal.addEventListener('click', function (event) { if (event.target === modal) modal.classList.add('hidden'); });

    $('#create-coupon').addEventListener('click', async function () {
      var btn = $('#create-coupon');
      setLoading(btn, true, 'در حال ساخت…');
      try {
        var result = await api('/api/admin/coupons', {
          method: 'POST',
          body: {
            userId: userId,
            kind: $('#cp-kind').value,
            value: Number($('#cp-value').value),
            days: Number($('#cp-days').value),
            maxUses: Number($('#cp-max').value),
            reason: 'manual'
          }
        });
        toast('کد ' + result.code + ' ساخته شد.', 'success');
        setTimeout(function () { window.location.reload(); }, 1000);
      } catch (error) {
        toast(error.message, 'error');
        setLoading(btn, false);
      }
    });
  })();
  `;

  return appShell({
    title: user.name,
    role: 'admin' as Role,
    userName,
    active: 'customers',
    body,
    scripts,
    cafeName: settings.cafe_name,
  });
}

/* ==========================================================================
 * ۴) فهرست فاکتورها
 * ========================================================================== */

export function adminInvoicesPage(input: {
  settings: AppSettings;
  userName: string;
  invoices: InvoiceListItem[];
  total: number;
  sum: number;
  discount?: number;
  voidedCount?: number;
  paymentTotals?: { cash: number; card: number; online: number };
  staffOptions?: Array<{ id: number; name: string }>;
  page: number;
  pageSize: number;
  filters: { q?: string; from?: string; to?: string; status?: string; payment?: string; staff?: number };
}): string {
  const {
    settings,
    userName,
    invoices,
    total,
    sum,
    discount = 0,
    voidedCount = 0,
    paymentTotals = { cash: 0, card: 0, online: 0 },
    staffOptions = [],
    page,
    pageSize,
    filters,
  } = input;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const pageLink = (newPage: number): string => {
    const search = new URLSearchParams();
    if (filters.q) search.set('q', filters.q);
    if (filters.from) search.set('from', filters.from);
    if (filters.to) search.set('to', filters.to);
    if (filters.status && filters.status !== 'all') search.set('status', filters.status);
    if (filters.payment) search.set('payment', filters.payment);
    if (filters.staff) search.set('staff', String(filters.staff));
    search.set('page', String(newPage));
    return `/admin/invoices?${search.toString()}`;
  };

  const body = `
  <div class="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
    ${pageHeader({
      title: 'فاکتورها',
      subtitle: 'تمام خریدهای ثبت‌شده در باشگاه',
      iconName: 'receipt',
      actions: `<a href="/staff" class="btn btn-primary btn-sm">${icon('plus', 'w-4 h-4')} ثبت فاکتور</a>`,
    })}

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
      ${statCard({ label: 'تعداد فاکتورها', value: formatNumberFa(total), iconName: 'receipt', accent: 'gold' })}
      ${statCard({ label: 'مجموع فروش (معتبر)', value: formatNumberFa(sum), unit: 'تومان', iconName: 'wallet', accent: 'emerald' })}
      ${statCard({ label: 'مجموع تخفیف', value: formatNumberFa(discount), unit: 'تومان', iconName: 'gift', accent: 'sky' })}
      ${statCard({ label: 'فاکتور باطل‌شده', value: formatNumberFa(voidedCount), iconName: 'close', accent: 'rose' })}
    </div>

    <div class="flex flex-wrap items-center gap-2 mb-4 text-[11px]">
      <span class="badge tone-success">نقد: ${formatNumberFa(paymentTotals.cash)}</span>
      <span class="badge tone-info">کارت: ${formatNumberFa(paymentTotals.card)}</span>
      <span class="badge tone-warning">آنلاین: ${formatNumberFa(paymentTotals.online)}</span>
      <span class="text-cream/30">جمع پرداخت‌های همین فیلتر (فقط فاکتورهای معتبر)</span>
    </div>

    <form id="filter-form" method="get" action="/admin/invoices" class="glass rounded-2xl p-4 mb-4">
      <div class="grid gap-2.5 lg:grid-cols-[1fr_auto_auto_auto]">
        <input type="search" name="q" value="${escapeHtml(filters.q ?? '')}" class="field" placeholder="نام، شماره مشتری یا شماره فاکتور…" />

        <div class="flex items-center gap-1.5">
          <span class="text-[10px] text-cream/35 shrink-0">از تاریخ</span>
          <select id="from-day" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="روز شروع بازه"></select>
          <select id="from-month" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="ماه شروع بازه"></select>
          <select id="from-year" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="سال شروع بازه"></select>
        </div>

        <div class="flex items-center gap-1.5">
          <span class="text-[10px] text-cream/35 shrink-0">تا تاریخ</span>
          <select id="to-day" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="روز پایان بازه"></select>
          <select id="to-month" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="ماه پایان بازه"></select>
          <select id="to-year" class="field !w-auto !px-2 !py-1.5 text-[11px]" aria-label="سال پایان بازه"></select>
        </div>

        <button type="submit" class="btn btn-primary btn-sm">${icon('filter', 'w-4 h-4')} فیلتر</button>
      </div>
      <div class="grid sm:grid-cols-3 gap-2.5 mt-2.5">
        <select name="payment" class="field !py-2 text-[12px]" aria-label="روش پرداخت">
          <option value="">همهٔ روش‌های پرداخت</option>
          ${[
            { value: 'cash', label: 'نقدی' },
            { value: 'card', label: 'کارت‌خوان' },
            { value: 'online', label: 'آنلاین' },
            { value: 'mixed', label: 'ترکیبی' },
            { value: 'unknown', label: 'ثبت‌نشده (قدیمی)' },
          ]
            .map(
              (option) =>
                `<option value="${option.value}" ${filters.payment === option.value ? 'selected' : ''}>${option.label}</option>`
            )
            .join('')}
        </select>
        <select name="status" class="field !py-2 text-[12px]" aria-label="وضعیت">
          <option value="all" ${!filters.status || filters.status === 'all' ? 'selected' : ''}>همهٔ وضعیت‌ها</option>
          <option value="valid" ${filters.status === 'valid' ? 'selected' : ''}>فقط معتبر</option>
          <option value="voided" ${filters.status === 'voided' ? 'selected' : ''}>فقط باطل‌شده</option>
        </select>
        <select name="staff" class="field !py-2 text-[12px]" aria-label="کارمند">
          <option value="">همهٔ صندوق‌دارها</option>
          ${staffOptions
            .map(
              (member) =>
                `<option value="${member.id}" ${filters.staff === member.id ? 'selected' : ''}>${escapeHtml(member.name)}</option>`
            )
            .join('')}
        </select>
      </div>
      <input type="hidden" name="from" id="from-iso" value="${escapeHtml(filters.from ?? '')}" />
      <input type="hidden" name="to" id="to-iso" value="${escapeHtml(filters.to ?? '')}" />
      <p class="hint">تاریخ‌ها شمسی‌اند؛ خالی گذاشتن یعنی بدون محدودیت. بازه «تا» شامل همان روز هم می‌شود.</p>
    </form>

    <div class="glass rounded-3xl overflow-hidden">
      ${
        invoices.length === 0
          ? emptyState({ title: 'فاکتوری یافت نشد', message: 'با تغییر فیلترها دوباره تلاش کنید.', iconName: 'receipt' })
          : `<div class="table-wrap">
              <table class="data">
                <thead><tr><th>#</th><th>مشتری</th><th>آیتم‌ها</th><th>مبلغ</th><th>پرداخت</th><th>تخفیف</th><th>امتیاز</th><th>ثبت‌کننده</th><th>تاریخ</th><th>وضعیت</th><th></th></tr></thead>
                <tbody>
                  ${invoices
                    .map(
                      (invoice) => `<tr>
                        <td class="text-cream/30 text-[11px]">${toPersianDigits(invoice.id)}</td>
                        <td>
                          <a href="/admin/customers/${invoice.user_id}" class="text-[12.5px] hover:text-gold transition block">${escapeHtml(invoice.customer_name)}</a>
                          <span class="text-[10px] text-cream/30 font-mono" dir="ltr">${escapeHtml(invoice.customer_phone)}</span>
                        </td>
                        <td class="text-[11px] text-cream/45 max-w-[180px] truncate">${escapeHtml(invoiceItemNames(invoice.items))}</td>
                        <td class="font-bold text-amber-200 whitespace-nowrap text-[12.5px]">${formatNumberFa(invoice.amount)}</td>
                        <td class="whitespace-nowrap">${paymentBadge(invoice)}</td>
                        <td class="text-[11px] text-emerald-300/70">${invoice.discount > 0 ? formatNumberFa(invoice.discount) : '—'}</td>
                        <td class="text-[11px] text-cream/60">+${toPersianDigits(invoice.points_earned)}</td>
                        <td class="text-[11px] text-cream/45">${escapeHtml(invoice.staff_name ?? '—')}</td>
                        <td class="text-[10.5px] text-cream/40 whitespace-nowrap">${formatJalaliDateTime(invoice.created_at)}</td>
                        <td>${
                          invoice.voided_at
                            ? `<span class="badge tone-danger" title="${escapeHtml(`ابطال: ${invoice.void_reason ?? 'بدون دلیل'} — ${invoice.voided_at}`)}">باطل‌شده</span>`
                            : `<span class="badge tone-success">معتبر</span>`
                        }</td>
                        <td class="text-left">
                          <div class="flex items-center justify-end gap-1">
                            <button type="button" data-detail-id="${invoice.id}" class="btn btn-ghost btn-sm" title="جزئیات">${icon('eye', 'w-3.5 h-3.5')}</button>
                            ${
                              invoice.voided_at
                                ? ''
                                : `<button type="button" data-correct-id="${invoice.id}" class="btn btn-ghost btn-sm" title="اصلاح فاکتور">${icon('edit', 'w-3.5 h-3.5')}</button>`
                            }
                            ${
                              invoice.voided_at
                                ? ''
                                : `<button type="button" data-void-id="${invoice.id}" data-void-amount="${invoice.amount}" class="btn btn-danger btn-sm whitespace-nowrap">${icon('close', 'w-3.5 h-3.5')} ابطال</button>`
                            }
                          </div>
                        </td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            <div class="flex items-center justify-between gap-3 px-4 py-3 border-t border-white/10">
              <div class="text-[11px] text-cream/40">صفحه ${toPersianDigits(page)} از ${toPersianDigits(totalPages)}</div>
              <div class="flex items-center gap-1.5">
                <a href="${pageLink(Math.max(1, page - 1))}" class="btn btn-ghost btn-sm ${page <= 1 ? 'opacity-40 pointer-events-none' : ''}">${icon('right', 'w-3.5 h-3.5')} قبلی</a>
                <a href="${pageLink(Math.min(totalPages, page + 1))}" class="btn btn-ghost btn-sm ${page >= totalPages ? 'opacity-40 pointer-events-none' : ''}">بعدی ${icon('left', 'w-3.5 h-3.5')}</a>
              </div>
            </div>`
      }
    </div>
  </div>

  <!-- پنجرهٔ ابطال با دلیل -->
  <div id="void-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
    <div class="glass rounded-3xl max-w-md mx-auto mt-16 p-5">
      <div class="flex items-start justify-between gap-3 mb-3">
        <div>
          <h3 class="font-bold text-[15px]">ابطال فاکتور</h3>
          <p class="text-[11px] text-cream/40 mt-1">این عملیات بازگشت‌ناپذیر است و در گزارش حسابرسی ثبت می‌شود.</p>
        </div>
        <button type="button" id="void-cancel" class="btn btn-ghost btn-sm">${icon('close', 'w-4 h-4')}</button>
      </div>

      <div class="rounded-xl bg-rose-500/10 border border-rose-400/25 px-3 py-2.5 text-[12px] text-rose-200 mb-3">
        فاکتور <span id="void-id-text" class="font-bold"></span> به مبلغ
        <span id="void-amount-text" class="font-bold"></span> تومان باطل خواهد شد؛ امتیازها و کد تخفیف برمی‌گردند.
      </div>

      <label class="label" for="void-reason">دلیل ابطال <span class="text-rose-300">*</span></label>
      <textarea id="void-reason" class="field min-h-[76px] text-[12.5px]" maxlength="200"
        placeholder="مثلاً: ثبت اشتباه مبلغ، انصراف مشتری، فاکتور تکراری…"></textarea>
      <div class="flex flex-wrap gap-1.5 mt-2">
        ${['ثبت اشتباه مبلغ', 'انصراف مشتری', 'فاکتور تکراری', 'خطای صندوق‌دار']
          .map((reason) => `<button type="button" class="badge tone-muted hover:!text-gold" data-reason="${reason}">${reason}</button>`)
          .join('')}
      </div>

      <div class="flex gap-2 mt-4">
        <button type="button" id="void-confirm" class="btn btn-danger flex-1">${icon('close', 'w-4 h-4')} تأیید ابطال</button>
        <button type="button" id="void-close" class="btn btn-ghost flex-1">انصراف</button>
      </div>
    </div>
  </div>

  <!-- پنجرهٔ اصلاح فاکتور -->
  <div id="correct-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
    <div class="glass rounded-3xl max-w-2xl mx-auto mt-8 p-5">
      <div class="flex items-start justify-between gap-3 mb-3">
        <div>
          <h3 class="font-bold text-[15px]">اصلاح فاکتور <span id="correct-title" class="text-gold"></span></h3>
          <p class="text-[11px] text-cream/40 mt-1">
            فاکتور اصلی باطل و یک فاکتور جدید جایگزین آن می‌شود؛ هر دو در سابقه می‌مانند.
          </p>
        </div>
        <button type="button" id="correct-cancel" class="btn btn-ghost btn-sm">${icon('close', 'w-4 h-4')}</button>
      </div>

      <div class="rounded-xl bg-black/25 border border-white/10 p-3 mb-3">
        <div class="flex items-center justify-between mb-2">
          <span class="text-[11.5px] text-cream/55">اقلام فاکتور</span>
          <button type="button" id="correct-add-row" class="btn btn-ghost btn-sm">${icon('plus', 'w-3.5 h-3.5')} افزودن</button>
        </div>
        <div id="correct-rows" class="space-y-2"></div>
        <div class="mt-3 flex items-center justify-between text-[12px]">
          <span class="text-cream/50">جمع اقلام</span>
          <span id="correct-subtotal" class="font-bold text-amber-200">۰ تومان</span>
        </div>
      </div>

      <div class="grid sm:grid-cols-2 gap-3 mb-3">
        <div>
          <label class="label" for="correct-discount">تخفیف (تومان)</label>
          <input id="correct-discount" type="text" inputmode="numeric" dir="ltr" class="field text-left" placeholder="0" />
        </div>
        <div>
          <label class="label">مبلغ قابل پرداخت</label>
          <div class="field !bg-black/40 text-left font-extrabold text-amber-200" id="correct-total">۰ تومان</div>
        </div>
      </div>

      <div class="rounded-xl bg-black/25 border border-white/10 p-3 mb-3">
        <div class="text-[11.5px] text-cream/55 mb-2">پرداخت جدید</div>
        <div class="grid grid-cols-3 gap-2">
          <div>
            <label class="label !text-[10.5px]" for="correct-cash">نقد</label>
            <input id="correct-cash" type="text" inputmode="numeric" dir="ltr" class="field text-left !py-2 text-[12px]" placeholder="0" />
          </div>
          <div>
            <label class="label !text-[10.5px]" for="correct-card">کارت</label>
            <input id="correct-card" type="text" inputmode="numeric" dir="ltr" class="field text-left !py-2 text-[12px]" placeholder="0" />
          </div>
          <div>
            <label class="label !text-[10.5px]" for="correct-online">آنلاین</label>
            <input id="correct-online" type="text" inputmode="numeric" dir="ltr" class="field text-left !py-2 text-[12px]" placeholder="0" />
          </div>
        </div>
        <div class="mt-2 flex items-center justify-between text-[11.5px]">
          <span class="text-cream/45">باقیمانده / کمبود</span>
          <span id="correct-gap" class="font-bold text-cream/40">—</span>
        </div>
      </div>

      <label class="label" for="correct-reason">دلیل اصلاح <span class="text-rose-300">*</span></label>
      <textarea id="correct-reason" class="field min-h-[64px] text-[12px]" maxlength="160"
        placeholder="مثلاً: تعداد اشتباه ثبت شده بود، مبلغ اشتباه بود…"></textarea>

      <div class="flex gap-2 mt-4">
        <button type="button" id="correct-confirm" class="btn btn-primary flex-1">${icon('edit', 'w-4 h-4')} ثبت اصلاح</button>
        <button type="button" id="correct-close" class="btn btn-ghost flex-1">انصراف</button>
      </div>
      <p id="correct-error" class="hidden mt-2 text-[11px] text-rose-300 leading-5"></p>
    </div>
  </div>

  <!-- پنجرهٔ جزئیات فاکتور -->
  <div id="detail-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
    <div class="glass rounded-3xl max-w-lg mx-auto mt-10 p-5">
      <div class="flex items-start justify-between gap-3 mb-3">
        <h3 class="font-bold text-[15px]">جزئیات فاکتور</h3>
        <button type="button" id="detail-close" class="btn btn-ghost btn-sm">${icon('close', 'w-4 h-4')}</button>
      </div>
      <div id="detail-body" class="text-[12.5px]"></div>
    </div>
  </div>
  `;

  const scripts = `
    initJalaliRange($('#from-day'), $('#from-month'), $('#from-year'), ${jsonForScript(filters.from ?? '')}, 8);
    initJalaliRange($('#to-day'), $('#to-month'), $('#to-year'), ${jsonForScript(filters.to ?? '')}, 8);

    $('#filter-form').addEventListener('submit', function (event) {
      var from = readJalaliRange($('#from-day'), $('#from-month'), $('#from-year'));
      var to = readJalaliRange($('#to-day'), $('#to-month'), $('#to-year'));

      if (from.partial || to.partial) {
        event.preventDefault();
        toast('برای بازهٔ تاریخ، روز و ماه و سال را کامل انتخاب کنید یا همه را خالی بگذارید.', 'error');
        return;
      }
      if (from.iso && to.iso && from.iso > to.iso) {
        event.preventDefault();
        toast('تاریخ شروع نباید بعد از تاریخ پایان باشد.', 'error');
        return;
      }

      $('#from-iso').value = from.iso || '';
      $('#to-iso').value = to.iso || '';
    });

    // --- ابطال با دلیل ---
    var voidModal = $('#void-modal');
    var voidId = null;
    var voidButton = null;

    function closeVoid() {
      voidModal.classList.add('hidden');
      voidId = null;
      voidButton = null;
      $('#void-reason').value = '';
    }

    document.querySelectorAll('[data-void-id]').forEach(function (button) {
      button.addEventListener('click', function () {
        voidId = button.getAttribute('data-void-id');
        voidButton = button;
        $('#void-id-text').textContent = '#' + fa(voidId);
        $('#void-amount-text').textContent = moneyFa(Number(button.getAttribute('data-void-amount')) || 0);
        $('#void-reason').value = '';
        voidModal.classList.remove('hidden');
        $('#void-reason').focus();
      });
    });

    document.querySelectorAll('[data-reason]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        $('#void-reason').value = chip.getAttribute('data-reason');
      });
    });

    $('#void-cancel').addEventListener('click', closeVoid);
    $('#void-close').addEventListener('click', closeVoid);
    voidModal.addEventListener('click', function (event) {
      if (event.target === voidModal) closeVoid();
    });

    $('#void-confirm').addEventListener('click', async function () {
      if (!voidId) return;
      var reason = $('#void-reason').value.trim();
      if (reason.length < 3) {
        toast('دلیل ابطال را بنویسید (حداقل ۳ نویسه).', 'error');
        $('#void-reason').focus();
        return;
      }

      var button = $('#void-confirm');
      setLoading(button, true, 'در حال ابطال…');

      async function send(force) {
        return api('/api/admin/invoices/' + voidId + '/void', {
          method: 'POST',
          body: force ? { reason: reason, allowClosedShift: true } : { reason: reason }
        });
      }

      try {
        var result;
        try {
          result = await send(false);
        } catch (firstError) {
          // فاکتور متعلق به شیفت بسته‌شده است: تأیید صریح مدیر لازم است
          if (/شیفت بسته/.test(String(firstError.message || ''))) {
            setLoading(button, false);
            var ok = confirm(
              'این فاکتور مربوط به یک شیفت بسته‌شده است. با ابطال، گزارش آن شیفت و نقد مورد انتظار بازمحاسبه می‌شود. ادامه می‌دهید؟'
            );
            if (!ok) return;
            setLoading(button, true, 'در حال ابطال…');
            result = await send(true);
          } else {
            throw firstError;
          }
        }
        toast('فاکتور باطل شد؛ ' + fa(result.pointsReversed) + ' امتیاز برگشت خورد.', 'success');
        setTimeout(function () { location.reload(); }, 700);
      } catch (error) {
        toast(error.message, 'error');
        setLoading(button, false);
      }
    });

    // --- اصلاح فاکتور ---
    var correctModal = $('#correct-modal');
    var correctInvoice = null;

    function correctNumber(value) {
      var text = String(value == null ? '' : value)
        .replace(/[۰-۹]/g, function(d){ return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); })
        .replace(/[٠-٩]/g, function(d){ return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); })
        .replace(/[\\s,٬]/g, '');
      if (!text) return 0;
      if (!/^[0-9]+$/.test(text)) return NaN;
      var n = Number(text);
      return Number.isSafeInteger(n) ? n : NaN;
    }

    function moneyInput(el) {
      el.addEventListener('input', function () {
        var n = correctNumber(this.value);
        if (Number.isFinite(n)) this.value = this.value.trim() ? moneyFa(n) : '';
        recalcCorrect();
      });
    }

    function correctRows() {
      return Array.prototype.slice.call(document.querySelectorAll('#correct-rows [data-row]'));
    }

    function readCorrectItems() {
      return correctRows().map(function (row) {
        return {
          name: row.querySelector('[data-f="name"]').value.trim(),
          qty: correctNumber(row.querySelector('[data-f="qty"]').value),
          price: correctNumber(row.querySelector('[data-f="price"]').value)
        };
      });
    }

    function recalcCorrect() {
      var items = readCorrectItems();
      var subtotal = items.reduce(function (sum, item) { return sum + item.price * item.qty; }, 0);
      var discount = correctNumber($('#correct-discount').value);
      var total = Math.max(0, subtotal - discount);

      $('#correct-subtotal').textContent = Number.isFinite(subtotal) ? moneyFa(subtotal) + ' تومان' : 'عدد نامعتبر';
      $('#correct-total').textContent = Number.isFinite(total) ? moneyFa(total) + ' تومان' : 'عدد نامعتبر';

      var paid = ['#correct-cash', '#correct-card', '#correct-online'].reduce(function (sum, sel) {
        return sum + (correctNumber($(sel).value));
      }, 0);
      var gap = paid - total;
      var gapEl = $('#correct-gap');
      gapEl.textContent = Number.isFinite(gap) ? (gap > 0 ? '+' : '') + moneyFa(gap) + ' تومان' : 'عدد نامعتبر';
      gapEl.className = 'font-bold ' + (gap === 0 ? 'text-emerald-300' : gap > 0 ? 'text-sky-300' : 'text-rose-300');
    }

    function addCorrectRow(item) {
      var row = document.createElement('div');
      row.setAttribute('data-row', '1');
      row.className = 'grid grid-cols-[1fr_64px_96px_28px] gap-1.5 items-center';
      row.innerHTML =
        '<input data-f="name" class="field !py-1.5 text-[11.5px]" placeholder="نام آیتم" maxlength="60" value="' + escapeHtml(item.name || '') + '" />' +
        '<input data-f="qty" class="field !py-1.5 text-[11.5px] text-center" inputmode="numeric" dir="ltr" placeholder="۱" value="' + escapeHtml(String(item.qty || 1)) + '" />' +
        '<input data-f="price" class="field !py-1.5 text-[11.5px] text-left" inputmode="numeric" dir="ltr" placeholder="قیمت" value="' + (item.price ? moneyFa(item.price) : '') + '" />' +
        '<button type="button" class="btn btn-ghost btn-sm !px-1.5" data-remove-row title="حذف">' + '✕' + '</button>';

      row.querySelector('[data-remove-row]').addEventListener('click', function () {
        row.remove();
        recalcCorrect();
      });
      row.querySelectorAll('input').forEach(function (input) {
        input.addEventListener('input', recalcCorrect);
      });
      row.querySelector('[data-f="price"]').addEventListener('blur', function () {
        var n = correctNumber(this.value);
        if (Number.isFinite(n)) this.value = this.value.trim() ? moneyFa(n) : '';
        recalcCorrect();
      });
      $('#correct-rows').appendChild(row);
      recalcCorrect();
    }

    async function openCorrect(id) {
      setLoading($('#correct-confirm'), false);
      $('#correct-rows').innerHTML = '';
      $('#correct-discount').value = '';
      $('#correct-reason').value = '';
      $('#correct-error').classList.add('hidden');
      try {
        correctInvoice = await api('/api/admin/invoices/' + id);
      } catch (error) {
        toast(error.message, 'error');
        return;
      }

      $('#correct-title').textContent = '#' + fa(correctInvoice.id);
      var items = [];
      try { items = JSON.parse(correctInvoice.items || '[]'); } catch (e) { items = []; }
      if (!Array.isArray(items) || items.length === 0) {
        items = [{ name: 'فاکتور دستی', qty: 1, price: Number(correctInvoice.amount) + Number(correctInvoice.discount || 0) }];
      }
      items.forEach(function (item) {
        addCorrectRow({ name: item.name, qty: item.qty, price: item.price });
      });

      $('#correct-discount').value = correctInvoice.discount ? moneyFa(correctInvoice.discount) : '';
      $('#correct-cash').value = correctInvoice.paid_cash ? moneyFa(correctInvoice.paid_cash) : '';
      $('#correct-card').value = correctInvoice.paid_card ? moneyFa(correctInvoice.paid_card) : '';
      $('#correct-online').value = correctInvoice.paid_online ? moneyFa(correctInvoice.paid_online) : '';
      recalcCorrect();
      correctModal.classList.remove('hidden');
      $('#correct-reason').focus();
    }

    document.querySelectorAll('[data-correct-id]').forEach(function (button) {
      button.addEventListener('click', function () { openCorrect(button.getAttribute('data-correct-id')); });
    });

    $('#correct-add-row').addEventListener('click', function () { addCorrectRow({ name: '', qty: 1, price: 0 }); });
    ['#correct-discount', '#correct-cash', '#correct-card', '#correct-online'].forEach(function(selector){ moneyInput($(selector)); });

    function closeCorrect() {
      correctModal.classList.add('hidden');
      correctInvoice = null;
    }
    $('#correct-cancel').addEventListener('click', closeCorrect);
    $('#correct-close').addEventListener('click', closeCorrect);
    correctModal.addEventListener('click', function (event) { if (event.target === correctModal) closeCorrect(); });

    $('#correct-confirm').addEventListener('click', async function () {
      if (!correctInvoice) return;
      var items = readCorrectItems();
      var reason = $('#correct-reason').value.trim();
      var errorEl = $('#correct-error');

      var fail = function (message) {
        errorEl.textContent = message;
        errorEl.classList.remove('hidden');
      };

      if (!items.length || items.length > 50 || items.some(function(item){ return !item.name || item.name.length > 60 || !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 99 || !Number.isSafeInteger(item.price) || item.price < 0 || item.price > 1000000000; })) return fail('نام، تعداد یا قیمت اقلام نامعتبر است؛ ردیف نامعتبر را اصلاح یا حذف کنید.');
      if (reason.length < 3) return fail('دلیل اصلاح را بنویسید (حداقل ۳ نویسه).');

      var total = items.reduce(function (sum, item) { return sum + item.price * item.qty; }, 0) -
        (correctNumber($('#correct-discount').value));
      if (!Number.isSafeInteger(total) || total <= 0) return fail('مبلغ نهایی یا تخفیف نامعتبر است.');

      var cash = correctNumber($('#correct-cash').value);
      var card = correctNumber($('#correct-card').value);
      var online = correctNumber($('#correct-online').value);
      if ([cash, card, online].some(function(n){ return !Number.isSafeInteger(n) || n < 0; })) return fail('مبلغ پرداختی نامعتبر است.');
      if (cash + card + online < total) return fail('مبلغ پرداختی کمتر از مبلغ فاکتور است.');

      errorEl.classList.add('hidden');
      var button = this;
      setLoading(button, true, 'در حال اصلاح…');
      try {
        var result = await api('/api/admin/invoices/' + correctInvoice.id + '/correct', {
          method: 'POST',
          body: {
            items: items,
            discount: correctNumber($('#correct-discount').value),
            payment: { cash: cash, card: card, online: online },
            reason: reason
          }
        });
        toast('فاکتور #' + fa(result.replaces) + ' اصلاح شد؛ فاکتور جدید: #' + fa(result.newInvoiceId), 'success');
        setTimeout(function () { location.reload(); }, 800);
      } catch (error) {
        setLoading(button, false);
        fail(error.message);
      }
    });

    // --- جزئیات فاکتور ---
    var detailModal = $('#detail-modal');

    function closeDetail() {
      detailModal.classList.add('hidden');
    }

    document.querySelectorAll('[data-detail-id]').forEach(function (button) {
      button.addEventListener('click', async function () {
        var id = button.getAttribute('data-detail-id');
        setLoading(button, true, '');
        try {
          var invoice = await api('/api/admin/invoices/' + id);
          $('#detail-body').innerHTML = renderInvoiceDetail(invoice);
          detailModal.classList.remove('hidden');
        } catch (error) {
          toast(error.message, 'error');
        } finally {
          setLoading(button, false);
        }
      });
    });

    $('#detail-close').addEventListener('click', closeDetail);
    detailModal.addEventListener('click', function (event) {
      if (event.target === detailModal) closeDetail();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        if (!voidModal.classList.contains('hidden')) closeVoid();
        if (!detailModal.classList.contains('hidden')) closeDetail();
        if (!correctModal.classList.contains('hidden')) closeCorrect();
      }
    });

    function renderInvoiceDetail(invoice) {
      var items = [];
      try { items = JSON.parse(invoice.items || '[]'); } catch (e) { items = []; }
      var rows = (items || []).map(function (item) {
        var line = (Number(item.price) || 0) * (Number(item.qty) || 0);
        return '<div class="flex items-center justify-between py-1.5 border-b border-white/5">' +
          '<span>' + escapeHtml(String(item.name || '—')) + ' × ' + fa(item.qty || 0) + '</span>' +
          '<span class="font-bold text-amber-200">' + moneyFa(line) + '</span></div>';
      }).join('');

      var payRows = [];
      if (invoice.payment_method) {
        payRows.push(['روش پرداخت', { cash: 'نقدی', card: 'کارت‌خوان', online: 'آنلاین', mixed: 'ترکیبی' }[invoice.payment_method] || invoice.payment_method]);
        if (invoice.paid_cash) payRows.push(['نقد دریافتی', moneyFa(invoice.paid_cash)]);
        if (invoice.paid_card) payRows.push(['کارت', moneyFa(invoice.paid_card)]);
        if (invoice.paid_online) payRows.push(['آنلاین', moneyFa(invoice.paid_online)]);
        if (invoice.change_amount) payRows.push(['باقیمانده', moneyFa(invoice.change_amount)]);
      } else {
        payRows.push(['روش پرداخت', 'ثبت نشده (فاکتور قدیمی)']);
      }
      payRows.push(['شیفت صندوق', invoice.shift_id ? '#' + fa(invoice.shift_id) : '—']);

      return '' +
        '<div class="space-y-1.5 mb-3">' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">شماره فاکتور</span><span class="font-bold">#' + fa(invoice.id) + '</span></div>' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">مشتری</span><span class="font-bold">' + escapeHtml(invoice.customer_name || '—') + ' <span class="text-cream/35 font-mono text-[11px]" dir="ltr">' + escapeHtml(invoice.customer_phone || '') + '</span></span></div>' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">ثبت‌کننده</span><span>' + escapeHtml(invoice.staff_name || '—') + '</span></div>' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">زمان ثبت</span><span>' + formatJalaliDateTimeClient(invoice.created_at) + '</span></div>' +
        '</div>' +
        '<div class="rounded-xl bg-black/25 border border-white/10 p-3 mb-3">' + (rows || '<p class="text-cream/40 text-[11px]">آیتمی ثبت نشده است.</p>') + '</div>' +
        '<div class="space-y-1.5 mb-3">' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">جمع اقلام</span><span>' + moneyFa(invoice.subtotal || invoice.amount) + '</span></div>' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">تخفیف</span><span class="text-emerald-300">' + moneyFa(invoice.discount || 0) + '</span></div>' +
          '<div class="flex items-center justify-between border-t border-white/10 pt-1.5"><span class="text-cream/50">مبلغ نهایی</span><span class="font-bold text-amber-200">' + moneyFa(invoice.amount) + ' تومان</span></div>' +
          '<div class="flex items-center justify-between"><span class="text-cream/50">امتیاز</span><span>+' + fa(invoice.points_earned || 0) + '</span></div>' +
        '</div>' +
        '<div class="rounded-xl bg-black/25 border border-white/10 p-3 space-y-1.5">' +
          payRows.map(function (row) {
            return '<div class="flex items-center justify-between"><span class="text-cream/50">' + row[0] + '</span><span>' + row[1] + '</span></div>';
          }).join('') +
        '</div>' +
        (invoice.voided_at
          ? '<div class="mt-3 rounded-xl bg-rose-500/10 border border-rose-400/25 p-3 text-[11.5px] text-rose-200">این فاکتور در ' + formatJalaliDateTimeClient(invoice.voided_at) + ' باطل شده است.<br>دلیل: ' + escapeHtml(invoice.void_reason || '—') + '</div>'
          : '');
    }
  `;

  return appShell({
    title: 'فاکتورها',
    role: 'admin' as Role,
    userName,
    active: 'invoices',
    body,
    scripts,
    cafeName: settings.cafe_name,
  });
}

/** نشان روش پرداخت برای جدول فاکتورها */
function paymentBadge(invoice: InvoiceListItem): string {
  const method = invoice.payment_method;
  if (!method) return '<span class="badge tone-muted" title="فاکتور قدیمی؛ روش پرداخت ثبت نشده">—</span>';

  const map: Record<string, { label: string; tone: string }> = {
    cash: { label: 'نقدی', tone: 'tone-success' },
    card: { label: 'کارت', tone: 'tone-info' },
    online: { label: 'آنلاین', tone: 'tone-warning' },
    mixed: { label: 'ترکیبی', tone: 'tone-gold' },
  };
  const info = map[method] ?? { label: method, tone: 'tone-muted' };

  const parts: string[] = [];
  if (invoice.paid_cash > 0) parts.push(`نقد ${formatNumberFa(invoice.paid_cash)}`);
  if (invoice.paid_card > 0) parts.push(`کارت ${formatNumberFa(invoice.paid_card)}`);
  if (invoice.paid_online > 0) parts.push(`آنلاین ${formatNumberFa(invoice.paid_online)}`);
  const tooltip = parts.length ? parts.join(' + ') + (invoice.change_amount > 0 ? ` | باقیمانده ${formatNumberFa(invoice.change_amount)}` : '') : info.label;

  return `<span class="badge ${info.tone}" title="${escapeHtml(tooltip)}">${info.label}${
    invoice.change_amount > 0 ? ' ↺' : ''
  }</span>`;
}

function invoiceItemNames(raw: string): string {
  try {
    const items = JSON.parse(raw || '[]') as Array<{ name: string; qty: number }>;
    if (!Array.isArray(items) || items.length === 0) return '—';
    return items.map((item) => `${item.name} ×${item.qty}`).join('، ');
  } catch {
    return '—';
  }
}

/** خروجی CSV مشتریان */
export function customersCsv(rows: CustomerListItem[]): string {
  const header = [
    'id',
    'name',
    'phone',
    'tier',
    'points',
    'visits',
    'total_spent',
    'last_visit',
    'birth_date',
    'referral_code',
    'created_at',
  ];
  const lines = [header.join(',')];

  for (const row of rows) {
    lines.push(
      [
        row.id,
        csvCell(String(row.name)),
        csvCell(row.phone),
        row.tier,
        row.points,
        row.visits,
        row.total_spent,
        row.last_visit_date ?? '',
        row.birth_date ?? '',
        csvCell(row.referral_code ?? ''),
        row.created_at,
      ].join(',')
    );
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * امن‌سازی سلول CSV:
 *  - جلوگیری از CSV/Formula Injection در اکسل (=, +, -, @)
 *  - فرار دادن کوتیشن‌ها
 */
function csvCell(value: string): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/* ==========================================================================
 * ۵) صفحه‌ی خطای پنل
 * ========================================================================== */

export function adminErrorPage(settings: AppSettings, userName: string, message: string): string {
  return appShell({
    title: 'خطا',
    role: 'admin' as Role,
    userName,
    active: 'dashboard',
    cafeName: settings.cafe_name,
    body: `<div class="p-8">${emptyState({ title: 'خطا در بارگذاری', message, iconName: 'warning' })}</div>`,
  });
}

/** تاریخ شمسی کوتاه با سال */
export function jalaliWithYear(value: string | null | undefined): string {
  return formatJalali(value);
}

/** مبلغ با واحد */
export function amountWithUnit(value: number): string {
  return `${formatMoney(value)} تومان`;
}
