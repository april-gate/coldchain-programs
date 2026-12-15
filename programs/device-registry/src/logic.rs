//! The program's rules, as plain Rust.
//!
//! Nothing in this module knows about Anchor accounts, signers or the Solana
//! runtime. The Anchor handlers load accounts, collect inputs (signer flags,
//! clock time, instruction arguments), call these functions, and write the
//! returned outcome back only if the whole call validated. The functions never
//! mutate their inputs, so a rejected call changes nothing.
//!
//! Keys are plain `[u8; 32]`. Errors are [`LogicError`], which the handlers map
//! to `ColdchainError`.
//!
//! [`genesis_hash`] and [`fold_chain_hash`] are public so off-chain verifiers
//! can reproduce a shipment's `chain_hash` with the identical code.

use solana_sha256_hasher::hashv;

/// Most devices a shipment can list.
pub const MAX_DEVICES: u8 = 32;
/// Attestation slots per shipment.
pub const MAX_ATTESTATIONS: u8 = 3;
/// Most devices one `add_devices` call can add. Bounded by the 1,232-byte
/// transaction limit (every device co-signs, and signer keys can't use lookup
/// tables). Set to the measured size limit with a separate fee payer, which
/// still leaves room for a priority-fee instruction.
/// `tests/device-registry.ts` measures the real maximum and checks that it fits.
pub const MAX_DEVICES_PER_ADD: u8 = 6;
/// Most proofs one `submit_proofs` call can carry. Bounded by the transaction
/// size and the compute budget. Safe target, below the measured size limit
/// (21 with a separate fee payer); `tests/device-registry.ts` checks that it fits.
pub const MAX_PROOFS_PER_TX: u8 = 20;

/// Domain separator for the genesis chain hash.
pub const GENESIS_DOMAIN: &[u8] = b"april-gate-shipment-genesis-v1";

/// Rule violations. Each maps one-to-one to a `ColdchainError` variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogicError {
    Unauthorized,
    ProvisioningAuthorityMismatch,
    ShipmentClosed,
    ShipmentNotClosed,
    ShipmentSealed,
    ShipmentNotSealed,
    ManifestMismatch,
    DeviceAlreadyListed,
    DuplicateDeviceInCall,
    DeviceListFull,
    DeviceSignatureMissing,
    DeviceAccountCountMismatch,
    UnknownDevice,
    InvalidIdentityKey,
    InvalidDeviceCount,
    TooManyDevicesInCall,
    TimestampNotIncreasing,
    TimestampInFuture,
    InvalidReportCounts,
    InvalidIntegrityFlag,
    TooManyProofs,
    EmptyBatch,
    AttestationCapacityExceeded,
    ArithmeticOverflow,
}

pub type LogicResult<T> = Result<T, LogicError>;

/// One listed device, as the rules see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceRecord {
    pub device_key: [u8; 32],
    pub identity_pubkey: [u8; 33],
    pub proof_count: u32,
}

/// The shipment fields the rules need.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShipmentView {
    pub manifest_commitment: [u8; 32],
    pub expected_device_count: u8,
    pub sealed: bool,
    pub closed: bool,
    pub devices: Vec<DeviceRecord>,
    pub proof_count: u32,
    pub chain_hash: [u8; 32],
    pub last_proof_timestamp: i64,
}

/// A device account passed to `add_devices`: its key and whether it signed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceAccountRef {
    pub key: [u8; 32],
    pub is_signer: bool,
}

/// A device to add: its key, its identity key and whether it signed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NewDevice {
    pub device_key: [u8; 32],
    pub identity_pubkey: [u8; 33],
    pub is_signer: bool,
}

/// What `add_devices` writes back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddOutcome {
    /// Entries to append, in call order, each with `proof_count == 0`.
    pub entries: Vec<DeviceRecord>,
    /// True if the list reaches `expected_device_count` with these entries.
    pub sealed: bool,
}

/// One proof in a `submit_proofs` batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProofInput {
    pub commitment: [u8; 32],
    pub timestamp: i64,
    pub devices_reporting: u8,
    pub devices_in_agreement: u8,
    pub integrity_flag: u8,
}

