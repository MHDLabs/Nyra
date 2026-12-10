# Nyra Documentation

This directory contains the current product contract, implementation plan, and historical references.

## Start Here

- [Product Scope](./PRODUCT-SCOPE.md) — authoritative product behavior and boundaries.
- [Target Architecture Plan](./TARGET-ARCHITECTURE-PLAN.md) — fixed Groq model, Durable Objects, selective queues, memory, Telegram delivery, admin panel, and acceptance gates.
- [Implementation Roadmap](./IMPROVEMENT-ROADMAP.md) — ordered phases and exit gates.
- [Implementation Checklist](./IMPLEMENTATION-CHECKLIST.md) — executable task checklist; unchecked items are not implemented.
- [Configuration](./CONFIGURATION.md) — target Worker secrets, Groq key configuration, bindings, and safe migration notes.
- [Security Audit](./SECURITY-AUDIT.md) — known security findings; verify against source before treating old findings as resolved.
- [Data Retention & Migration Plan](./DATA-RETENTION-MIGRATION-PLAN.md) — retained and ignored data, migration 33, and rollback limits for the architecture reset.
- [Telegram Acceptance Checklist](./TELEGRAM-ACCEPTANCE-CHECKLIST.md) — manual end-to-end checks for the maintainer. These checks have not been run by an agent.
- [Historical Simplification Roadmap](./SIMPLIFICATION-ROADMAP.md) — archived November 2026 decisions, not the current architecture.
- [TypeScript Baseline](./archive/TYPESCRIPT-BASELINE.md) — historical JavaScript baseline and recovery tag.

## Repository Guidance

- [README](../README.md) — English project overview.
- [AGENTS.md](../AGENTS.md) — instructions for coding agents.
- [CONTRIBUTING.md](../CONTRIBUTING.md) — development and review workflow.
- [SECURITY.md](../SECURITY.md) — vulnerability reporting and security practices.
- [Spec Kit Constitution](../.specify/memory/constitution.md) — approved engineering principles.

Keep current product documentation aligned with source behavior. Do not mark planned work complete based on documentation alone.
