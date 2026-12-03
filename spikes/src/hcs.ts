/** Spike 3: HCS commit/reveal on a NEW topic (never HCS_TOPIC_ID). */
import { createHash, randomBytes } from "node:crypto";
import { TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { loadState, log, mirror, operator, saveState, sdkClient, sdkTxFee, waitMirror } from "./common.ts";

const client = sdkClient();
const op = operator();
const st = loadState<{ topicId: string; [k: string]: unknown }>("hcs") as Record<string, any>;

if (!st.topicId) {
  const tx = await new TopicCreateTransaction().setTopicMemo("callwise-spike").setSubmitKey(op.key.publicKey).execute(client);
  st.topicId = (await tx.getReceipt(client)).topicId!.toString();
  st.create = await sdkTxFee(tx.transactionId.toString());
  saveState("hcs", st);
}
if (st.topicId === process.env.HCS_TOPIC_ID) throw new Error("refusing to write to the live Hearsay topic");
log("topic", st.topicId, `https://hashscan.io/testnet/topic/${st.topicId}`);

const call = { asset: "HBAR/USD", direction: "up", thresholdBps: 50, expiry: Math.floor(Date.now() / 1000) + 600 };
const salt = randomBytes(32).toString("hex");
const callJson = JSON.stringify(call);
const commit = createHash("sha256").update(callJson + salt).digest("hex");

async function submit(msg: object) {
  const text = JSON.stringify(msg);
  const tx = await new TopicMessageSubmitTransaction().setTopicId(st.topicId).setMessage(text).execute(client);
  const seq = Number((await tx.getReceipt(client)).topicSequenceNumber);
  const fee = await sdkTxFee(tx.transactionId.toString());
  return { seq, text, ...fee };
}

const c = await submit({ v: 1, type: "commit", commit });
const r = await submit({ v: 1, type: "reveal", commitSeq: c.seq, call: callJson, salt });

const read = async (seq: number) => {
  const m = await waitMirror(() => mirror<any>(`/topics/${st.topicId}/messages/${seq}`), `seq ${seq}`);
  return { seq, consensus: m.consensus_timestamp as string, text: Buffer.from(m.message, "base64").toString("utf8") };
};
const [mc, mr] = [await read(c.seq), await read(r.seq)];
const rev = JSON.parse(mr.text);
const recomputed = createHash("sha256").update(rev.call + rev.salt).digest("hex");
const ok = JSON.parse(mc.text).commit === recomputed && Number(mc.consensus) < Number(mr.consensus);
st.run = { commit: { ...c, mirror: mc }, reveal: { ...r, mirror: mr }, verified: ok };
saveState("hcs", st);
log("commit", mc.seq, mc.consensus, c.link, `fee ${c.feeHbar}`);
log("reveal", mr.seq, mr.consensus, r.link, `fee ${r.feeHbar}`);
log("create fee", st.create.feeHbar, "verified", ok, "reveal-commit gap s", (Number(mr.consensus) - Number(mc.consensus)).toFixed(3));
client.close();
