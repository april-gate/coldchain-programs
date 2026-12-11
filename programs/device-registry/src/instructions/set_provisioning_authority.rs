use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::state::*;

pub fn handler(ctx: Context<SetProvisioningAuthority>, new: Pubkey) -> Result<()> {
    let config = &mut ctx.accounts.config;
    logic::check_provisioning_authority(
        config.provisioning_authority.to_bytes(),
        ctx.accounts.provisioning_authority.key().to_bytes(),
    )?;

    let previous = config.provisioning_authority;
    config.provisioning_authority = new;

    emit!(ProvisioningAuthoritySet {
        previous,
        current: new,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SetProvisioningAuthority<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// Must be the current provisioning authority (checked in the handler).
    pub provisioning_authority: Signer<'info>,
}
