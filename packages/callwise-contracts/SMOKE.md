# CallEscrow v2 live smoke test (Hedera testnet)

Run 2026-12-04T12:05:51.747Z by `scripts/smoke.ts` (two stages, 30 min apart). Contract [`0.0.11727824`](https://hashscan.io/testnet/contract/0.0.11727824) (`0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941`), [deploy tx](https://hashscan.io/testnet/transaction/1796383943.040556104), listing fee 0.1 HBAR, min bond 0.6 HBAR, market `0x01952D37239FE529306Dd686F3759CEf60c59C8E`. The v1 run is in [SMOKE-v1.md](SMOKE-v1.md).

Call **#1000** (`nextCallId()` was 1000 before the post: v2 ids start at 1000): seller momo `0xC7911d8d690048baC1ada654cA782a0DbeeDf6fF`, horizon 1800 s, cover 0.6 HBAR, bond 0.6 HBAR per buyer, maxBuyers 1, sealed direction **DOWN**.

| Step | Result | Gas used / limit | Fee (HBAR) | Tx |
|---|---|---|---|---|
| postCall (momo, 0.6 bond x1 + 0.1 fee = 0.7 HBAR, horizon 30 min) | SUCCESS | 227437 / 253957 | 0.4026 | [1796384102.044930641](https://hashscan.io/testnet/transaction/1796384102.044930641) |
| cover (market, for CW_BUYER_EVM, 0.6 HBAR) | SUCCESS | 100055 / 112697 | 0.1771 | [1796384110.722360976](https://hashscan.io/testnet/transaction/1796384110.722360976) |
| REJECT reveal before expiry (right direction and salt) | REVERTED `NotYet()` | 29171 / 60000 | 0.0537 | [1796384118.273062351](https://hashscan.io/testnet/transaction/1796384118.273062351) |
| REJECT reveal before expiry by another account holding the salt | REVERTED `NotYet()` | 29171 / 60000 | 0.0537 | [1796384126.459530293](https://hashscan.io/testnet/transaction/1796384126.459530293) |
| REJECT settle before expiry | REVERTED `NotYet()` | 29101 / 60000 | 0.0536 | [1796384134.570864663](https://hashscan.io/testnet/transaction/1796384134.570864663) |
| REJECT postCall with a 60 s horizon | REVERTED `BadValue()` | 23960 / 80000 | 0.0445 | [1796384143.182247804](https://hashscan.io/testnet/transaction/1796384143.182247804) |
| REJECT postCall with a 1-tinybar bond | REVERTED `BadValue()` | 23930 / 80000 | 0.0444 | [1796384150.699380104](https://hashscan.io/testnet/transaction/1796384150.699380104) |
| REJECT cover from a non-market account (buyer direct) | REVERTED `NotMarket()` | 22430 / 60000 | 0.0418 | [1796384159.230067104](https://hashscan.io/testnet/transaction/1796384159.230067104) |
| reveal after expiry (DOWN) | SUCCESS | 38499 / 100000 | 0.0681 | [1796385927.932910041](https://hashscan.io/testnet/transaction/1796385927.932910041) |
| REJECT settle with a wrong end round | REVERTED `NotLastRoundBeforeExpiry(1726843330)` | 62472 / 200000 | 0.1127 | [1796385936.348645957](https://hashscan.io/testnet/transaction/1796385936.348645957) |
| settle (start and end rounds proven on-chain) | SUCCESS | 162454 / 373645 | 0.2875 | [1796385944.235119171](https://hashscan.io/testnet/transaction/1796385944.235119171) |

## Outcome: **VOID**

- Posted at 1796384101, expiry 1796385901. Settled with `settle(1000, 0, 18446744073709599372)`: the round in force at expiry (updatedAt 1796381965) is not after postedAt (1796384101), so no round landed during the call.
- Start: round - (none: no round during the call).
- End: round `18446744073709599372` (phase 1, round 47756), price 0.04804179 USD.
- Payouts (events of the settle tx, tinybar inside the EVM):
  - Paid buyer `0x8D7d87a9604F7fA02cFA8E71ECde05b3327C1bba`: 0.6 HBAR
  - Paid momo `0xC7911d8d690048baC1ada654cA782a0DbeeDf6fF`: 0.6 HBAR
- momo sellerStats on v2: posted 1, hits 0, misses 0, voids 1, unrevealed 0, earned 0, slashed 0 HBAR.
- Market fees accrued in the contract: 0.1 HBAR.

## Balance changes (HBAR, includes all fees)

- momo: -1.15673248
- market: 0.130082
- buyer: 1.0594504
- These accounts are also used by the live v1 market and buyer, which kept running during the 30 min, so the balance changes above include their activity. The payouts of this call are the `Paid` events listed above.
- Total tx fees in this run: 1.3397 HBAR. Reverted txs are charged too (at least 80 % of their gas limit).

## Notes

- The rejected paths are real reverted transactions on chain (decoded from the mirror node's `error_message`), not `eth_call` simulations.
- `reveal` before expiry reverts `NotYet()` even with the right direction and salt, for the seller and for anyone else holding the salt.
- The start price is not known at posting: `getCall` shows `startRound = 0` until settlement, where the first round after `postedAt` is proven.
- HIT, MISS, VOID, MISS-by-no-reveal, the round proofs, phase boundaries and the audit's attacks are covered with exact amounts in `contracts/test` (57 Foundry tests).
