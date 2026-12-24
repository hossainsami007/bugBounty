import { participantSession } from "./participant-session";

export { id } from "./participant-session";

export function supplierSession() {
  return participantSession("Supplier");
}

// Only a verified participant is needed before the first profile is created.
export const supplierAccountQuery = `
  SELECT id FROM participants
  WHERE id = $1 AND LOWER(wallet_address) = LOWER($2)
    AND participant_type = 2 AND active AND verified
`;

export const supplierQuery = `
  SELECT s.id FROM supplier_profiles s
  JOIN (${supplierAccountQuery}) AS account ON account.id = s.participant_id
`;
