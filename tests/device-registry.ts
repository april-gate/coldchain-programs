import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { DeviceRegistry } from "../target/types/device_registry";

import {
  PublicKey,
  Keypair,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { assert } from "chai";
import * as crypto from "crypto";

const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const PACKET_DATA_SIZE = 1232;
const DEFAULT_CU_LIMIT = 200_000;

describe("device-registry", () => {
  // "confirmed" rather than the default "processed": with "processed", recent
  // validators intermittently reject the fetched blockhash ("Blockhash not found").
  const envProvider = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(envProvider.connection, envProvider.wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  anchor.setProvider(provider);

  const program = anchor.workspace.deviceRegistry as Program<DeviceRegistry>;
  const wallet = provider.wallet as anchor.Wallet;
  const connection = provider.connection;
  const eventParser = new anchor.EventParser(program.programId, new anchor.BorshCoder(program.idl));

  // Limits, read from the IDL so the tests follow the program (the client
  // camel-cases IDL names, so compare without case or underscores).
  const norm = (s: string) => s.replace(/_/g, "").toLowerCase();
  const constant = (name: string) => Number(program.idl.constants!.find((c) => norm(c.name) === norm(name))!.value);
  const MAX_DEVICES = constant("MAX_DEVICES");
  const MAX_ATTESTATIONS = constant("MAX_ATTESTATIONS");
  const MAX_DEVICES_PER_ADD = constant("MAX_DEVICES_PER_ADD");
  const MAX_PROOFS_PER_TX = constant("MAX_PROOFS_PER_TX");

  // The provider wallet is the program's upgrade authority on localnet
  // (Anchor.toml: [test] upgradeable = true) and is made the provisioning
  // authority, so the suite can be re-run against an existing Config.
  const provisioner = wallet.payer;

  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], program.programId);
  const [programDataPda] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF_UPGRADEABLE_LOADER);

  // Helpers ──────────────────────────────────────────────────────────────────

  function rand32(): number[] {
    return Array.from(crypto.randomBytes(32));
  }

  /** Mock compressed P-256 public key (33 bytes); only the prefix is checked on-chain. */
  function makeIdentity(prefix = 0x02): number[] {
    const pk = Buffer.alloc(33);
    pk[0] = prefix;
    crypto.randomBytes(32).copy(pk, 1);
    return Array.from(pk);
  }

  function sha256(...parts: Buffer[]): Buffer {
    const h = crypto.createHash("sha256");
    for (const p of parts) h.update(p);
    return h.digest();
  }

  function i64le(v: number | BN): Buffer {
    return new BN(v.toString()).toTwos(64).toArrayLike(Buffer, "le", 8);
  }

  function u32le(v: number): Buffer {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v, 0);
    return b;
  }

  /** SHA256("april-gate-shipment-genesis-v1" ‖ shipment ‖ created_at_le). */
  function genesisHash(shipment: PublicKey, createdAt: BN): Buffer {
    return sha256(Buffer.from("april-gate-shipment-genesis-v1"), shipment.toBuffer(), i64le(createdAt));
  }

  /** SHA256(prev ‖ commitment ‖ sequence_le(u32) ‖ device_key ‖ timestamp_le(i64)). */
  function fold(
    prev: Buffer,
    commitment: number[],
    sequence: number,
    device: PublicKey,
    timestamp: number | BN
  ): Buffer {
    return sha256(prev, Buffer.from(commitment), u32le(sequence), device.toBuffer(), i64le(timestamp));
  }

  function shipmentPda(authority: PublicKey, nonce: number[]): PublicKey {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from("shipment"), authority.toBuffer(), Buffer.from(nonce)],
      program.programId
    );
    return pda;
  }

  async function fund(target: PublicKey, lamports: number) {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: target, lamports })
    );
    await provider.sendAndConfirm(tx);
  }

  /** Assert that `fn` fails with the named program error. */
  async function expectError(fn: () => Promise<unknown>, code: string) {
    try {
      await fn();
    } catch (e: any) {
      const text = [String(e), ...(e.logs ?? []), ...(e.transactionLogs ?? [])].join("\n");
      assert.include(text, code, `expected ${code}, got:\n${text}`);
      return;
    }
    assert.fail(`expected ${code}, but the call succeeded`);
  }

  /** Assert that `fn` fails, for any reason (e.g. a missing signature). */
  async function expectFailure(fn: () => Promise<unknown>) {
    let failed = false;
    try {
      await fn();
    } catch {
      failed = true;
    }
    assert.isTrue(failed, "expected the call to fail");
  }

  /** Parse this program's events from a confirmed transaction. */
  async function eventsOf(sig: string): Promise<{ name: string; data: any }[]> {
    for (let i = 0; i < 20; i++) {
      const tx = await connection.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx) return Array.from(eventParser.parseLogs(tx.meta!.logMessages!));
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`transaction ${sig} not found`);
  }

  async function computeUnitsOf(sig: string): Promise<number> {
    for (let i = 0; i < 20; i++) {
      const tx = await connection.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx) return tx.meta!.computeUnitsConsumed!;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`transaction ${sig} not found`);
  }

  /** Serialized size of a legacy transaction with the given instructions. */
  async function txSize(feePayer: PublicKey, ixs: TransactionInstruction[]): Promise<number> {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = feePayer;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    const message = tx.compileMessage();
    const sigs = message.header.numRequiredSignatures;
    const shortvecLen = sigs < 0x80 ? 1 : 2;
    return shortvecLen + 64 * sigs + message.serialize().length;
  }

  /** Send instructions with an explicit fee payer and extra signers. */
  async function sendWith(feePayer: Keypair, signers: Keypair[], ixs: TransactionInstruction[]): Promise<string> {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = feePayer.publicKey;
    // Plain web3 send: provider.sendAndConfirm would also sign with the wallet.
    return sendAndConfirmTransaction(connection, tx, [feePayer, ...signers], { commitment: "confirmed" });
  }

  // Shipment helpers

  interface ShipmentCtx {
    shipment: PublicKey;
    nonce: number[];
    manifest: number[];
    expected: number;
    devices: Keypair[];
    /** Next timestamp to use for a proof (strictly increasing, in the past). */
    nextTs: number;
  }

  async function createShipment(expected: number): Promise<ShipmentCtx> {
    const nonce = rand32();
    const manifest = rand32();
    const shipment = shipmentPda(wallet.publicKey, nonce);
    await program.methods
      .createShipment(nonce, manifest, expected)
      .accountsPartial({ shipment, authority: wallet.publicKey, systemProgram: SystemProgram.programId })
      .rpc();
    return {
      shipment,
      nonce,
      manifest,
      expected,
      devices: [],
      // A day in the past: well before the validator clock, leaving room for
      // many increasing timestamps.
      nextTs: Math.floor(Date.now() / 1000) - 86_400,
    };
  }

  function addDevicesIx(
    ctx: ShipmentCtx,
    devices: Keypair[],
    opts: {
      identities?: number[][];
      manifest?: number[];
      signerFlags?: boolean[];
      provisioningAuthority?: PublicKey;
      extraAccounts?: PublicKey[];
    } = {}
  ) {
    const identities = opts.identities ?? devices.map(() => makeIdentity());
    const remaining = [
      ...devices.map((d, i) => ({
        pubkey: d.publicKey,
        isSigner: opts.signerFlags ? opts.signerFlags[i] : true,
        isWritable: false,
      })),
      ...(opts.extraAccounts ?? []).map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
    ];
    return program.methods
      .addDevices(opts.manifest ?? ctx.manifest, identities)
      .accountsPartial({
        shipment: ctx.shipment,
        config: configPda,
        provisioningAuthority: opts.provisioningAuthority ?? provisioner.publicKey,
      })
      .remainingAccounts(remaining);
  }

  /** Add `devices` (each signing) and record them on the context. */
  async function addDevices(ctx: ShipmentCtx, devices: Keypair[]): Promise<string> {
    const sig = await addDevicesIx(ctx, devices).signers(devices).rpc({ commitment: "confirmed" });
    ctx.devices.push(...devices);
    return sig;
  }

  /** Create a shipment with `n` devices and fill it (sealing it), in as many calls as needed. */
  async function sealedShipment(n: number): Promise<ShipmentCtx> {
    const ctx = await createShipment(n);
    const devices = Array.from({ length: n }, () => Keypair.generate());
    for (let i = 0; i < n; i += MAX_DEVICES_PER_ADD) {
      await addDevices(ctx, devices.slice(i, i + MAX_DEVICES_PER_ADD));
    }
    return ctx;
  }

  interface Entry {
    commitment: number[];
    timestamp: BN;
    devicesReporting: number;
    devicesInAgreement: number;
    integrityFlag: number;
  }

  /** `n` valid entries with increasing past timestamps, advancing `ctx.nextTs`. */
  function makeEntries(ctx: ShipmentCtx, n: number): Entry[] {
    return Array.from({ length: n }, () => ({
      commitment: rand32(),
      timestamp: new BN(ctx.nextTs++),
      devicesReporting: ctx.expected,
      devicesInAgreement: ctx.expected,
      integrityFlag: 0,
    }));
  }

  function submitProofsIx(ctx: ShipmentCtx, submitter: PublicKey, entries: Entry[]) {
    return program.methods.submitProofs(entries).accountsPartial({ shipment: ctx.shipment, submitter });
  }

  async function submitProofs(ctx: ShipmentCtx, device: Keypair, entries: Entry[]): Promise<string> {
    return submitProofsIx(ctx, device.publicKey, entries).signers([device]).rpc({ commitment: "confirmed" });
  }

  async function closeShipment(ctx: ShipmentCtx) {
    await program.methods
      .closeShipment()
      .accountsPartial({ shipment: ctx.shipment, authority: wallet.publicKey })
      .rpc();
  }

  async function attest(shipment: PublicKey, chainHash: number[], outcome: any, verifier?: Keypair) {
    const builder = program.methods
      .attestShipmentVerification(chainHash, outcome, Array.from(crypto.randomBytes(64)))
      .accountsPartial({
        shipment,
        verifier: verifier ? verifier.publicKey : wallet.publicKey,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        systemProgram: SystemProgram.programId,
      });
    return verifier ? builder.signers([verifier]).rpc() : builder.rpc();
  }

  // Config ───────────────────────────────────────────────────────────────────

  describe("config", () => {
    function initIx(signer: PublicKey, provisioning: PublicKey) {
      return program.methods.initializeConfig(provisioning).accountsPartial({
        config: configPda,
        upgradeAuthority: signer,
        program: program.programId,
        programData: programDataPda,
        systemProgram: SystemProgram.programId,
      });
    }

    it("only the upgrade authority can initialize", async function () {
      if (await connection.getAccountInfo(configPda)) {
        const cfg = await program.account.config.fetch(configPda);
        assert.ok(cfg.provisioningAuthority.equals(provisioner.publicKey));
        this.skip(); // already initialized (re-run against an existing cluster)
      }

      const stranger = Keypair.generate();
      await fund(stranger.publicKey, 1e8);
      await expectError(() => initIx(stranger.publicKey, stranger.publicKey).signers([stranger]).rpc(), "Unauthorized");

      const sig = await initIx(wallet.publicKey, provisioner.publicKey).rpc({ commitment: "confirmed" });
      const cfg = await program.account.config.fetch(configPda);
      assert.ok(cfg.provisioningAuthority.equals(provisioner.publicKey));

      const ev = (await eventsOf(sig)).find((e) => e.name === "provisioningAuthoritySet")!;
      assert.ok(ev.data.previous.equals(PublicKey.default));
      assert.ok(ev.data.current.equals(provisioner.publicKey));
    });

    it("cannot be initialized twice", async () => {
      await expectFailure(() => initIx(wallet.publicKey, provisioner.publicKey).rpc());
    });

    it("only the current provisioning authority can rotate it", async () => {
      const next = Keypair.generate();
      const rotate = (signer: Keypair, to: PublicKey) =>
        program.methods
          .setProvisioningAuthority(to)
          .accountsPartial({ config: configPda, provisioningAuthority: signer.publicKey })
          .signers([signer])
          .rpc({ commitment: "confirmed" });

      await expectError(() => rotate(next, next.publicKey), "ProvisioningAuthorityMismatch");

      const sig = await rotate(provisioner, next.publicKey);
      let cfg;
      try {
        cfg = await program.account.config.fetch(configPda);
        assert.ok(cfg.provisioningAuthority.equals(next.publicKey));
        const ev = (await eventsOf(sig)).find((e) => e.name === "provisioningAuthoritySet")!;
        assert.ok(ev.data.previous.equals(provisioner.publicKey));

        // The old authority can no longer rotate or add devices.
        await expectError(() => rotate(provisioner, provisioner.publicKey), "ProvisioningAuthorityMismatch");
        const ctx = await createShipment(1);
        const d = Keypair.generate();
        await expectError(() => addDevicesIx(ctx, [d]).signers([d]).rpc(), "ProvisioningAuthorityMismatch");
      } finally {
        // Rotate back so the rest of the suite can provision, even if a check failed.
        await rotate(next, provisioner.publicKey);
      }
      cfg = await program.account.config.fetch(configPda);
      assert.ok(cfg.provisioningAuthority.equals(provisioner.publicKey));
    });
  });

  // create_shipment ──────────────────────────────────────────────────────────

  describe("create_shipment", () => {
    it("rejects an expected device count of 0 or above MAX_DEVICES", async () => {
      await expectError(() => createShipment(0), "InvalidDeviceCount");
      await expectError(() => createShipment(MAX_DEVICES + 1), "InvalidDeviceCount");
    });

    it("sizes the account for the expected device count", async () => {
      const sizes: number[] = [];
      for (const n of [1, 5, MAX_DEVICES]) {
        const ctx = await createShipment(n);
        const info = await connection.getAccountInfo(ctx.shipment);
        sizes.push(info!.data.length);
      }
      // 69 bytes per device entry: key(32) + identity(33) + proof_count(4).
      assert.equal(sizes[1] - sizes[0], 4 * 69);
      assert.equal(sizes[2] - sizes[0], (MAX_DEVICES - 1) * 69);
    });

    it("initializes the new fields", async () => {
      const ctx = await createShipment(5);
      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.expectedDeviceCount, 5);
      assert.isFalse(acct.sealed);
      assert.isFalse(acct.closed);
      assert.equal(acct.devices.length, 0);
      assert.equal(acct.proofCount, 0);
      assert.equal(acct.lastProofTimestamp.toNumber(), 0);
      assert.deepEqual(Buffer.from(acct.manifestCommitment), Buffer.from(ctx.manifest));
      assert.deepEqual(Buffer.from(acct.chainHash), genesisHash(ctx.shipment, acct.createdAt));
    });

    it("logs the rent-exempt minimum for a 5-device shipment", async () => {
      const ctx = await createShipment(5);
      const info = await connection.getAccountInfo(ctx.shipment);
      const rent = await connection.getMinimumBalanceForRentExemption(info!.data.length);
      console.log(
        `      5-device shipment: ${info!.data.length} bytes, rent-exempt minimum ${rent} lamports (${rent / 1e9} SOL)`
      );
      assert.equal(info!.lamports, rent);
    });
  });

  // add_devices ──────────────────────────────────────────────────────────────

  describe("add_devices", () => {
    it("records devices and emits DeviceAdded per device", async () => {
      const ctx = await createShipment(3);
      const devices = [Keypair.generate(), Keypair.generate()];
      const identities = [makeIdentity(0x02), makeIdentity(0x03)];
      const sig = await addDevicesIx(ctx, devices, { identities }).signers(devices).rpc({ commitment: "confirmed" });

      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.devices.length, 2);
      devices.forEach((d, i) => {
        assert.ok(acct.devices[i].deviceKey.equals(d.publicKey));
        assert.deepEqual(acct.devices[i].identityPubkey, identities[i]);
        assert.equal(acct.devices[i].proofCount, 0);
      });
      assert.isFalse(acct.sealed);

      const added = (await eventsOf(sig)).filter((e) => e.name === "deviceAdded");
      assert.equal(added.length, 2);
      assert.ok(added[1].data.deviceKey.equals(devices[1].publicKey));
      assert.ok(added[1].data.shipment.equals(ctx.shipment));
    });

    it("rejects a signer that is not the provisioning authority", async () => {
      const ctx = await createShipment(1);
      const imposter = Keypair.generate();
      const d = Keypair.generate();
      await expectError(
        () => addDevicesIx(ctx, [d], { provisioningAuthority: imposter.publicKey }).signers([imposter, d]).rpc(),
        "ProvisioningAuthorityMismatch"
      );
    });

    it("rejects a device account that does not sign (DeviceSignatureMissing)", async () => {
      const ctx = await createShipment(2);
      const [a, b] = [Keypair.generate(), Keypair.generate()];
      await expectError(
        () =>
          addDevicesIx(ctx, [a, b], { signerFlags: [true, false] })
            .signers([a])
            .rpc(),
        "DeviceSignatureMissing"
      );
    });

    it("rejects when account count differs from key count", async () => {
      const ctx = await createShipment(3);
      const [a, b] = [Keypair.generate(), Keypair.generate()];
      // Two identity keys, three accounts.
      await expectError(
        () =>
          addDevicesIx(ctx, [a, b], { extraAccounts: [Keypair.generate().publicKey] })
            .signers([a, b])
            .rpc(),
        "DeviceAccountCountMismatch"
      );
      // Two identity keys, one account.
      await expectError(
        () =>
          addDevicesIx(ctx, [a], { identities: [makeIdentity(), makeIdentity()] })
            .signers([a])
            .rpc(),
        "DeviceAccountCountMismatch"
      );
    });

    it("rejects a wrong manifest commitment", async () => {
      const ctx = await createShipment(1);
      const d = Keypair.generate();
      await expectError(() => addDevicesIx(ctx, [d], { manifest: rand32() }).signers([d]).rpc(), "ManifestMismatch");
    });

    it("rejects a duplicate within the call", async () => {
      const ctx = await createShipment(3);
      const d = Keypair.generate();
      await expectError(() => addDevicesIx(ctx, [d, d]).signers([d]).rpc(), "DuplicateDeviceInCall");
    });

    it("rejects a device that is already listed", async () => {
      const ctx = await createShipment(3);
      const d = Keypair.generate();
      await addDevices(ctx, [d]);
      await expectError(() => addDevicesIx(ctx, [d]).signers([d]).rpc(), "DeviceAlreadyListed");
    });

    it("rejects exceeding the expected count (DeviceListFull)", async () => {
      const ctx = await createShipment(3);
      await addDevices(ctx, [Keypair.generate()]);
      const more = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
      await expectError(() => addDevicesIx(ctx, more).signers(more).rpc(), "DeviceListFull");
    });

    it("rejects a bad identity-key prefix", async () => {
      const ctx = await createShipment(1);
      const d = Keypair.generate();
      for (const prefix of [0x00, 0x04]) {
        await expectError(
          () =>
            addDevicesIx(ctx, [d], { identities: [makeIdentity(prefix)] })
              .signers([d])
              .rpc(),
          "InvalidIdentityKey"
        );
      }
    });

    it("rejects an empty call", async () => {
      const ctx = await createShipment(1);
      await expectError(() => addDevicesIx(ctx, []).rpc(), "EmptyBatch");
    });
  });

  // Auto-seal ────────────────────────────────────────────────────────────────

  describe("auto-seal", () => {
    it("seals when all 5 of 5 devices are added in one call", async () => {
      const ctx = await createShipment(5);
      const devices = Array.from({ length: 5 }, () => Keypair.generate());
      const sig = await addDevices(ctx, devices);

      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.isTrue(acct.sealed);
      assert.equal(acct.devices.length, 5);

      const sealed = (await eventsOf(sig)).filter((e) => e.name === "shipmentSealed");
      assert.equal(sealed.length, 1);
      assert.equal(sealed[0].data.deviceCount, 5);
      assert.ok(sealed[0].data.shipment.equals(ctx.shipment));
    });

    it("seals a 10-device shipment only on the call that reaches the count", async () => {
      const ctx = await createShipment(10);
      const devices = Array.from({ length: 10 }, () => Keypair.generate());

      const sig1 = await addDevices(ctx, devices.slice(0, 5));
      assert.isFalse((await program.account.shipment.fetch(ctx.shipment)).sealed);
      assert.equal((await eventsOf(sig1)).filter((e) => e.name === "shipmentSealed").length, 0);

      const sig2 = await addDevices(ctx, devices.slice(5));
      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.isTrue(acct.sealed);
      assert.equal(acct.devices.length, 10);
      assert.equal((await eventsOf(sig2)).filter((e) => e.name === "shipmentSealed").length, 1);
    });

    it("rejects any add_devices after sealing", async () => {
      const ctx = await sealedShipment(2);
      const d = Keypair.generate();
      await expectError(() => addDevicesIx(ctx, [d]).signers([d]).rpc(), "ShipmentSealed");
    });

    it("resumes provisioning after a restart, using the on-chain device list", async () => {
      // The service's plan: 15 devices with known identity keys.
      const ctx = await createShipment(15);
      const plan = Array.from({ length: 15 }, () => ({ key: Keypair.generate(), identity: makeIdentity() }));
      const send = (batch: typeof plan) =>
        addDevicesIx(
          ctx,
          batch.map((p) => p.key),
          { identities: batch.map((p) => p.identity) }
        )
          .signers(batch.map((p) => p.key))
          .rpc({ commitment: "confirmed" });

      // First batch lands, then the service goes down.
      const firstBatch = plan.slice(0, 5);
      await send(firstBatch);

      // After restart the service keeps no local progress: it reads the shipment.
      const listedKeys = async () =>
        new Set((await program.account.shipment.fetch(ctx.shipment)).devices.map((d) => d.deviceKey.toBase58()));
      let listed = await listedKeys();
      let acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(listed.size, 5);
      assert.isFalse(acct.sealed);

      // While partially provisioned, no proofs are accepted.
      await expectError(() => submitProofs(ctx, firstBatch[0].key, makeEntries(ctx, 1)), "ShipmentNotSealed");

      // Unsure whether the last batch landed, a blind resend is refused and adds nothing.
      await expectError(() => send(firstBatch), "DeviceAlreadyListed");
      // So is a batch mixing listed and new devices: the call is atomic.
      await expectError(() => send([plan[0], plan[5], plan[6]]), "DeviceAlreadyListed");
      assert.equal((await listedKeys()).size, 5);

      // Diff the plan against the chain and finish, in different batch sizes and order.
      const remaining = plan.filter((p) => !listed.has(p.key.publicKey.toBase58())).reverse();
      assert.equal(remaining.length, 10);
      const sizes = [3, 4, 3];
      let offset = 0;
      for (const [i, size] of sizes.entries()) {
        const sig = await send(remaining.slice(offset, offset + size));
        offset += size;
        const sealedEvents = (await eventsOf(sig)).filter((e) => e.name === "shipmentSealed");
        const last = i === sizes.length - 1;
        assert.equal(sealedEvents.length, last ? 1 : 0);
        assert.equal((await program.account.shipment.fetch(ctx.shipment)).sealed, last);
      }

      // Every planned device is listed once, with its own identity key.
      acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.devices.length, 15);
      for (const p of plan) {
        const entries = acct.devices.filter((d) => d.deviceKey.equals(p.key.publicKey));
        assert.equal(entries.length, 1);
        assert.deepEqual(entries[0].identityPubkey, p.identity);
      }

      // Sealed: proofs now accepted from any listed device, including one added after the restart.
      await submitProofs(ctx, remaining[0].key, makeEntries(ctx, 1));
    });
  });

  // Measurements ─────────────────────────────────────────────────────────────

  describe("measure transaction limits", () => {
    // Worst case for both: a fee payer separate from the other signers.
    let feePayer: Keypair;
    before(async () => {
      feePayer = Keypair.generate();
      await fund(feePayer.publicKey, 1e9);
    });

    it("MAX_DEVICES_PER_ADD fits one transaction", async () => {
      const ctx = await createShipment(MAX_DEVICES);
      let measured = 0;
      for (let n = 1; n <= MAX_DEVICES; n++) {
        const devices = Array.from({ length: n }, () => Keypair.generate());
        const ix = await addDevicesIx(ctx, devices).instruction();
        if ((await txSize(feePayer.publicKey, [ix])) > PACKET_DATA_SIZE) break;
        measured = n;
      }
      console.log(
        `      add_devices: at most ${measured} devices per transaction (MAX_DEVICES_PER_ADD = ${MAX_DEVICES_PER_ADD})`
      );
      assert.isAtMost(MAX_DEVICES_PER_ADD, measured);

      // Send one at the limit for real.
      const devices = Array.from({ length: MAX_DEVICES_PER_ADD }, () => Keypair.generate());
      const ix = await addDevicesIx(ctx, devices).instruction();
      const sig = await sendWith(feePayer, [provisioner, ...devices], [ix]);
      const cu = await computeUnitsOf(sig);
      console.log(
        `      add_devices with ${MAX_DEVICES_PER_ADD} devices: ${await txSize(feePayer.publicKey, [
          ix,
        ])} bytes, ${cu} CU`
      );
      assert.isBelow(cu, DEFAULT_CU_LIMIT);
      assert.equal((await program.account.shipment.fetch(ctx.shipment)).devices.length, MAX_DEVICES_PER_ADD);
    });

    it("MAX_PROOFS_PER_TX fits one transaction and the compute budget", async () => {
      // A full 32-device shipment: the largest account the handler reads and writes.
      const ctx = await sealedShipment(MAX_DEVICES);
      const device = ctx.devices[MAX_DEVICES - 1];

      let measured = 0;
      for (let n = 1; n <= 64; n++) {
        const entries = makeEntries({ ...ctx }, n);
        const ix = await submitProofsIx(ctx, device.publicKey, entries).instruction();
        if ((await txSize(feePayer.publicKey, [ix])) > PACKET_DATA_SIZE) break;
        measured = n;
      }
      console.log(
        `      submit_proofs: at most ${measured} proofs per transaction by size (MAX_PROOFS_PER_TX = ${MAX_PROOFS_PER_TX})`
      );
      assert.isAtMost(MAX_PROOFS_PER_TX, measured);

      const entries = makeEntries(ctx, MAX_PROOFS_PER_TX);
      const ix = await submitProofsIx(ctx, device.publicKey, entries).instruction();
      const sig = await sendWith(feePayer, [device], [ix]);
      const cu = await computeUnitsOf(sig);
      console.log(
        `      submit_proofs with ${MAX_PROOFS_PER_TX} proofs: ${await txSize(feePayer.publicKey, [
          ix,
        ])} bytes, ${cu} CU`
      );
      assert.isBelow(cu, DEFAULT_CU_LIMIT);
      assert.equal((await program.account.shipment.fetch(ctx.shipment)).proofCount, MAX_PROOFS_PER_TX);
    });

    it("rejects one proof over MAX_PROOFS_PER_TX (TooManyProofs)", async function () {
      const ctx = await sealedShipment(1);
      const entries = makeEntries(ctx, MAX_PROOFS_PER_TX + 1);
      const ix = await submitProofsIx(ctx, ctx.devices[0].publicKey, entries).instruction();
      if ((await txSize(wallet.publicKey, [ix])) > PACKET_DATA_SIZE) this.skip(); // can't even be sent
      await expectError(() => submitProofs(ctx, ctx.devices[0], entries), "TooManyProofs");
    });
  });

  // submit_proofs ────────────────────────────────────────────────────────────

  describe("submit_proofs", () => {
    it("accepts a batch, updates counters and emits one event per proof", async () => {
      const ctx = await sealedShipment(3);
      const device = ctx.devices[1];
      const entries = makeEntries(ctx, 4);
      entries[2].devicesInAgreement = 2;
      const sig = await submitProofs(ctx, device, entries);

      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.proofCount, 4);
      assert.equal(acct.devices[1].proofCount, 4);
      assert.equal(acct.devices[0].proofCount, 0);
      assert.deepEqual(acct.lastCommitment, entries[3].commitment);
      assert.equal(acct.lastProofTimestamp.toString(), entries[3].timestamp.toString());

      const evs = (await eventsOf(sig)).filter((e) => e.name === "proofSubmitted");
      assert.equal(evs.length, 4);
      evs.forEach((ev, i) => {
        assert.equal(ev.data.sequence, i);
        assert.ok(ev.data.deviceKey.equals(device.publicKey));
        assert.deepEqual(ev.data.commitment, entries[i].commitment);
        assert.equal(ev.data.timestamp.toString(), entries[i].timestamp.toString());
        assert.equal(ev.data.devicesReporting, entries[i].devicesReporting);
        assert.equal(ev.data.devicesInAgreement, entries[i].devicesInAgreement);
        assert.equal(ev.data.integrityFlag, entries[i].integrityFlag);
      });
      assert.deepEqual(Buffer.from(evs[3].data.chainHashAfter), Buffer.from(acct.chainHash));
    });

    it("rejects proofs on an unsealed shipment", async () => {
      const ctx = await createShipment(2);
      await addDevices(ctx, [Keypair.generate()]);
      await expectError(() => submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 1)), "ShipmentNotSealed");
    });

    it("rejects proofs from an unlisted signer", async () => {
      const ctx = await sealedShipment(2);
      await expectError(() => submitProofs(ctx, Keypair.generate(), makeEntries(ctx, 1)), "UnknownDevice");
    });

    it("rejects proofs after close", async () => {
      const ctx = await sealedShipment(1);
      await closeShipment(ctx);
      await expectError(() => submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 1)), "ShipmentClosed");
    });

    it("rejects a timestamp equal to or before the last, within and across transactions", async () => {
      const ctx = await sealedShipment(2);
      const [a, b] = ctx.devices;

      // Within one batch.
      const dup = makeEntries(ctx, 2);
      dup[1].timestamp = dup[0].timestamp;
      await expectError(() => submitProofs(ctx, a, dup), "TimestampNotIncreasing");

      // Across transactions (and devices).
      const first = makeEntries(ctx, 1);
      await submitProofs(ctx, a, first);
      const equal = makeEntries(ctx, 1);
      equal[0].timestamp = first[0].timestamp;
      await expectError(() => submitProofs(ctx, b, equal), "TimestampNotIncreasing");
      const earlier = makeEntries(ctx, 1);
      earlier[0].timestamp = first[0].timestamp.subn(1);
      await expectError(() => submitProofs(ctx, b, earlier), "TimestampNotIncreasing");

      // A later one is fine, and the sequence continues.
      const sig = await submitProofs(ctx, b, makeEntries(ctx, 1));
      const ev = (await eventsOf(sig)).find((e) => e.name === "proofSubmitted")!;
      assert.equal(ev.data.sequence, 1);
    });

    it("rejects a timestamp later than the block time", async () => {
      const ctx = await sealedShipment(1);
      const entries = makeEntries(ctx, 1);
      entries[0].timestamp = new BN(Math.floor(Date.now() / 1000) + 3600);
      await expectError(() => submitProofs(ctx, ctx.devices[0], entries), "TimestampInFuture");
    });

    it("rejects devices_in_agreement > devices_reporting, or reporting > expected", async () => {
      const ctx = await sealedShipment(3);
      const e1 = makeEntries(ctx, 1);
      e1[0].devicesReporting = 2;
      e1[0].devicesInAgreement = 3;
      await expectError(() => submitProofs(ctx, ctx.devices[0], e1), "InvalidReportCounts");
      const e2 = makeEntries(ctx, 1);
      e2[0].devicesReporting = 4;
      e2[0].devicesInAgreement = 1;
      await expectError(() => submitProofs(ctx, ctx.devices[0], e2), "InvalidReportCounts");
    });

    it("accepts a batch mixing integrity_flag 0 and 1; each event carries the flag as submitted", async () => {
      const ctx = await sealedShipment(3);
      const device = ctx.devices[0];
      const entries = makeEntries(ctx, 4);
      const flags = [0, 1, 0, 1];
      entries.forEach((e, i) => (e.integrityFlag = flags[i]));
      // An integrity event can come with full agreement: the program records it, never judges it.
      entries[1].devicesInAgreement = entries[1].devicesReporting;
      const sig = await submitProofs(ctx, device, entries);

      const evs = (await eventsOf(sig)).filter((e) => e.name === "proofSubmitted");
      assert.equal(evs.length, 4);
      evs.forEach((ev, i) => assert.equal(ev.data.integrityFlag, flags[i]));
      assert.equal((await program.account.shipment.fetch(ctx.shipment)).proofCount, 4);
    });

    it("rejects integrity_flag = 2 (InvalidIntegrityFlag) and changes nothing", async () => {
      const ctx = await sealedShipment(2);
      await submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 1));
      const before = await program.account.shipment.fetch(ctx.shipment);

      const entries = makeEntries(ctx, 3);
      entries[2].integrityFlag = 2;
      await expectError(() => submitProofs(ctx, ctx.devices[1], entries), "InvalidIntegrityFlag");

      const after = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(after.proofCount, before.proofCount);
      assert.deepEqual(after.chainHash, before.chainHash);
      assert.deepEqual(after.lastCommitment, before.lastCommitment);
      assert.equal(after.lastProofTimestamp.toString(), before.lastProofTimestamp.toString());
      assert.deepEqual(
        after.devices.map((d) => d.proofCount),
        before.devices.map((d) => d.proofCount)
      );
    });

    it("rejects an empty batch", async () => {
      const ctx = await sealedShipment(1);
      await expectError(() => submitProofs(ctx, ctx.devices[0], []), "EmptyBatch");
    });

    it("a rejected batch changes nothing", async () => {
      const ctx = await sealedShipment(1);
      const before = await program.account.shipment.fetch(ctx.shipment);
      const entries = makeEntries(ctx, 3);
      entries[2].timestamp = new BN(Math.floor(Date.now() / 1000) + 3600);
      await expectError(() => submitProofs(ctx, ctx.devices[0], entries), "TimestampInFuture");
      const after = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(after.proofCount, before.proofCount);
      assert.deepEqual(after.chainHash, before.chainHash);
      assert.equal(after.lastProofTimestamp.toString(), before.lastProofTimestamp.toString());
    });
  });

  // close_shipment ───────────────────────────────────────────────────────────

  describe("close_shipment", () => {
    it("closes an unsealed shipment; it then can't be sealed or receive proofs", async () => {
      const ctx = await createShipment(2);
      await addDevices(ctx, [Keypair.generate()]);
      await closeShipment(ctx);
      assert.isTrue((await program.account.shipment.fetch(ctx.shipment)).closed);

      const d = Keypair.generate();
      await expectError(() => addDevicesIx(ctx, [d]).signers([d]).rpc(), "ShipmentClosed");
      // Still unsealed, so proofs are refused on that ground first.
      await expectError(() => submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 1)), "ShipmentNotSealed");
    });

    it("is one-way and emits the final proof count", async () => {
      const ctx = await sealedShipment(1);
      await submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 3));
      const listener = new Promise<any>((resolve) => {
        const id = program.addEventListener("shipmentClosed", (ev) => {
          if (ev.shipment.equals(ctx.shipment)) {
            program.removeEventListener(id);
            resolve(ev);
          }
        });
      });
      await closeShipment(ctx);
      assert.equal((await listener).proofCount, 3);
      await expectError(() => closeShipment(ctx), "ShipmentClosed");
    });

    it("rejects close from a non-authority signer", async () => {
      const ctx = await createShipment(1);
      const other = Keypair.generate();
      await expectFailure(() =>
        program.methods
          .closeShipment()
          .accountsPartial({ shipment: ctx.shipment, authority: other.publicKey })
          .signers([other])
          .rpc()
      );
    });
  });

  // Chain hash ───────────────────────────────────────────────────────────────

  describe("chain_hash", () => {
    it("recomputes from genesis and the emitted events, across devices and transactions", async () => {
      const ctx = await sealedShipment(3);
      const acct0 = await program.account.shipment.fetch(ctx.shipment);
      const sigs = [
        await submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 3)),
        await submitProofs(ctx, ctx.devices[2], makeEntries(ctx, 2)),
        await submitProofs(ctx, ctx.devices[1], makeEntries(ctx, 4)),
      ];

      let h = genesisHash(ctx.shipment, acct0.createdAt);
      let seq = 0;
      for (const sig of sigs) {
        for (const ev of (await eventsOf(sig)).filter((e) => e.name === "proofSubmitted")) {
          assert.equal(ev.data.sequence, seq);
          h = fold(h, ev.data.commitment, ev.data.sequence, ev.data.deviceKey, ev.data.timestamp);
          assert.deepEqual(Buffer.from(ev.data.chainHashAfter), h);
          seq++;
        }
      }
      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.proofCount, 9);
      assert.deepEqual(Buffer.from(acct.chainHash), h);
    });

    it("swapping two proofs or changing the submitting device gives a different hash", async () => {
      const ctx = await sealedShipment(2);
      const acct0 = await program.account.shipment.fetch(ctx.shipment);
      const entries = makeEntries(ctx, 2);
      await submitProofs(ctx, ctx.devices[0], entries);
      const onChain = Buffer.from((await program.account.shipment.fetch(ctx.shipment)).chainHash);

      const g = genesisHash(ctx.shipment, acct0.createdAt);
      const replay = (device: PublicKey, order: Entry[]) =>
        order.reduce((h, e, i) => fold(h, e.commitment, i, device, e.timestamp), g);

      assert.deepEqual(replay(ctx.devices[0].publicKey, entries), onChain);
      const swapped = [
        { ...entries[0], commitment: entries[1].commitment },
        { ...entries[1], commitment: entries[0].commitment },
      ];
      assert.notDeepEqual(replay(ctx.devices[0].publicKey, swapped), onChain);
      assert.notDeepEqual(replay(ctx.devices[1].publicKey, entries), onChain);
    });
  });

  // Attestations ─────────────────────────────────────────────────────────────

  describe("attest_shipment_verification", () => {
    async function closedShipment() {
      const ctx = await sealedShipment(1);
      await submitProofs(ctx, ctx.devices[0], makeEntries(ctx, 2));
      await closeShipment(ctx);
      return ctx;
    }

    it("records the attestation with correct fields", async () => {
      const ctx = await closedShipment();
      const chainHash = (await program.account.shipment.fetch(ctx.shipment)).chainHash;
      await attest(ctx.shipment, chainHash, { passed: {} });

      const acct = await program.account.shipment.fetch(ctx.shipment);
      assert.equal(acct.attestations.length, 1);
      const att = acct.attestations[0];
      assert.ok(att.verifier.equals(wallet.publicKey));
      assert.deepEqual(att.chainHashAtVerification, chainHash);
      assert.deepEqual(att.outcome, { passed: {} });
      assert.ok(att.verifiedAt.toNumber() > 0);
    });

    it("rejects attesting an open shipment", async () => {
      const ctx = await sealedShipment(1);
      const acct = await program.account.shipment.fetch(ctx.shipment);
      await expectError(() => attest(ctx.shipment, acct.chainHash, { passed: {} }), "ShipmentNotClosed");
    });

    it(`accepts ${3} attestations from different verifiers; the 4th fails`, async () => {
      assert.equal(MAX_ATTESTATIONS, 3);
      const ctx = await closedShipment();
      const chainHash = (await program.account.shipment.fetch(ctx.shipment)).chainHash;
      for (let i = 0; i < MAX_ATTESTATIONS; i++) {
        const v = Keypair.generate();
        await fund(v.publicKey, 1e7);
        await attest(ctx.shipment, chainHash, { passed: {} }, v);
      }
      assert.equal((await program.account.shipment.fetch(ctx.shipment)).attestations.length, MAX_ATTESTATIONS);
      await expectError(() => attest(ctx.shipment, chainHash, { inconclusive: {} }), "AttestationCapacityExceeded");
    });
  });
});
