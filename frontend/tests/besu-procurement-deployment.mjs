// Explicit Phase 8F development deployment. The Phase 8C deployment guard remains intact.
import { readFileSync } from "node:fs";
import { freemem } from "node:os";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroHash, getAddress, id, keccak256, parseEther } from "ethers";
import { createAuditRpcRequest } from "../src/lib/procurement-audit-submission.ts";
import { publicFiles, validate, verifyChain, check } from "../../../reputation-contracts/scripts/config.ts";

export const GENESIS = "0xd6c6b1253ad3b930cea160b864f658685d5c83a20c5a62c509c804d51baec533";
export const RPC = "http://127.0.0.1:8545";
const MANAGER = "0x9A9b52f549576844e101216309cC48e27335E77d";
const HISTORY = "0xb26713a1748bfd5693194c8e47b25421dbefdae26a82c436f36e1d0c89b170cc";
const artifact = JSON.parse(readFileSync(new URL("../../artifacts/contracts/ProcurementAudit.sol/ProcurementAudit.json", import.meta.url)));
const managerArtifact = JSON.parse(readFileSync(new URL("../../../reputation-contracts/artifacts/contracts/ReputationManager.sol/ReputationManager.json", import.meta.url)));
const sorted = addresses => addresses.map(getAddress).sort();
export function checkMemory() {
  check(freemem() >= 1.5 * 1024 ** 3, "Insufficient available physical RAM");
}

function localProvider(port, extraData) {
  const url = "http://127.0.0.1:" + port;
  class LocalProvider extends JsonRpcProvider {
    async verify() {
      const chain = await super.send("eth_chainId", []);
      const genesis = await super.send("eth_getBlockByNumber", ["0x0", false]);
      verifyChain(chain, genesis, GENESIS, extraData);
    }
    async send(method, params) {
      if (method === "eth_sendRawTransaction") {
        check(port === 8545, "Writes are restricted to node 1");
        checkMemory();
        await this.verify();
      }
      return super.send(method, params);
    }
  }
  return new LocalProvider(createAuditRpcRequest(url), 2026, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
}

export async function verifiedTarget() {
  checkMemory();
  const { manifest, genesis } = publicFiles();
  const { owner, validators, extraData } = validate(manifest, genesis);
  const providers = manifest.nodes.map(n => localProvider(n.rpcPort, extraData));
  try {
    const views = await Promise.all(providers.map(async provider => {
      await provider.verify();
      check((await provider.getBlock(168))?.hash === HISTORY, "Unexpected preserved historical block");
      check(await provider.getCode(MANAGER) === managerArtifact.deployedBytecode, "Unexpected ReputationManager bytecode");
      const manager = new Contract(MANAGER, managerArtifact.abi, provider);
      check(await manager.owner() === owner, "Unexpected ReputationManager owner");
      check(JSON.stringify(sorted(await manager.getActiveValidators())) === JSON.stringify(sorted(validators)), "Unexpected active validators");
      check(Number(BigInt(await provider.send("net_peerCount", []))) === 7, "Validator peer connectivity is incomplete");
      return provider.getBlockNumber();
    }));
    const common = Math.min(...views);
    const blocks = await Promise.all(providers.map(provider => provider.getBlock(common)));
    check(blocks.every(block => block && block.hash === blocks[0].hash && block.stateRoot === blocks[0].stateRoot), "Common block or state mismatch");
    check(artifact.contractName === "ProcurementAudit" && artifact.bytecode.startsWith("0x") &&
      artifact.deployedBytecode.startsWith("0x") && artifact.deployedBytecode !== "0x", "Invalid procurement artifact");
    return { providers, owner, validators, preflight: { common, hash: blocks[0].hash, stateRoot: blocks[0].stateRoot,
      manager: MANAGER, owner, validators, runtimeHash: keccak256(artifact.deployedBytecode) } };
  } catch (error) {
    providers.forEach(provider => provider.destroy());
    throw error;
  }
}

export function receiptEvidence(receipt) {
  return { transactionHash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
    status: receipt.status, from: receipt.from, to: receipt.to, contractAddress: receipt.contractAddress,
    gasUsed: String(receipt.gasUsed), gasPrice: String(receipt.gasPrice) };
}

export async function deployAudit(target, checkpoint) {
  const provider = target.providers[0];
  await provider.verify();
  checkMemory();
  // Read only the protected synthetic genesis-owner identity; never export the key.
  let administrator;
  try {
    const key = readFileSync("D:/Besu-Network/owner/key", "utf8").trim();
    administrator = new Wallet(key.startsWith("0x") ? key : "0x" + key, provider);
  } catch {
    throw new Error("Cannot load protected local development owner");
  }
  check(administrator.address === target.owner, "Protected identity does not match manifest");
  const writer = Wallet.createRandom();
  check(writer.address !== administrator.address && !target.validators.includes(writer.address), "Writer identity is not distinct");
  check(await provider.getBalance(writer.address) === 0n, "Writer unexpectedly already funded");
  check(await provider.getBalance(administrator.address) >= parseEther("1"), "Insufficient synthetic owner balance");
  check(await provider.getTransactionCount(administrator.address, "latest") ===
    await provider.getTransactionCount(administrator.address, "pending"), "Owner has an unresolved nonce");

  const factory = new ContractFactory(artifact.abi, artifact.bytecode, administrator);
  const audit = await factory.deploy(administrator.address, writer.address);
  const deploymentTx = audit.deploymentTransaction();
  checkpoint("deploymentBroadcast", { hash: deploymentTx.hash, administrator: administrator.address, writer: writer.address });
  const deployment = await deploymentTx.wait(1, 60_000);
  const address = await audit.getAddress();
  check(deployment?.status === 1 && deployment.contractAddress === address && deployment.from === administrator.address,
    "Deployment receipt verification failed");
  check(await provider.getCode(address) === artifact.deployedBytecode &&
    await provider.getCode(address, deployment.blockNumber - 1) === "0x", "Deployed bytecode mismatch");
  const role = id("AUDIT_WRITER_ROLE");
  check(await audit.DEFAULT_ADMIN_ROLE() === ZeroHash && await audit.AUDIT_WRITER_ROLE() === role &&
    await audit.getRoleAdmin(role) === ZeroHash && await audit.hasRole(ZeroHash, administrator.address) &&
    await audit.hasRole(role, writer.address) && !await audit.hasRole(role, administrator.address) &&
    !await audit.hasRole(ZeroHash, writer.address), "Deployment role verification failed");
  const config = { rpc: RPC, chainId: 2026n, genesis: GENESIS, address,
    runtimeHash: keccak256(artifact.deployedBytecode), deploymentBlock: deployment.blockNumber, writer: writer.address };
  checkpoint("deployment", { ...receiptEvidence(deployment), administrator: administrator.address, writer: writer.address,
    expectedRuntimeHash: config.runtimeHash, rolesVerified: true });

  const fundingTx = await administrator.sendTransaction({ to: writer.address, value: parseEther("1") });
  checkpoint("fundingBroadcast", { hash: fundingTx.hash });
  const funding = await fundingTx.wait(1, 60_000);
  check(funding?.status === 1 && funding.to === writer.address &&
    await provider.getBalance(writer.address) === parseEther("1"), "Synthetic writer funding failed");
  checkpoint("funding", { ...receiptEvidence(funding), writerBalanceWei: String(await provider.getBalance(writer.address)) });
  return { config, writer, audit };
}
