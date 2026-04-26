# Sharp

A database-native, semantically-aware version control system designed for the transition from human-authored software to lights-out, agent-authored software.

Sharp is a real VCS today — Git-compatible at the linear-history layer, exportable to GitHub remotes for backup and sharing — and a database-native, episode-aware substrate for autonomous coding agents tomorrow. Repository state lives in PostgreSQL. Code is augmented with structured semantic representations (Tree-sitter ASTs, symbol tables). Agent runs are recorded as first-class **episodes**: prompts, retrieved context, tool traces, intermediate patches, validation outcomes, judge results, and the snapshot promoted as output. The merge model is a three-tier contract — deterministic semantic merge, language-aware verification gate, automatic downstream-oracle tie-break, structured dilemma escalation — designed so that Sharp never silently picks between two semantically valid resolutions and never emits a wrong merge that would not compile.

## Status

Sharp is in active design. v1 is targeted as a 12-week build covering the VCS core, the agent-episode schema, and per-language semantic merge for **TypeScript** and **Rust** (the languages superfield uses internally).

## Documents

- **[Whitepaper — `docs/whitepaper.md`](./docs/whitepaper.md)** — the protocol specification: design principles, system architecture, data model, agent-episode schema, three-tier merge contract, Git interoperability.
- **[v1 Implementation Plan — `docs/v1-plan.md`](./docs/v1-plan.md)** — concrete engineering plan: scope, surface, validation thresholds, phased delivery, success criteria, engineering risks, security and privacy posture.
- **[Engineering Plan — `docs/engineering-plan.md`](./docs/engineering-plan.md)** — design-level breakdown of how the v1 plan gets built: storage layer, server HTTP API, client basics, Tree-sitter and merge engine, git compatibility, episode library, analytics. Pairs with v1-plan.
- **[Research Directions — `docs/research.md`](./docs/research.md)** — open questions and post-v1 work: cross-language semantic merge, control-flow graph analysis, AST stability, episode-retention policy, replay-as-evaluation methodology, the Tier 3 dilemma format.
- **[Test Plan — `docs/test-plan.md`](./docs/test-plan.md)** — differential test harness driving development: scenario fixtures, the Sharp-vs-git two-lane architecture, the corpus that pins down "Sharp is better than git on real merges."
