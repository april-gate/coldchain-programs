use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::program::DeviceRegistry;
use crate::state::*;

pub fn handler(ctx: Context<InitializeConfig>, provisioning_authority: Pubkey) -> Result<()> {
    logic::check_upgrade_authority(
        ctx.accounts
            .program_data
            .upgrade_authority_address
            .map(|k| k.to_bytes()),
        ctx.accounts.upgrade_authority.key().to_bytes(),
    )?;

    let config = &mut ctx.accounts.config;
    config.provisioning_authority = provisioning_authority;
    config.bump = ctx.bumps.config;

    emit!(ProvisioningAuthoritySet {
        previous: Pubkey::default(),
        current: provisioning_authority,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(
        init,
        payer = upgrade_authority,
        space = 8 + Config::INIT_SPACE,
        seeds = [b"config"],
        bump
    )]
    pub config: Account<'info, Config>,

    /// Must be the program's upgrade authority (checked in the handler).
    #[account(mut)]
    pub upgrade_authority: Signer<'info>,

    /// This program, to tie `program_data` to it.
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, DeviceRegistry>,

    /// The program's data account, which records its upgrade authority.
    pub program_data: Account<'info, ProgramData>,

    pub system_program: Program<'info, System>,
}
