use anchor_lang::prelude::*;

use crate::logic;

// Limits, exported in the IDL so clients can read them.
#[constant]
pub const MAX_DEVICES: u8 = logic::MAX_DEVICES;
#[constant]
pub const MAX_ATTESTATIONS: u8 = logic::MAX_ATTESTATIONS;
#[constant]
pub const MAX_DEVICES_PER_ADD: u8 = logic::MAX_DEVICES_PER_ADD;
#[constant]
pub const MAX_PROOFS_PER_TX: u8 = logic::MAX_PROOFS_PER_TX;

/// Program-wide settings. Singleton PDA at `[b"config"]`.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// April Gate's provisioning key: the only signer allowed to add devices
    /// to shipments. Rotated with `set_provisioning_authority`.
    pub provisioning_authority: Pubkey,
    pub bump: u8,
}

/// One device listed on a shipment.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct DeviceEntry {
    /// The device's Solana key. Signs proof transactions.
    pub device_key: Pubkey,
    /// The device's P-256 public key, compressed SEC1 (0x02/0x03 ‖ X).
    /// Stored for off-chain use; the program only checks the prefix.
    pub identity_pubkey: [u8; 33],
    /// Proofs submitted by this device.
    pub proof_count: u32,
}

impl From<&DeviceEntry> for logic::DeviceRecord {
    fn from(e: &DeviceEntry) -> Self {
        logic::DeviceRecord {
            device_key: e.device_key.to_bytes(),
            identity_pubkey: e.identity_pubkey,
            proof_count: e.proof_count,
        }
    }
}

impl From<&logic::DeviceRecord> for DeviceEntry {
    fn from(r: &logic::DeviceRecord) -> Self {
        DeviceEntry {
            device_key: Pubkey::new_from_array(r.device_key),
            identity_pubkey: r.identity_pubkey,
            proof_count: r.proof_count,
        }
    }
}

/// A Shipment is the on-chain bracketing of one monitored cargo shipment:
/// its sealed device list, its ordered proof history (as a hash chain plus the
/// events in the transaction log) and its verification attestations.
///
/// Lifecycle: `create_shipment` → `add_devices` (seals automatically when the
/// list reaches `expected_device_count`) → `submit_proofs` → `close_shipment`
/// → `attest_shipment_verification`.
#[account]
#[derive(InitSpace)]
pub struct Shipment {
    /// Operator wallet that created this shipment. Closes it.
    pub authority: Pubkey,
    /// 32-byte unguessable shipment identifier chosen by the operator.
    pub nonce: [u8; 32],
    /// 32-byte hash binding the off-chain shipment manifest. `add_devices`
    /// must repeat it.
    pub manifest_commitment: [u8; 32],
    /// Total proofs anchored to this shipment. The next proof's sequence.
    pub proof_count: u32,
    /// Commitment of the most recent proof.
    pub last_commitment: [u8; 32],
    /// Unix timestamp at creation. Bound into the genesis chain hash.
    pub created_at: i64,
    /// Hash chain over the full ordered proof history. Starts at
    /// `logic::genesis_hash(shipment, created_at)`; each proof folds
    /// `SHA256(prev ‖ commitment ‖ sequence_le(u32) ‖ device_key ‖ timestamp_le(i64))`.
    pub chain_hash: [u8; 32],
    /// One-way. When true, no devices or proofs are accepted.
    pub closed: bool,
    /// PDA bump.
    pub bump: u8,
    /// Number of devices the shipment will list (1..=MAX_DEVICES).
    pub expected_device_count: u8,
    /// Set by `add_devices` when the list reaches `expected_device_count`.
    /// Proofs are accepted only once sealed.
    pub sealed: bool,
    /// Timestamp of the most recent proof; 0 until the first.
    pub last_proof_timestamp: i64,
    /// The shipment's devices. Space is allocated for exactly
    /// `expected_device_count` entries (see `Shipment::space`).
    // max_len must match MAX_DEVICES (the derive needs a literal).
    #[max_len(32)]
    pub devices: Vec<DeviceEntry>,
    /// Off-chain verification attestations pinned to `chain_hash`.
    // max_len must match MAX_ATTESTATIONS (the derive needs a literal).
    #[max_len(3)]
    pub attestations: Vec<VerificationAttestation>,
}

