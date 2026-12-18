/// <reference path="../typechain-types/hardhat.d.ts" />
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";

describe("ProcurementAudit", function () {
  const key = ethers.id("batch-1");
  const digest = ethers.id("commitment-1");
  const other = ethers.id("commitment-2");
  const writerRole = ethers.id("AUDIT_WRITER_ROLE");
  const adminRole = ethers.ZeroHash;

  async function fixture() {
    const [deployer, admin, writer, replacement] = await ethers.getSigners();
    const factory = await ethers.getContractFactory("ProcurementAudit", deployer);
    const audit = await factory.deploy(admin.address, writer.address);
    await audit.waitForDeployment();
    return { factory, audit, deployer, admin, writer, replacement };
  }

  it("deploys code and returns zero for unknown keys", async function () {
    const { audit } = await loadFixture(fixture);
    expect(await ethers.provider.getCode(await audit.getAddress())).not.to.equal("0x");
    expect(await audit.getBatchDigest(key)).to.equal(ethers.ZeroHash);
  });

  it("rejects missing or identical initial role holders", async function () {
    const { factory, admin, writer } = await loadFixture(fixture);
    await expect(factory.deploy(ethers.ZeroAddress, writer.address))
      .to.be.revertedWithCustomError(factory, "InvalidRoleAddress");
    await expect(factory.deploy(admin.address, ethers.ZeroAddress))
      .to.be.revertedWithCustomError(factory, "InvalidRoleAddress");
    await expect(factory.deploy(admin.address, admin.address))
      .to.be.revertedWithCustomError(factory, "IdenticalRoleAddresses");
  });

  it("assigns separate roles and gives the deployer no implicit authority", async function () {
    const { audit, admin, writer, deployer } = await loadFixture(fixture);
    expect(await audit.DEFAULT_ADMIN_ROLE()).to.equal(adminRole);
    expect(await audit.AUDIT_WRITER_ROLE()).to.equal(writerRole);
    expect(await audit.getRoleAdmin(writerRole)).to.equal(adminRole);
    for (const account of [admin, writer, deployer]) {
      expect(await audit.hasRole(adminRole, account.address)).to.equal(account === admin);
      expect(await audit.hasRole(writerRole, account.address)).to.equal(account === writer);
    }
  });

  it("records a digest accessible to any reader", async function () {
    const { audit, writer, replacement } = await loadFixture(fixture);
    await audit.connect(writer).recordBatch(key, digest);
    expect(await audit.connect(replacement).getBatchDigest(key)).to.equal(digest);
  });

  it("emits exactly one fully indexed BatchRecorded event", async function () {
    const { audit, writer } = await loadFixture(fixture);
    const receipt = await (await audit.connect(writer).recordBatch(key, digest)).wait();
    expect(receipt?.logs).to.have.length(1);
    expect(receipt!.logs[0].address).to.equal(await audit.getAddress());
    expect(receipt!.logs[0].topics).to.deep.equal([
      ethers.id("BatchRecorded(bytes32,bytes32,address)"),
      key, digest, ethers.zeroPadValue(writer.address, 32).toLowerCase(),
    ]);
    expect(receipt!.logs[0].data).to.equal("0x");
  });

  it("rejects writes from nonwriters including the administrator", async function () {
    const { audit, admin, deployer, replacement } = await loadFixture(fixture);
    for (const account of [admin, deployer, replacement]) {
      await expect(audit.connect(account).recordBatch(key, digest))
        .to.be.revertedWithCustomError(audit, "AccessControlUnauthorizedAccount")
        .withArgs(account.address, writerRole);
    }
    expect(await audit.getBatchDigest(key)).to.equal(ethers.ZeroHash);
  });

  it("prevents a writer from granting or revoking permissions", async function () {
    const { audit, writer, replacement } = await loadFixture(fixture);
    for (const method of ["grantRole", "revokeRole"] as const) {
      await expect(audit.connect(writer)[method](writerRole, replacement.address))
        .to.be.revertedWithCustomError(audit, "AccessControlUnauthorizedAccount")
        .withArgs(writer.address, adminRole);
    }
  });

  it("rejects a zero identifier", async function () {
    const { audit, writer } = await loadFixture(fixture);
    await expect(audit.connect(writer).recordBatch(ethers.ZeroHash, digest))
      .to.be.revertedWithCustomError(audit, "ZeroAuditKey");
  });

  it("rejects a zero digest without consuming the key", async function () {
    const { audit, writer } = await loadFixture(fixture);
    await expect(audit.connect(writer).recordBatch(key, ethers.ZeroHash))
      .to.be.revertedWithCustomError(audit, "ZeroDigest");
    await audit.connect(writer).recordBatch(key, digest);
    expect(await audit.getBatchDigest(key)).to.equal(digest);
  });

  for (const attempted of [digest, other]) {
    it(`rejects a ${attempted === digest ? "repeated" : "conflicting"} digest for an existing key`, async function () {
      const { audit, writer } = await loadFixture(fixture);
      await audit.connect(writer).recordBatch(key, digest);
      await expect(audit.connect(writer).recordBatch(key, attempted))
        .to.be.revertedWithCustomError(audit, "BatchAlreadyRecorded").withArgs(key);
      expect(await audit.getBatchDigest(key)).to.equal(digest);
      expect(await audit.queryFilter(audit.filters.BatchRecorded(key))).to.have.length(1);
    });
  }

  it("rotates writers and preserves all earlier commitments", async function () {
    const { audit, admin, writer, replacement } = await loadFixture(fixture);
    const nextKey = ethers.id("batch-2");
    await audit.connect(writer).recordBatch(key, digest);
    await audit.connect(admin).revokeRole(writerRole, writer.address);
    await expect(audit.connect(writer).recordBatch(nextKey, other))
      .to.be.revertedWithCustomError(audit, "AccessControlUnauthorizedAccount")
      .withArgs(writer.address, writerRole);
    await audit.connect(admin).grantRole(writerRole, replacement.address);
    await expect(audit.connect(replacement).recordBatch(key, other))
      .to.be.revertedWithCustomError(audit, "BatchAlreadyRecorded").withArgs(key);
    await audit.connect(replacement).recordBatch(nextKey, other);
    expect(await audit.getBatchDigest(key)).to.equal(digest);
    expect(await audit.getBatchDigest(nextKey)).to.equal(other);
  });

  it("rejects direct payments and value attached to a write", async function () {
    const { audit, writer } = await loadFixture(fixture);
    await expect(writer.sendTransaction({ to: await audit.getAddress(), value: 1n }))
      .to.be.reverted;
    await expect(writer.sendTransaction({
      to: await audit.getAddress(),
      data: audit.interface.encodeFunctionData("recordBatch", [key, digest]),
      value: 1n,
    })).to.be.reverted;
    expect(await audit.getBatchDigest(key)).to.equal(ethers.ZeroHash);
  });
});