/// Per-proof result, for the handler's events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcceptedProof {
    pub sequence: u32,
    pub chain_hash_after: [u8; 32],
}

/// What `submit_proofs` writes back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchOutcome {
    /// Index of the submitting device in `devices`.
    pub device_index: usize,
    /// The submitting device's new `proof_count`.
    pub device_proof_count: u32,
    pub proof_count: u32,
    pub chain_hash: [u8; 32],
    pub last_commitment: [u8; 32],
    pub last_proof_timestamp: i64,
    /// One per entry, in order.
    pub accepted: Vec<AcceptedProof>,
}

// ── Hash chain ─────────────────────────────────────────────────────────────────

/// `SHA256(GENESIS_DOMAIN ‖ shipment_key ‖ created_at_le(i64))`.
pub fn genesis_hash(shipment_key: [u8; 32], created_at: i64) -> [u8; 32] {
    hashv(&[GENESIS_DOMAIN, &shipment_key, &created_at.to_le_bytes()]).to_bytes()
}

/// `SHA256(prev ‖ commitment ‖ sequence_le(u32) ‖ device_key ‖ timestamp_le(i64))`.
pub fn fold_chain_hash(
    prev: [u8; 32],
    commitment: [u8; 32],
    sequence: u32,
    device_key: [u8; 32],
    timestamp: i64,
) -> [u8; 32] {
    hashv(&[
        &prev,
        &commitment,
        &sequence.to_le_bytes(),
        &device_key,
        &timestamp.to_le_bytes(),
    ])
    .to_bytes()
}

// ── Config ─────────────────────────────────────────────────────────────────────

/// The signer must be the configured provisioning authority.
pub fn check_provisioning_authority(configured: [u8; 32], signer: [u8; 32]) -> LogicResult<()> {
    if configured != signer {
        return Err(LogicError::ProvisioningAuthorityMismatch);
    }
    Ok(())
}

/// `initialize_config` must be signed by the program's upgrade authority.
/// `upgrade_authority` is `None` once the program is immutable.
pub fn check_upgrade_authority(
    upgrade_authority: Option<[u8; 32]>,
    signer: [u8; 32],
) -> LogicResult<()> {
    match upgrade_authority {
        Some(a) if a == signer => Ok(()),
        _ => Err(LogicError::Unauthorized),
    }
}

// ── Shipment ───────────────────────────────────────────────────────────────────

/// `1 <= expected <= MAX_DEVICES`.
pub fn validate_device_count(expected: u8) -> LogicResult<()> {
    if expected == 0 || expected > MAX_DEVICES {
        return Err(LogicError::InvalidDeviceCount);
    }
    Ok(())
}

/// Pair the `identity_pubkeys` argument with the device accounts passed in
/// `remaining_accounts`, in order.
pub fn pair_devices(
    identity_pubkeys: &[[u8; 33]],
    accounts: &[DeviceAccountRef],
) -> LogicResult<Vec<NewDevice>> {
    if identity_pubkeys.len() != accounts.len() {
        return Err(LogicError::DeviceAccountCountMismatch);
    }
    Ok(identity_pubkeys
        .iter()
        .zip(accounts)
        .map(|(id, acc)| NewDevice {
            device_key: acc.key,
            identity_pubkey: *id,
            is_signer: acc.is_signer,
        })
        .collect())
}

