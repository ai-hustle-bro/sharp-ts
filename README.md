# Sharp: A Database-Native, Semantically-Aware Version Control System for Agentic Software Development

## **Abstract**

**Sharp** is a version control system. It preserves a Git-isomorphic core for linear history (blob, tree, commit, ref), stores all repository state in PostgreSQL, augments source code with semantic representations, and treats agent episodes as a first-class metadata layer attached to commits.

The substrate is recognizable — commits, branches, refs, and a single minimalist merge model — and linear history exports losslessly to standard Git remotes, with import and sync through a dedicated interop surface. On top of that substrate, Sharp captures the full lifecycle of automated change attempts — prompts, retrieved context, tool traces, intermediate patches, validation results, judge outcomes, and the promoted snapshot — as queryable, structured episodes.

Sharp is designed for the **transition** from human-authored software to lights-out, agent-authored software. Git, GitHub, and the broader VCS ecosystem are not going away on the timescale of that transition: humans will keep reviewing, auditing, and maintaining code alongside agents for years, and entire industries are wired to Git remotes, pull requests, CI hooks, and forge tooling. A system that demands those be abandoned to adopt it will not be adopted. Sharp's bet is that the right substrate for dark-factory development is *still a VCS, still Git-compatible at the linear-history layer*, but with the database, semantic, and agent-episode capabilities current VCS designs lack. Linear history exports cleanly to GitHub today; the agent-episode and semantic layers are ready when the harnesses are.

---

## **0. Non-Goals**

Sharp is explicitly **not** trying to be:

* a CI/CD system
* a code review UI
* a distributed peer-sync VCS with full Git wire-protocol compatibility
* a cross-language semantic-merge engine in v1

Anything in this list is out of scope and will not be added under v1.

---

## **1. Introduction**

Sharp is a version control system designed for an era of agentic software development. Most existing VCS designs assume a human author at a working tree, negotiating branches and merges with other humans. Agent harnesses operate differently: they fan out many candidate changes, score them, and select outputs at machine speed, generating structured trace data that current systems either discard or shove into ad-hoc side stores. This shift will not happen overnight — human developers will continue to author, review, and audit code alongside agents for years — so Sharp is built for the long transition. It works as a real VCS for human teams *today* and exports linear history losslessly to Git remotes, while giving agent harnesses the database-native, semantically-aware, episode-rich substrate ad-hoc tools cannot. The Git-isomorphic core is not a compatibility shim; it is a load-bearing design choice for the transition era.

Sharp keeps the parts of Git that work — content-addressed objects, commits, refs, linear history, and remote interop — and changes the substrate. Repository state lives in PostgreSQL rather than on a filesystem; semantic representations of code are first-class queryable artifacts; and agent episodes are recorded as rich, structured metadata attached to the commits they produced. Humans and operators retain a Git-shaped CLI; agent harnesses get a library and HTTP API tuned to their workload.

---

## **2. Design Principles**

### **2.1 Git-Isomorphic Core**

Sharp's object model is isomorphic to Git for linear history. The primitives are blob, tree, commit, and ref. A linear chain of Sharp commits maps one-to-one to a linear chain of Git commits, and is exportable to a standard Git remote without loss. This is a deliberate architectural choice: it protects adoption, preserves interoperability with existing tooling, and ensures that Sharp repositories are never trapped in a proprietary format.

The honest caveat: branching and merging beyond linear history are not guaranteed Git-isomorphic, and non-linear export is out of scope. Sharp's merge model is minimalist by design (see §2.6), and history shapes that exceed what that model produces are not round-trippable through Git.

### **2.2 Database-Native Architecture**

All repository data is stored in PostgreSQL:

* Content-addressed objects (blobs, trees, commits)
* Refs and tags
* Semantic representations as queryable artifacts
* Commit metadata and agent episode records

This eliminates the split between filesystem repositories and application databases, and makes development history, semantic structure, and agent provenance queryable in the same store.

### **2.3 Semantic Representations as Artifacts**

Sharp augments source code with derived representations:

* ASTs
* Symbol tables
* Language server outputs

