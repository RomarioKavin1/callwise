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
