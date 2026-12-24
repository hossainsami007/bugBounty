import { participantSession } from "./participant-session";

export { id, failure, participantClaims as sessionSchema } from "./participant-session";

export function buyerSession() {
  return participantSession("Buyer");
}

export const buyerQuery = `
  SELECT id FROM participants
  WHERE id = $1 AND LOWER(wallet_address) = LOWER($2)
    AND participant_type = 1 AND active AND verified
`;