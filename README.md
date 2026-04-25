# sharp
Semantically-Aware Version Control System for Agentic Software Development

# **Sharp: A Database-Native, Semantically-Aware Version Control System for Agentic Software Development**

## **Abstract**

We present **Sharp**, a database-native version control system that preserves the core structural model of Git while extending it with rich, queryable metadata and semantic awareness. Sharp stores all repository data—objects, commit graphs, branches, and associated metadata—directly in PostgreSQL, enabling a unified foundation for version control and analysis.

Sharp maintains a Git-isomorphic commit structure, allowing repositories with linear history to be exported to standard Git remotes without loss of canonical source information. This interoperability is intentionally minimal and primarily serves migration and backup use cases. Beyond traditional text-based versioning, Sharp introduces multi-layer representations of code, including abstract syntax trees (ASTs) and language-server-derived semantics, enabling structure-aware diffs and merges.

Sharp generalizes commit metadata through a mutable, database-backed model and introduces the concept of **agent episodes**, capturing the full context of automated changes, including prompts, tool interactions, and validation outcomes. Together, these features reposition version control as a structured dataset for understanding and evolving software, particularly in agent-driven development workflows.

---

## **1. Introduction**

Version control systems have historically treated code as unstructured text. While this model has enabled scalable collaboration, it limits the ability to reason about program structure, intent, and behavior. At the same time, modern development increasingly involves automated agents that generate, modify, and validate code.

Sharp is designed to bridge this gap. It retains the proven properties of Git—immutability, content-addressing, and branching—while introducing a database-native architecture and semantic representations of code. The result is a system that not only tracks changes but also captures the *meaning* and *context* of those changes.

---

## **2. Design Principles**

### **2.1 Git-Isomorphic Core**

Sharp adopts a commit structure isomorphic to Git:

```text
blob → tree → commit → ref
```

This allows Sharp repositories with linear history to be exported to Git without loss of source-level information.

### **2.2 Database-Native Architecture**

All repository data is stored in PostgreSQL:

* Objects (blobs, trees, commits)
* Branches and refs
* Metadata and semantic layers

This eliminates the split between filesystem repositories and application databases.

### **2.3 Semantic Awareness**

Sharp augments source code with derived representations:

* ASTs
* Symbol tables
* Language server outputs
* Optional control-flow graphs

These enable structure-aware operations beyond text diffs.

### **2.4 Separation of Immutable and Mutable Data**

Sharp distinguishes:

* **Immutable history**: commits and source trees
* **Mutable metadata**: annotations, agent data, analysis results

This enables continuous enrichment without rewriting history.

---

## **3. System Architecture**

### **3.1 Sharp Client**

The client provides the developer interface:

```bash
sharp init
sharp clone
sharp add
sharp commit
sharp branch
sharp merge
sharp pull
sharp push
```

Merging is performed by Sharp, not delegated to Git.

Git interoperability is provided via a separate namespace:

```bash
sharp git clone <git-url>
sharp git pull <git-url>
sharp git push <git-url>
```

### **3.2 Sharp Server**

The server provides:

* Object storage
* Commit graph management
* Ref updates
* Metadata APIs
* Authentication and permissions

The server is intentionally scoped to version control and metadata. CI/CD and other automation systems are external.

---

## **4. Data Model**

### **4.1 Core Objects**

```sql
objects (
  id bytea primary key,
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

---

## **5. Metadata Model**

Sharp introduces a mutable metadata layer:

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
  "agent": { "model": "opus4.6" },
  "review": { "status": "approved" },
  "analysis": { "type": "refactor" }
}
```

---

## **6. Semantic Diff and Merge**

Sharp computes diffs at multiple levels:

```text
text diff
AST diff
semantic diff
```

Merging is based on three-way merge but may leverage semantic information:

* node-level matching
* rename detection
* structure-aware conflict resolution

Only one merge model is supported; Sharp does not implement rebasing or fast-forward variants.

---

## **7. Git Interoperability**

Sharp supports minimal Git interoperability:

* Import via `sharp git clone`
* Synchronization via `sharp git pull` and `sharp git push`

