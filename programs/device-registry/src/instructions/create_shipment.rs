use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::state::*;

pub fn handler(
    ctx: Context<CreateShipment>,
    nonce: [u8; 32],
    manifest_commitment: [u8; 32],
    expected_device_count: u8,
) -> Result<()> {
    logic::validate_device_count(expected_device_count)?;

    let created_at = Clock::get()?.unix_timestamp;
    let shipment = &mut ctx.accounts.shipment;

    shipment.authority = ctx.accounts.authority.key();
    shipment.nonce = nonce;
    shipment.manifest_commitment = manifest_commitment;
    shipment.proof_count = 0;
    shipment.last_commitment = [0u8; 32];
    shipment.created_at = created_at;
    // Genesis is bound to the shipment's address and creation time, so every
    // shipment's chain is unique from the first proof.
    shipment.chain_hash = logic::genesis_hash(shipment.key().to_bytes(), created_at);
    shipment.closed = false;
    shipment.bump = ctx.bumps.shipment;
    shipment.expected_device_count = expected_device_count;
    shipment.sealed = false;
    shipment.last_proof_timestamp = 0;
    shipment.devices = Vec::new();
    shipment.attestations = Vec::new();

    emit!(ShipmentCreated {
        shipment: shipment.key(),
        authority: shipment.authority,
        manifest_commitment,
        expected_device_count,
    });

    Ok(())
}

#[derive(Accounts)]
#[instruction(nonce: [u8; 32], manifest_commitment: [u8; 32], expected_device_count: u8)]
pub struct CreateShipment<'info> {
    /// Sized for exactly `expected_device_count` devices.
    #[account(
        init,
        payer = authority,
        space = Shipment::space(expected_device_count),
        seeds = [
            b"shipment",
            authority.key().as_ref(),
            nonce.as_ref()
        ],
        bump
    )]
    pub shipment: Account<'info, Shipment>,

    #[account(mut)]
    pub authority: Signer<'info>,

    pub system_program: Program<'info, System>,
}
