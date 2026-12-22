// One-time setup after deploying: create the Config singleton.
//
// Signed by the provider wallet, which must be the program's upgrade authority.
// The provisioning authority defaults to the same wallet; set
// PROVISIONING_AUTHORITY=<pubkey> to use another. Does nothing if Config exists.
//
//   ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
//   ANCHOR_WALLET=~/.config/solana/AprilGate/wallet.json \
//   TS_NODE_PROJECT=tsconfig.json \
//   node --no-experimental-strip-types -r ts-node/register -e 'require("./scripts/initialize-config.ts")'

import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import idl from "../target/idl/device_registry.json";
import type { DeviceRegistry } from "../target/types/device_registry";

const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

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

  const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF_UPGRADEABLE_LOADER);
  const provisioning = process.env.PROVISIONING_AUTHORITY
    ? new PublicKey(process.env.PROVISIONING_AUTHORITY)
    : provider.wallet.publicKey;

  console.log(`Cluster:  ${provider.connection.rpcEndpoint}`);
  console.log(`Program:  ${program.programId.toBase58()}`);
  console.log(`Config:   ${config.toBase58()}`);

  if (await provider.connection.getAccountInfo(config)) {
    const cfg = await program.account.config.fetch(config);
    console.log(`Already initialized. Provisioning authority: ${cfg.provisioningAuthority.toBase58()}`);
    return;
  }

  const sig = await program.methods
    .initializeConfig(provisioning)
    .accountsPartial({
      config,
      upgradeAuthority: provider.wallet.publicKey,
      program: program.programId,
      programData,
      systemProgram: SystemProgram.programId,
    })
    .rpc({ commitment: "confirmed" });

  const cfg = await program.account.config.fetch(config);
  console.log(`Initialized. Provisioning authority: ${cfg.provisioningAuthority.toBase58()}`);
  console.log(`Transaction: ${sig}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
