<div dir="rtl">

# ⚡ نیرا

**دستیار هوشمند تلگرام، سبک و مبتنی بر Cloudflare Workers.**

<div dir="ltr">

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020.svg)](https://workers.cloudflare.com)
[![Runtime](https://img.shields.io/badge/Runtime-TypeScript-3178c6.svg)](src/index.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

[English](README.md) · فارسی

---

نیرا پروژه‌ای از MHDLabs برای ساخت یک دستیار هوشمند ساده و قابل‌اعتماد در تلگرام است.

## 🎯 معماری مصوب

معماری هدف در تاریخ ۴ دسامبر ۲۰۲۶ عمداً محدود و ساده شده است:

- 🤖 فقط یک ارائه‌دهنده هوش مصنوعی: Groq
- 🧠 فقط یک مدل ثابت: Qwen3.8 27B
- 🔑 یک یا چند کلید Groq با مدیریت و چرخش توسط Durable Object
- ⚡ مسیر مستقیم برای پیام‌های معمولی و Queue فقط برای کارهای طولانی و چندمرحله‌ای
- 🧩 سیستم Tool Calling با اعتبارسنجی و رجیستری یکپارچه
- 💬 لایه Messenger و Outbox برای ارسال، ویرایش و مدیریت خطاهای تلگرام
- 🧠 حافظه شخصی مستقل و حافظه اشتراکی جداگانه برای هر گروه
- 👥 مدیران تأییدشده هر گروه فقط حافظه همان گروه را مدیریت می‌کنند
- 🗂️ پنل خارجی برای مشاهده فقط‌خواندنی گفتگوها و ارسال پیام یا Broadcast

این موارد معماری مصوب و برنامه اجرایی هستند؛ نباید فرض کرد همه آن‌ها در کد فعلی پیاده‌سازی شده‌اند.

برای جزئیات به [نقشه معماری](docs/TARGET-ARCHITECTURE-PLAN.md)، [محدوده محصول](docs/PRODUCT-SCOPE.md) و [نقشه راه پیاده‌سازی](docs/IMPROVEMENT-ROADMAP.md) مراجعه کنید.

## 🚀 استقرار روی Cloudflare

<div dir="ltr">

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MHDLabs/Nyra)

</div>

نیازمندی‌های استقرار و نکات مهاجرت در [راهنمای پیکربندی](docs/CONFIGURATION.md) آمده‌اند. تا پیش از پیاده‌سازی و بررسی مهاجرت، Secretهای Production یا داده‌های دیتابیس فعلی را حذف نکنید.

## 🧰 توسعه

نیازمند Node.js 22.

~~~bash
npm ci
npm run typecheck
npm run test:all
./node_modules/.bin/wrangler deploy --dry-run
~~~

[راهنمای عامل‌ها](AGENTS.md)، [راهنمای مشارکت](CONTRIBUTING.md) و [محدوده محصول](docs/PRODUCT-SCOPE.md) را ببینید.

## 📄 مجوز

[MIT](LICENSE) © MHDLabs

---

ساخته‌شده با ❤️ توسط **MHDLabs** · Keep it simple :)
</div>
