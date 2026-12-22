# coldchain-programs

Solana on-chain programs for [April Gate](https://aprilgatehq.com) — tamper-evident cold chain verification for pharmaceutical cargo.

This repository contains the on-chain component: shipments with their sealed device lists, batched device proofs folded into a per-shipment hash chain, and verification attestations. The off-chain consensus engine lives in [coldchain-core](https://github.com/april-gate/coldchain-core).

> **Colosseum May 2026 submission:** [`colosseum-submission-may2026`](https://github.com/april-gate/coldchain-programs/releases/tag/colosseum-submission-may2026). Devnet program: `APRu6WGxe1NC4X2FrcLpujRRtqLNfMTSt6fYp5wQZVtP`.
>
> Main branch reflects active post-submission development.

## Program

| Name | Program ID |
|---|---|
| `device_registry` | `APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP` |

The program is pinned to this address on every cluster. The deploy keypair lives at `APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP.json` at the repo root (gitignored). Its filename is its public key.

The previous release (per-device `DeviceRegistry` / `DeviceAssignment` accounts) remains on devnet at `APRBVwwJJeStD5wShyg4HivneDYj4TCPYKtSFX5F4jez`. Its accounts use the old layout and are not readable by this program; they are not migrated.

## Architecture

April Gate is structured as three layers, each with a distinct responsibility and trust model:

**On-chain witness (this program).** A Solana program that records each shipment's sealed device list, the ordered stream of proofs its devices submit, its close, and independent verification attestations. It checks who may add devices and who may submit proofs, and folds every proof into a per-shipment hash chain. It does not interpret the proofs.

**Operator authority.** The shipment authority key creates each shipment and closes it when the shipment completes. The chain binds the off-chain manifest via a 32-byte commitment.

**Off-chain data availability.** Operational detail that does not belong on a public chain lives in customer-controlled storage, consumed by insurers, lawyers, and auditors alongside the on-chain record. This layer lives in [coldchain-core](https://github.com/april-gate/coldchain-core).

The chain alone answers a single factual question: *which devices were sealed onto a shipment, and which proofs did they anchor, in what order, before it closed?* Whether that record meets a shipment's compliance bar is determined off-chain by parties holding the manifest.

## Why this design

Devices aren't significant on-chain individually: their readings are combined off-chain into one proof per interval, and a device isn't reused across shipments without full re-provisioning. So the program keeps no per-device accounts. Device keys live inside the shipment they serve, which cuts rent per shipment and keeps every check on a single account.

1. **Provisioned device list.** Only April Gate's provisioning authority can add devices, and every device co-signs its own addition against the shipment's manifest commitment. The expected device count is fixed at creation; the shipment **seals automatically** when the list reaches it. There is no remove and no separate seal step.
2. **Proofs only from listed devices.** A proof is accepted only after seal and before close, and only from a listed device key that signs the transaction. Proofs are batched; timestamps strictly increase across the whole shipment and are never later than the block time.
3. **Hash chain.** Every proof is folded into `chain_hash`, binding its commitment, sequence, submitting device and timestamp. Anyone can recompute it from the emitted events and compare it with the account.
4. **Attestations.** After close, up to 3 independent verifiers can record an outcome pinned to the `chain_hash` they verified.

The rules are plain Rust functions in `programs/device-registry/src/logic.rs`, separate from the Anchor handlers, so they can be unit-tested on the host. `logic::genesis_hash` and `logic::fold_chain_hash` are public so off-chain verifiers use the same code.

## Account model

```
Config                  PDA: [b"config"]                  (singleton)
  ├── provisioning_authority 32 B
  └── bump                    1 B

Shipment                PDA: [b"shipment", authority, nonce]
  ├── authority              32 B
  ├── nonce                  32 B  (unguessable shipment identifier)
  ├── manifest_commitment    32 B  (binds the off-chain manifest)
  ├── proof_count             4 B
  ├── last_commitment        32 B
  ├── created_at              8 B
  ├── chain_hash             32 B  (hash chain over all proofs)
  ├── closed                  1 B  (one-way)
  ├── bump                    1 B
  ├── expected_device_count   1 B  (1..=32, fixed at creation)
  ├── sealed                  1 B  (set when the device list is full)
  ├── last_proof_timestamp    8 B
  ├── devices         4 + 69·n B  (n = expected_device_count)
  │     └── DeviceEntry { device_key 32 B, identity_pubkey 33 B, proof_count 4 B }
  └── attestations   4 + 137·3 B
```

The shipment account is sized for exactly `expected_device_count` devices: 611 + 69·n bytes. A 5-device shipment is 956 bytes, about **0.0075 SOL** rent-exempt; each extra device adds about 0.00048 SOL.

`identity_pubkey` is the device's compressed P-256 key, stored for off-chain use; the program only checks its prefix (0x02 or 0x03). `device_key` is the device's Solana key, which signs its proof transactions.

There is no per-proof account. Each proof is a `ProofSubmitted` event in the transaction log, retrievable via standard RPC (`getSignaturesForAddress` on the shipment, then parse each transaction's events).

Limits (exported as IDL constants): `MAX_DEVICES = 32`, `MAX_ATTESTATIONS = 3`, `MAX_DEVICES_PER_ADD = 6`, `MAX_PROOFS_PER_TX = 20`. The last two are bounded by the 1,232-byte transaction limit (measured with a separate fee payer, leaving room for a priority-fee instruction); the test suite measures the real maxima and checks they fit.

### Proofs

Each proof is one round of the shipment and records three public facts, alongside an opaque 32-byte `commitment` produced off-chain:

| Field | Meaning |
|---|---|
| `devices_reporting` (NR) | devices that responded this round |
| `devices_in_agreement` (NC) | devices that were compliant this round |
| `integrity_flag` | 0 = none, 1 = at least one device reported an integrity event this round |

The program records these facts without judging them. It checks only that they are well-formed (`NC <= NR <= expected_device_count`, flag 0 or 1) and emits them in `ProofSubmitted` exactly as submitted. No temperatures go on-chain.

Compliance is decided by a reader, applying the rule in the shipment's committed config. For example, the Essential rule counts a round as compliant only when NC = NR = NT (the expected device count) and `integrity_flag` is 0.

## Hash chain

```
genesis    = SHA256("april-gate-shipment-genesis-v1" ‖ shipment ‖ created_at_le(i64))
chain_hash = SHA256(prev ‖ commitment ‖ sequence_le(u32) ‖ device_key ‖ timestamp_le(i64))
```

`sequence` is the shipment's `proof_count` before the proof (0 for the first). `commitment` is an opaque 32-byte value produced off-chain; the program does not interpret it.

## IDL

The program's interface is published in two places:

- **In this repo:** [`idl/device_registry.json`](idl/device_registry.json) (Anchor IDL) and [`idl/device_registry.ts`](idl/device_registry.ts) (TypeScript types). Copied from `target/` after each build that changes the interface; they match the program deployed on devnet.
- **On-chain:** `anchor idl fetch APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP --provider.cluster devnet`

After changing the interface, rebuild, redeploy (`anchor deploy` also upgrades the on-chain IDL) and refresh the copies:

```bash
cp target/idl/device_registry.json target/types/device_registry.ts idl/
```

## Instructions

| Instruction | Signers | Purpose |
|---|---|---|
| `initialize_config(provisioning_authority)` | program upgrade authority | One time. Create `Config`. |
| `set_provisioning_authority(new)` | current provisioning authority | Rotate the provisioning key. |
| `create_shipment(nonce, manifest_commitment, expected_device_count)` | shipment authority | Create a shipment sized for `expected_device_count` devices. |
| `add_devices(manifest_commitment, identity_pubkeys)` | provisioning authority + every device being added | Append devices (device accounts in `remaining_accounts`, same order as `identity_pubkeys`). Seals the shipment when the count is reached. |
| `submit_proofs(entries)` | a listed device | Anchor a batch of proofs `{ commitment, timestamp, devices_reporting, devices_in_agreement, integrity_flag }`. |
| `close_shipment()` | shipment authority | One-way. Allowed whether or not the shipment was sealed. |
| `attest_shipment_verification(chain_hash, outcome, signature)` | any verifier | Record a verification outcome on a closed shipment (max 3). |

Events: `ProvisioningAuthoritySet`, `ShipmentCreated`, `DeviceAdded` (one per device), `ShipmentSealed`, `ProofSubmitted` (one per proof), `ShipmentClosed`, `ShipmentAttested`.

A shipment that never seals can never accept proofs; close it and create a replacement.

## Quick start

### Prerequisites

- Rust + Cargo
- [Solana CLI](https://docs.anza.xyz/cli/install) (Anza Agave 4.4.2+; ships `cargo-build-sbf` 4.5 with platform-tools v1.57)
- [Anchor](https://www.anchor-lang.com/docs/installation) CLI and `anchor-lang` 0.32.3

The program must be built for **SBPF v3**. Since SIMD-0500 (devnet 2026-12-02, mainnet 2026-12-10), clusters reject deploys, upgrades and finalization (`--final`) of SBPF v0, v1 and v2 programs with `invalid account data for instruction` (`Detected sbpf_version required by the executable which are not enabled`).
- Node.js 18+ and Yarn

### Build

Anchor expects the program keypair at `target/deploy/device_registry-keypair.json`. Copy it into place from the canonical location at the repo root:

```bash
yarn install
mkdir -p target/deploy
cp APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP.json target/deploy/device_registry-keypair.json
anchor build --tools-version v1.57
```

`--tools-version v1.57` is required: Anchor 0.32.3 defaults to platform-tools v1.51.1, whose Cargo (1.84) can't read current dependency manifests, and v3 needs platform-tools v1.56+. The build targets SBPF v3 by default. To confirm:

```bash
~/.cache/solana/v1.57/platform-tools/llvm/bin/llvm-readelf -h target/deploy/device_registry.so | grep Flags   # 0x3
```

Verify the program ID matches:

```bash
anchor keys list
# device_registry: APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP
```

### Test

Rule unit tests (host, no Solana):

```bash
cargo test -p device-registry --lib
```

Integration tests against an ephemeral local validator (the program is deployed upgradeable, with the wallet as upgrade authority, so `initialize_config` can run):

```bash
anchor build --tools-version v1.57 && anchor test --skip-build
```

(`anchor test` can't pass `--tools-version` to its own build step, so build first and skip it.)

The suite covers config initialization and rotation, shipment sizing, every `add_devices` rejection, auto-seal (one call and two calls), every `submit_proofs` rejection, close, a full off-chain recomputation of `chain_hash` from events, attestation capacity, and measures the per-transaction limits and the rent for a 5-device shipment.

### Deploy to devnet

```bash
anchor build --tools-version v1.57            # SBPF v3 binary + IDL
anchor deploy --provider.cluster devnet       # deploys upgradable and uploads the IDL; your wallet is the upgrade authority
anchor idl fetch APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP --provider.cluster devnet   # check the on-chain IDL
```

Then initialize `Config` once (signed by the upgrade authority; the provisioning authority defaults to the same wallet), and optionally run the full flow once (create → `add_devices` with 5 co-signers → auto-seal → batched proofs → close → attest, with an off-chain `chain_hash` check):

```bash
export TS_NODE_PROJECT=tsconfig.json ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/AprilGate/wallet.json
node --no-experimental-strip-types -r ts-node/register -e 'require("./scripts/initialize-config.ts")'   # PROVISIONING_AUTHORITY=<pubkey> to use another key
node --no-experimental-strip-types -r ts-node/register -e 'require("./scripts/devnet-flow.ts")'
```

(The scripts are loaded through `ts-node/register` because `package.json` is `"type": "module"` and Node 24 would otherwise try to run the `.ts` files itself.)

**Clients:** use `"confirmed"` commitment for the `Connection` itself, not only for the provider options. With Anchor's default `"processed"`, transactions sent to devnet fail with `Blockhash not found`.

If a deploy fails after the upload, the CLI leaves a buffer holding the rent. List it with `solana program show --buffers`, then either finish from it (`solana program deploy --buffer <BUFFER> --program-id target/deploy/device_registry-keypair.json`) or reclaim it (`solana program close <BUFFER>`).

Then, once, call `initialize_config` from the upgrade-authority wallet with April Gate's provisioning key. The full flow is: `create_shipment` → `add_devices` (with every device co-signing) → auto-seal → `submit_proofs` → `close_shipment` → `attest_shipment_verification`.

### Mainnet

Deploy upgradable. After the first real shipments have run cleanly for a few weeks, remove the upgrade authority permanently and record the date and transaction in `CHANGELOG.md`:

```bash
solana program set-upgrade-authority APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP --final
```

The provisioning key can still be rotated afterwards with `set_provisioning_authority`.

## Project structure

```
.
├── APRN34...json                       Program deploy keypair (= program ID, gitignored)
├── Anchor.toml                         Anchor workspace config
├── Cargo.toml                          Rust workspace config
├── package.json                        TypeScript test dependencies
├── tsconfig.json
│
├── programs/device-registry/
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs                      #[program] entry point + dispatch
│       ├── logic.rs                    All rules, plain Rust, with host unit tests
│       ├── state.rs                    Account types and IDL constants
│       ├── errors.rs                   Error codes
│       ├── events.rs                   Emitted events
│       └── instructions/
│           ├── initialize_config.rs
│           ├── set_provisioning_authority.rs
│           ├── create_shipment.rs
│           ├── add_devices.rs
│           ├── submit_proofs.rs
│           ├── close_shipment.rs
│           └── attest_shipment_verification.rs
│
└── tests/
    └── device-registry.ts              Integration tests (mocha + chai)
```

## Roadmap

- **On-chain revocation** of a listed device.
- **On-chain verification of attestation signatures** (the instructions-sysvar account is already in place).
- **Property testing and fuzzing** of `logic.rs`.
- **Open-source verification tooling.** A CLI that reconstructs a shipment's full proof history from the transaction log, checks it against `chain_hash`, and prints a compliance verdict against the off-chain manifest — making the on-chain record independently auditable by anyone, without trusting the operator's API.
- **Immutable program.** Remove the upgrade authority once mainnet shipments have run cleanly for a few weeks (see Mainnet above).

## License

Apache 2.0

---

Built for the [Solana Frontier Hackathon](https://colosseum.com/frontier) — Colosseum, May 2026.
