# OptionA small modification — 2026-12-15

*Target repo: `coldchain-programs`, program `device_registry`. Apply on top of the Option A implementation (`Claude_Code_Instructions_Solana_Option_A_2026-12-09.md`). Only the differences are listed; everything else stays as implemented.*

## Why
Each round's proof records three public facts: devices that responded (NR), devices that were compliant (NC), and whether any device reported an integrity event (tamper or moved). An integrity event can come with an in-band temperature (that's the point of tampering), so it must be visible on-chain separately from the counts. The program records these facts and never judges compliance; the rule lives in the shipment's committed config. No temperatures ever go on-chain.

## Changes

### 1. `ProofEntry`: add one field
```rust
pub struct ProofEntry {
    pub commitment: [u8; 32],
    pub timestamp: i64,
    pub devices_reporting: u8,     // NR
    pub devices_in_agreement: u8,  // NC
    pub integrity_flag: u8,        // NEW: 0 = none, 1 = at least one integrity event this round
}
```

### 2. Validation in `validate_proof_batch` (logic module)
For each entry, in addition to the existing checks:
- `integrity_flag` must be 0 or 1, else `InvalidIntegrityFlag`.

(Existing checks stay: `devices_in_agreement <= devices_reporting <= expected_device_count`.)

### 3. Event
Add `integrity_flag: u8` to `ProofSubmitted`, emitted exactly as submitted.

### 4. Error
Add `InvalidIntegrityFlag`.

### 5. Chain hash
No change. The fold stays `sha256(prev ‖ commitment ‖ sequence ‖ device_key ‖ timestamp)`. NR, NC and the flag are covered by the off-chain commitment and emitted in the event.

### 6. Constant
`MAX_DEVICES_PER_ADD = 6` (leaves room for a priority fee); keep the test that measures the real maximum.

### 7. Doc comments and README
- `ProofEntry` / README: NR, NC and `integrity_flag` are facts the program records without judging them; `commitment` is an opaque 32-byte value produced off-chain. Don't describe how it's built or how verdicts are decided.
- Note that a reader applies the compliance rule from the shipment's committed config (Essential: compliant only when NC = NR = NT and the flag is 0).

## Tests to add
- `integrity_flag = 2` → `InvalidIntegrityFlag`; nothing changes on the shipment.
- A batch mixing flag 0 and 1 entries is accepted; each event carries the flag as submitted.
- The `MAX_PROOFS_PER_TX` measurement is re-run with the one-byte-larger entry and the constant still fits.
