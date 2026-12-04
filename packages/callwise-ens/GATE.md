# callwise-ens gate (Sepolia, ENSv2)

Run 2026-12-03T23:11:16.730Z by `pnpm --filter callwise-ens gate`. Result: **PASS**.

- Root: `callwise-a82de4.eth` (resolver per name; `momo.callwise-a82de4.eth` resolver https://sepolia.etherscan.io/address/0x5eE740Bdb12f73c0cE6A55944FDbb29d0ba14891)
- momo key https://sepolia.etherscan.io/address/0x54c71937f352c9bba356C365769576cA3EaA5304, market key https://sepolia.etherscan.io/address/0x0Ec2F7fC46bb30934e74C8778841372E205f1585
- Roles: momo key holds `ROLE_SET_TEXT` only for `description`, `agent-context`, `url`; the market key only for the eight stats keys. Granted with `grantSetterRoles` (per text key, on momo's own resolver).
- Refusals: the eth_call revert reason, plus a real tx sent with a fixed gas limit, which reverts on-chain (status 0).

| # | Action | Expected | Result | Tx | Detail |
|---|---|---|---|---|---|
| 1 | momo key sets momo `description` | OK | **OK** | [0x0ac2ed6a…](https://sepolia.etherscan.io/tx/0x0ac2ed6a93ce768cf122da96244dc00a5d59d42cbbea0ef1615770ae0503e1ae) | UR reads the new value back |
| 2 | momo key sets momo `callwise.wilson` | refused | **refused** | [0xb981e56c…](https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b) | EACUnauthorizedAccountRoles(resource, ROLE_SET_TEXT, 0x54c71937f352c9bba356C365769576cA3EaA5304) |
| 3 | market key sets momo `callwise.wilson` | OK | **OK** | [0xe7c964fb…](https://sepolia.etherscan.io/tx/0xe7c964fba480d79dc3eb660f3a9718f339a8d62e688aefb1eb1e5bfbaa6e34ca) | UR reads 0.0000 |
| 4 | market key sets momo `description` | refused | **refused** | [0x1ffadb7c…](https://sepolia.etherscan.io/tx/0x1ffadb7c728130e6eb05f47bc8c819122200eeacd9909dbaf326dc391d2891c2) | EACUnauthorizedAccountRoles(resource, ROLE_SET_TEXT, 0x0Ec2F7fC46bb30934e74C8778841372E205f1585) |

After the run, `momo.callwise-a82de4.eth` description is the original pitch: yes.

## Decoded revert reasons

Decoded 2026-12-04 by replaying each reverted transaction as a read-only `eth_call` (same sender, target and calldata) at its parent block. Both revert with the resolver's custom error `EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)` (selector `0x4b27a133`). Neither ran out of gas: each used 33,688 of its 120,000 gas limit.

| # | Tx | Block (replayed at) | Calldata | Decoded error |
|---|---|---|---|---|
| 2 | [0xb981e56c…](https://sepolia.etherscan.io/tx/0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b) | 12265891 (12265890) | `setText(momo.callwise-a82de4.eth, "callwise.wilson", "0.99")` from the momo key | `EACUnauthorizedAccountRoles(resource = 0x5fb3d38be6ed991f7f5936dde67815a72d9f5bc1674a47f8cae747c454c34f15, roleBitmap = 16, account = 0x54c71937f352c9bba356C365769576cA3EaA5304)` |
| 4 | [0x1ffadb7c…](https://sepolia.etherscan.io/tx/0x1ffadb7c728130e6eb05f47bc8c819122200eeacd9909dbaf326dc391d2891c2) | 12265894 (12265893) | `setText(momo.callwise-a82de4.eth, "description", "market overwrote this")` from the market key | `EACUnauthorizedAccountRoles(resource = 0x1596dc38e2ac5a6ddc5e019af4adcc1e017a04f510d57e69d6879d5d2996bb8e, roleBitmap = 16, account = 0x0Ec2F7fC46bb30934e74C8778841372E205f1585)` |

- `roleBitmap = 16` is `ROLE_SET_TEXT` (`1 << 4`).
- `resource` is the text key the role is checked for: `keccak256("callwise.wilson")` = `0x5fb3d38b…c34f15` and `keccak256("description")` = `0x1596dc38…96bb8e` (`cast keccak "callwise.wilson"`). So the refusal is per key: the momo key lacks the role for `callwise.wilson`, the market key lacks it for `description`.
- `account` is the sender that was refused.

Raw revert data:

```
#2 0x4b27a1335fb3d38be6ed991f7f5936dde67815a72d9f5bc1674a47f8cae747c454c34f15000000000000000000000000000000000000000000000000000000000000001000000000000000000000000054c71937f352c9bba356c365769576ca3eaa5304
#4 0x4b27a1331596dc38e2ac5a6ddc5e019af4adcc1e017a04f510d57e69d6879d5d2996bb8e00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000ec2f7fc46bb30934e74c8778841372e205f1585
```

Reproduce (read-only; needs Foundry's `cast`, `jq`, and an RPC that serves historical state, which the default publicnode RPC does not):

```bash
RPC=https://sepolia.gateway.tenderly.co; TX=0xb981e56cd8f85990deadd5fadc7b9f534616350e0e4e52be546bcb04c93d856b; T=$(cast tx $TX --json --rpc-url $RPC); cast decode-error --sig 'EACUnauthorizedAccountRoles(uint256 resource,uint256 roleBitmap,address account)' $(cast call $(jq -r .to <<<$T) $(jq -r .input <<<$T) --from $(jq -r .from <<<$T) --block $(($(jq -r .blockNumber <<<$T)-1)) --rpc-url $RPC 2>&1 | grep -o '0x[0-9a-f]\{16,\}')
```

It prints `resource` (as a decimal uint256; `cast to-hex` gives the keccak above), `roleBitmap` (16) and `account`, in that order. For row 4, set `TX=0x1ffadb7c728130e6eb05f47bc8c819122200eeacd9909dbaf326dc391d2891c2`.

Live read through the Universal Resolver (`resolveCallwise()`):

```json
{
  "root": "callwise-a82de4.eth",
  "contract": "hedera:testnet:pending",
  "market": {
    "name": "market.callwise-a82de4.eth",
    "payTo": "hedera:testnet:0.0.11720116"
  },
  "sellers": [
    {
      "name": "momo.callwise-a82de4.eth",
      "payTo": "hedera:testnet:0.0.11720117",
      "wilson": 0,
      "description": "Momo: a momentum seller. Calls HBAR up or down over 1 h from…"
    },
    {
      "name": "newsy.callwise-a82de4.eth",
      "payTo": "hedera:testnet:0.0.11720118",
      "wilson": null,
      "description": "Newsy: a news-driven seller. Calls HBAR up or down over 1 h …"
    }
  ]
}
```
