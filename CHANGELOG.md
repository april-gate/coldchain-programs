# Changelog

- 2026-12-15 — `ProofEntry` gains `integrity_flag: u8` (0 = none, 1 = at least one integrity event this round), validated as 0 or 1 (`InvalidIntegrityFlag`, new error appended at the end so existing error codes keep their values) and emitted in `ProofSubmitted` as submitted. The chain-hash fold is unchanged. `MAX_DEVICES_PER_ADD` raised from 5 to 6. Breaking for clients: every `submit_proofs` entry must now include `integrityFlag`. Upgraded on devnet (same program ID) with the on-chain IDL; `idl/` matches it.
- 2026-12-11 — Build for **SBPF v3** (required for deploys since SIMD-0500): Agave CLI 4.4.2, platform-tools v1.57 (`anchor build --tools-version v1.57`), `anchor-lang` 0.32.3, `solana-sha256-hasher` 3.1.0 (`sha2` feature for off-chain builds). Deployed to devnet as `APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP` with the IDL on-chain (IDL account `7AhU82XnBpNEQ8Nks4QNyBqFkUPPqvV4DaySi6Y4kupC`).
- 2026-12-10 — **New release, new program ID `APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP`** (the old devnet program `APRBVwwJ…` keeps the old layout; no migration). Device keys now live inside the `Shipment` account; `DeviceRegistry`, `DeviceAssignment`, `register_device`, `assign_device`, `end_assignment` and `submit_proof` are removed.
  - New `Config` singleton with the provisioning authority (`initialize_config`, signed by the upgrade authority; `set_provisioning_authority`).
  - `create_shipment` takes `expected_device_count` (1..=32) and sizes the account for it.
  - New `add_devices`: provisioning authority plus every device co-signs against the manifest commitment; the shipment seals automatically when the list is full.
  - New `submit_proofs`: batched proofs from a listed device, only after seal and before close; timestamps strictly increase and are never later than the block time.
  - The hash-chain fold now also binds the submitting device key and the proof timestamp.
  - Attestation slots reduced from 8 to 3.
  - All rules moved to plain Rust in `logic.rs`, with host unit tests; `genesis_hash` and `fold_chain_hash` are public for off-chain verifiers.
  - Limits: 5 devices per `add_devices`, 20 proofs per `submit_proofs`, both below the measured transaction-size maxima (6 and 21) and to be tuned during testing. Rent for a 5-device shipment: about 0.0075 SOL.
- 2026-05-31 — Add on-chain hash-chain integrity anchor: `Shipment.chain_hash` commits to the full ordered proof history, folded on each `submit_proof`. See [docs/design/PROOF_HASH_CHAIN.md](docs/design/PROOF_HASH_CHAIN.md).
- 2026-05-31 — Add verification attestation layer: `attest_shipment_verification` records additive, multi-party off-chain verification outcomes on closed shipments. See [docs/design/VERIFY_ATTESTATION.md](docs/design/VERIFY_ATTESTATION.md).
