# AI usage disclosure

Built with Claude Code (Anthropic) as a pair programmer. Each commit message notes AI assistance. The sections below are filled in as work lands.

## Pre-event research (not in this repo)
Before hacking opened, throwaway spikes checked feasibility. They covered:
- Agent Kit v4 policy hooks
- SaucerSwap testnet ids
- ENSv2 Sepolia contract APIs
- Chainlink on Hedera
- prompt-injection relay tests

No code from those spikes is in this repo. Their findings (contract ids, gotchas) were used as reference. Everything here was written after Thu 3 Dec 2026 22:30 IST.

## Files and parts that were AI-assisted
| Path | What AI did | What I did |
|---|---|---|
| `packages/ens/abi/*.json` | Fetched public ABIs from Sourcify for the live Sepolia ENSv2 deployments (UR ABI is a hand-written minimal `resolve`/`findResolver` fragment, since Sourcify only has the UR proxy) | Chose the contracts and approved |
| `packages/ens/src/{env,config,state}.ts` | Wrote the .env loader/line editor (never prints keys), Sepolia addresses, ENSv2 role bitmaps, setup state and published text records | Set the requirements and record contents |
| `packages/ens/src/setup.ts` | Wrote the idempotent Sepolia setup: key generation + funding, VerifiableFactory proxies, commit–reveal registration, brake subregistry, page-key registrar role, judge per-key `grantSetterRoles` | Specified the design; approved spending Sepolia ETH from the owner key |
| `packages/ens/src/read.ts`, `src/brake.ts` | Wrote UR reads, strict band parsing, `takeBrake`, the `verifyBrake` rule (findOwner, 0 < ttl ≤ 135 s, no roles, replay) and `ensBandSource` | Defined the rule from pre-event research findings |
| `packages/ens/src/gate2.ts`, `test/*.test.ts` | Wrote the live Sepolia Gate 2 proof and offline unit tests | Reviewed the results |
