// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @notice Append-only commitments for completed supplier reputation batches.
contract ProcurementAudit is AccessControl {
    bytes32 public constant AUDIT_WRITER_ROLE = keccak256("AUDIT_WRITER_ROLE");

    mapping(bytes32 auditKey => bytes32 digest) private digests;

    error InvalidRoleAddress();
    error IdenticalRoleAddresses();
    error ZeroAuditKey();
    error ZeroDigest();
    error BatchAlreadyRecorded(bytes32 auditKey);

    event BatchRecorded(
        bytes32 indexed auditKey,
        bytes32 indexed digest,
        address indexed writer
    );

    constructor(address administrator, address writer) {
        if (administrator == address(0) || writer == address(0)) revert InvalidRoleAddress();
        if (administrator == writer) revert IdenticalRoleAddresses();
        _grantRole(DEFAULT_ADMIN_ROLE, administrator);
        _grantRole(AUDIT_WRITER_ROLE, writer);
    }

    function recordBatch(bytes32 auditKey, bytes32 digest) external onlyRole(AUDIT_WRITER_ROLE) {
        if (auditKey == bytes32(0)) revert ZeroAuditKey();
        if (digest == bytes32(0)) revert ZeroDigest();
        if (digests[auditKey] != bytes32(0)) revert BatchAlreadyRecorded(auditKey);

        digests[auditKey] = digest;
        emit BatchRecorded(auditKey, digest, msg.sender);
    }

    /// @return Zero for an unrecorded key, otherwise the original commitment.
    function getBatchDigest(bytes32 auditKey) external view returns (bytes32) {
        return digests[auditKey];
    }
}
