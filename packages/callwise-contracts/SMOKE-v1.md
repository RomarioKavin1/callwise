# CallEscrow live smoke test (Hedera testnet)

Run 2026-12-03T23:07:57.129Z by `scripts/smoke.ts`. Contract [`0.0.11720179`](https://hashscan.io/testnet/contract/0.0.11720179) (`0x62d62c85678A7538A1ed234967983c344238538F`), listing fee 0.1 HBAR, market `0x01952D37239FE529306Dd686F3759CEf60c59C8E`.

Call #0: seller momo `0xC7911d8d690048baC1ada654cA782a0DbeeDf6fF`, horizon 120 s, cover 0.8 HBAR, bond 0.8 HBAR per buyer, maxBuyers 2, sealed direction **DOWN**.

| Step | Result | Gas used / limit | Fee (HBAR) | Tx |
|---|---|---|---|---|
| postCall (momo, 0.8 bond x2 + 0.1 fee = 1.7 HBAR) | SUCCESS | 290667 / 335366 | 0.4854 | [1796339131.984833167](https://hashscan.io/testnet/transaction/1796339131.984833167) |
| cover (market, for CW_BUYER_EVM, 0.8 HBAR) | SUCCESS | 99856 / 112488 | 0.1668 | [1796339140.804672441](https://hashscan.io/testnet/transaction/1796339140.804672441) |
| REJECT settleAtLatest before expiry | REVERTED `NotYet()` | 28218 / 60000 | 0.0491 | [1796339148.021742104](https://hashscan.io/testnet/transaction/1796339148.021742104) |
| REJECT cover from a non-market account (buyer direct) | REVERTED `NotMarket()` | 22370 / 60000 | 0.0393 | [1796339155.218502104](https://hashscan.io/testnet/transaction/1796339155.218502104) |
| REJECT reveal with a wrong salt | REVERTED `BadReveal()` | 33637 / 60000 | 0.0581 | [1796339162.422753104](https://hashscan.io/testnet/transaction/1796339162.422753104) |
| reveal (DOWN) | SUCCESS | 38134 / 43876 | 0.0637 | [1796339169.982659306](https://hashscan.io/testnet/transaction/1796339169.982659306) |
| settleAtLatest | SUCCESS | 152072 / 174900 | 0.2540 | [1796339268.738497104](https://hashscan.io/testnet/transaction/1796339268.738497104) |

## Outcome: **VOID**

- Start: round `18446744073709599334`, price 0.05046467 USD.
- End: round `18446744073709599334`, price 0.05046467 USD, via settleAtLatest (no Chainlink round since expiry: the latest round is the price in force).
- Payouts (Paid events, tinybar inside the EVM):
  - Paid buyer `0x8D7d87a9604F7fA02cFA8E71ECde05b3327C1bba`: 0.8 HBAR
  - Paid momo `0xC7911d8d690048baC1ada654cA782a0DbeeDf6fF`: 1.6 HBAR
- momo sellerStats: posted 1, hits 0, misses 0, voids 1, unrevealed 0, earned 0, slashed 0 HBAR.
- Market fees accrued in the contract: 0.1 HBAR.

## Balance changes (HBAR, includes all fees)

- momo: -1.00635576
- market: -0.96675952
- buyer: 0.7626421
- Total tx fees in this run: 1.1164 HBAR. Reverted txs are charged too (at least 80 % of their gas limit).

## Notes

- VOID is expected on a 120 s horizon: the testnet HBAR/USD feed only prints a new round on a 0.5 % move or its heartbeat, so with no round between posting and expiry the end price is the start price. The same will happen on many 1 h calls. VOID, HIT, MISS and MISS-by-no-reveal payouts are all covered with exact amounts in `contracts/test/CallEscrow.t.sol` (33 tests).
- The three rejected paths above are real reverted transactions on chain (decoded from the mirror node's `error_message`), not `eth_call` simulations.
- The buyer's +0.76 HBAR is its 0.8 HBAR cover refunded on VOID, minus the fee of its own rejected direct `cover` attempt. The market's 0.8 cover is not returned to the market: in production the buyer paid the market 1 HBAR by x402 first.