impl Shipment {
    /// Account size (including the 8-byte discriminator) for a shipment that
    /// lists `expected_device_count` devices. Out-of-range counts are clamped
    /// here; `create_shipment` rejects them.
    pub fn space(expected_device_count: u8) -> usize {
        let n = expected_device_count.min(MAX_DEVICES) as usize;
        8 + Shipment::INIT_SPACE - (MAX_DEVICES as usize - n) * DeviceEntry::INIT_SPACE
    }

    /// The fields the rules need, as a plain struct.
    pub fn view(&self) -> logic::ShipmentView {
        logic::ShipmentView {
            manifest_commitment: self.manifest_commitment,
            expected_device_count: self.expected_device_count,
            sealed: self.sealed,
            closed: self.closed,
            devices: self.devices.iter().map(Into::into).collect(),
            proof_count: self.proof_count,
            chain_hash: self.chain_hash,
            last_proof_timestamp: self.last_proof_timestamp,
        }
    }
}

/// Outcome a verifier records when attesting a shipment's proof history.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum VerificationOutcome {
    /// History verified; no violations found.
    Passed,
    /// A temperature/condition excursion was detected.
    FailedExcursion,
    /// Quorum requirements were not met across the proof history.
    FailedQuorum,
    /// The hash chain / proof set failed integrity reconstruction.
    FailedIntegrity,
    /// Verification could not reach a conclusion (e.g. missing data).
    Inconclusive,
}

/// A single off-chain verification attestation, stored inline on `Shipment`.
///
/// `attestation_signature` is the verifier's signature over the attestation
/// payload (shipment_pubkey || chain_hash_at_verification || outcome_byte ||
/// verified_at). It is recorded on-chain so downstream consumers can verify
/// provenance off-chain; see `attest_shipment_verification` for the (currently
/// deferred) on-chain ed25519 verification path.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, InitSpace)]
pub struct VerificationAttestation {
    /// Verifier identity (the attesting signer).
    pub verifier: Pubkey,
    /// Unix timestamp the attestation was recorded on-chain.
    pub verified_at: i64,
    /// The `chain_hash` value the verifier observed when verifying.
    pub chain_hash_at_verification: [u8; 32],
    /// The recorded verification outcome.
    pub outcome: VerificationOutcome,
    /// Verifier signature over the attestation payload.
    pub attestation_signature: [u8; 64],
}

/// One proof in a `submit_proofs` batch: one round of the shipment.
///
/// `devices_reporting`, `devices_in_agreement` and `integrity_flag` are facts
/// the program records without judging them. It checks only that they are
/// well-formed; whether a round is compliant is decided by a reader applying
/// the rule in the shipment's committed config.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProofEntry {
    /// Opaque 32-byte commitment produced off-chain.
    pub commitment: [u8; 32],
    /// Unix timestamp of the proof. Strictly increasing across the shipment,
    /// never later than the block time.
    pub timestamp: i64,
    /// NR: devices that responded this round. `<= expected_device_count`.
    pub devices_reporting: u8,
    /// NC: devices that were compliant this round. `<= devices_reporting`.
    pub devices_in_agreement: u8,
    /// 0 = no integrity event this round, 1 = at least one device reported
    /// an integrity event. Any other value is rejected.
    pub integrity_flag: u8,
}

impl From<&ProofEntry> for logic::ProofInput {
    fn from(e: &ProofEntry) -> Self {
        logic::ProofInput {
            commitment: e.commitment,
            timestamp: e.timestamp,
            devices_reporting: e.devices_reporting,
            devices_in_agreement: e.devices_in_agreement,
            integrity_flag: e.integrity_flag,
        }
    }
}