In v1 these are stored as queryable artifacts. They support retrieval, evaluation, semantic diff, and inform human-style three-way merge as a nice-to-have. They do not drive automatic merge resolution (see §6).

### **2.4 Agent Episodes as First-Class Metadata**

Sharp records agent episodes as structured, queryable metadata attached to the commits they produced. This is a primary feature of the system, not an afterthought. The spine of the data model remains the VCS substrate (commits, snapshots, refs); episodes provide rich provenance about how a given commit came to exist.

### **2.5 Separation of Immutable and Mutable Data**

Snapshots and commits are immutable. Episode metadata, tags, redactions for PII (see §5.5 and §10.2), eval re-labels, and downstream judge scores are mutable by design and can be added or revised after the fact without rewriting the underlying VCS facts.

### **2.6 Minimalist Merge**

Sharp ships a single merge model. There is no rebase and no fast-forward variant. This keeps the system small, makes history shapes predictable, and avoids the proliferation of workflow-specific commands that complicates Git for both humans and agents.

---

## **3. System Architecture**

### **3.1 Interfaces**

Sharp exposes two coordinated surfaces:

* A **library and HTTP API** consumed by agent harnesses. Harnesses open episodes, stream traces and intermediate artifacts, submit candidate snapshots, record judge outcomes, and promote outputs through this API.
* A **Git-shaped CLI** for humans and operators: `sharp init`, `clone`, `add`, `commit`, `branch`, `merge`, `pull`, `push`. A dedicated `sharp git` namespace handles Git remote interop: `sharp git clone`, `sharp git pull`, `sharp git push`.

### **3.2 Sharp Server**

The server provides:

* Content-addressed object storage
* Ref and branch management
* Merge execution
* Episode ingestion and querying
* Semantic representation storage and indexing
* Mutable metadata APIs
* Authentication and permissions
* Git import, sync, and lossless export of linear history

CI/CD, code review, and other human-facing automation are external.

---

## **4. Data Model**

The core VCS objects are commits, trees, blobs, and refs. Episodes and other metadata attach to these objects; they do not replace them.

### **4.0 Content-Addressing Hash**

Sharp uses **Git's content-addressing hash**: SHA-1 by default, SHA-256 when the repository is initialized with `objectformat=sha256` (Git's own transition format). This is a deliberate choice for the transition-era thesis (§1): Sharp's object IDs *are* Git's object IDs. A Sharp blob, tree, or commit hashes to the same value Git would compute over the same canonical bytes, byte-for-byte. This is what makes the §2.1 isomorphism claim load-bearing rather than a translation layer — round-trip with a Git remote does not depend on a side-table mapping, and downstream amendments on the Git side return to Sharp with stable identities.

The trade-off is accepted: SHA-1 is slower than BLAKE3 and weaker cryptographically. Sharp inherits Git's mitigations (SHA-1DC collision detection on object intake) and Git's migration path (per-repo `objectformat=sha256`). Hash algorithm is recorded per object via the `algo` column in §4.1 so that mixed-algorithm repositories are supported during the SHA-1 → SHA-256 transition that Git itself is undergoing.

Choosing a Sharp-native hash (BLAKE3 or otherwise) was rejected: any non-Git hash forces an export-time recomputation, a Sharp-id ↔ Git-id mapping table, and an asymmetry on round-trip — none of which is acceptable for a system whose adoption story is "your existing GitHub remote keeps working."

#### Why SHA-1 is the Right Default in 2026

The choice of SHA-1 is calibrated to the actual state of the Git ecosystem, not the cryptographic ideal:

* **`git init` still defaults to SHA-1** (with SHA-1DC collision detection on object intake). SHA-256 has been available since Git 2.29 (October 2020) via `git init --object-format=sha256`, but it remains opt-in.
* **GitHub still defaults to SHA-1 repositories** for the overwhelming majority of new repos created in 2026. The blocker is not Git's SHA-256 implementation — that has been stable for years — but the **SHA-1 ↔ SHA-256 interop layer**, which would let a SHA-256 client push to a SHA-1 server and vice versa. Without that interop, a SHA-256 GitHub repository cannot be cloned by SHA-1-only tooling, which is a non-starter for a public forge.
* **SHA-256 repositories in the wild** are confined mostly to security-conscious internal setups; they are rare on GitHub and similar forges.

