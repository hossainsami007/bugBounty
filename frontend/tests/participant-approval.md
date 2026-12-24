# Participant registration and approval

Open / or /supply-chain. Choose Buyer or Supplier and register using a wallet
you control. Check the account and purpose in the wallet prompt before signing.
Registration and login use separate single-use challenges. Registering proves
wallet control and leaves the participant active and awaiting operator approval.
Signing a registration does not issue a login session.

## Operator procedure

The existing command in scripts/admin/verifyCompany.ts uses a PostgreSQL
connection configured by the operator. Only a trusted operator with permission
to update participants should have access to this command and database role.
It is not an HTTP endpoint. There is no separate administrator login in this CLI.
Restrict the shell, database permissions and configuration accordingly.

1. Confirm the intended environment and application database independently.
   Review the registration and check the organization's identity, wallet and
   intended role against a trusted enrollment record. A valid signature alone
   does not establish organizational eligibility. Never request a private key.
2. From the repository root, use the appropriate form below. Replace WALLET
   with the approved public address. Keep connection settings outside the
   command line. The original buyer command remains the default.

       npx --no-install ts-node scripts/admin/verifyCompany.ts WALLET
       npx --no-install ts-node scripts/admin/verifyCompany.ts WALLET --supplier

3. The command validates the address, locks one participant by case-insensitive
   wallet, checks the requested role and active flag, and updates verified,
   verified_at and updated_at in a transaction. A repeat approval leaves the
   previous verification time intact. It cannot reactivate a disabled account.
   Record the operator, decision and time in your authorized administrative log.
   The participant table does not store the reviewing operator's identity.
4. Tell the participant to sign in using the same wallet. Approved buyers open
   the buyer dashboard. Approved suppliers complete their profile once before
   accessing assigned orders and reputation. A registered but inactive account
   requires separate administrative review. The approval command cannot restore it.

## Compatibility

Buyer maps to company/type 1. Supplier maps to tester/type 2, including the
existing legacy supplier session role. The two applications share participant
records and one session cookie. The inherited interface is at /legacy.
The previous type-2 registration handler automatically marked accounts verified.
The change applies to new registrations through that handler, including legacy
signups. Previously verified accounts retain their recorded status. Operators
should review any historical accounts without independent approval evidence.
No migration, consensus operation or contract write is needed for this procedure.

## Disposable checks

From frontend with Docker available and no Next dev server running, run
`node tests/participant-integrity.mjs`. The harness creates a new temporary
database and exercises the CLI against it. HTTP rendering and locally generated
test signatures cover server behavior. For a browser walkthrough, use dedicated
test wallets in a separately isolated test environment, verify the wallet prompt,
pending state and role routing, then check supplier setup, refreshing, logout
and the back button. Never supply a wallet recovery phrase to the application.
