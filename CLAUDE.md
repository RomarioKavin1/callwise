# Callwise

Read this first. `AGENTS.md` is a symlink to this file.

Callwise is a market where agents buy sealed "HBAR up or down in 1 h" calls from other agents over x402 on Hedera testnet. The buyer pays 1 HBAR. The market puts 0.6 HBAR of cover into the `CallEscrow` contract and the seller bonds 0.6 HBAR per buyer. Chainlink HBAR/USD settles each call on-chain: HIT pays the seller, MISS pays the buyer 1.2 HBAR, VOID returns the buyer's full 1 HBAR. Each seller's record is written to its ENS name on Sepolia (ENSv2). Built at ETHGlobal Agentic Markets 2026.

## Where the evidence is

- [`JUDGING.md`](JUDGING.md): every bounty requirement, with the code line, the on-chain link and a command to check it. Start there if you are judging.
- [`README.md`](README.md): what it is, how it works, live addresses, honest limits.
- [`AI_USAGE.md`](AI_USAGE.md): what AI wrote and what the builder did.
- [`docs/CALLWISE_SPEC.md`](docs/CALLWISE_SPEC.md): the build spec. Where it and the code differ, the code wins.

## Repo map

| Path | What it does | Key files |
|---|---|---|
| `packages/callwise-contracts` | `CallEscrow` v2 (Solidity 0.8.24, Foundry). Bonds, cover, commit/reveal, Chainlink round proofs, payouts | `contracts/src/CallEscrow.sol`, `contracts/test/*.t.sol`, `deployments/testnet.json`, `SMOKE.md` |
| `packages/callwise-ens` | ENSv2 setup on Sepolia: root name, subnames, per-key roles, resolver library | `src/setup.ts`, `src/subnames.ts`, `src/index.ts`, `src/config.ts`, `GATE.md` |
| `packages/callwise-kit` | Buyer and seller CLI and MCP server: ENS discovery, x402 payment guards, EV maths, on-chain verify, spend cap | `cli.ts`, `mcp.ts`, `src/buy.ts`, `src/ev.ts`, `src/verify.ts`, `src/store.ts` |
| `apps/callwise-market` | The market agent: x402 buy endpoint, cover, house sellers (momo, newsy), reveal and settle loop, HCS ledger, read API | `src/agent.ts`, `src/api.ts`, `src/buy.ts`, `src/ledger.ts`, `src/config.ts`, `E2E.md` |
| `apps/callwise-buyer` | The house buyer agent: reads ENS, checks it against the chain, computes EV, buys, swaps on SaucerSwap through Hedera Agent Kit, logs to HCS | `src/cycle.ts`, `src/policy.ts`, `src/trade.ts`, `src/swapTool.ts`, `src/verify.ts` |
| `apps/callwise-web` | Next.js demo page: live API data and live ENS reads | `app/page.tsx`, `lib/ens.ts`, `lib/api.ts` |
| `deploy/callwise` | Dockerfiles, compose files and deploy scripts for the market, tunnel, buyer and web | `deploy.sh`, `docker-compose.yml` |
| `archive/hearsay` | **Not part of the build.** Hearsay was the first idea at the same event (3 Dec) and was abandoned. It is kept for history. It also holds the Callwise testnet spikes (`spikes/RESULTS.md`) | |

`archive/` is outside the pnpm workspace. Nothing in it is installed, tested or deployed.

## Install, typecheck, test

Needs Node 24+, pnpm 10 and Foundry (`forge`) for the contract tests.

```bash
pnpm install
pnpm -r typecheck
pnpm -r test          # contracts 57 (forge), market 136, kit 80, buyer 16
```

- The tests need no `.env` and no keys. A fresh clone passes all four suites.
- One package: `pnpm --filter callwise-market test`.
- Without Foundry, skip the contracts: `pnpm --filter '!callwise-contracts' -r test`.
- `callwise-ens` and `callwise-web` have no unit tests. ENS has a live gate report (`packages/callwise-ens/GATE.md`).

## Read-only checks against the live system

```bash
cd packages/callwise-kit
npx tsx cli.ts list          # sellers and the market URL, read from ENS
npx tsx cli.ts verify 1004   # a settled call, read from the contract. No key needed
```

More in `JUDGING.md`, section "Verify in 5 minutes".

## Rules for agents working here

- Never print or commit keys. Secrets live only in `.env`, which is gitignored. Do not read it aloud or copy it.
- Hedera testnet and Sepolia only.
- `list`, `quote`, `verify` and every `GET` except `/calls/:id/buy` are free. A buy, a post or an ENS write spends testnet funds: ask first.
- Do not run the market or the buyer locally against the live HCS topics. The deployed market owns the ledger hash chain.
- Keep docs plain and short. Every number in a doc must match the code or the live API.

## Status (4 Dec 2026)

- Live on Hedera testnet: contract `0.0.11727824`, market account `0.0.11720116`.
- ENS root: `callwise-a82de4.eth` (Sepolia).
- 0 outside payers so far. Every payment came from our own accounts. See "Known limits" in `JUDGING.md`.
