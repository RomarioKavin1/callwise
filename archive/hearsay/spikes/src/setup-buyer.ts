/** Create and fund the spike buyer account (ECDSA with EVM alias): 20 HBAR + 5 USDC, USDC associated. */
import { AccountCreateTransaction, Hbar, PrivateKey, TokenAssociateTransaction, TokenId, TransferTransaction, AccountId } from "@hiero-ledger/sdk";
import { TESTNET, loadState, log, operator, saveState, sdkClient, sdkTxFee } from "./common.ts";

type Buyer = { id: string; key: string; evm: string; fees: Record<string, unknown> };

const st = loadState<Buyer>("buyer");
if (st.id) {
  log("buyer exists", st.id, st.evm);
  process.exit(0);
}
const op = operator();
const client = sdkClient();
const key = PrivateKey.generateECDSA();
const create = await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(20)).setAccountMemo("callwise spike buyer").execute(client);
const id = (await create.getReceipt(client)).accountId!.toString();
const evm = "0x" + key.publicKey.toEvmAddress();
saveState("buyer", { id, key: key.toStringRaw(), evm });
log("buyer", id, evm);

const assoc = await (await new TokenAssociateTransaction().setAccountId(id).setTokenIds([TokenId.fromString(TESTNET.usdc)]).freezeWith(client).sign(key)).execute(client);
await assoc.getReceipt(client);
const xfer = await new TransferTransaction()
  .addTokenTransfer(TESTNET.usdc, AccountId.fromString(op.id), -5_000_000)
  .addTokenTransfer(TESTNET.usdc, AccountId.fromString(id), 5_000_000)
  .execute(client);
await xfer.getReceipt(client);
const fees = {
  create: await sdkTxFee(create.transactionId.toString()),
  associate: await sdkTxFee(assoc.transactionId.toString()),
  usdcTransfer: await sdkTxFee(xfer.transactionId.toString()),
};
saveState("buyer", { id, key: key.toStringRaw(), evm, fees });
log(JSON.stringify(fees, null, 2));
client.close();
