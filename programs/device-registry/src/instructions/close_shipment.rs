use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::state::*;

pub fn handler(ctx: Context<CloseShipment>) -> Result<()> {
    let shipment = &mut ctx.accounts.shipment;
    logic::validate_close(shipment.closed)?;

    shipment.closed = true;

    emit!(ShipmentClosed {
        shipment: shipment.key(),
        proof_count: shipment.proof_count,
    });

    Ok(())
}

#[derive(Accounts)]
pub struct CloseShipment<'info> {
    /// Operator-only, one-way. Closing an unsealed shipment is allowed.
    #[account(mut, has_one = authority)]
    pub shipment: Account<'info, Shipment>,

    pub authority: Signer<'info>,
}
