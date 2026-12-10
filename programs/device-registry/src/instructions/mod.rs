#![allow(ambiguous_glob_reexports)]

pub mod initialize_config;
pub mod set_provisioning_authority;
pub mod create_shipment;
pub mod add_devices;
pub mod submit_proofs;
pub mod close_shipment;
pub mod attest_shipment_verification;

// Glob re-exports are required so that #[derive(Accounts)]'s auto-generated
// companion modules (__client_accounts_*, __cpi_client_accounts_*) are
// reachable from the crate root, which is where #[program] expects them.
//
// The "ambiguous glob re-exports" warning about `handler` is harmless —
// each handler is only called via its fully-qualified path
// (e.g. `instructions::add_devices::handler`) from lib.rs.
pub use initialize_config::*;
pub use set_provisioning_authority::*;
pub use create_shipment::*;
pub use add_devices::*;
pub use submit_proofs::*;
pub use close_shipment::*;
pub use attest_shipment_verification::*;