/// Rules for `add_devices`. Seals the shipment when the list reaches
/// `expected_device_count`.
pub fn validate_add_devices(
    state: &ShipmentView,
    manifest_commitment: [u8; 32],
    new: &[NewDevice],
) -> LogicResult<AddOutcome> {
    if state.closed {
        return Err(LogicError::ShipmentClosed);
    }
    if state.sealed {
        return Err(LogicError::ShipmentSealed);
    }
    if manifest_commitment != state.manifest_commitment {
        return Err(LogicError::ManifestMismatch);
    }
    if new.is_empty() {
        return Err(LogicError::EmptyBatch);
    }
    if new.len() > MAX_DEVICES_PER_ADD as usize {
        return Err(LogicError::TooManyDevicesInCall);
    }

    for (i, d) in new.iter().enumerate() {
        if !d.is_signer {
            return Err(LogicError::DeviceSignatureMissing);
        }
        if d.identity_pubkey[0] != 0x02 && d.identity_pubkey[0] != 0x03 {
            return Err(LogicError::InvalidIdentityKey);
        }
        if new[..i].iter().any(|p| p.device_key == d.device_key) {
            return Err(LogicError::DuplicateDeviceInCall);
        }
        if state.devices.iter().any(|e| e.device_key == d.device_key) {
            return Err(LogicError::DeviceAlreadyListed);
        }
    }

    let total = state.devices.len() + new.len();
    if total > state.expected_device_count as usize {
        return Err(LogicError::DeviceListFull);
    }

    Ok(AddOutcome {
        entries: new
            .iter()
            .map(|d| DeviceRecord {
                device_key: d.device_key,
                identity_pubkey: d.identity_pubkey,
                proof_count: 0,
            })
            .collect(),
        sealed: total == state.expected_device_count as usize,
    })
}

/// Rules for `submit_proofs`. Entries are applied in order; each must have a
/// timestamp strictly after the previous one (across the whole shipment) and
/// no later than `now`.
pub fn validate_proof_batch(
    state: &ShipmentView,
    submitter: [u8; 32],
    now: i64,
    entries: &[ProofInput],
) -> LogicResult<BatchOutcome> {
    if !state.sealed {
        return Err(LogicError::ShipmentNotSealed);
    }
    if state.closed {
        return Err(LogicError::ShipmentClosed);
    }
    if entries.is_empty() {
        return Err(LogicError::EmptyBatch);
    }
    if entries.len() > MAX_PROOFS_PER_TX as usize {
        return Err(LogicError::TooManyProofs);
    }
    let device_index = state
        .devices
        .iter()
        .position(|d| d.device_key == submitter)
        .ok_or(LogicError::UnknownDevice)?;

    let mut chain_hash = state.chain_hash;
    let mut proof_count = state.proof_count;
    let mut device_proof_count = state.devices[device_index].proof_count;
    let mut last_timestamp = state.last_proof_timestamp;
    let mut last_commitment = [0u8; 32];
    let mut accepted = Vec::with_capacity(entries.len());

    for e in entries {
        if e.timestamp <= last_timestamp {
            return Err(LogicError::TimestampNotIncreasing);
        }
        if e.timestamp > now {
            return Err(LogicError::TimestampInFuture);
        }
        if e.devices_in_agreement > e.devices_reporting
            || e.devices_reporting > state.expected_device_count
        {
            return Err(LogicError::InvalidReportCounts);
        }
        if e.integrity_flag > 1 {
            return Err(LogicError::InvalidIntegrityFlag);
        }

        let sequence = proof_count;
        chain_hash = fold_chain_hash(chain_hash, e.commitment, sequence, submitter, e.timestamp);
        proof_count = proof_count
            .checked_add(1)
            .ok_or(LogicError::ArithmeticOverflow)?;
        device_proof_count = device_proof_count
            .checked_add(1)
            .ok_or(LogicError::ArithmeticOverflow)?;
        last_timestamp = e.timestamp;
        last_commitment = e.commitment;
        accepted.push(AcceptedProof {
            sequence,
            chain_hash_after: chain_hash,
        });
    }

    Ok(BatchOutcome {
        device_index,
        device_proof_count,
        proof_count,
        chain_hash,
        last_commitment,
        last_proof_timestamp: last_timestamp,
        accepted,
    })
}

/// Rules for `close_shipment` (authority is checked by Anchor's `has_one`).
pub fn validate_close(closed: bool) -> LogicResult<()> {
    if closed {
        return Err(LogicError::ShipmentClosed);
    }
    Ok(())
}

/// Rules for `attest_shipment_verification`.
pub fn validate_attest(closed: bool, attestation_count: usize) -> LogicResult<()> {
    if !closed {
        return Err(LogicError::ShipmentNotClosed);
    }
    if attestation_count >= MAX_ATTESTATIONS as usize {
        return Err(LogicError::AttestationCapacityExceeded);
    }
    Ok(())
}

