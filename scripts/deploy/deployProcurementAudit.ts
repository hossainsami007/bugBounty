import { ethers, network } from "hardhat";

function requiredAddress(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || !ethers.isAddress(value) || value === ethers.ZeroAddress) {
    throw new Error(`${name} must be an explicit, valid, nonzero address.`);
  }
  return ethers.getAddress(value);
}

async function main() {
  if (network.name !== "hardhat") {
    throw new Error("Phase 8C deployment is restricted to the in-process Hardhat network.");
  }
  const admin = requiredAddress("PROCUREMENT_AUDIT_ADMIN_ADDRESS");
  const writer = requiredAddress("PROCUREMENT_AUDIT_WRITER_ADDRESS");
  if (admin === writer) throw new Error("Administrator and writer must be distinct.");

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No Hardhat deployment signer available.");
  const factory = await ethers.getContractFactory("ProcurementAudit", deployer);
  const audit = await factory.deploy(admin, writer);
  await audit.waitForDeployment();
  const address = await audit.getAddress();
  if ((await ethers.provider.getCode(address)) === "0x") {
    throw new Error("Deployment returned no contract code.");
  }

  const adminRole = await audit.DEFAULT_ADMIN_ROLE();
  const writerRole = await audit.AUDIT_WRITER_ROLE();
  if (
    adminRole !== ethers.ZeroHash ||
    writerRole !== ethers.id("AUDIT_WRITER_ROLE") ||
    (await audit.getRoleAdmin(writerRole)) !== adminRole ||
    !(await audit.hasRole(adminRole, admin)) ||
    !(await audit.hasRole(writerRole, writer)) ||
    (await audit.hasRole(adminRole, writer)) ||
    (await audit.hasRole(writerRole, admin))
  ) {
    throw new Error("Deployment role verification failed.");
  }
  console.log("ProcurementAudit verified on ephemeral Hardhat network:", address);
}

main().catch((error: unknown) => {
  // Avoid dumping provider errors, transaction payloads or environment values.
  const message = error instanceof Error && !("code" in error)
    ? error.message
    : "Hardhat deployment or verification failed.";
  console.error(message);
  process.exitCode = 1;
});
