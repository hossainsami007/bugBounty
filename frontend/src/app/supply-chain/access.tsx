"use client";

import { BrowserProvider, isAddress } from "ethers";
import { useState } from "react";
import type { AccountRole } from "@/lib/portal-account";
import "./portal.css";

type Mode = "login" | "register";
type Step = "connecting" | "checking" | "signing" | "saving";
const prompts = {
  connecting: "Choose your account in MetaMask…",
  checking: "Checking wallet registration…",
  signing: "Review and sign the message in MetaMask…",
  saving: "Checking your signature…",
};

async function post(url: string, body: object) {
  const response = await fetch(url, {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

function guidance(status: number, code?: string) {
  if (status === 404) return "Unregistered wallet. Choose Register and submit your details.";
  if (code === "ROLE_MISMATCH") return "This wallet belongs to the other role. Switch roles or select a different wallet.";
  if (code?.endsWith("_INACTIVE")) return "Inactive account. Contact the authorized operator to review your access.";
  if (code?.endsWith("_NOT_VERIFIED")) return "Registered · Awaiting approval. Ask the operator to review your registration, then sign in again.";
  if (code === "WALLET_ALREADY_REGISTERED") return "This wallet is already registered. Sign in to check its approval status.";
  if (code === "EMAIL_ALREADY_REGISTERED") return "An account already uses this email. Check your details with the operator.";
  if (status === 409) return "Registration already exists or these details are in use. Try signing in with your registered wallet.";
  if (status === 400) return "Check the account details and selected wallet, then retry.";
  if (status === 403) return "Access denied. Check your account role and approval with the operator.";
  return "The service could not process this request. Please try again.";
}

export default function Access({ signInRequired }: { signInRequired: boolean }) {
  const [role, setRole] = useState<AccountRole>("buyer");
  const [mode, setMode] = useState<Mode>("login");
  const [step, setStep] = useState<Step | null>(null);
  const [notice, setNotice] = useState("");
  const [address, setAddress] = useState("");
  const buyer = role === "buyer";
  const registering = mode === "register";

  function select(nextRole: AccountRole, nextMode: Mode) {
    setRole(nextRole);
    setMode(nextMode);
    setNotice("");
    setAddress("");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step) return;
    const data = new FormData(event.currentTarget);
    const injected = window.ethereum;
    setAddress("");
    if (!injected) return setNotice("Open this site in a browser with MetaMask installed and unlocked.");
    setNotice("");
    setStep("connecting");
    try {
      const provider = new BrowserProvider(injected);
      const signer = await provider.getSigner();
      const walletAddress = await signer.getAddress();
      if (!isAddress(walletAddress)) throw new Error();
      setAddress(walletAddress);
      const details = registering ? Object.fromEntries(data) : {};
      const payload = { ...details, walletAddress };
      const prefix = registering ? (buyer ? "/api/company/register" : "/api/tester/register")
        : (buyer ? "/api/auth" : "/api/tester/auth");
      setStep("checking");
      const challenge = await post(prefix + "/challenge", payload);
      if (!challenge.data.success) return setNotice(guidance(challenge.status, challenge.data.code));
      const challengeId = challenge.data.challenge?.id ?? challenge.data.challengeId;
      const message = challenge.data.challenge?.message ?? challenge.data.challengeMessage;
      if (!challengeId || !message || !message.toLowerCase().includes(walletAddress.toLowerCase())) {
        return setNotice("The challenge does not match your wallet. Reconnect and try again.");
      }
      setStep("signing");
      const signature = await signer.signMessage(message);
      const selected = await provider.send("eth_accounts", []);
      if (selected[0]?.toLowerCase() !== walletAddress.toLowerCase()) {
        return setNotice("The selected wallet changed. Use the same wallet for the entire request.");
      }
      setStep("saving");
      const result = await post(prefix + "/verify", { ...payload, challengeId, signature });
      if (result.status >= 500) return setNotice("The service is temporarily unavailable. Please retry.");
      if (result.status === 403 && !registering) {
        return setNotice("Sign-in was refused. Check the selected wallet, account status and operator approval before retrying.");
      }
      if (!result.data.success) {
        return setNotice(result.status === 409 && registering ? guidance(409) :
          "Signature could not be confirmed. Check the selected account and request a fresh challenge.");
      }
      if (registering) {
        setMode("login");
        setNotice("Registered · Awaiting approval. Wallet ownership is confirmed. Ask your authorized operator to approve this " +
          role + " account before signing in.");
        return;
      }
      // A fresh server request checks the HttpOnly cookie and current database role.
      window.location.replace("/supply-chain");
    } catch {
      setNotice("Wallet request interrupted. Unlock MetaMask, confirm the selected account and retry.");
    } finally {
      setStep(null);
    }
  }

  return <main className="procurement">
    <nav className="sc-nav" aria-label="Application">
      <span className="sc-mark">Supply Ledger</span>
      <a href="#access">Wallet access</a>
      <a href="#steps">How it works</a>
    </nav>
    <div className="sc-landing">
      <section>
        <p className="sc-label">Reputation-driven procurement</p>
        <h1>Choose suppliers by <em>verified performance.</em></h1>
        <p>Compare supplier reputations, manage purchase orders and review delivery outcomes with a connected wallet.</p>
        <div id="steps">
          <h2>From registration to delivery</h2>
          <ol>
            <li><strong>Register a wallet.</strong> Choose one role per wallet and sign the registration message.</li>
            <li><strong>Wait for approval.</strong> An authorized operator reviews your identity. Approved suppliers then publish their profile.</li>
            <li><strong>Work together.</strong> Buyers place orders. Suppliers accept and record delivery. Buyers resolve disputes and verify outcomes for reputation batches.</li>
          </ol>
        </div>
      </section>
      <form id="access" className="sc-card" onSubmit={submit} key={role + mode}>
        <span className="sc-label">Participant access</span>
        <h2>{registering ? "Register" : "Sign in"} as a {role}</h2>
        {signInRequired && <p role="status">Sign in with an active, verified buyer or supplier account to continue.</p>}
        <fieldset disabled={!!step}>
          <legend>Choose your role</legend>
          <div className="sc-toggle">
            {(["buyer","supplier"] as const).map(value =>
              <button type="button" key={value} aria-pressed={role === value}
                onClick={() => select(value, mode)}>{value === "buyer" ? "Buyer" : "Supplier"}</button>)}
          </div>
          <p>{buyer ? "Rank eligible suppliers and review your purchases." :
            "List your capacity, fulfill orders and view your reputation history."}</p>
          {registering && <>
            {buyer ? <>
              <label>Organization name<input name="companyName" required minLength={2} maxLength={200} /></label>
              <label>Contact name<input name="contactPersonName" required minLength={2} maxLength={150} /></label>
            </> : <label>Participant display name<input name="username" required minLength={3} maxLength={80} /></label>}
            <label>Contact email<input type="email" name="email" required maxLength={320} /></label>
          </>}
          <p>MetaMask will ask you to sign a one-time message. No payment or gas is required.</p>
          <button className="sc-primary" type="submit">
            {step ? prompts[step] : registering ? "Sign registration with MetaMask" : "Sign in with MetaMask"}
          </button>
          {address && <p className="sc-address">{address}</p>}
          {notice && <p className="sc-notice" role="status">{notice}</p>}
          <button type="button" className="underline" onClick={() => select(role, registering ? "login" : "register")}>
            {registering ? "Already registered? Sign in" : "New wallet? Register as a " + role}
          </button>
        </fieldset>
      </form>
    </div>
  </main>;
}
