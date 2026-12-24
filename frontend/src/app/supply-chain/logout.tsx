"use client";

import { useState } from "react";

export default function Logout() {
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  async function logout() {
    setState("busy");
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      if (!response.ok || !(await response.json()).success) throw new Error();
      window.location.replace("/");
    } catch {
      setState("error");
    }
  }
  return <div>
    <button type="button" disabled={state === "busy"} onClick={logout}>
      {state === "busy" ? "Signing out…" : "Sign out"}
    </button>
    {state === "error" && <p role="alert">Sign-out failed. Try again.</p>}
  </div>;
}