// ── Tests ──────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn key(b: u8) -> [u8; 32] {
        [b; 32]
    }

    fn identity(prefix: u8, b: u8) -> [u8; 33] {
        let mut k = [b; 33];
        k[0] = prefix;
        k
    }

    fn new_dev(b: u8) -> NewDevice {
        NewDevice {
            device_key: key(b),
            identity_pubkey: identity(0x02, b),
            is_signer: true,
        }
    }

    fn record(b: u8) -> DeviceRecord {
        DeviceRecord {
            device_key: key(b),
            identity_pubkey: identity(0x03, b),
            proof_count: 0,
        }
    }

    const MANIFEST: [u8; 32] = [0xAB; 32];

    fn open_shipment(expected: u8) -> ShipmentView {
        ShipmentView {
            manifest_commitment: MANIFEST,
            expected_device_count: expected,
            sealed: false,
            closed: false,
            devices: vec![],
            proof_count: 0,
            chain_hash: genesis_hash(key(0xEE), 1_000),
            last_proof_timestamp: 0,
        }
    }

    fn sealed_shipment(n: u8) -> ShipmentView {
        let mut s = open_shipment(n);
        s.devices = (1..=n).map(record).collect();
        s.sealed = true;
        s
    }

    fn proof(ts: i64) -> ProofInput {
        ProofInput {
            commitment: [ts as u8; 32],
            timestamp: ts,
            devices_reporting: 1,
            devices_in_agreement: 1,
            integrity_flag: 0,
        }
    }

    // Hash chain

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{:02x}", x)).collect()
    }

    #[test]
    fn genesis_hash_known_answer() {
        // SHA256("april-gate-shipment-genesis-v1" ‖ 0x11*32 ‖ 1_700_000_000 as i64 LE)
        let h = genesis_hash([0x11; 32], 1_700_000_000);
        assert_eq!(
            hex(&h),
            "482e063f997c12b1889623fb46c66cb17c8f18b9ac02daacb36b3e5b981587eb"
        );
    }

    #[test]
    fn fold_chain_hash_known_answer() {
        // SHA256(0x00*32 ‖ 0x01*32 ‖ 7u32 LE ‖ 0x02*32 ‖ 1_700_000_000i64 LE)
        let h = fold_chain_hash([0x00; 32], [0x01; 32], 7, [0x02; 32], 1_700_000_000);
        assert_eq!(
            hex(&h),
            "4b20a85e608d47a873a36dab3db298cb3081ae8c730717d04a4cabc3c84e5a88"
        );
    }

    #[test]
    fn fold_binds_every_input() {
        let base = fold_chain_hash(key(0), key(1), 0, key(2), 10);
        assert_ne!(base, fold_chain_hash(key(9), key(1), 0, key(2), 10));
        assert_ne!(base, fold_chain_hash(key(0), key(9), 0, key(2), 10));
        assert_ne!(base, fold_chain_hash(key(0), key(1), 1, key(2), 10));
        assert_ne!(base, fold_chain_hash(key(0), key(1), 0, key(9), 10));
        assert_ne!(base, fold_chain_hash(key(0), key(1), 0, key(2), 11));
    }

    // Config

    #[test]
    fn provisioning_authority_must_match() {
        assert_eq!(check_provisioning_authority(key(1), key(1)), Ok(()));
        assert_eq!(
            check_provisioning_authority(key(1), key(2)),
            Err(LogicError::ProvisioningAuthorityMismatch)
        );
    }

    #[test]
    fn upgrade_authority_must_match_and_exist() {
        assert_eq!(check_upgrade_authority(Some(key(1)), key(1)), Ok(()));
        assert_eq!(
            check_upgrade_authority(Some(key(1)), key(2)),
            Err(LogicError::Unauthorized)
        );
        assert_eq!(
            check_upgrade_authority(None, key(1)),
            Err(LogicError::Unauthorized)
        );
    }

    // create_shipment

    #[test]
    fn device_count_bounds() {
        assert_eq!(validate_device_count(0), Err(LogicError::InvalidDeviceCount));
        assert_eq!(validate_device_count(1), Ok(()));
        assert_eq!(validate_device_count(MAX_DEVICES), Ok(()));
        assert_eq!(
            validate_device_count(MAX_DEVICES + 1),
            Err(LogicError::InvalidDeviceCount)
        );
    }

    // add_devices

    #[test]
    fn pair_devices_requires_equal_counts() {
        let accs = [DeviceAccountRef { key: key(1), is_signer: true }];
        assert_eq!(
            pair_devices(&[identity(2, 1), identity(2, 2)], &accs),
            Err(LogicError::DeviceAccountCountMismatch)
        );
        let paired = pair_devices(&[identity(2, 1)], &accs).unwrap();
        assert_eq!(paired, vec![new_dev(1)]);
    }

    #[test]
    fn add_seals_when_count_reached_in_one_call() {
        let s = open_shipment(5);
        let new: Vec<_> = (1..=5).map(new_dev).collect();
        let out = validate_add_devices(&s, MANIFEST, &new).unwrap();
        assert!(out.sealed);
        assert_eq!(out.entries.len(), 5);
        assert!(out.entries.iter().all(|e| e.proof_count == 0));
    }

    #[test]
    fn add_seals_only_on_the_call_that_reaches_count() {
        let mut s = open_shipment(10);
        let first: Vec<_> = (1..=5).map(new_dev).collect();
        let out = validate_add_devices(&s, MANIFEST, &first).unwrap();
        assert!(!out.sealed);
        s.devices.extend(out.entries);
        let second: Vec<_> = (6..=10).map(new_dev).collect();
        let out = validate_add_devices(&s, MANIFEST, &second).unwrap();
        assert!(out.sealed);
    }

    #[test]
    fn add_rejects_closed() {
        let mut s = open_shipment(2);
        s.closed = true;
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[new_dev(1)]),
            Err(LogicError::ShipmentClosed)
        );
    }

    #[test]
    fn add_rejects_sealed() {
        let mut s = sealed_shipment(2);
        s.expected_device_count = 3; // would have room, but sealed wins
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[new_dev(9)]),
            Err(LogicError::ShipmentSealed)
        );
    }

    #[test]
    fn add_rejects_wrong_manifest() {
        let s = open_shipment(2);
        assert_eq!(
            validate_add_devices(&s, [0u8; 32], &[new_dev(1)]),
            Err(LogicError::ManifestMismatch)
        );
    }

    #[test]
    fn add_rejects_empty_and_too_many() {
        let s = open_shipment(MAX_DEVICES);
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[]),
            Err(LogicError::EmptyBatch)
        );
        let max: Vec<_> = (1..=MAX_DEVICES_PER_ADD).map(new_dev).collect();
        assert!(validate_add_devices(&s, MANIFEST, &max).is_ok());
        let over: Vec<_> = (1..=MAX_DEVICES_PER_ADD + 1).map(new_dev).collect();
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &over),
            Err(LogicError::TooManyDevicesInCall)
        );
    }

    #[test]
    fn add_rejects_missing_device_signature() {
        let s = open_shipment(2);
        let mut d = new_dev(2);
        d.is_signer = false;
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[new_dev(1), d]),
            Err(LogicError::DeviceSignatureMissing)
        );
    }

    #[test]
    fn add_rejects_bad_identity_prefix() {
        let s = open_shipment(2);
        for prefix in [0x00, 0x04, 0xFF] {
            let mut d = new_dev(1);
            d.identity_pubkey[0] = prefix;
            assert_eq!(
                validate_add_devices(&s, MANIFEST, &[d]),
                Err(LogicError::InvalidIdentityKey)
            );
        }
        let mut d = new_dev(1);
        d.identity_pubkey[0] = 0x03;
        assert!(validate_add_devices(&s, MANIFEST, &[d]).is_ok());
    }

    #[test]
    fn add_rejects_duplicate_in_call() {
        let s = open_shipment(3);
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[new_dev(1), new_dev(1)]),
            Err(LogicError::DuplicateDeviceInCall)
        );
    }

    #[test]
    fn add_rejects_already_listed() {
        let mut s = open_shipment(3);
        s.devices.push(record(1));
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &[new_dev(1)]),
            Err(LogicError::DeviceAlreadyListed)
        );
    }

    #[test]
    fn add_rejects_exceeding_expected_count() {
        let mut s = open_shipment(3);
        s.devices.push(record(1));
        let new: Vec<_> = (2..=4).map(new_dev).collect();
        assert_eq!(
            validate_add_devices(&s, MANIFEST, &new),
            Err(LogicError::DeviceListFull)
        );
    }

    // submit_proofs

    #[test]
    fn proofs_fold_in_order_and_update_counters() {
        let s = sealed_shipment(3);
        let submitter = key(2);
        let entries = [proof(10), proof(20), proof(30)];
        let out = validate_proof_batch(&s, submitter, 100, &entries).unwrap();

        let mut h = s.chain_hash;
        for (i, e) in entries.iter().enumerate() {
            h = fold_chain_hash(h, e.commitment, i as u32, submitter, e.timestamp);
            assert_eq!(out.accepted[i].sequence, i as u32);
            assert_eq!(out.accepted[i].chain_hash_after, h);
        }
        assert_eq!(out.chain_hash, h);
        assert_eq!(out.device_index, 1);
        assert_eq!(out.device_proof_count, 3);
        assert_eq!(out.proof_count, 3);
        assert_eq!(out.last_commitment, entries[2].commitment);
        assert_eq!(out.last_proof_timestamp, 30);
    }

    #[test]
    fn proofs_continue_sequence_across_batches() {
        let mut s = sealed_shipment(2);
        let out = validate_proof_batch(&s, key(1), 100, &[proof(10)]).unwrap();
        s.chain_hash = out.chain_hash;
        s.proof_count = out.proof_count;
        s.last_proof_timestamp = out.last_proof_timestamp;
        s.devices[0].proof_count = out.device_proof_count;
        let out2 = validate_proof_batch(&s, key(2), 100, &[proof(11)]).unwrap();
        assert_eq!(out2.accepted[0].sequence, 1);
        assert_eq!(out2.device_proof_count, 1);
        assert_eq!(
            validate_proof_batch(&s, key(2), 100, &[proof(10)]),
            Err(LogicError::TimestampNotIncreasing)
        );
    }

    #[test]
    fn swapping_proofs_or_device_changes_hash() {
        let s = sealed_shipment(2);
        let a = validate_proof_batch(&s, key(1), 100, &[proof(10), proof(20)]).unwrap();
        let mut p1 = proof(10);
        let mut p2 = proof(20);
        std::mem::swap(&mut p1.commitment, &mut p2.commitment);
        let b = validate_proof_batch(&s, key(1), 100, &[p1, p2]).unwrap();
        assert_ne!(a.chain_hash, b.chain_hash);
        let c = validate_proof_batch(&s, key(2), 100, &[proof(10), proof(20)]).unwrap();
        assert_ne!(a.chain_hash, c.chain_hash);
    }

    #[test]
    fn proofs_rejected_before_seal() {
        let mut s = open_shipment(2);
        s.devices.push(record(1));
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(10)]),
            Err(LogicError::ShipmentNotSealed)
        );
    }

    #[test]
    fn proofs_rejected_after_close() {
        let mut s = sealed_shipment(2);
        s.closed = true;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(10)]),
            Err(LogicError::ShipmentClosed)
        );
    }

    #[test]
    fn proofs_rejected_from_unknown_device() {
        let s = sealed_shipment(2);
        assert_eq!(
            validate_proof_batch(&s, key(9), 100, &[proof(10)]),
            Err(LogicError::UnknownDevice)
        );
    }

    #[test]
    fn proofs_rejected_empty_or_too_many() {
        let s = sealed_shipment(2);
        assert_eq!(
            validate_proof_batch(&s, key(1), 1_000, &[]),
            Err(LogicError::EmptyBatch)
        );
        let max: Vec<_> = (1..=MAX_PROOFS_PER_TX as i64).map(proof).collect();
        assert!(validate_proof_batch(&s, key(1), 1_000, &max).is_ok());
        let over: Vec<_> = (1..=MAX_PROOFS_PER_TX as i64 + 1).map(proof).collect();
        assert_eq!(
            validate_proof_batch(&s, key(1), 1_000, &over),
            Err(LogicError::TooManyProofs)
        );
    }

    #[test]
    fn proofs_timestamp_must_strictly_increase_within_batch() {
        let s = sealed_shipment(2);
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(10), proof(10)]),
            Err(LogicError::TimestampNotIncreasing)
        );
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(10), proof(9)]),
            Err(LogicError::TimestampNotIncreasing)
        );
    }

    #[test]
    fn proofs_timestamp_must_be_after_last_proof() {
        let mut s = sealed_shipment(2);
        s.last_proof_timestamp = 50;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(50)]),
            Err(LogicError::TimestampNotIncreasing)
        );
        assert!(validate_proof_batch(&s, key(1), 100, &[proof(51)]).is_ok());
    }

    #[test]
    fn proofs_timestamp_not_in_future() {
        let s = sealed_shipment(2);
        assert!(validate_proof_batch(&s, key(1), 100, &[proof(100)]).is_ok());
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(101)]),
            Err(LogicError::TimestampInFuture)
        );
    }

    #[test]
    fn proofs_report_counts() {
        let s = sealed_shipment(3);
        let mut p = proof(10);
        p.devices_reporting = 3;
        p.devices_in_agreement = 3;
        assert!(validate_proof_batch(&s, key(1), 100, &[p]).is_ok());
        p.devices_in_agreement = 0;
        assert!(validate_proof_batch(&s, key(1), 100, &[p]).is_ok());

        let mut bad = proof(10);
        bad.devices_reporting = 1;
        bad.devices_in_agreement = 2;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[bad]),
            Err(LogicError::InvalidReportCounts)
        );
        bad.devices_reporting = 4;
        bad.devices_in_agreement = 1;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[bad]),
            Err(LogicError::InvalidReportCounts)
        );
    }

    #[test]
    fn proofs_integrity_flag() {
        let s = sealed_shipment(2);
        let mut p0 = proof(10);
        p0.integrity_flag = 0;
        let mut p1 = proof(11);
        p1.integrity_flag = 1;
        assert!(validate_proof_batch(&s, key(1), 100, &[p0, p1]).is_ok());

        let mut bad = proof(12);
        bad.integrity_flag = 2;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[p0, p1, bad]),
            Err(LogicError::InvalidIntegrityFlag)
        );
        bad.integrity_flag = u8::MAX;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[bad]),
            Err(LogicError::InvalidIntegrityFlag)
        );
    }

    #[test]
    fn proofs_reject_whole_batch_on_late_failure() {
        // The function returns an outcome or an error, never a partial result.
        let s = sealed_shipment(2);
        let r = validate_proof_batch(&s, key(1), 100, &[proof(10), proof(20), proof(200)]);
        assert_eq!(r, Err(LogicError::TimestampInFuture));
    }

    #[test]
    fn proof_count_overflow() {
        let mut s = sealed_shipment(1);
        s.proof_count = u32::MAX;
        assert_eq!(
            validate_proof_batch(&s, key(1), 100, &[proof(10)]),
            Err(LogicError::ArithmeticOverflow)
        );
    }

    // close / attest

    #[test]
    fn close_is_one_way() {
        assert_eq!(validate_close(false), Ok(()));
        assert_eq!(validate_close(true), Err(LogicError::ShipmentClosed));
    }

    #[test]
    fn attest_requires_closed_and_capacity() {
        assert_eq!(validate_attest(false, 0), Err(LogicError::ShipmentNotClosed));
        for n in 0..MAX_ATTESTATIONS as usize {
            assert_eq!(validate_attest(true, n), Ok(()));
        }
        assert_eq!(
            validate_attest(true, MAX_ATTESTATIONS as usize),
            Err(LogicError::AttestationCapacityExceeded)
        );
    }
}
