use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod logic;
pub mod state;

// `pub use` (not just `use`) re-exports instruction items at the crate root,
// which is where the #[program] macro expects to find Accounts structs and
// their auto-generated __client_accounts_* / __cpi_client_accounts_* modules.
pub use instructions::*;
use state::{ProofEntry, VerificationOutcome};

declare_id!("APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP");

#[program]
pub mod device_registry {
    use super::*;

    /// One time. Creates the `Config` singleton. Must be signed by the
    /// program's upgrade authority.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        provisioning_authority: Pubkey,
    ) -> Result<()> {
        instructions::initialize_config::handler(ctx, provisioning_authority)
    }

    /// Rotate the provisioning authority. Signed by the current one.
    pub fn set_provisioning_authority(
        ctx: Context<SetProvisioningAuthority>,
        new: Pubkey,
    ) -> Result<()> {
        instructions::set_provisioning_authority::handler(ctx, new)
    }

    /// Create a shipment that will list `expected_device_count` devices.
    /// `nonce` is a 32-byte unguessable identifier; `manifest_commitment`
    /// binds the off-chain shipment manifest.
    pub fn create_shipment(
        ctx: Context<CreateShipment>,
        nonce: [u8; 32],
        manifest_commitment: [u8; 32],
        expected_device_count: u8,
    ) -> Result<()> {
        instructions::create_shipment::handler(ctx, nonce, manifest_commitment, expected_device_count)
    }

    /// Add devices to a shipment. Signed by the provisioning authority and by
    /// every device being added (passed in `remaining_accounts`, in the order
    /// of `identity_pubkeys`). Seals the shipment when the list reaches
    /// `expected_device_count`.
    pub fn add_devices(
        ctx: Context<AddDevices>,
        manifest_commitment: [u8; 32],
        identity_pubkeys: Vec<[u8; 33]>,
    ) -> Result<()> {
        instructions::add_devices::handler(ctx, manifest_commitment, identity_pubkeys)
    }

    /// Submit a batch of proofs from a listed device. The shipment must be
    /// sealed and open; timestamps must strictly increase across the shipment
    /// and not be later than the block time.
    pub fn submit_proofs(ctx: Context<SubmitProofs>, entries: Vec<ProofEntry>) -> Result<()> {
        instructions::submit_proofs::handler(ctx, entries)
    }

    /// Close the shipment. Authority-only, one-way. Allowed whether or not it
    /// was sealed.
    pub fn close_shipment(ctx: Context<CloseShipment>) -> Result<()> {
        instructions::close_shipment::handler(ctx)
    }

    /// Record an off-chain verification attestation against a closed shipment.
    /// Additive and multi-party: any signer may attest, up to
    /// `MAX_ATTESTATIONS` per shipment. The attestation pins to the shipment's
    /// `chain_hash` at verification time.
    pub fn attest_shipment_verification(
        ctx: Context<AttestShipmentVerification>,
        chain_hash_at_verification: [u8; 32],
        outcome: VerificationOutcome,
        attestation_signature: [u8; 64],
    ) -> Result<()> {
        instructions::attest_shipment_verification::handler(
            ctx,
            chain_hash_at_verification,
            outcome,
            attestation_signature,
        )
    }
}
