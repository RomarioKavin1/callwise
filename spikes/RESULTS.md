# Callwise spikes: Hedera testnet results (2026-12-04)

Three throwaway spikes to de-risk the Callwise build. Every claim below comes from a real testnet transaction.
State such as addresses, salts and the spike buyer key lives in `spikes/.state/`, which is gitignored.

Run them with `pnpm --filter spikes <script>`:
- `build:contracts`
- `setup-buyer`
- `escrow deploy|open|settleA|settleB`
- `x402 [operator|contract] [usdc|hbar]`
- `hcs`

| Spike | Result |
|---|---|
| 1. CallEscrow + Chainlink on Hedera | **PASS** (the full cycle; A settled on the no-update path, B on the first round after expiry) |
| 2. x402 on `hedera:testnet` (Blocky402) | **PASS** (USDC 0.0.5449 and HBAR; payTo = contract works but the contract can't see the payer) |
| 3. HCS commit/reveal | **PASS** |

Accounts:
- Operator / seller: `0.0.10513939`.
- Spike buyer: [`0.0.11719961`](https://hashscan.io/testnet/account/0.0.11719961), ECDSA with an EVM alias. It was funded with 20 HBAR and 5 USDC, and 0.0.5449 was associated explicitly.
  - [create](https://hashscan.io/testnet/transaction/1796337601.881410487)
  - [associate](https://hashscan.io/testnet/transaction/1796337603.978518104)
  - [USDC funding](https://hashscan.io/testnet/transaction/1796337606.124923542)

---

## Spike 1: CallEscrow reading Chainlink HBAR/USD

Contract: `spikes/contracts/src/CallEscrow.sol`, built with solc 0.8.24, `evm_version = paris`, optimizer on.
- Address: [`0xbF191827eaE13f53d02Fd74b9Fcda45D28baE5e8`](https://hashscan.io/testnet/contract/0.0.11719969), which is `0.0.11719969`.
- Deployed with ethers through hashio using the operator ECDSA key. [Deploy tx](https://hashscan.io/testnet/transaction/1796337659.127449717).
- Feed: the Chainlink HBAR/USD proxy `0x59bC…2B4a`, 8 dp, phase 1, aggregator `0xd4DC…CCAa`.

Design:
- `post(commitHash, expiry, bondWei)` requires `msg.value == bondWei` and records the start price and round from `latestRoundData`.
- `buy(callId)` holds the buyer's payment.
- `reveal(up, thresholdBps, salt)` checks `keccak256(abi.encode(up, bps, salt))`.
- `settle(callId, roundId)` requires both of these:
  - `getRoundData(roundId).updatedAt >= expiry`
  - `getRoundData(roundId-1).updatedAt < expiry`
- `settleAtLatest(callId)` covers the case where the feed hasn't updated since expiry. It uses the latest round (the price in force at expiry), and only while `latest.updatedAt < expiry`.
- Payout:
  - Seller right: the seller gets the bond plus the payment.
  - Seller wrong: the buyer gets the payment plus the bond.

### Cycle (call A: up 50 bps, settled on the no-update path)
| Step | Tx | Gas used / limit | Fee (HBAR) |
|---|---|---|---|
| deploy | [1796337659.127449717](https://hashscan.io/testnet/transaction/1796337659.127449717) | 1,088,680 | 1.840 |
| post A (1 HBAR bond) | [1796337674.603185786](https://hashscan.io/testnet/transaction/1796337674.603185786) | 199,066 / 224,196 | 0.336 |
| buy A (2 HBAR, from the buyer) | [1796337683.183040881](https://hashscan.io/testnet/transaction/1796337683.183040881) | 72,082 / 79,513 | 0.122 |
| reveal A | [1796337691.804686640](https://hashscan.io/testnet/transaction/1796337691.804686640) | 34,041 / 37,661 | 0.058 |
| settleAtLatest A | [1796337831.079311104](https://hashscan.io/testnet/transaction/1796337831.079311104) | 113,614 / 126,927 | 0.192 |

Call A outcome:
- Start price = end price = 5078547 (round `18446744073709599333`, which is phase 1, aggregator round 47717). The feed did not move.
- Result: `Settled(0, …, sellerWon=false, paidTo=buyer, 300000000)`. The buyer got 3 HBAR back (payment plus bond).

Reverts checked (eth_call):
- A wrong salt gives `BadCommit()`.
- A double settle gives `BadState()`.
- Before the feed updated, `settle(B, latestRound)` gave `RoundTooEarly(1796337654)`, which is correct.

### Call B: settled on the first round after expiry
Call B: down, 50 bps, same expiry `1796337822`.
- [post](https://hashscan.io/testnet/transaction/1796337700.279267282): 0.308 HBAR.
- [buy](https://hashscan.io/testnet/transaction/1796337709.519431104): 0.122 HBAR.
- [reveal](https://hashscan.io/testnet/transaction/1796337717.738471104): 0.058 HBAR.

The feed did not update until about **17 min after expiry** (`updatedAt 1796338853`). Until then, `settle(B, latest)` reverted `RoundTooEarly(1796337654)` on every poll.

After the update, the off-chain helper walked back from `latestRoundData` and found the first round with `updatedAt >= expiry`: `18446744073709599334`. Then it simulated the wrong paths:
- `settleAtLatest(B)` gives `FeedUpdatedAfterExpiry(1796338853)`. The no-update path closes correctly once a round exists.
- `settle(B, first + 1)` gives `RoundTooEarly(0)`. **A future round id does not revert on this proxy. It returns `updatedAt = 0`.** The contract is safe only because it checks `updatedAt >= expiry`.
- `settle(B, first - 1)` gives `RoundTooEarly(1796337654)`.

The real settle went through:
- `settle(B, 18446744073709599334)`: [1796338916.661582104](https://hashscan.io/testnet/transaction/1796338916.661582104), gas 117,777 / 131,296, 0.197 HBAR.
- End price 5046467 against start 5078547 is −0.63 %, so the down-50-bps call was right.
- Result: `Settled(1, …, sellerWon=true, paidTo=seller, 300000000)`.

### Units: weibar vs tinybar (verified)
- At the JSON-RPC layer, `value` is in **weibar (1e18 per HBAR)**. In the EVM, `msg.value` is in **tinybars (1e8 per HBAR)**. The relay divides by 1e10.
  - Sending `value = 1e18` with `bondWei = 1e8` passes.
  - Sending `value = 1e18` with `bondWei = 1e18` reverts `BadValue()`.
  - The stored `bond` was `100000000`.
- `eth_getBalance(contract)` returns weibar (`6000000000000000000` for 6 HBAR). The mirror node `balance` returns tinybars (`600000000`).
- A sub-tinybar `value` (`1e18 + 1`) did **not** revert in `eth_call`; it was silently truncated. Never rely on sub-tinybar precision.
- Gas price quoted by hashio: `1.77e12` weibar/gas, which is 177 tinybar/gas. Hedera charges at least 80 % of the gas limit, so don't pad `gasLimit` much.

### Gotchas
- **`getRoundData` on a future round id returns zeros instead of reverting.** Always check `updatedAt != 0` and `updatedAt >= expiry`.
- **Phase-encoded round IDs work.** `getRoundData(latest - k)` returns history (checked 6 rounds back). The `roundId - 1` "first round" proof fails only on aggregator round 1 of a new phase. Production should fall back to `settleAtLatest`, or to a phase-aware previous id.
- **The testnet feed is irregular.**
  - Updates came 2–3 min apart at times and about 50 min apart at others.
  - The 0.5 % deviation and 24 h heartbeat mean a short-expiry call often has no round after expiry for a long time.
  - So `settleAtLatest` (no update since expiry, so the latest round is the price in force at expiry) is the normal path, not an edge case.
- **The hashio `eth_call` block timestamp lags wall-clock time.** A static `settle` a few seconds after expiry returned `NotYet()`. Wait about 10 s past expiry before simulating.
- **Stack too deep with a public getter for a 14-field struct.** Make the array private and expose `getCall()` returning `Call memory`.
- Contracts deployed through JSON-RPC get `max_automatic_token_associations = -1` (unlimited). See Spike 2.
- Testnet fees are not trivial at about $0.05/HBAR:
  - account create ≈ 0.99 HBAR
  - token associate ≈ 1.0 HBAR
  - contract deploy ≈ 1.84 HBAR
  - each escrow call ≈ 0.06–0.34 HBAR

---

## Spike 2: x402 on `hedera:testnet`

Code: `spikes/src/x402.ts`.
- Server side: Express 5 + `paymentMiddleware` from `@x402/express`, `x402ResourceServer` + `HTTPFacilitatorClient`, the Blocky402 facilitator (`https://api.testnet.blocky402.com`) and the `ExactHederaScheme` server.
- Client side: `wrapFetchWithPayment` from `@x402/fetch` with `createClientHederaSigner` and the `ExactHederaScheme` client.
- Package version: `@x402/*` 2.33.0.
- `GET /call` costs 0.1 USDC (`0.0.5449`, amount `100000`).

| Case | payTo | Result | Settle tx (fee paid by `0.0.7162784`) | Facilitator fee |
|---|---|---|---|---|
| USDC → operator | 0.0.10513939 | **402 → paid 200 in 1.7 s**, buyer −100000, payTo +100000 | [1796338025.002349028](https://hashscan.io/testnet/transaction/1796338025.002349028) | 0.022 HBAR |
| (first run, same flow) | 0.0.10513939 | paid 200 | [1796337920.164839337](https://hashscan.io/testnet/transaction/1796337920.164839337) | 0.022 HBAR |
| USDC → CallEscrow | 0.0.11719969 | **paid 200**, the contract was auto-associated with 0.0.5449 by this transfer | [1796338034.422270104](https://hashscan.io/testnet/transaction/1796338034.422270104) | 1.015 HBAR (includes auto-association) |
| HBAR → CallEscrow (0.1 HBAR) | 0.0.11719969 | **paid 200**, +10000000 tinybar | [1796338047.262390600](https://hashscan.io/testnet/transaction/1796338047.262390600) | 0.004 HBAR |

### payTo = contract, answered plainly
- **Does it work?** Yes, for both HBAR and USDC. x402 on Hedera settles as a plain HAPI `CRYPTOTRANSFER` signed by the buyer, with the fee paid by the facilitator.
- **Does the contract need token association?** Not when it was deployed through JSON-RPC. Those contracts have unlimited auto-association (`-1`), so the first USDC transfer associated it automatically. The facilitator paid about 1 HBAR more for that first transfer.
  - A contract created through HAPI with `maxAutomaticTokenAssociations = 0` would need `associate()`. The contract has an HTS `0x167` `associateToken` helper for that; it was not exercised.
- **Can the contract tell who paid?** **No.** A HAPI crypto transfer runs no EVM code:
  - `receive()` did not fire (0 contract logs at the payment's consensus timestamp).
  - The contract only sees its balance go up, with no payer, no call id and no memo (the facilitator sends an empty memo).
  - The payer is known only off-chain: from the facilitator's `PAYMENT-RESPONSE` (`payer`, `transaction`) or the mirror node.
  - Funds sent this way are also invisible to the escrow's own accounting. In this spike, 0.1 HBAR and 0.1 USDC are stranded in the contract.

### Gotchas
- **`0.0.5449` is not the SDK's default testnet USDC.** `@x402/hedera` defaults to `0.0.429274`, so the x402 client rejects 0.0.5449 under its default `spendControls`. Fix: `spendControls.allowedAssets: [{ network, asset: "0.0.5449", maxAmountPerPayment }]`.
- **v2 sends the payment requirements in the `PAYMENT-REQUIRED` header** (base64 JSON). The 402 body has no `accepts`. Decode the header with `decodePaymentRequiredHeader`.
- **Mirror lag after settle can exceed 60 s.**
  - The facilitator returns `transaction` as `0.0.7162784@<validStart>`, and the HTTP 200 comes back in about 2 s.
  - The mirror node `/transactions/<id>` returned 404 for more than 60 s on the first run.
  - Poll for up to about 4 minutes, or trust the facilitator response and reconcile later.
- The buyer pays no HBAR fee. `0.0.7162784` is the fee payer, so the buyer needs only the token, plus association for HTS.
- The facilitator also lists `assetTransferMethods: ["cryptoTransfer", "transferExecutor"]` with executor contracts. This spike did not test it.
  - `transferExecutor` is a contract-call path, so a payment might be able to reach contract code.
  - Worth a 30-minute follow-up spike if on-chain payer attribution is needed.

---

## Spike 3: HCS commit/reveal

Code: `spikes/src/hcs.ts`.
- New topic [`0.0.11719991`](https://hashscan.io/testnet/topic/0.0.11719991), memo `callwise-spike`, submit key = operator. The script refuses to write to `HCS_TOPIC_ID`.
- The topic was created for 0.397 HBAR.

| Message | Seq | Consensus timestamp | Tx | Fee |
|---|---|---|---|---|
| commit `{type:"commit", commit: sha256(callJson + salt)}` | 1 | 1796337870.382388524 | [link](https://hashscan.io/testnet/transaction/1796337870.382388524) | 0.0034 HBAR |
| reveal `{type:"reveal", commitSeq:1, call, salt}` | 2 | 1796337875.104699853 | [link](https://hashscan.io/testnet/transaction/1796337875.104699853) | 0.0048 HBAR |

Read back from the mirror node:
- Both messages were byte-exact.
- `sha256(call + salt)` was recomputed from the reveal and equals the commit.
- The commit consensus time is earlier than the reveal's (4.7 s apart). **Verified: true.**

### Gotchas
- HCS gives a public, ordered, timestamped commitment for about 0.003 HBAR, versus about 0.3 HBAR to `post()` on the EVM. It holds no money, though.
- The EVM contract uses `keccak256(abi.encode(...))` and HCS used `sha256(json + salt)`. Pick **one** canonical commitment encoding for production. The simplest choice is keccak over ABI-encoded fields, so the contract can verify it directly, and the same hash goes to HCS.

---

## Budget
### Totals
Operator net HBAR outflow from these spikes is **24.40 HBAR**, which is under the 60 HBAR cap. Summed from the mirror node:
- 20.99 HBAR: buyer account create and funding
- 1.02 HBAR: associate and USDC transfer
- 1.84 HBAR: deploy
- 2.76 HBAR: two posts with bonds, and reveals
- 0.19 HBAR: settle A
- 0.41 HBAR: HCS
- minus 2.80 HBAR: B's bond and payment paid back to the seller, net of fee

Where the HBAR sits now:
- The buyer still holds 18.66 HBAR and 4.7 USDC.
- The contract holds the stranded 0.1 HBAR and 0.1 USDC from the x402 tests.
- Actual fees burned are about **5.6 HBAR**.

The x402 settle fees (about 1.04 HBAR) were paid by Blocky402's `0.0.7162784`, not by us.

**Note:** another process using the same operator created four accounts at `1796338615–1796338621`, funded with 150 + 80 + 80 + 60 HBAR. Those were not these spikes. That is why the operator balance fell to about 548 HBAR.

---

## Recommended production design (escrow + x402)

**Use x402 to sell the call (the information), and keep the escrow contract for the bond, paid by direct contract calls.** Don't use x402 `payTo = contract` as the escrow funding path.

1. **Seller posts** with `post(commitHash, expiry, bond)` through JSON-RPC. The bond is in HBAR, and the start price and round are snapshotted from Chainlink on-chain. The same `commitHash` is mirrored to HCS (one canonical keccak encoding) for a cheap public, ordered audit trail.
2. **Buyer pays for access over x402** (`GET /call/:id`, USDC, payTo = the **seller's account**, or a platform account that splits revenue).
   - x402 is the right tool here: the buyer pays no gas, it takes 2 s, and it works with standard agent clients.
   - The server learns `payer` and `transaction` from `PAYMENT-RESPONSE`.
3. **Money-at-risk stays in the contract.**
   - If the buyer's payment must be refundable on a wrong call, the buyer (or an agent wallet) calls `buy(callId)` with `msg.value`. That is the only way the contract learns who paid.
   - Alternative: the server, after x402 settles to a platform account, calls `buy` on the buyer's behalf with a `buyer` argument (a trusted relayer). That is simpler for agents, at the cost of trusting the platform.
4. **Reveal** goes on-chain (`reveal`) and on HCS.
5. **Settle** with `settle(callId, firstRoundAfterExpiry)` when the feed has updated after expiry. Otherwise use `settleAtLatest`. Any keeper can call either. Handle the phase-boundary edge case.

Why not x402 → contract directly:
- The contract can't attribute the payment, and the funds bypass its accounting.
- It costs the facilitator 1 HBAR for the first auto-association.
- Hedera's `transferExecutor` x402 method may change this; it is worth one more spike before committing.
