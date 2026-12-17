"use client";

import { FormEvent, ReactNode, useEffect, useState } from "react";

type Session = {
  authenticated: boolean;
  user: { id: string; name: string; email: string } | null;
  workspaces: Array<{ id: string; name: string; role: "owner" | "admin" | "member" }>;
};

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [mode, setMode] = useState<"login" | "register">("register");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function refreshSession() {
    const response = await fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("Could not check your session. Please refresh.");
    setSession(await response.json() as Session);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not check your session.");
        const data = await response.json() as Session;
        if (active) setSession(data);
      })
      .catch(() => {
        if (active) setError("Cortex could not connect. Check your connection and refresh.");
      });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = mode === "register"
        ? { name: name.trim(), email: email.trim(), password, ...(workspaceName.trim() ? { workspaceName: workspaceName.trim() } : {}) }
        : { email: email.trim(), password };
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error?.message || "Unable to sign in. Please try again.");
      await refreshSession();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      setSession({ authenticated: false, user: null, workspaces: [] });
      setPassword("");
      setMode("login");
    } finally {
      setBusy(false);
    }
  }

  if (!session) {
    return <main style={styles.loading}><div style={styles.spinner}/><span>Preparing your Cortex workspace…</span></main>;
  }

  if (!session.authenticated) {
    return <main style={styles.page}>
      <section style={styles.card}>
        <div style={styles.brand}><span style={styles.mark}>✳</span><span>cortex<span style={{color:"#8b7cf6"}}>.</span></span></div>
        <p style={styles.eyebrow}>YOUR AI MESSAGING WORKSPACE</p>
        <h1 style={styles.heading}>{mode === "register" ? "Build your AI assistant." : "Welcome back."}</h1>
        <p style={styles.description}>{mode === "register" ? "Create your secure workspace and start setting up the assistant that will handle your WhatsApp conversations." : "Sign in to continue managing your assistant and conversations."}</p>
        <form onSubmit={submit} style={styles.form}>
          {mode === "register" && <label style={styles.label}>Your name<input style={styles.input} autoComplete="name" value={name} onChange={e => setName(e.target.value)} required minLength={1} maxLength={80} placeholder="Your name"/></label>}
          <label style={styles.label}>Email address<input style={styles.input} type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} placeholder="you@example.com"/></label>
          <label style={styles.label}>Password<input style={styles.input} type="password" autoComplete={mode === "register" ? "new-password" : "current-password"} value={password} onChange={e => setPassword(e.target.value)} required minLength={8} maxLength={128} placeholder="At least 8 characters"/></label>
          {mode === "register" && <label style={styles.label}>Workspace name <span style={{fontWeight:400,color:"#85899a"}}>(optional)</span><input style={styles.input} value={workspaceName} onChange={e => setWorkspaceName(e.target.value)} maxLength={80} placeholder="My business"/></label>}
          {error && <p role="alert" style={styles.error}>{error}</p>}
          <button type="submit" disabled={busy} style={styles.submit}>{busy ? "Please wait…" : mode === "register" ? "Create workspace" : "Sign in"}</button>
        </form>
        <p style={styles.switch}>{mode === "register" ? "Already have an account?" : "New to Cortex?"} <button type="button" style={styles.link} onClick={() => { setMode(mode === "register" ? "login" : "register"); setError(""); }}> {mode === "register" ? "Sign in" : "Create an account"}</button></p>
        <p style={styles.foot}>Your password is securely hashed. Your session is protected by an HttpOnly cookie.</p>
      </section>
    </main>;
  }

  return <>
    <div>{children}</div>
    <div style={styles.accountBar}>
      <span>{session.user?.name || session.user?.email}</span>
      <button type="button" onClick={logout} disabled={busy} style={styles.logout}>{busy ? "Signing out…" : "Sign out"}</button>
    </div>
  </>;
}

const styles: Record<string, React.CSSProperties> = {
  page: { minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "radial-gradient(circle at 15% 10%, rgba(139,124,246,.13), transparent 32%), #f7f7fb", color: "#202235", fontFamily: "Arial, sans-serif" },
  card: { width: "min(100%, 460px)", padding: "38px 36px", border: "1px solid #e8e8f0", borderRadius: 22, background: "#fff", boxShadow: "0 24px 80px rgba(34,30,75,.08)" },
  brand: { display: "flex", alignItems: "center", gap: 10, fontSize: 25, fontWeight: 750, letterSpacing: "-1.2px" },
  mark: { display: "grid", placeItems: "center", width: 36, height: 36, borderRadius: 12, color: "#fff", background: "#7566e8", fontSize: 20 },
  eyebrow: { margin: "30px 0 9px", color: "#7669d9", fontSize: 10, fontWeight: 800, letterSpacing: "1.8px" },
  heading: { margin: 0, fontSize: 32, letterSpacing: "-1.4px", lineHeight: 1.15 },
  description: { margin: "12px 0 25px", color: "#777b8d", fontSize: 14, lineHeight: 1.65 },
  form: { display: "grid", gap: 15 },
  label: { display: "grid", gap: 7, color: "#36394c", fontSize: 12, fontWeight: 700 },
  input: { width: "100%", boxSizing: "border-box", border: "1px solid #e1e2eb", borderRadius: 10, padding: "12px 13px", outlineColor: "#8b7cf6", color: "#202235", background: "#fff", fontSize: 14 },
  submit: { marginTop: 5, border: 0, borderRadius: 10, padding: "13px 16px", background: "#7566e8", color: "#fff", fontWeight: 700, fontSize: 14, cursor: "pointer" },
  error: { margin: 0, borderRadius: 9, padding: 10, background: "#fff0f0", color: "#a53333", fontSize: 12, lineHeight: 1.5 },
  switch: { margin: "20px 0 0", textAlign: "center", color: "#777b8d", fontSize: 13 },
  link: { border: 0, padding: 0, background: "none", color: "#7566e8", fontWeight: 700, cursor: "pointer" },
  foot: { margin: "22px 0 0", paddingTop: 16, borderTop: "1px solid #eeeef4", color: "#9699a8", textAlign: "center", fontSize: 10, lineHeight: 1.5 },
  loading: { minHeight: "100vh", display: "grid", placeContent: "center", justifyItems: "center", gap: 14, color: "#74768a", fontFamily: "Arial, sans-serif", fontSize: 13 },
  spinner: { width: 24, height: 24, border: "2px solid #e4e1fb", borderTopColor: "#7566e8", borderRadius: "50%", animation: "cortex-spin .8s linear infinite" },
  accountBar: { position: "fixed", zIndex: 50, right: 18, bottom: 18, display: "flex", alignItems: "center", gap: 12, padding: "8px 10px 8px 14px", border: "1px solid #e8e8f0", borderRadius: 999, background: "rgba(255,255,255,.94)", boxShadow: "0 8px 28px rgba(34,30,75,.12)", color: "#626579", fontSize: 12 },
  logout: { border: 0, borderRadius: 999, padding: "8px 12px", background: "#f0efff", color: "#5f51c9", fontWeight: 700, cursor: "pointer" },
};
