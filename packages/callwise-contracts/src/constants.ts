export const TESTNET = {
  rpc: "https://testnet.hashio.io/api",
  chainId: 296,
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  /** Chainlink HBAR/USD proxy on Hedera testnet, 8 dp, phase-encoded round ids. */
  chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
} as const;
