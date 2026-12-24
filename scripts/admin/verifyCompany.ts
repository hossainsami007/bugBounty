import "dotenv/config";

import { ethers } from "ethers";
import { Pool } from "pg";

class ApprovalError extends Error {}

type ParticipantRow = {
  id: string;
  wallet_address: string;
  participant_type: number;
  active: boolean;
  verified: boolean;
  verified_at: Date | null;
};

async function main(): Promise<void> {
  const databaseUrl =
    process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new ApprovalError(
      "DATABASE_URL is missing from .env"
    );
  }

  const walletArgument =
    process.argv[2];

  if (!walletArgument) {
    throw new ApprovalError(
      "Provide the registered public wallet address.\n" +
        "Usage: npx ts-node scripts/admin/verifyCompany.ts WALLET [--supplier]"
    );
  }

  // Backward-compatible buyer default. A supplier approval must be explicit.
  const flag = process.argv[3];
  if (process.argv.length > 4 || (flag !== undefined && flag !== "--supplier")) {
    throw new ApprovalError("Expected wallet address and optional --supplier flag.");
  }
  const expectedType = flag === "--supplier" ? 2 : 1;
  const role = expectedType === 1 ? "Buyer" : "Supplier";

  let walletAddress: string;

  try {
    walletAddress =
      ethers.getAddress(walletArgument);
  } catch {
    throw new ApprovalError(
      "The supplied wallet address is invalid."
    );
  }

  const pool = new Pool({
    connectionString: databaseUrl,
  });

  const client =
    await pool.connect();

  try {
    await client.query("BEGIN");

    /*
     * Lock the participant while approval
     * is being processed.
     */
    const participantResult =
      await client.query<ParticipantRow>(
        `
        SELECT
          id,
          wallet_address,
          participant_type,
          active,
          verified,
          verified_at
        FROM participants
        WHERE LOWER(wallet_address) =
              LOWER($1)
        FOR UPDATE;
        `,
        [walletAddress]
      );

    if (participantResult.rowCount !== 1) {
      throw new ApprovalError(
        "Participant was not found."
      );
    }

    const participant =
      participantResult.rows[0];

    if (participant.participant_type !== expectedType) {
      throw new ApprovalError(
        "This participant does not match the requested role."
      );
    }

    if (!participant.active) {
      throw new ApprovalError(
        "An inactive participant cannot be verified."
      );
    }

    if (participant.verified) {
      console.log(
        "Participant is already verified."
      );

      await client.query("ROLLBACK");

      return;
    }

    const updateResult =
      await client.query<ParticipantRow>(
        `
        UPDATE participants
        SET
          verified = TRUE,
          verified_at = NOW(),
          updated_at = NOW()
        WHERE id = $1
        RETURNING
          id,
          wallet_address,
          participant_type,
          active,
          verified,
          verified_at;
        `,
        [participant.id]
      );

    await client.query("COMMIT");

    const approvedParticipant =
      updateResult.rows[0];

    console.log("");
    console.log(
      role + " verified successfully."
    );

    console.log(
      `ID: ${approvedParticipant.id}`
    );

    console.log(
      `Active: ${approvedParticipant.active}`
    );

    console.log(
      `Verified: ${approvedParticipant.verified}`
    );

    console.log(
      `Verified At: ${approvedParticipant.verified_at}`
    );
  } catch (error) {
    await client.query("ROLLBACK");

    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof ApprovalError
    ? error.message
    : "Check operator configuration and database access.";

  console.error(
    "Participant verification failed:",
    message
  );

  process.exitCode = 1;
});