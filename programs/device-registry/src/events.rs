use anchor_lang::prelude::*;
use crate::state::VerificationOutcome;

/// Emitted by `initialize_config` (`previous` is the default key) and
/// `set_provisioning_authority`.
#[event]
pub struct ProvisioningAuthoritySet {
    pub previous: Pubkey,
    pub current: Pubkey,
}

/// Emitted by `create_shipment`.
#[event]
pub struct ShipmentCreated {
    pub shipment: Pubkey,
    pub authority: Pubkey,
    pub manifest_commitment: [u8; 32],
    pub expected_device_count: u8,
}

/// Emitted by `add_devices`, once per device.
#[event]
pub struct DeviceAdded {
    pub shipment: Pubkey,
    pub device_key: Pubkey,
    pub identity_pubkey: [u8; 33],
}

/// Emitted by the `add_devices` call that fills the device list.
#[event]
pub struct ShipmentSealed {
    pub shipment: Pubkey,
    pub device_count: u8,
}

/// Emitted by `close_shipment`. Carries the final proof count.
#[event]
pub struct ShipmentClosed {
    pub shipment: Pubkey,
    pub proof_count: u32,
}

/// Emitted by `submit_proofs`, once per proof, in order. Together with the
/// shipment's genesis hash these events are enough to recompute `chain_hash`.
#[event]
pub struct ProofSubmitted {
    pub shipment: Pubkey,
    pub device_key: Pubkey,
    /// Chain-assigned sequence within this shipment. 0 for the first proof.
    pub sequence: u32,
    /// Opaque 32-byte commitment produced off-chain.
    pub commitment: [u8; 32],
    pub timestamp: i64,
    /// NR, as submitted.
    pub devices_reporting: u8,
    /// NC, as submitted.
    pub devices_in_agreement: u8,
    /// 0 or 1, as submitted.
    pub integrity_flag: u8,
    /// The shipment's chain hash after folding in this proof.
    pub chain_hash_after: [u8; 32],
}

/// Emitted by `attest_shipment_verification`.
#[event]
pub struct ShipmentAttested {
    pub shipment: Pubkey,
    pub verifier: Pubkey,
    pub verified_at: i64,
    pub chain_hash_at_verification: [u8; 32],
    pub outcome: VerificationOutcome,
}
