<div dir="ltr">

# ⚡ Nyra

**A lightweight Telegram-first AI assistant, powered by Cloudflare Workers.**

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020.svg)](https://workers.cloudflare.com)
[![TypeScript](https://img.shields.io/badge/Runtime-TypeScript-3178c6.svg)](src/index.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

English · [فارسی](README.fa.md)

---

Nyra is an MHDLabs project focused on a simple, reliable AI assistant for Telegram.

## 🎯 Approved architecture

The approved target architecture (2026-12-04) is intentionally narrow:

- 🤖 One AI provider: Groq
- 🧠 One fixed model: Qwen3.8 27B
- 🔑 One or more Groq API keys coordinated by a Durable Object
- ⚡ Direct fast path for ordinary messages; Queue only for long tool and multi-step work
- 🧩 Validated tool calling through one internal tool registry
- 💬 Telegram Messenger/Outbox for reliable send, edit and retry handling
- 🧠 Separate personal memory and shared group memory
- 👥 Verified group administrators can manage only their own group's shared memory
- 🗂️ External admin panel for read-only conversation history and outbound messages/broadcasts

The target is documented and planned; do not assume every item is already implemented. See the [Target Architecture Plan](docs/TARGET-ARCHITECTURE-PLAN.md), [Product Scope](docs/PRODUCT-SCOPE.md) and [Implementation Roadmap](docs/IMPROVEMENT-ROADMAP.md).

## 🚀 Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MHDLabs/Nyra)

Deployment requirements and migration notes are documented in [Configuration](docs/CONFIGURATION.md). Do not remove existing production secrets or database state until the architecture migration is implemented and verified.

## 🧰 Development

Requires Node.js 22.

~~~bash
npm ci
npm run typecheck
npm run test:all
./node_modules/.bin/wrangler deploy --dry-run
~~~

See [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [Product Scope](docs/PRODUCT-SCOPE.md).

## 📄 License

[MIT](LICENSE) © MHDLabs

---

Made with ❤️ by **MHDLabs** · Keep it simple :)
</div>
