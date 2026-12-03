# Product

<!-- impeccable:product-schema 1 -->

> Inferred from the build brief and repository (no interview channel was available). Every fact below comes from the brief or the code; nothing is invented.

## Platform

web

## Stack

Next.js App Router, TypeScript, deployed on Vercel (pinned by the brief).

## Users

ETHGlobal Agentic Markets judges (Hedera "Smartest DeFi Agent", ENS "AI agents with ENSv2") opening a live demo URL on a laptop or phone during judging, plus developers reading the repo. They have minutes, not hours, and they test claims by clicking through to HashScan and Etherscan.

## Product Purpose

Hearsay is a Hedera DeFi agent that treats every input as testimony, never an order. A tool-less LLM reader turns text into typed evidence; a deterministic decider trades only toward the owner's ENS-held band (`hearsay.band`). Agent Kit v4 signs under a router-only, size-capped policy. Every decision is logged to an HCS topic as a hash-chained record. Anyone can take a short-lived ENSv2 brake subname that can only pause the agent. Success: a judge understands the idea in one viewport and verifies it live in under five minutes.

## Positioning

Allowlists stop theft; they don't stop obedience. Hearsay makes "a relayed message has no authority" structural (typed evidence with weight 0) rather than a prompt line.

## Operating Context

Live worker on OCI with a public status/brake API; HCS topic 0.0.11716329 on Hedera testnet; ENS name on Sepolia (ENSv2) read through the Universal Resolver; a live three-agent scene (`POST /scene`, Claude Haiku 5.5; twin tool calls are a dry run, never broadcast) and its 8-case eval (`packages/twins/scene-eval.json`).

## Capabilities and Constraints

- ENS record values must be read live, never hard-coded.
- Testnet USDC counted at $1; testnet pool prices are fake, so the wallet is priced with mainnet Chainlink; the buy leg is disabled.
- Brake: ≤2-minute subname, pause only, with cooldown.

## Evidence on Hand

`packages/reader/eval-results.json` (12-case reader eval), the live HCS chain, the live `/status` API, the live scene eval (`packages/twins/scene-eval.json`, served at `/scene/eval`). No users, testimonials or metrics beyond these exist; none may be fabricated.

## Product Principles

1. Prove, don't claim: every claim links to a chain explorer.
2. Recorded and live are always labelled as such.
3. Honest limits are shown, not hidden.
