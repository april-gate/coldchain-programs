# Claude Code Instructions: Solana program — Option A (device keys inside the Shipment)

*Target repo: `coldchain-programs`, program `device_registry` (Anchor 0.32). Written 2026-12-09, revised 2026-12-10 (one `add_devices` that seals automatically; pure logic separated for testing; off-chain details moved out). Replaces the per-device account model (`DeviceRegistry` + `DeviceAssignment`) with device keys stored inside the Shipment account, and adds the hardening agreed in review. Cut as a new release. This document covers the on-chain program only.*

---

## Why
- Devices aren't significant on-chain individually. Their readings are combined off-chain into one proof per interval. The chain needs the shipment, its sealed device list and its proofs.
- Devices aren't reused across shipments without full re-provisioning, so a permanent per-device account adds nothing and costs rent.
- Cost per 5-device shipment drops from about 0.028 SOL to about 0.011 SOL in rent, before the attestation change below.

## Decisions (agreed)
1. **Device keys live in the Shipment account.** No `DeviceRegistry` or `DeviceAssignment` accounts.
2. **Devices are added in a final step**, after they're ready, by April Gate. Nothing before that touches the chain.
3. **Only April Gate's provisioning authority can add devices, and every device co-signs its own addition** against the shipment's manifest commitment.
4. **Expected device count is set at creation. The shipment seals automatically when the list reaches that count.** There is no remove and no separate seal step. A shipment that never seals can never accept proofs; it can be closed and replaced.
5. **Proofs only after seal, only before close, only from a listed device key** that signs the transaction (keep today's signer pattern; no Ed25519 precompile).
6. **Proofs are batched.** One transaction can carry several proofs. Batches may span transactions. Timestamps must strictly increase across the whole shipment and never be later than the block time.
7. **The chain hash covers the submitting device and the timestamp**, not just the commitment and sequence.
8. **Attestation slots: 3** (was 8).
9. **No on-chain revocation for now.**
10. **Deployment:** deploy upgradable; after the first real shipments run cleanly for a few weeks on mainnet, remove the upgrade authority permanently.
11. **Rules live in plain Rust functions, separate from the Anchor handlers** (section 3), so they can be property-tested and fuzzed later without restructuring.

---

## 1. Accounts

### `Config` (singleton, new)
- Seeds `[b"config"]`.
- Fields: `provisioning_authority: Pubkey`, `bump: u8`.

### `Shipment` (changed)
Keep: `authority`, `nonce`, `manifest_commitment`, `proof_count`, `last_commitment`, `created_at`, `chain_hash`, `closed`, `bump`, `attestations`.

Add:
- `expected_device_count: u8` (1..=`MAX_DEVICES`, set at creation)
- `sealed: bool` (set automatically by `add_devices`)
- `last_proof_timestamp: i64` (0 until the first proof)
- `devices: Vec<DeviceEntry>`

`DeviceEntry`:
- `device_key: Pubkey`: the device's Solana key. Signs proof transactions.
- `identity_pubkey: [u8; 33]`: the device's P-256 public key, compressed. Stored for off-chain use; the program only checks its format.
- `proof_count: u32`: proofs submitted by this device, for accounting.

Constants: `MAX_DEVICES = 32`, `MAX_ATTESTATIONS = 3`, `MAX_DEVICES_PER_ADD` (measured, expected about 7; see section 2), `MAX_PROOFS_PER_TX` (measured, expected about 20).

**Space:** allocate for the actual `expected_device_count` at creation, not for `MAX_DEVICES`. Compute `space` from the instruction argument, e.g. `Shipment::space(expected_device_count)`. Update the `attestations` `max_len` literal to 3.

### Removed
`DeviceRegistry`, `DeviceAssignment`, `DeviceId`, and their events and errors.

## 2. Instructions

### `initialize_config(provisioning_authority: Pubkey)`
- One time. Signed by the program's upgrade authority. Verify against the program data account's `upgrade_authority_address`.
- Creates `Config`.

### `set_provisioning_authority(new: Pubkey)`
- Signed by the current `provisioning_authority`. Lets the key be rotated after the upgrade authority is gone.

### `create_shipment(nonce: [u8; 32], manifest_commitment: [u8; 32], expected_device_count: u8)`
- As today, plus `expected_device_count` (reject 0 or > `MAX_DEVICES`), `sealed = false`, empty `devices`.
- Seeds unchanged: `[b"shipment", authority, nonce]`.
- The program can't read the off-chain manifest, so the count is passed as a plain argument.

### `add_devices(manifest_commitment: [u8; 32], identity_pubkeys: Vec<[u8; 33]>)`
**Accounts:**
- `shipment` (mut), `config`, `provisioning_authority` (signer, must equal `config.provisioning_authority`)
- One device account per entry in `remaining_accounts`, in the same order as `identity_pubkeys`, **each one a signer**. A device's account key is its `device_key`.

**Require:**
- not sealed, not closed
- `manifest_commitment == shipment.manifest_commitment`
- `1 <= identity_pubkeys.len() <= MAX_DEVICES_PER_ADD`
- `identity_pubkeys.len() == remaining_accounts.len()`, and every remaining account `is_signer`
- no device key already listed, and no duplicates within the call
- `devices.len() + new entries <= expected_device_count`
- each `identity_pubkey` starts with 0x02 or 0x03

**Effect:**
- Append the `DeviceEntry`s. Emit one `DeviceAdded { shipment, device_key, identity_pubkey }` per device.
- **If `devices.len() == expected_device_count` after appending: set `sealed = true` and emit `ShipmentSealed { shipment, device_count }`.**
- Shipments with more than `MAX_DEVICES_PER_ADD` devices call this more than once, back to back. The call that reaches the count seals.

**Transaction size:** each device adds about 130 bytes (64-byte signature, 32-byte key, 33-byte identity key, 1-byte index); the fixed part is about 280 bytes; the limit is 1,232 bytes, and signer keys can't use lookup tables. So expect about 7 devices per call. **Measure the real maximum in a test and set `MAX_DEVICES_PER_ADD` to it.**

### `submit_proofs(entries: Vec<ProofEntry>)`
`ProofEntry`:
- `commitment: [u8; 32]` (opaque to the program)
- `timestamp: i64`
- `devices_reporting: u8`
- `devices_in_agreement: u8`

Signer: `submitter`, which must equal some `devices[i].device_key`.

Require:
- sealed
- not closed
- `1 <= entries.len() <= MAX_PROOFS_PER_TX`. Pick the largest value that fits a 1,232-byte transaction and the compute budget, with headroom (about 20 should fit; measure it in a test).
- For each entry, in order:
  - `timestamp > shipment.last_proof_timestamp`
  - `timestamp <= Clock::unix_timestamp`
  - `devices_in_agreement <= devices_reporting <= expected_device_count`

For each entry, in order:
- New fold:
  `chain_hash = sha256(prev_chain_hash ‖ commitment ‖ sequence_le(u32) ‖ device_key(32) ‖ timestamp_le(i64))`
- `proof_count += 1`, `devices[i].proof_count += 1`, `last_commitment = commitment`, `last_proof_timestamp = timestamp`.
- Emit `ProofSubmitted { shipment, device_key, sequence, commitment, timestamp, devices_reporting, devices_in_agreement, chain_hash_after }`.

A submitter with more queued proofs than fit sends several transactions. Ordering across them is enforced by `last_proof_timestamp` and the sequence.

Replaces `submit_proof`.

### `close_shipment()`
Unchanged (shipment authority only, one-way). Closing an unsealed shipment is allowed.

### `attest_shipment_verification(...)`
Unchanged apart from `MAX_ATTESTATIONS = 3`. The signature-verification TODO stays as is for this release.

### Removed
`register_device`, `assign_device`, `end_assignment`. There is no `remove_device` and no separate `seal_shipment`.

## 3. Code structure: rules in plain Rust, separate from Anchor
Every rule lives in a plain Rust module that knows nothing about Anchor accounts, signers or the Solana runtime. The Anchor handlers only load accounts, collect inputs (signer flags, clock time, arguments), call these functions, and write the results back.

**Module:** `programs/device-registry/src/logic.rs` (or a `logic/` folder). No `anchor_lang` imports except plain types if unavoidable; use `[u8; 32]` for keys. Errors are a plain enum that the handlers map to `ColdchainError`.

**Functions (names indicative):**
- `genesis_hash(shipment_key: [u8; 32], created_at: i64) -> [u8; 32]`
- `fold_chain_hash(prev: [u8; 32], commitment: [u8; 32], sequence: u32, device_key: [u8; 32], timestamp: i64) -> [u8; 32]`
- `validate_device_count(expected: u8) -> Result<(), LogicError>`
- `validate_add_devices(state: &ShipmentView, manifest_commitment: [u8; 32], new: &[NewDevice]) -> Result<AddOutcome, LogicError>`, where `NewDevice` carries the device key, identity key and its signer flag, and `AddOutcome` returns the entries to append and whether the shipment becomes sealed
- `validate_proof_batch(state: &ShipmentView, submitter: [u8; 32], now: i64, entries: &[ProofEntry]) -> Result<BatchOutcome, LogicError>`, where `BatchOutcome` returns the new chain hash, the new counters and the new `last_proof_timestamp`, computed entry by entry

`ShipmentView` is a plain struct with just the fields the rules need (`manifest_commitment`, `expected_device_count`, `sealed`, `closed`, `devices`, `proof_count`, `chain_hash`, `last_proof_timestamp`).

**Rules:**
- **The functions return outcomes and never mutate.** The handler writes the outcome back only if the whole call validated, so a rejected call changes nothing.
- **No logic in the handlers** beyond account loading, the signer and constraint checks Anchor does itself, and writing the outcome. Every condition listed in section 2 is checked inside a `logic` function.
- **Export `fold_chain_hash` and `genesis_hash`** (a small public crate or module) so off-chain verifiers use the identical code.
- **Unit-test the module with plain `cargo test`** (host, no Solana): one test per rule in section 2, plus a known-answer test for `fold_chain_hash`.

## 4. Errors to add
`ProvisioningAuthorityMismatch`, `ManifestMismatch`, `ShipmentSealed`, `ShipmentNotSealed`, `DeviceAlreadyListed`, `DuplicateDeviceInCall`, `DeviceListFull`, `DeviceSignatureMissing`, `DeviceAccountCountMismatch`, `UnknownDevice`, `InvalidIdentityKey`, `InvalidDeviceCount`, `TooManyDevicesInCall`, `TimestampNotIncreasing`, `TimestampInFuture`, `InvalidReportCounts`, `TooManyProofs`, `EmptyBatch`.

## 5. Tests (rewrite `tests/device-registry.ts`)
- **Config:** only the upgrade authority can initialize; only the current provisioning authority can rotate.
- **Create:** count 0 or > 32 rejected; account size matches the count.
- **add_devices:**
  - Without the provisioning authority → rejected.
  - With one device account not signing → `DeviceSignatureMissing`.
  - Account count ≠ key count → rejected.
  - Wrong `manifest_commitment` → `ManifestMismatch`.
  - Duplicate within the call, or already listed → rejected.
  - Exceeding the expected count → `DeviceListFull`.
  - Bad identity-key prefix → rejected.
- **Auto-seal:**
  - 5 of 5 in one call → sealed, `ShipmentSealed` emitted.
  - A 10-device shipment in two calls → not sealed after the first, sealed after the second.
  - Any `add_devices` after sealing → `ShipmentSealed`.
- **Measure:** the maximum devices per `add_devices` transaction, and the maximum proofs per `submit_proofs` transaction (transaction size and compute units). Assert both constants fit.
- **Proofs:**
  - On an unsealed shipment → `ShipmentNotSealed`.
  - From an unlisted signer → `UnknownDevice`.
  - After close → rejected.
  - A timestamp equal to or before the last → rejected, including across two transactions.
  - Future timestamp → rejected.
  - `devices_in_agreement > devices_reporting` → rejected.
  - Empty batch / too many → rejected.
- **Close:** closing an unsealed shipment works; it then can't be sealed or receive proofs.
- **Chain hash:** recompute off-chain from the emitted events (genesis + every fold, including `device_key` and `timestamp`) and match `shipment.chain_hash`. Swapping two proofs, or changing the submitting device, gives a different hash.
- **Attestations:** the 4th → `AttestationCapacityExceeded`.
- **Rent:** log the rent-exempt minimum for a 5-device shipment in the test output.
- **Logic module:** the host unit tests from section 3 run in CI alongside the TypeScript tests.

## 6. Deployment
- Use a **new program ID** for this release (old devnet accounts use the old layout and can't be read by the new program). Keep the old program on devnet only. Don't migrate.
- Devnet: deploy upgradable, initialize `Config`, run the full flow (create → `add_devices` with 5 device co-signers → auto-seal → batched proofs → close → attest).
- Mainnet: deploy upgradable. After the first real shipments run cleanly for a few weeks: `solana program set-upgrade-authority <PROGRAM_ID> --final`. Record the date and transaction in `CHANGELOG.md`.
- Update `README.md` (account model, instruction table, rent per shipment) and `CHANGELOG.md`. The README describes the program's interface only: `commitment` is an opaque 32-byte value produced off-chain. Don't document how off-chain components build it.

## Out of scope
Property testing and fuzzing (separate follow-ups; section 3 prepares for them). On-chain revocation. On-chain verification of attestation signatures. All off-chain components (device firmware, provisioning tooling, backend), which are specified separately.
