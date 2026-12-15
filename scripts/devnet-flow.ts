// Runs the full shipment flow once against a deployed program and checks the
// hash chain end to end:
//   create (5 devices) → add_devices (5 co-signers, auto-seal) → submit_proofs
//   (batches from two devices) → close → attest.
//
// The provider wallet is the shipment authority, the provisioning authority
// (it must match Config) and the attesting verifier. Devices are fresh keypairs.
// Costs about 0.008 SOL of shipment rent (not reclaimed) plus fees.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
//   ANCHOR_WALLET=~/.config/solana/AprilGate/wallet.json \
//   TS_NODE_PROJECT=tsconfig.json \
//   node --no-experimental-strip-types -r ts-node/register -e 'require("./scripts/devnet-flow.ts")'

import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from "@solana/web3.js";
import * as crypto from "crypto";
import idl from "../target/idl/device_registry.json";
import type { DeviceRegistry } from "../target/types/device_registry";

const DEVICES = 5;

const sha256 = (...parts: Buffer[]) => {
  const h = crypto.createHash("sha256");
  parts.forEach((p) => h.update(p));
  return h.digest();
};
const i64le = (v: BN) => new BN(v.toString()).toTwos(64).toArrayLike(Buffer, "le", 8);
const u32le = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v, 0);
  return b;
};

async function main() {
  // "confirmed" throughout, including the connection itself: with Anchor's default
  // "processed", sends to devnet fail with "Blockhash not found".
  const env = anchor.AnchorProvider.env();
  const connection = new Connection(env.connection.rpcEndpoint, "confirmed");
  const provider = new anchor.AnchorProvider(connection, env.wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  anchor.setProvider(provider);
  const program = new anchor.Program<DeviceRegistry>(idl as unknown as DeviceRegistry, provider);
  const wallet = provider.wallet.publicKey;
  const parser = new anchor.EventParser(program.programId, new anchor.BorshCoder(program.idl));
  const confirmed = { commitment: "confirmed" as const };

  const events = async (sig: string) => {
    for (let i = 0; i < 30; i++) {
      const tx = await provider.connection.getTransaction(sig, { ...confirmed, maxSupportedTransactionVersion: 0 });
      if (tx) return Array.from(parser.parseLogs(tx.meta!.logMessages!));
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`transaction ${sig} not found`);
  };

  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const cfg = await program.account.config.fetch(config);
  if (!cfg.provisioningAuthority.equals(wallet)) {
    throw new Error(`Wallet is not the provisioning authority (${cfg.provisioningAuthority.toBase58()})`);
  }

  // 1. Create
  const nonce = Array.from(crypto.randomBytes(32));
  const manifest = Array.from(crypto.randomBytes(32));
  const [shipment] = PublicKey.findProgramAddressSync(
    [Buffer.from("shipment"), wallet.toBuffer(), Buffer.from(nonce)],
    program.programId
  );
  let sig = await program.methods
    .createShipment(nonce, manifest, DEVICES)
    .accountsPartial({ shipment, authority: wallet, systemProgram: SystemProgram.programId })
    .rpc(confirmed);
  console.log(`1. create_shipment   ${shipment.toBase58()}\n   ${sig}`);

  // 2. Add all devices in one call; each co-signs. Seals automatically.
  const devices = Array.from({ length: DEVICES }, () => Keypair.generate());
  const identities = devices.map(() => [0x02, ...crypto.randomBytes(32)]);
  sig = await program.methods
    .addDevices(manifest, identities)
    .accountsPartial({ shipment, config, provisioningAuthority: wallet })
    .remainingAccounts(devices.map((d) => ({ pubkey: d.publicKey, isSigner: true, isWritable: false })))
    .signers(devices)
    .rpc(confirmed);
  const sealedEvent = (await events(sig)).find((e) => e.name === "shipmentSealed");
  let acct = await program.account.shipment.fetch(shipment);
  if (!acct.sealed || !sealedEvent) throw new Error("shipment did not seal");
  console.log(`2. add_devices       ${DEVICES} devices, sealed\n   ${sig}`);

  // 3. Proofs: a batch of 3 from device 0, then a batch of 2 from device 3.
  let ts = Math.floor(Date.now() / 1000) - 3600;
  const batch = (n: number) =>
    Array.from({ length: n }, () => ({
      commitment: Array.from(crypto.randomBytes(32)),
      timestamp: new BN(ts++),
      devicesReporting: DEVICES,
      devicesInAgreement: DEVICES - 1,
      integrityFlag: 0,
    }));
  const proofSigs: string[] = [];
  for (const [device, n] of [
    [devices[0], 3],
    [devices[3], 2],
  ] as [Keypair, number][]) {
    sig = await program.methods
      .submitProofs(batch(n))
      .accountsPartial({ shipment, submitter: device.publicKey })
      .signers([device])
      .rpc(confirmed);
    proofSigs.push(sig);
    console.log(`3. submit_proofs     ${n} proofs from ${device.publicKey.toBase58()}\n   ${sig}`);
  }

  // 4. Close
  sig = await program.methods.closeShipment().accountsPartial({ shipment, authority: wallet }).rpc(confirmed);
  console.log(`4. close_shipment\n   ${sig}`);

  // Recompute the chain hash from genesis and the events; it must match the account.
  acct = await program.account.shipment.fetch(shipment);
  let h = sha256(Buffer.from("april-gate-shipment-genesis-v1"), shipment.toBuffer(), i64le(acct.createdAt));
  for (const s of proofSigs) {
    for (const ev of (await events(s)).filter((e) => e.name === "proofSubmitted")) {
      const d = ev.data as any;
      h = sha256(h, Buffer.from(d.commitment), u32le(d.sequence), d.deviceKey.toBuffer(), i64le(d.timestamp));
    }
  }
  const match = h.equals(Buffer.from(acct.chainHash));
  console.log(`   proof_count ${acct.proofCount}, chain_hash recomputed from events: ${match ? "MATCH" : "MISMATCH"}`);
  if (!match) throw new Error("chain hash mismatch");

  // 5. Attest
  sig = await program.methods
    .attestShipmentVerification(acct.chainHash, { passed: {} }, Array.from(crypto.randomBytes(64)))
    .accountsPartial({
      shipment,
      verifier: wallet,
      instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      systemProgram: SystemProgram.programId,
    })
    .rpc(confirmed);
  acct = await program.account.shipment.fetch(shipment);
  console.log(`5. attest            ${acct.attestations.length} attestation(s)\n   ${sig}`);
  console.log(`\nDone. Shipment ${shipment.toBase58()}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