Sharp repositories with linear history can be exported as valid Git repositories. Additional metadata is not required for Git compatibility and is not embedded in the canonical commit objects.

Git compatibility is therefore a projection layer rather than a primary execution model.

---

## **8. Agent Episodes**

Sharp introduces **agent episodes** as a first-class abstraction capturing the full lifecycle of automated changes.

An agent episode includes:

* prompts (system, developer, user)
* retrieved context
* tool interactions
* intermediate patches
* final commit(s)
* validation results
* review outcomes
* deployment outcomes

This structure enables high-quality training data for code-generation and transformation models.

---

## **9. Benefits for Agentic Development**

Sharp enables:

* structured training data from real workflows
* semantic understanding of code changes
* improved multi-agent merge behavior
* queryable development history
* closed-loop learning from deployment outcomes

Rather than treating code changes as text diffs, Sharp represents them as structured transformations with associated intent and outcomes.

---

## **10. Challenges**

* Toolchain versioning for semantic layers
* Storage overhead for derived representations
* Incremental recomputation of semantic data
* Multi-language normalization

---

## **11. Conclusion**

Sharp extends version control beyond text-based history into a structured, semantically rich system. By combining a Git-isomorphic core with database-native storage and agent-aware metadata, it enables new workflows for both human and automated development. Git interoperability ensures practical adoption, while the internal model supports a broader vision of software evolution as structured data.

## **12. Research Plan**

Sharp is currently a design hypothesis. Several assumptions require validation before the architecture can be considered practical.

### **12.1 Unknowns**

The most important unknown is whether PostgreSQL can serve as the primary repository store with acceptable performance across realistic workloads. Sharp must test object insertion, checkout speed, branch traversal, clone/pull behavior, metadata queries, and repository growth over time.

A second unknown is the actual value of semantic metadata. ASTs, language-server outputs, and control-flow graphs may improve merging and agent training, but the system must measure whether these benefits justify the storage and compute cost.

A third unknown is the right boundary for Git interoperability. Sharp aims to support Git import/export and linear-branch backup, but full Git compatibility is explicitly out of scope.

### **12.2 What Needs Testing**

Sharp should begin with benchmark repositories of different sizes:

```text
small library
medium web app
large monorepo subset
documentation-heavy repo
agent-generated repo
```

Core tests:

```text
commit creation latency
checkout latency
push/pull throughput
storage amplification
metadata query performance
semantic index recomputation cost
merge conflict reduction rate
Git export correctness
```

For agentic workflows, Sharp should test whether stored agent episodes improve:

```text
future patch quality
retrieval quality
review accuracy
bug-fix success rate
training-data usefulness
```

### **12.3 What Can Be Simplified**

The first implementation should avoid overbuilding.

Initial simplifications:

```text
single PostgreSQL backend
linear history first
one merge model only
source files before binaries
AST layer before CFG
Tree-sitter before full compiler integration
metadata upserts before complex provenance graphs
Git import/export before Git protocol compatibility
```

The first semantic layer can be limited to:

```text
file path
language
AST hash
top-level symbols
function ranges
basic symbol references
```

This is enough to evaluate whether semantic version control is useful.

### **12.4 What Needs Expansion Later**

If the core model works, Sharp should expand into:

```text
multi-branch histories
semantic merge strategies
richer agent episode schemas
large-file policies
document indexing
multi-language semantic schemas
metadata replication
forge integration APIs
access control and audit trails
```

For model training, the agent episode model should eventually capture:

```text
full prompts
retrieved context
tool traces
failed attempts
test outcomes
review comments
deployment outcomes
human corrections
```

### **12.5 Success Criteria**

Sharp should be considered promising if it can demonstrate:

```text
Git-isomorphic export for linear history
acceptable performance on source-code repositories
useful metadata queries directly in PostgreSQL
semantic merge improvements on real conflicts
agent episodes that improve post-hoc training or evaluation
```

The research goal is not to immediately replace Git. It is to determine whether a database-native, semantically enriched VCS provides enough leverage for agentic development to justify a new system.
