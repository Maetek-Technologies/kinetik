# Kinetik Agent Skills

Skills that help a coding agent build apps on the published `@maetek/kinetik-*` packages. They are written for app developers and do not need this repository. For work on Kinetik itself, see [CLAUDE.md](../CLAUDE.md).

| Skill | Use for |
| --- | --- |
| [kinetik-getting-started](kinetik-getting-started/SKILL.md) | Fit, packages, scaffolding, MCP setup, which skill next |
| [kinetik-model-domain](kinetik-model-domain/SKILL.md) | Rides, delivery, bookings, retail and digital goods, with tested starters |
| [kinetik-pricing-rules](kinetik-pricing-rules/SKILL.md) | Rates, surge, discounts, fees, taxes, service areas |
| [kinetik-workflows](kinetik-workflows/SKILL.md) | States, roles, guards, timeouts, effects |
| [kinetik-payments](kinetik-payments/SKILL.md) | Holds, capture, tips, fees, refunds, 3-D Secure, retries |
| [kinetik-backend](kinetik-backend/SKILL.md) | Server setup, auth, hooks, custom effects, tests |
| [kinetik-frontend](kinetik-frontend/SKILL.md) | Client, React hooks, UI components, live updates |
| [kinetik-operator-apps](kinetik-operator-apps/SKILL.md) | Driver apps, GPS, offline queue, Tauri |
| [kinetik-production](kinetik-production/SKILL.md) | Postgres, Stripe, Redis, sweeper, publishing, upgrades |
| [kinetik-diagnose](kinetik-diagnose/SKILL.md) | Error codes, stuck orders, wrong prices |

`packages/cli/skill/SKILL.md` is separate: a reference of every CLI command and MCP tool, shipped inside `@maetek/kinetik-cli`.

## Install in an app

Copy the skills into the app's project. For Claude Code, run this from the app's folder:

```bash
mkdir -p .claude/skills && cp -R <path-to-kinetik>/skills/kinetik-* .claude/skills/
```

## Keep them correct

`packages/cli/tests/skills.test.ts` runs with the normal test suite. It

- type-checks every `ts` and `tsx` example against the packages' source,
- validates the starters in strict mode, and runs each through simulation, payment failures and its price matrix,
- walks the starters through cancellations, no-shows, timeouts, refunds and returns on a real in-memory server,
- books several consecutive slots with the bundled handlers,
- checks that malformed conditions are refused and that respelled slot times share one capacity,
- checks links between files, effect parameters and the names of MCP tools and packages.

It cannot check prose. When you change an API, a default or an error code, search this folder for it.
