use anchor_lang::prelude::*;

use crate::logic::LogicError;

#[error_code]
pub enum ColdchainError {
    #[msg("Unauthorized: signer does not match the required authority")]
    Unauthorized,
    #[msg("Arithmetic overflow")]
    ArithmeticOverflow,
    #[msg("Shipment is closed and cannot accept new operations")]
    ShipmentClosed,
    #[msg("Shipment must be closed before it can be attested")]
    ShipmentNotClosed,
    #[msg("Shipment has reached its maximum attestation capacity")]
    AttestationCapacityExceeded,
    #[msg("Signer is not the configured provisioning authority")]
    ProvisioningAuthorityMismatch,
    #[msg("Manifest commitment does not match the shipment's")]
    ManifestMismatch,
    #[msg("Shipment is sealed; its device list can't change")]
    ShipmentSealed,
    #[msg("Shipment is not sealed yet; proofs are not accepted")]
    ShipmentNotSealed,
    #[msg("Device is already listed on this shipment")]
    DeviceAlreadyListed,
    #[msg("The same device appears twice in this call")]
    DuplicateDeviceInCall,
    #[msg("Adding these devices would exceed the expected device count")]
    DeviceListFull,
    #[msg("Every device account must sign its own addition")]
    DeviceSignatureMissing,
    #[msg("Number of device accounts does not match number of identity keys")]
    DeviceAccountCountMismatch,
    #[msg("Submitter is not a device listed on this shipment")]
    UnknownDevice,
    #[msg("Identity key must be a compressed P-256 key (prefix 0x02 or 0x03)")]
    InvalidIdentityKey,
    #[msg("Expected device count must be between 1 and MAX_DEVICES")]
    InvalidDeviceCount,
    #[msg("Too many devices in one call")]
    TooManyDevicesInCall,
    #[msg("Proof timestamp must be later than the previous proof's")]
    TimestampNotIncreasing,
    #[msg("Proof timestamp is later than the block time")]
    TimestampInFuture,
    #[msg("Invalid report counts: need agreement <= reporting <= expected devices")]
    InvalidReportCounts,
    #[msg("Too many proofs in one call")]
    TooManyProofs,
    #[msg("Batch is empty")]
    EmptyBatch,
    #[msg("Invalid integrity flag: must be 0 or 1")]
    InvalidIntegrityFlag,
}

impl From<LogicError> for ColdchainError {
    fn from(e: LogicError) -> Self {
        match e {
            LogicError::Unauthorized => ColdchainError::Unauthorized,
            LogicError::ProvisioningAuthorityMismatch => ColdchainError::ProvisioningAuthorityMismatch,
            LogicError::ShipmentClosed => ColdchainError::ShipmentClosed,
            LogicError::ShipmentNotClosed => ColdchainError::ShipmentNotClosed,
            LogicError::ShipmentSealed => ColdchainError::ShipmentSealed,
            LogicError::ShipmentNotSealed => ColdchainError::ShipmentNotSealed,
            LogicError::ManifestMismatch => ColdchainError::ManifestMismatch,
            LogicError::DeviceAlreadyListed => ColdchainError::DeviceAlreadyListed,
            LogicError::DuplicateDeviceInCall => ColdchainError::DuplicateDeviceInCall,
            LogicError::DeviceListFull => ColdchainError::DeviceListFull,
            LogicError::DeviceSignatureMissing => ColdchainError::DeviceSignatureMissing,
            LogicError::DeviceAccountCountMismatch => ColdchainError::DeviceAccountCountMismatch,
            LogicError::UnknownDevice => ColdchainError::UnknownDevice,
            LogicError::InvalidIdentityKey => ColdchainError::InvalidIdentityKey,
            LogicError::InvalidDeviceCount => ColdchainError::InvalidDeviceCount,
            LogicError::TooManyDevicesInCall => ColdchainError::TooManyDevicesInCall,
            LogicError::TimestampNotIncreasing => ColdchainError::TimestampNotIncreasing,
            LogicError::TimestampInFuture => ColdchainError::TimestampInFuture,
            LogicError::InvalidReportCounts => ColdchainError::InvalidReportCounts,
            LogicError::InvalidIntegrityFlag => ColdchainError::InvalidIntegrityFlag,
            LogicError::TooManyProofs => ColdchainError::TooManyProofs,
            LogicError::EmptyBatch => ColdchainError::EmptyBatch,
            LogicError::AttestationCapacityExceeded => ColdchainError::AttestationCapacityExceeded,
            LogicError::ArithmeticOverflow => ColdchainError::ArithmeticOverflow,
        }
    }
}

impl From<LogicError> for anchor_lang::error::Error {
    fn from(e: LogicError) -> Self {
        ColdchainError::from(e).into()
    }
}
