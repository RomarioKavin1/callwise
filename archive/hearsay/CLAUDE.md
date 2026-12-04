# Hearsay

A Hedera DeFi agent that treats every input as testimony, never an order. A tool-less LLM reader turns text into typed evidence. A deterministic decider trades only toward the owner's ENS-held band (`hearsay.band`). Agent Kit v4 signs under a custom router-only, size-capped policy. Every decision is logged to HCS. ENSv2 brake subnames (≤120 s, no roles) can only pause it.

## Target bounties (exact requirements)
- **Hedera · Smartest DeFi Agent:**
  - The AI agent decides on and executes ≥1 DeFi action on Hedera testnet or mainnet.
  - Public repo, with a README explaining how it decides.
  - Video ≤5 min showing a decision and the action.
  - Extra points: live data (oracle), guardrails, an HCS audit trail, multiple agents.
- **ENS · Best Integration of AI Agents with ENSv2:**
  - ENS clearly improves agent identity or discoverability.
  - Names are registered on Sepolia and resolve. No hard-coded values.
  - **A live demo URL is required.**
  - Enhanced Access Control delegation is a listed idea.
- **ETHGlobal Classic track:**
  - All code is written after Thu 3 Dec 22:30 IST.
  - Disclose AI use in `AI_USAGE.md`. Commit often.

## Stack
- pnpm monorepo, TypeScript, Node 24. Packages:
  - `packages/hearsay-guard`: the policy, decider, HCS record and brake verifier.
  - `packages/ens`: ENSv2 scripts and reads.
  - `apps/worker`: the 5-minute cycle.
  - `apps/web`: Next.js.
- `@hashgraph/hedera-agent-kit@4.2.0`, `@hiero-ledger/sdk`, `ethers@6`.

## Rules
- Never print or commit keys. Secrets live only in `.env`.
- Pre-event research findings are in the vault note "Pre-hack Validation - 2026-12-03". Use them as **facts** (ids, gotchas). Code from `_research/` is **not** copied here.

Notes live in `Hackathons/2026-12 December/Agentic Markets 2026/Agentic Markets 2026.md` (Obsidian vault).

## Deployment (OCI_ARM_1)
- The worker runs in Docker under `~/hearsay` on host `OCI_ARM_1`. See `deploy/README.md`. Deploy with `deploy/deploy.sh`.
- **The host's `~/hearsay/data/.state.json` is the live HCS hash chain.** Don't run `cycle`, `e2e3` or `gate1` locally against topic `0.0.11716329` while the host worker runs, or the chain forks. For local experiments, stop the container first and copy its state back, or use a separate topic (`HCS_TOPIC_ID=` empty plus a temp `HEARSAY_DATA_DIR`).