Sharp therefore defaults to SHA-1 (matching what new GitHub repos are using) and supports SHA-256 behind the `objectformat=sha256` flag (mirroring Git's own posture). When the ecosystem flips — when Git makes SHA-256 the `git init` default, or when GitHub does — Sharp follows. Until then, defaulting to SHA-256 would buy cryptographic strength at the cost of interop with the exact remotes Sharp exists to interoperate with, which is the wrong trade for the transition era.

This bullet is calibrated to the Git/GitHub state as of early 2026 and should be re-checked against `git --version` defaults and GitHub repository-creation docs as the SHA-256 transition progresses.

### **4.1 Core Objects**

```sql
objects (
  id bytea primary key,
  algo text not null default 'sha1' check (algo in ('sha1','sha256')),
  kind text,
  size bigint,
  data bytea,
  created_at timestamptz
);
```

### **4.2 References**

```sql
refs (
  repo_id uuid,
  name text,
  target bytea,
  primary key (repo_id, name)
);
```

### **4.3 Semantic Representations**

```sql
representations (
  object_id bytea,
  layer text,
  version text,
  data jsonb,
  primary key (object_id, layer, version)
);
```

### **4.4 Commit Metadata**

```sql
commit_metadata (
  repo_id uuid,
  commit_id bytea,
  namespace text,
  key text,
  value jsonb,
  updated_at timestamptz,
  primary key (repo_id, commit_id, namespace, key)
);
```

This enables structured, evolving annotations such as:

```json
{
  "review": { "status": "approved" },
  "analysis": { "type": "refactor" }
}
```

See §5.1 for the agent episode schema.

---

## **5. Agent Episodes**

Agent episodes are a first-class feature of Sharp, attached to the commits they produced. An episode captures the full lifecycle of an automated change attempt:

* prompts (system, developer, user)
* retrieved context
* tool interactions and traces
* intermediate patches
* candidate snapshots
* validation results (tests, type checks, linters)
* judge/selector outcomes
* the snapshot, if any, promoted as output

Episodes are append-only as facts. The spine of the data model remains the VCS substrate: episodes attach to commits, they do not replace them. An episode is anchored to a parent commit (the state it started from) and, on success, to a promoted commit (the state it produced).

### **5.1 Schema**

```sql
episodes (
  id uuid primary key,
  repo_id uuid not null,
  parent_commit bytea not null,
  promoted_commit bytea,
  agent_identity text not null,
  model_id text not null,
  harness_version text not null,
  tool_versions jsonb not null,
  decoding_params jsonb not null,
  status text not null check (status in ('started','completed','failed','abandoned')),
  started_at timestamptz not null,
  finished_at timestamptz
);
```

```sql
episode_artifacts (
  episode_id uuid not null references episodes(id),
  seq integer not null,
  kind text not null check (kind in (
    'prompt','context','tool_call','tool_result',
    'intermediate_patch','validation','judge'
  )),
  content_ref bytea,
  inline jsonb,
  created_at timestamptz not null,
  primary key (episode_id, seq),
  check ((content_ref is null) <> (inline is null))
);
```

```sql
episode_links (
  from_episode uuid not null references episodes(id),
  to_episode uuid not null references episodes(id),
  relation text not null check (relation in (
    'sibling','retry_of','replay_of','superseded_by'
  )),
  created_at timestamptz not null,
  primary key (from_episode, to_episode, relation)
);
```

`episodes` carries the run-level facts: which commit it started from, which commit (if any) it produced, and the full provenance tuple (model id, harness version, tool versions, decoding params) that defines reproducibility.

`episode_artifacts` is an ordered, typed log of everything observed during the run. Each row is either a `content_ref` pointing at a CAS object or a small `inline` jsonb payload — never both. `seq` preserves intra-episode ordering for replay.

`episode_links` records relationships across episodes. `sibling` connects fan-out attempts that ran from the same parent commit; `retry_of` records resumed or re-attempted work; `replay_of` records re-runs against a different model or harness; `superseded_by` lets a later episode mark an earlier one as no longer canonical.

### **5.2 Storage Strategy for Tool Traces**

A naive design that inlines every prompt, retrieved-context document, and tool output as jsonb on the episode row blows up storage by orders of magnitude under high-fan-out harnesses: the same retrieved document or system prompt is referenced across hundreds or thousands of episodes.

Sharp avoids this by treating large artifact payloads as content-addressed objects. `content_ref` points into the same CAS that stores blobs and trees (§4.1); identical retrieved-context blobs across many episodes deduplicate to one object. Only the pointer and per-episode positional metadata (`seq`, `kind`, `created_at`) live in the row. Small structured records — short tool-call argument dicts, judge scores, validation summaries — go in `inline` to avoid a CAS round trip on the hot path.

This is the same trick that makes Git-style storage cheap, applied to episode traces.

### **5.3 Failed Siblings**

Episodes that did not produce a promoted commit (`status` in `failed`/`abandoned`, or `promoted_commit is null`) remain first-class rows. They are queryable, retain their full artifact log, and are linked to their selected sibling via `episode_links` with `relation = 'sibling'` (or `superseded_by` once a winner is chosen).

This is the negative-example corpus. Training and evaluation pipelines that only see the winning commit lose the signal of what was tried and rejected; Sharp keeps that signal queryable by default rather than discarding it at the harness boundary.

### **5.4 Replay**

An episode's recorded prompts, retrieved context, and tool-call boundary are sufficient to re-run it. Replay holds the inputs constant and varies what the operator wants to evaluate: a different `model_id`, a newer `harness_version`, or a new `decoding_params` configuration.

Replays produce **new** episodes, not edits to old ones. The new episode records its own provenance tuple and is linked back to the original via `episode_links.relation = 'replay_of'`. Bulk replay against a corpus of historical episodes is the killer feature for evaluating model and harness upgrades against real production workloads — without it, every model swap is an unmeasured regression risk.

### **5.5 PII and Secrets Handling**

Prompts and tool outputs may contain credentials, customer data, or other sensitive material. Sharp's posture is honest: this is a real risk and Sharp's job is to make handling it **possible and auditable**, not to guarantee perfectly clean data.

Episode artifacts live on the mutable metadata layer (§2.5). Sharp supports redaction policies that scrub original artifact content and replace it with a redacted version, while preserving the episode's structural facts (parent commit, promoted commit, status, timing, links, ordering). Redactions are themselves recorded as audited mutations: who redacted what, when, and under which policy.

Episodes can be flagged as containing secrets and excluded from training-corpus exports by policy (default opt-in for export; see §10).

Defense in depth is recommended: input-side redaction inside the harness, secret-detection scanners at write time, and retention policies on raw traces. Sharp catches what those layers miss; it is not a substitute for them.

### **5.6 Provenance Fields**

To state plainly: model id, harness version, tool versions, decoding parameters, and sampling strategy live on `episodes`, not on commit metadata. The §4.4 `commit_metadata` table is for downstream annotations *about the commit as an artifact* — review status, analysis tags, eval labels, deployment outcomes — which evolve independently of the run that produced the commit.

---

## **6. Semantic Diff and Merge**

In v1, ASTs and other semantic representations are queryable artifacts. **Semantic diff** is a v1 capability: differences can be computed and inspected at AST and symbol level, in addition to textual diffs. Semantic information also **informs** human-style three-way merge as a v1 nice-to-have, surfacing structural context to a human or agent resolving a textual conflict.

**Algorithmic semantic merge** — node-level matching, structure-aware automatic conflict resolution, cross-language normalization — is explicitly future work. The reason is operational: in an autonomous lights-out harness there is no human in the loop to catch a bad merge, and a wrong-merge is a production incident. Until semantic merge can be shown to fail safely under autonomous use, Sharp does not ship it as an automatic resolution strategy.

---

## **7. Git Interoperability**

Git interoperability is a primary feature of Sharp, not a footnote. It exists so that Sharp repositories can be adopted incrementally and never strand their owners.

* **Import**: `sharp git clone <url>` ingests a Git repository into Sharp, preserving the full linear-history object graph.
* **Sync**: `sharp git pull` and `sharp git push` synchronize linear history with a configured Git remote.
* **Export**: any linear history in Sharp is losslessly exportable to a standard Git remote.

The honest caveat: non-linear history shapes produced by Sharp's merge model are not guaranteed to round-trip through Git. Bidirectional sync is supported for linear history; richer shapes are export-on-best-effort and may lose Sharp-specific metadata that has no Git equivalent. Episode metadata, semantic representations, and mutable commit metadata are Sharp-native and do not export to Git.

---

## **8. Benefits for Agentic Development**

Sharp enables:

* a real VCS substrate that agent harnesses can use directly, without bolting Git onto the side
* structured capture of agent runs as first-class data, attached to the commits they produced
* SQL-queryable development history across commits, episodes, and semantic layers
* semantic representations of code changes available for retrieval, evaluation, and review
* training and evaluation datasets drawn directly from production runs

Rather than treating code changes as text diffs glued to ad-hoc logs, Sharp represents them as structured commits with associated intent, traces, and outcomes.

---

## **9. Challenges**

* Toolchain versioning for semantic layers
* Storage overhead for derived representations and full episode traces
* Incremental recomputation of semantic data
* Multi-language normalization
* Episode volume and retention policy under high-fan-out harnesses (v1 partially addresses this via the artifact-as-CAS-pointer dedup strategy in §5.2; retention policy itself remains open)
* Maintaining Git-isomorphic guarantees for linear history as the system evolves

---

## **10. Security and Privacy Considerations**

### **10.1 Data Sensitivity**

Episodes record prompts, retrieved context, and tool I/O. This material is structurally more sensitive than typical VCS history: prompts may include customer queries, retrieved context may include private internal documents, and tool outputs may include API responses carrying credentials or PII. Sharp's threat model assumes episode content can contain anything the harness was exposed to.

### **10.2 Redaction**

Sharp supports auditable redaction on the mutable episode metadata layer; see §5.5 for the mechanism. Original artifact content can be scrubbed and replaced with a redacted version while structural facts (parent commit, status, timing, links) are preserved. Redactions are audited as first-class mutations.

### **10.3 Access Control**

Authentication and per-repo permissions are a server responsibility (§3.2). For v1, episode-level read scopes are required: it must be possible to grant a principal access to commits and refs without granting access to the underlying episode trace. Code review, audit, and CI use cases need the commit graph; they do not need raw prompts and tool outputs.

### **10.4 Training-Corpus Export**

Bulk export of episodes for training or evaluation must filter on sensitivity flags. Default policy is **opt-in** for export, not opt-out: an episode is excluded from corpora unless it has been explicitly cleared. Redacted episodes carry their redaction provenance into the export.

### **10.5 Supply Chain and Forensics**

Recording `tool_versions`, `harness_version`, `model_id`, and `decoding_params` on every episode means Sharp doubles as a forensic record of *what the harness was running when this commit landed*. This is a security feature — incident response on an agent-authored regression can pin the exact tool and model versions involved — not just a provenance nicety.

### **10.6 Out of Scope for v1**

The following are known gaps in v1, called out explicitly rather than implied:

* end-to-end encryption of episode content at rest with customer-held keys
* multi-tenant cryptographic isolation between repos on a shared server
* data-residency controls (region pinning, geo-fenced storage)

These are reasonable v2 work items; they are not promised in v1.

---

## **11. v1 Implementation Plan**

### **11.1 Scope of v1**

v1 ships a working VCS — `objects`, `refs`, `commits`, linear-history support, and the minimalist merge model of §2.6 — on a Postgres-only backend using Git's content-addressing hash (SHA-1, with SHA-256 supported per §4.0); Git import, sync, and lossless linear-history export, which is non-negotiable as the adoption path for the transition era; the episode schema from §5.1 (`episodes`, `episode_artifacts`, `episode_links`) with a working harness-side library that brackets a run; and the minimal semantic layer enumerated in §11.2. v1 explicitly defers cross-language semantic merge, control-flow graphs, multi-language semantic schemas, full Git wire-protocol compatibility, large-file policies, replication, forge integration APIs, and eval-loop tooling.

### **11.2 v1 Surface**

* **Server.** Postgres schema covering `objects` (with the `algo` column from §4.0), `refs`, `commits`, `representations`, `commit_metadata`, `episodes`, `episode_artifacts`, and `episode_links`.
* **HTTP/library API.** Endpoints for object put/get, ref read/update, commit create, episode open / append-artifact / finish, episode query, semantic-representation upsert/query, and Git import/sync/export.
* **CLI.** Git-shaped subset: `sharp init`, `clone`, `add`, `commit`, `branch`, `merge`, `pull`, `push`. Git interop namespace: `sharp git clone`, `sharp git pull`, `sharp git push`. Operator commands: `sharp episode list`, `sharp episode show`, `sharp episode redact`, and `sharp query <sql>` for ad-hoc reads against the unified store.
* **Semantic layer in v1.** File path, language detection, AST hash via Tree-sitter, top-level symbols, function ranges, and basic symbol references. Stored as queryable artifacts only; not consumed by merge.

### **11.3 What Gets Validated**

* **Postgres-as-store cutoff.** v1 acceptance thresholds: commit creation under 50ms p99, checkout of a 10k-file tree under 2s, episode ingest at >100 episodes/sec on a single node. If these are not met, the architecture rethinks the storage layer — most likely moving blobs to a dedicated CAS while keeping metadata in Postgres.
* **Git interop round-trip.** Round-trip 10 representative open-source repositories through `sharp git clone` → `sharp git push` to a fresh remote and bit-compare commit object IDs. Linear history must round-trip exactly.
* **Episode replay.** Take an archived episode, replay it against a different `model_id`, and produce a valid linked replay episode (`episode_links.relation = 'replay_of'`).
* **Storage amplification.** Measure the ratio of episode-artifact storage to source-tree storage on a representative agent-driven workload. Flag if the ratio exceeds 50× and require a dedup analysis before declaring v1 complete.

### **11.4 Phased Delivery**

1. **Phase 1 (Weeks 1–4).** Postgres schema, Git-hash CAS (SHA-1 with SHA-1DC collision detection on intake), object/ref/commit API, and the CLI subset (`init`, `add`, `commit`, `branch`, `merge`, `pull`, `push`) operating against a Sharp server. No episodes, no Git interop, no semantic layer yet.
2. **Phase 2 (Weeks 5–8).** Episode tables and APIs, harness library, redaction APIs, replay primitive, and the operator CLI for episode introspection (`episode list/show/redact`).
3. **Phase 3 (Weeks 9–12).** Git import/sync/export, Tree-sitter semantic representations, and semantic diff. Round-trip validation against the 10-repo corpus from §11.3.

### **11.5 Out of Scope (Recap)**

* Cross-language algorithmic semantic merge and control-flow graphs (§6, §0).
* Full Git wire-protocol compatibility, replication, and forge integration APIs (§0).
* Large-file storage policies and customer-held-key encryption at rest (§10.6).
* Eval-loop tooling and training-pipeline orchestration on top of episodes.

### **11.6 Success Criteria**

* Linear history round-trips losslessly to Git remotes for the 10-repo corpus.
* Postgres-store benchmarks meet the §11.3 thresholds, **or** the design pivots blob storage to an external CAS with a documented migration path.
* A reference agent harness can open, append to, and replay episodes via the library API.
* SQL queries over the unified store produce useful answers. Sample queries that must work end-to-end: *"all episodes that touched file X"*, *"all failed siblings of commit Y"*, *"all episodes using model Z, with success rate broken down by harness version"*.
* Semantic diff is demonstrably useful on real changes — refactors, renames, and signature changes register as structural rather than purely textual deltas.
