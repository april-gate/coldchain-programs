use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::state::*;

pub fn handler(ctx: Context<SubmitProofs>, entries: Vec<ProofEntry>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let submitter = ctx.accounts.submitter.key();
    let shipment = &mut ctx.accounts.shipment;

    let inputs: Vec<logic::ProofInput> = entries.iter().map(Into::into).collect();
    let outcome = logic::validate_proof_batch(&shipment.view(), submitter.to_bytes(), now, &inputs)?;

    shipment.chain_hash = outcome.chain_hash;
    shipment.proof_count = outcome.proof_count;
    shipment.last_commitment = outcome.last_commitment;
    shipment.last_proof_timestamp = outcome.last_proof_timestamp;
    shipment.devices[outcome.device_index].proof_count = outcome.device_proof_count;

    let shipment_key = shipment.key();
    for (entry, accepted) in entries.iter().zip(&outcome.accepted) {
        emit!(ProofSubmitted {
            shipment: shipment_key,
            device_key: submitter,
            sequence: accepted.sequence,
            commitment: entry.commitment,
            timestamp: entry.timestamp,
            devices_reporting: entry.devices_reporting,
            devices_in_agreement: entry.devices_in_agreement,
            integrity_flag: entry.integrity_flag,
            chain_hash_after: accepted.chain_hash_after,
        });
    }

    Ok(())
}

#[derive(Accounts)]
pub struct SubmitProofs<'info> {
    #[account(
        mut,
        seeds = [b"shipment", shipment.authority.as_ref(), shipment.nonce.as_ref()],
        bump = shipment.bump,
    )]
    pub shipment: Account<'info, Shipment>,

    /// A device listed on the shipment (checked in the handler).
    pub submitter: Signer<'info>,
}
