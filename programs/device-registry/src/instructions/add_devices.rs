use anchor_lang::prelude::*;

use crate::events::*;
use crate::logic;
use crate::state::*;

/// Device accounts are passed in `remaining_accounts`, in the same order as
/// `identity_pubkeys`, each one a signer. A device's account key is its
/// `device_key`.
pub fn handler(
    ctx: Context<AddDevices>,
    manifest_commitment: [u8; 32],
    identity_pubkeys: Vec<[u8; 33]>,
) -> Result<()> {
    logic::check_provisioning_authority(
        ctx.accounts.config.provisioning_authority.to_bytes(),
        ctx.accounts.provisioning_authority.key().to_bytes(),
    )?;

    let accounts: Vec<logic::DeviceAccountRef> = ctx
        .remaining_accounts
        .iter()
        .map(|a| logic::DeviceAccountRef {
            key: a.key.to_bytes(),
            is_signer: a.is_signer,
        })
        .collect();
    let new = logic::pair_devices(&identity_pubkeys, &accounts)?;

    let shipment = &mut ctx.accounts.shipment;
    let outcome = logic::validate_add_devices(&shipment.view(), manifest_commitment, &new)?;

    let shipment_key = shipment.key();
    for record in &outcome.entries {
        let entry = DeviceEntry::from(record);
        shipment.devices.push(entry);
        emit!(DeviceAdded {
            shipment: shipment_key,
            device_key: entry.device_key,
            identity_pubkey: entry.identity_pubkey,
        });
    }

    if outcome.sealed {
        shipment.sealed = true;
        emit!(ShipmentSealed {
            shipment: shipment_key,
            device_count: shipment.expected_device_count,
        });
    }

    Ok(())
}

#[derive(Accounts)]
pub struct AddDevices<'info> {
    #[account(
        mut,
        seeds = [b"shipment", shipment.authority.as_ref(), shipment.nonce.as_ref()],
        bump = shipment.bump,
    )]
    pub shipment: Account<'info, Shipment>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// Must equal `config.provisioning_authority` (checked in the handler).
    pub provisioning_authority: Signer<'info>,
}
