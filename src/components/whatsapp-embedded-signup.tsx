"use client";

import { useState } from "react";
import { ArrowUpRight, LoaderCircle } from "lucide-react";
import { cortexApi } from "@/lib/client/api";

type Props = {
  workspaceId: string;
  appId: string | null;
  configId: string | null;
  apiVersion: string;
  disabled?: boolean;
  onConnected: (phoneNumber: string) => void;
};

type MetaLoginResponse = { authResponse?: { code?: string }; status?: string };
type MetaSignupMessage = {
  type?: string;
  event?: string;
  data?: { waba_id?: string; phone_number_id?: string };
};

declare global {
  interface Window {
    FB?: {
      init(options: { appId: string; cookie: boolean; xfbml: boolean; version: string }): void;
      login(callback: (response: MetaLoginResponse) => void, options: Record<string, unknown>): void;
    };
    fbAsyncInit?: () => void;
  }
}

export function WhatsAppEmbeddedSignup({
  workspaceId,
  appId,
  configId,
  apiVersion,
  disabled = false,
  onConnected,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function loadSdk() {
    if (window.FB) return;
    await new Promise<void>((resolve, reject) => {
      window.fbAsyncInit = () => {
        window.FB?.init({ appId: appId!, cookie: true, xfbml: false, version: apiVersion });
        resolve();
      };
      const existing = document.getElementById("facebook-jssdk");
      if (existing) {
        existing.addEventListener("error", () => reject(new Error("Could not load Meta's signup SDK.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.id = "facebook-jssdk";
      script.src = "https://connect.facebook.net/en_US/sdk.js";
      script.async = true;
      script.onerror = () => reject(new Error("Could not load Meta's signup SDK."));
      document.body.appendChild(script);
    });
  }

  async function startSignup() {
    if (!appId || !configId || disabled || busy) return;
    setBusy(true);
    setError("");
    try {
      await loadSdk();
      if (!window.FB) throw new Error("Meta signup SDK did not initialise.");

      let code: string | null = null;
      let selection: { wabaId: string; phoneNumberId: string } | null = null;
      let finished = false;

      const cleanup = () => window.removeEventListener("message", onMessage);
      const complete = async () => {
        if (finished || !code || !selection) return;
        finished = true;
        cleanup();
        try {
          const result = await cortexApi.connectWhatsApp(workspaceId, {
            code,
            wabaId: selection.wabaId,
            phoneNumberId: selection.phoneNumberId,
          });
          const connection = result.connection as { displayPhoneNumber?: string } | null;
          onConnected(connection?.displayPhoneNumber || "");
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "Could not complete WhatsApp connection.");
        } finally {
          setBusy(false);
        }
      };

      function onMessage(event: MessageEvent) {
        if (event.origin !== "https://www.facebook.com" && event.origin !== "https://web.facebook.com") return;
        const message = event.data as MetaSignupMessage;
        if (!message || message.type !== "WA_EMBEDDED_SIGNUP") return;
        if (message.event === "CANCEL" || message.event === "ERROR") {
          cleanup();
          setBusy(false);
          setError("Meta signup was cancelled or could not be completed. You can try again.");
          return;
        }
        if (message.event === "FINISH" && message.data?.waba_id && message.data?.phone_number_id) {
          selection = { wabaId: message.data.waba_id, phoneNumberId: message.data.phone_number_id };
          void complete();
        }
      }

      window.addEventListener("message", onMessage);
      window.FB.login((response) => {
        const signupCode = response.authResponse?.code;
        if (!signupCode) {
          cleanup();
          setBusy(false);
          setError("Meta signup was not authorised. You can try again.");
          return;
        }
        code = signupCode;
        void complete();
      }, {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: "3" },
      });
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : "Could not start Meta signup.");
    }
  }

  return (
    <div>
      <button className="primary-btn modal-submit" onClick={() => void startSignup()} disabled={disabled || busy || !appId || !configId}>
        {busy ? <LoaderCircle size={15} className="spin" /> : <ArrowUpRight size={15} />}
        {busy ? "Connecting…" : "Continue to Meta"}
      </button>
      {error && <p role="alert" className="inline-error">{error}</p>}
    </div>
  );
}
