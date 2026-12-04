# Nyra documentation

This folder contains the current product contract, implementation plan and historical references.

## Start here

- [Product Scope](./PRODUCT-SCOPE.md) — authoritative product behavior and boundaries.
- [Target Architecture Plan](./TARGET-ARCHITECTURE-PLAN.md) — fixed Groq model, Durable Objects, selective queues, memory, Telegram delivery, admin panel and acceptance gates.
- [Implementation Roadmap](./IMPROVEMENT-ROADMAP.md) — ordered phases and exit gates.
- [Implementation Checklist](./IMPLEMENTATION-CHECKLIST.md) — executable task checklist; unchecked items are not implemented.
- [Configuration](./CONFIGURATION.md) — target Worker secrets, Groq key configuration, bindings and safe migration notes.
- [Security Audit](./SECURITY-AUDIT.md) — current known security findings; verify against source before treating old findings as resolved.
- [Data Retention & Migration Plan](./DATA-RETENTION-MIGRATION-PLAN.md) — retained/ignored data, migration 33, and rollback limits for the architecture reset.
- [Telegram Acceptance Checklist](./TELEGRAM-ACCEPTANCE-CHECKLIST.md) — manual end-to-end checks for the maintainer; none have been run by an agent. — current known security findings; verify against source before treating old findings as resolved.
- [Historical simplification roadmap](./SIMPLIFICATION-ROADMAP.md) — archived November 2026 decisions, not the current architecture.
- [TypeScript baseline](./archive/TYPESCRIPT-BASELINE.md) — historical JavaScript baseline and recovery tag.

## Repository guidance

- [README](../README.md) — English project overview
- [Persian README](../README.fa.md) — Persian project overview
- [AGENTS.md](../AGENTS.md) — instructions for coding agents
- [CONTRIBUTING.md](../CONTRIBUTING.md) — development and review workflow
- [SECURITY.md](../SECURITY.md) — vulnerability reporting and security practices
- [Spec Kit constitution](../.specify/memory/constitution.md) — approved engineering principles

Keep current product docs aligned with source behavior. Do not mark planned work complete from documentation alone.