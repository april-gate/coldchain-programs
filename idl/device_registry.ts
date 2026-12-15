/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/device_registry.json`.
 */
export type DeviceRegistry = {
  "address": "APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP",
  "metadata": {
    "name": "deviceRegistry",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Created with Anchor"
  },
  "instructions": [
    {
      "name": "addDevices",
      "docs": [
        "Add devices to a shipment. Signed by the provisioning authority and by",
        "every device being added (passed in `remaining_accounts`, in the order",
        "of `identity_pubkeys`). Seals the shipment when the list reaches",
        "`expected_device_count`."
      ],
      "discriminator": [
        151,
        232,
        240,
        129,
        35,
        58,
        208,
        37
      ],
      "accounts": [
        {
          "name": "shipment",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  104,
                  105,
                  112,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "shipment.authority",
                "account": "shipment"
              },
              {
                "kind": "account",
                "path": "shipment.nonce",
                "account": "shipment"
              }
            ]
          }
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "provisioningAuthority",
          "docs": [
            "Must equal `config.provisioning_authority` (checked in the handler)."
          ],
          "signer": true
        }
      ],
      "args": [
        {
          "name": "manifestCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "identityPubkeys",
          "type": {
            "vec": {
              "array": [
                "u8",
                33
              ]
            }
          }
        }
      ]
    },
    {
      "name": "attestShipmentVerification",
      "docs": [
        "Record an off-chain verification attestation against a closed shipment.",
        "Additive and multi-party: any signer may attest, up to",
        "`MAX_ATTESTATIONS` per shipment. The attestation pins to the shipment's",
        "`chain_hash` at verification time."
      ],
      "discriminator": [
        86,
        185,
        228,
        180,
        74,
        118,
        245,
        193
      ],
      "accounts": [
        {
          "name": "shipment",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  104,
                  105,
                  112,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "shipment.authority",
                "account": "shipment"
              },
              {
                "kind": "account",
                "path": "shipment.nonce",
                "account": "shipment"
              }
            ]
          }
        },
        {
          "name": "verifier",
          "docs": [
            "The verifier — anyone may attest. Authorization at the attestation-trust",
            "level is an off-chain concern (downstream consumers decide which",
            "verifier pubkeys they trust)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "instructionsSysvar",
          "docs": [
            "signature verification of the attestation payload (see handler TODO).",
            "Constrained by address so the layout is stable for the hardened path."
          ],
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "chainHashAtVerification",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "outcome",
          "type": {
            "defined": {
              "name": "verificationOutcome"
            }
          }
        },
        {
          "name": "attestationSignature",
          "type": {
            "array": [
              "u8",
              64
            ]
          }
        }
      ]
    },
    {
      "name": "closeShipment",
      "docs": [
        "Close the shipment. Authority-only, one-way. Allowed whether or not it",
        "was sealed."
      ],
      "discriminator": [
        158,
        42,
        98,
        218,
        252,
        112,
        137,
        44
      ],
      "accounts": [
        {
          "name": "shipment",
          "docs": [
            "Operator-only, one-way. Closing an unsealed shipment is allowed."
          ],
          "writable": true
        },
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "shipment"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "createShipment",
      "docs": [
        "Create a shipment that will list `expected_device_count` devices.",
        "`nonce` is a 32-byte unguessable identifier; `manifest_commitment`",
        "binds the off-chain shipment manifest."
      ],
      "discriminator": [
        67,
        64,
        17,
        114,
        30,
        143,
        249,
        247
      ],
      "accounts": [
        {
          "name": "shipment",
          "docs": [
            "Sized for exactly `expected_device_count` devices."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  104,
                  105,
                  112,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "arg",
                "path": "nonce"
              }
            ]
          }
        },
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "nonce",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "manifestCommitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "expectedDeviceCount",
          "type": "u8"
        }
      ]
    },
    {
      "name": "initializeConfig",
      "docs": [
        "One time. Creates the `Config` singleton. Must be signed by the",
        "program's upgrade authority."
      ],
      "discriminator": [
        208,
        127,
        21,
        1,
        194,
        190,
        196,
        70
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "upgradeAuthority",
          "docs": [
            "Must be the program's upgrade authority (checked in the handler)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "program",
          "docs": [
            "This program, to tie `program_data` to it."
          ],
          "address": "APRN34enDv9Z92qYjqJTcPfeURxTDQ1hjAZdn5oC6iUP"
        },
        {
          "name": "programData",
          "docs": [
            "The program's data account, which records its upgrade authority."
          ]
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "provisioningAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setProvisioningAuthority",
      "docs": [
        "Rotate the provisioning authority. Signed by the current one."
      ],
      "discriminator": [
        110,
        176,
        146,
        9,
        49,
        22,
        165,
        183
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "provisioningAuthority",
          "docs": [
            "Must be the current provisioning authority (checked in the handler)."
          ],
          "signer": true
        }
      ],
      "args": [
        {
          "name": "new",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "submitProofs",
      "docs": [
        "Submit a batch of proofs from a listed device. The shipment must be",
        "sealed and open; timestamps must strictly increase across the shipment",
        "and not be later than the block time."
      ],
      "discriminator": [
        177,
        110,
        2,
        91,
        147,
        176,
        187,
        46
      ],
      "accounts": [
        {
          "name": "shipment",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  104,
                  105,
                  112,
                  109,
                  101,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "shipment.authority",
                "account": "shipment"
              },
              {
                "kind": "account",
                "path": "shipment.nonce",
                "account": "shipment"
              }
            ]
          }
        },
        {
          "name": "submitter",
          "docs": [
            "A device listed on the shipment (checked in the handler)."
          ],
          "signer": true
        }
      ],
      "args": [
        {
          "name": "entries",
          "type": {
            "vec": {
              "defined": {
                "name": "proofEntry"
              }
            }
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "shipment",
      "discriminator": [
        3,
        65,
        195,
        72,
        154,
        63,
        211,
        213
      ]
    }
  ],
  "events": [
    {
      "name": "deviceAdded",
      "discriminator": [
        102,
        194,
        14,
        106,
        49,
        56,
        29,
        53
      ]
    },
    {
      "name": "proofSubmitted",
      "discriminator": [
        160,
        51,
        85,
        70,
        249,
        89,
        5,
        139
      ]
    },
    {
      "name": "provisioningAuthoritySet",
      "discriminator": [
        198,
        230,
        114,
        45,
        241,
        46,
        78,
        235
      ]
    },
    {
      "name": "shipmentAttested",
      "discriminator": [
        143,
        133,
        230,
        16,
        36,
        69,
        153,
        61
      ]
    },
    {
      "name": "shipmentClosed",
      "discriminator": [
        162,
        35,
        62,
        42,
        137,
        213,
        34,
        218
      ]
    },
    {
      "name": "shipmentCreated",
      "discriminator": [
        208,
        238,
        202,
        187,
        110,
        165,
        208,
        89
      ]
    },
    {
      "name": "shipmentSealed",
      "discriminator": [
        228,
        97,
        219,
        206,
        102,
        199,
        71,
        249
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Unauthorized: signer does not match the required authority"
    },
    {
      "code": 6001,
      "name": "arithmeticOverflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6002,
      "name": "shipmentClosed",
      "msg": "Shipment is closed and cannot accept new operations"
    },
    {
      "code": 6003,
      "name": "shipmentNotClosed",
      "msg": "Shipment must be closed before it can be attested"
    },
    {
      "code": 6004,
      "name": "attestationCapacityExceeded",
      "msg": "Shipment has reached its maximum attestation capacity"
    },
    {
      "code": 6005,
      "name": "provisioningAuthorityMismatch",
      "msg": "Signer is not the configured provisioning authority"
    },
    {
      "code": 6006,
      "name": "manifestMismatch",
      "msg": "Manifest commitment does not match the shipment's"
    },
    {
      "code": 6007,
      "name": "shipmentSealed",
      "msg": "Shipment is sealed; its device list can't change"
    },
    {
      "code": 6008,
      "name": "shipmentNotSealed",
      "msg": "Shipment is not sealed yet; proofs are not accepted"
    },
    {
      "code": 6009,
      "name": "deviceAlreadyListed",
      "msg": "Device is already listed on this shipment"
    },
    {
      "code": 6010,
      "name": "duplicateDeviceInCall",
      "msg": "The same device appears twice in this call"
    },
    {
      "code": 6011,
      "name": "deviceListFull",
      "msg": "Adding these devices would exceed the expected device count"
    },
    {
      "code": 6012,
      "name": "deviceSignatureMissing",
      "msg": "Every device account must sign its own addition"
    },
    {
      "code": 6013,
      "name": "deviceAccountCountMismatch",
      "msg": "Number of device accounts does not match number of identity keys"
    },
    {
      "code": 6014,
      "name": "unknownDevice",
      "msg": "Submitter is not a device listed on this shipment"
    },
    {
      "code": 6015,
      "name": "invalidIdentityKey",
      "msg": "Identity key must be a compressed P-256 key (prefix 0x02 or 0x03)"
    },
    {
      "code": 6016,
      "name": "invalidDeviceCount",
      "msg": "Expected device count must be between 1 and MAX_DEVICES"
    },
    {
      "code": 6017,
      "name": "tooManyDevicesInCall",
      "msg": "Too many devices in one call"
    },
    {
      "code": 6018,
      "name": "timestampNotIncreasing",
      "msg": "Proof timestamp must be later than the previous proof's"
    },
    {
      "code": 6019,
      "name": "timestampInFuture",
      "msg": "Proof timestamp is later than the block time"
    },
    {
      "code": 6020,
      "name": "invalidReportCounts",
      "msg": "Invalid report counts: need agreement <= reporting <= expected devices"
    },
    {
      "code": 6021,
      "name": "tooManyProofs",
      "msg": "Too many proofs in one call"
    },
    {
      "code": 6022,
      "name": "emptyBatch",
      "msg": "Batch is empty"
    },
    {
      "code": 6023,
      "name": "invalidIntegrityFlag",
      "msg": "Invalid integrity flag: must be 0 or 1"
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Program-wide settings. Singleton PDA at `[b\"config\"]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provisioningAuthority",
            "docs": [
              "April Gate's provisioning key: the only signer allowed to add devices",
              "to shipments. Rotated with `set_provisioning_authority`."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "deviceAdded",
      "docs": [
        "Emitted by `add_devices`, once per device."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "deviceKey",
            "type": "pubkey"
          },
          {
            "name": "identityPubkey",
            "type": {
              "array": [
                "u8",
                33
              ]
            }
          }
        ]
      }
    },
    {
      "name": "deviceEntry",
      "docs": [
        "One device listed on a shipment."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "deviceKey",
            "docs": [
              "The device's Solana key. Signs proof transactions."
            ],
            "type": "pubkey"
          },
          {
            "name": "identityPubkey",
            "docs": [
              "The device's P-256 public key, compressed SEC1 (0x02/0x03 ‖ X).",
              "Stored for off-chain use; the program only checks the prefix."
            ],
            "type": {
              "array": [
                "u8",
                33
              ]
            }
          },
          {
            "name": "proofCount",
            "docs": [
              "Proofs submitted by this device."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "proofEntry",
      "docs": [
        "One proof in a `submit_proofs` batch: one round of the shipment.",
        "",
        "`devices_reporting`, `devices_in_agreement` and `integrity_flag` are facts",
        "the program records without judging them. It checks only that they are",
        "well-formed; whether a round is compliant is decided by a reader applying",
        "the rule in the shipment's committed config."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "commitment",
            "docs": [
              "Opaque 32-byte commitment produced off-chain."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "timestamp",
            "docs": [
              "Unix timestamp of the proof. Strictly increasing across the shipment,",
              "never later than the block time."
            ],
            "type": "i64"
          },
          {
            "name": "devicesReporting",
            "docs": [
              "NR: devices that responded this round. `<= expected_device_count`."
            ],
            "type": "u8"
          },
          {
            "name": "devicesInAgreement",
            "docs": [
              "NC: devices that were compliant this round. `<= devices_reporting`."
            ],
            "type": "u8"
          },
          {
            "name": "integrityFlag",
            "docs": [
              "0 = no integrity event this round, 1 = at least one device reported",
              "an integrity event. Any other value is rejected."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "proofSubmitted",
      "docs": [
        "Emitted by `submit_proofs`, once per proof, in order. Together with the",
        "shipment's genesis hash these events are enough to recompute `chain_hash`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "deviceKey",
            "type": "pubkey"
          },
          {
            "name": "sequence",
            "docs": [
              "Chain-assigned sequence within this shipment. 0 for the first proof."
            ],
            "type": "u32"
          },
          {
            "name": "commitment",
            "docs": [
              "Opaque 32-byte commitment produced off-chain."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "timestamp",
            "type": "i64"
          },
          {
            "name": "devicesReporting",
            "docs": [
              "NR, as submitted."
            ],
            "type": "u8"
          },
          {
            "name": "devicesInAgreement",
            "docs": [
              "NC, as submitted."
            ],
            "type": "u8"
          },
          {
            "name": "integrityFlag",
            "docs": [
              "0 or 1, as submitted."
            ],
            "type": "u8"
          },
          {
            "name": "chainHashAfter",
            "docs": [
              "The shipment's chain hash after folding in this proof."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "provisioningAuthoritySet",
      "docs": [
        "Emitted by `initialize_config` (`previous` is the default key) and",
        "`set_provisioning_authority`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "previous",
            "type": "pubkey"
          },
          {
            "name": "current",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "shipment",
      "docs": [
        "A Shipment is the on-chain bracketing of one monitored cargo shipment:",
        "its sealed device list, its ordered proof history (as a hash chain plus the",
        "events in the transaction log) and its verification attestations.",
        "",
        "Lifecycle: `create_shipment` → `add_devices` (seals automatically when the",
        "list reaches `expected_device_count`) → `submit_proofs` → `close_shipment`",
        "→ `attest_shipment_verification`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "docs": [
              "Operator wallet that created this shipment. Closes it."
            ],
            "type": "pubkey"
          },
          {
            "name": "nonce",
            "docs": [
              "32-byte unguessable shipment identifier chosen by the operator."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "manifestCommitment",
            "docs": [
              "32-byte hash binding the off-chain shipment manifest. `add_devices`",
              "must repeat it."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "proofCount",
            "docs": [
              "Total proofs anchored to this shipment. The next proof's sequence."
            ],
            "type": "u32"
          },
          {
            "name": "lastCommitment",
            "docs": [
              "Commitment of the most recent proof."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "createdAt",
            "docs": [
              "Unix timestamp at creation. Bound into the genesis chain hash."
            ],
            "type": "i64"
          },
          {
            "name": "chainHash",
            "docs": [
              "Hash chain over the full ordered proof history. Starts at",
              "`logic::genesis_hash(shipment, created_at)`; each proof folds",
              "`SHA256(prev ‖ commitment ‖ sequence_le(u32) ‖ device_key ‖ timestamp_le(i64))`."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "closed",
            "docs": [
              "One-way. When true, no devices or proofs are accepted."
            ],
            "type": "bool"
          },
          {
            "name": "bump",
            "docs": [
              "PDA bump."
            ],
            "type": "u8"
          },
          {
            "name": "expectedDeviceCount",
            "docs": [
              "Number of devices the shipment will list (1..=MAX_DEVICES)."
            ],
            "type": "u8"
          },
          {
            "name": "sealed",
            "docs": [
              "Set by `add_devices` when the list reaches `expected_device_count`.",
              "Proofs are accepted only once sealed."
            ],
            "type": "bool"
          },
          {
            "name": "lastProofTimestamp",
            "docs": [
              "Timestamp of the most recent proof; 0 until the first."
            ],
            "type": "i64"
          },
          {
            "name": "devices",
            "docs": [
              "The shipment's devices. Space is allocated for exactly",
              "`expected_device_count` entries (see `Shipment::space`)."
            ],
            "type": {
              "vec": {
                "defined": {
                  "name": "deviceEntry"
                }
              }
            }
          },
          {
            "name": "attestations",
            "docs": [
              "Off-chain verification attestations pinned to `chain_hash`."
            ],
            "type": {
              "vec": {
                "defined": {
                  "name": "verificationAttestation"
                }
              }
            }
          }
        ]
      }
    },
    {
      "name": "shipmentAttested",
      "docs": [
        "Emitted by `attest_shipment_verification`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "verifier",
            "type": "pubkey"
          },
          {
            "name": "verifiedAt",
            "type": "i64"
          },
          {
            "name": "chainHashAtVerification",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "outcome",
            "type": {
              "defined": {
                "name": "verificationOutcome"
              }
            }
          }
        ]
      }
    },
    {
      "name": "shipmentClosed",
      "docs": [
        "Emitted by `close_shipment`. Carries the final proof count."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "proofCount",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "shipmentCreated",
      "docs": [
        "Emitted by `create_shipment`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "manifestCommitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "expectedDeviceCount",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "shipmentSealed",
      "docs": [
        "Emitted by the `add_devices` call that fills the device list."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "shipment",
            "type": "pubkey"
          },
          {
            "name": "deviceCount",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "verificationAttestation",
      "docs": [
        "A single off-chain verification attestation, stored inline on `Shipment`.",
        "",
        "`attestation_signature` is the verifier's signature over the attestation",
        "payload (shipment_pubkey || chain_hash_at_verification || outcome_byte ||",
        "verified_at). It is recorded on-chain so downstream consumers can verify",
        "provenance off-chain; see `attest_shipment_verification` for the (currently",
        "deferred) on-chain ed25519 verification path."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "verifier",
            "docs": [
              "Verifier identity (the attesting signer)."
            ],
            "type": "pubkey"
          },
          {
            "name": "verifiedAt",
            "docs": [
              "Unix timestamp the attestation was recorded on-chain."
            ],
            "type": "i64"
          },
          {
            "name": "chainHashAtVerification",
            "docs": [
              "The `chain_hash` value the verifier observed when verifying."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "outcome",
            "docs": [
              "The recorded verification outcome."
            ],
            "type": {
              "defined": {
                "name": "verificationOutcome"
              }
            }
          },
          {
            "name": "attestationSignature",
            "docs": [
              "Verifier signature over the attestation payload."
            ],
            "type": {
              "array": [
                "u8",
                64
              ]
            }
          }
        ]
      }
    },
    {
      "name": "verificationOutcome",
      "docs": [
        "Outcome a verifier records when attesting a shipment's proof history."
      ],
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "passed"
          },
          {
            "name": "failedExcursion"
          },
          {
            "name": "failedQuorum"
          },
          {
            "name": "failedIntegrity"
          },
          {
            "name": "inconclusive"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "maxAttestations",
      "type": "u8",
      "value": "3"
    },
    {
      "name": "maxDevices",
      "type": "u8",
      "value": "32"
    },
    {
      "name": "maxDevicesPerAdd",
      "type": "u8",
      "value": "6"
    },
    {
      "name": "maxProofsPerTx",
      "type": "u8",
      "value": "20"
    }
  ]
};
