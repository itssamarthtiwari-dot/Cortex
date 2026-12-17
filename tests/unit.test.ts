import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  deriveEncryptionKey,
  encryptSecret,
  generateToken,
  sha256Hex,
  timingSafeEqualString,
} from "@/lib/security/crypto";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { chunkText } from "@/lib/knowledge/chunk";
import { tokenize } from "@/lib/knowledge/tokenize";
import { decodeHtmlEntities, extractReadableText } from "@/lib/security/html";
import { assertPublicHttpUrl, isPublicIpAddress } from "@/lib/security/ssrf";
import {
  computeWebhookSignature,
  parseWhatsAppWebhook,
  verifyWebhookSignature,
} from "@/lib/whatsapp/webhook";
import { splitWhatsAppText } from "@/lib/conversations/service";
import { normalizeKeywords, toneGuidance, toneLabel } from "@/lib/agent/defaults";
import { setEnv } from "./helpers/env";

describe("secret encryption", () => {
  it("round-trips a secret and produces a different ciphertext each time", () => {
    const first = encryptSecret("EAAG-secret-token");
    const second = encryptSecret("EAAG-secret-token");
    expect(first).not.toBe(second);
    expect(first).not.toContain("EAAG-secret-token");
    expect(first.startsWith("v1.")).toBe(true);
    expect(decryptSecret(first)).toBe("EAAG-secret-token");
    expect(decryptSecret(second)).toBe("EAAG-secret-token");
  });

  it("rejects tampered ciphertext or tag", () => {
    const payload = encryptSecret("sensitive");
    const parts = payload.split(".");
    parts[3] = `${parts[3].slice(0, -2)}AA`;
    expect(() => decryptSecret(parts.join("."))).toThrow();
    const badTag = payload.split(".");
    badTag[2] = "AAAAAAAAAAAAAAAAAAAAAA";
    expect(() => decryptSecret(badTag.join("."))).toThrow();
    expect(() => decryptSecret("v2.a.b.c")).toThrow();
  });

  it("refuses to encrypt when ENCRYPTION_KEY is missing", () => {
    setEnv({ ENCRYPTION_KEY: "" });
    expect(() => encryptSecret("x")).toThrowError(/ENCRYPTION_KEY/);
  });

  it("accepts hex, base64 and passphrase key formats", () => {
    const hex = "11".repeat(32);
    expect(deriveEncryptionKey(hex)).toHaveLength(32);
    expect(deriveEncryptionKey(hex).toString("hex")).toBe(hex);
    const b64 = Buffer.alloc(32, 9).toString("base64");
    expect(deriveEncryptionKey(b64).equals(Buffer.alloc(32, 9))).toBe(true);
    const derived = deriveEncryptionKey("a human passphrase");
    expect(derived).toHaveLength(32);
    expect(deriveEncryptionKey("a human passphrase").equals(derived)).toBe(true);
    expect(deriveEncryptionKey("another passphrase").equals(derived)).toBe(false);
  });
});

describe("token and comparison helpers", () => {
  it("generates URL-safe random tokens and stable hashes", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sha256Hex("abc")).toHaveLength(64);
    expect(sha256Hex("abc")).toBe(sha256Hex("abc"));
  });

  it("compares strings without leaking length", () => {
    expect(timingSafeEqualString("secret", "secret")).toBe(true);
    expect(timingSafeEqualString("secret", "secreT")).toBe(false);
    expect(timingSafeEqualString("short", "much-longer-value")).toBe(false);
  });
});

describe("password hashing", () => {
  it("hashes with a random salt and verifies correctly", async () => {
    const first = await hashPassword("correct-horse-1");
    const second = await hashPassword("correct-horse-1");
    expect(first).not.toBe(second);
    expect(first.startsWith("scrypt$")).toBe(true);
    expect(first).not.toContain("correct-horse-1");
    expect(await verifyPassword("correct-horse-1", first)).toBe(true);
    expect(await verifyPassword("wrong-password", first)).toBe(false);
  });

  it("returns false for malformed hashes instead of throwing", async () => {
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "bcrypt$abc")).toBe(false);
    expect(await verifyPassword("x", "scrypt$1$2$3$4$5")).toBe(false);
  });
});

describe("text chunking", () => {
  it("returns no chunks for blank text", () => {
    expect(chunkText("   \n\n  ")).toEqual([]);
  });

  it("keeps short text as a single chunk", () => {
    expect(chunkText("We are open Monday to Friday.")).toEqual(["We are open Monday to Friday."]);
  });

  it("splits long text within the size limit and keeps all content", () => {
    const sentence = "Cortex helps teams answer customer questions accurately and quickly. ";
    const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}: ${sentence.repeat(4)}`).join("\n\n");
    const chunks = chunkText(text, { maxChars: 600, overlapChars: 80 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(600 + 80 + 4);
      expect(chunk.trim().length).toBeGreaterThan(0);
    }
    // Every paragraph's leading phrase appears in at least one chunk.
    for (let i = 1; i <= 40; i += 1) {
      expect(chunks.some((chunk) => chunk.includes(`Paragraph ${i}:`))).toBe(true);
    }
  });

  it("hard-splits a single oversized run without spaces only when forced", () => {
    const chunks = chunkText("x".repeat(1500), { maxChars: 500, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.join("")).toBe("x".repeat(1500));
  });
});

describe("tokenizer", () => {
  it("lowercases, removes stop words and keeps content words", () => {
    expect(tokenize("What are your Refund policies for international orders?")).toEqual([
      "refund",
      "policies",
      "international",
      "orders",
    ]);
  });

  it("handles non-Latin scripts and numbers", () => {
    expect(tokenize("कीमत क्या है? 2026")).toEqual(["कीमत", "क्या", "है", "2026"]);
  });
});

describe("HTML extraction", () => {
  it("extracts title and readable text, dropping scripts and styles", () => {
    const html = `<!doctype html><html><head><title>Pricing &amp; Plans | Acme</title>
      <style>.x { color: red; }</style><script>alert("xss")</script></head>
      <body><h1>Simple pricing</h1><p>Starter plan costs &pound;9 &#47; month.</p>
      <ul><li>Email support</li><li>1,000 messages</li></ul>
      <noscript>Enable JS</noscript><!-- comment --></body></html>`;
    const result = extractReadableText(html);
    expect(result.title).toBe("Pricing & Plans | Acme");
    expect(result.text).toContain("Simple pricing");
    expect(result.text).toContain("Starter plan costs £9 / month.");
    expect(result.text).toContain("- Email support");
    expect(result.text).not.toContain("alert");
    expect(result.text).not.toContain("color: red");
    expect(result.text).not.toContain("comment");
    expect(result.text).not.toContain("<h1>");
  });

  it("decodes numeric and named entities", () => {
    expect(decodeHtmlEntities("Tom &amp; Jerry &#x27;s &quot;caf&#233;&quot;")).toBe(
      "Tom & Jerry 's \"café\"",
    );
  });
});

describe("SSRF protection", () => {
  it("classifies public and private IP addresses", () => {
    expect(isPublicIpAddress("93.184.216.34")).toBe(true);
    expect(isPublicIpAddress("8.8.8.8")).toBe(true);
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "198.18.0.1",
      "192.0.2.1",
      "not-an-ip",
    ]) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }
    expect(isPublicIpAddress("2606:4700:4700::1111")).toBe(true);
    for (const ip of [
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "2001:db8::1",
      "64:ff9b::7f00:1",
    ]) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }
  });

  it("blocks localhost, private IPs, credentials and non-http schemes", async () => {
    await expect(assertPublicHttpUrl("http://localhost:3000/x")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("http://127.0.0.1/admin")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("http://[::1]/")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("http://169.254.169.254/latest/meta-data")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("file:///etc/passwd")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("ftp://example.com/file")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("https://user:pass@example.com/")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
    await expect(assertPublicHttpUrl("http://internal.corp.local/")).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });
  });

  it("validates DNS answers and rejects hosts resolving to private ranges", async () => {
    const publicUrl = await assertPublicHttpUrl("https://docs.example.com/pricing", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(publicUrl.href).toBe("https://docs.example.com/pricing");

    await expect(
      assertPublicHttpUrl("https://rebind.example.com/", {
        lookup: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.8", family: 4 },
        ],
      }),
    ).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });

    await expect(
      assertPublicHttpUrl("https://internal.example.com/", {
        lookup: async () => [{ address: "192.168.0.10", family: 4 }],
      }),
    ).rejects.toMatchObject({ code: "URL_NOT_ALLOWED" });

    await expect(
      assertPublicHttpUrl("https://missing.example.com/", {
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_FETCH_FAILED" });
  });
});

describe("WhatsApp webhook helpers", () => {
  it("verifies signatures over the raw body in constant time", () => {
    const raw = Buffer.from('{"hello":"world"}');
    const secret = "app-secret";
    const signature = computeWebhookSignature(raw, secret);
    expect(signature.startsWith("sha256=")).toBe(true);
    expect(verifyWebhookSignature(raw, signature, secret)).toBe(true);
    expect(verifyWebhookSignature(raw, signature.toUpperCase().replace("SHA256=", "sha256="), secret)).toBe(true);
    expect(verifyWebhookSignature(Buffer.from('{"hello":"worlD"}'), signature, secret)).toBe(false);
    expect(verifyWebhookSignature(raw, signature, "other-secret")).toBe(false);
    expect(verifyWebhookSignature(raw, null, secret)).toBe(false);
    expect(verifyWebhookSignature(raw, "sha256=deadbeef", secret)).toBe(false);
  });

  it("parses messages, contacts and statuses defensively", () => {
    const parsed = parseWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: "1234", display_phone_number: "919876543210" },
                contacts: [{ wa_id: "919000000001", profile: { name: "Aarav" } }],
                messages: [
                  { from: "919000000001", id: "wamid.1", timestamp: "1", type: "text", text: { body: "Hi" } },
                ],
                statuses: [
                  { id: "wamid.2", status: "delivered", recipient_id: "919000000001" },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parsed.changes).toHaveLength(1);
    const change = parsed.changes[0];
    expect(change.phoneNumberId).toBe("1234");
    expect(change.messages[0].text?.body).toBe("Hi");
    expect(change.statuses[0].status).toBe("delivered");
    expect(change.contactNames.get("919000000001")).toBe("Aarav");

    expect(parseWhatsAppWebhook(null).changes).toEqual([]);
    expect(parseWhatsAppWebhook({ entry: "garbage" }).changes).toEqual([]);
  });
});

describe("outbound text splitting and agent helpers", () => {
  it("splits long replies within WhatsApp limits without losing text", () => {
    expect(splitWhatsAppText("hello")).toEqual(["hello"]);
    expect(splitWhatsAppText("   ")).toEqual([]);
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} has some words in it.`).join(" ");
    const parts = splitWhatsAppText(long, 200);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(200);
    }
    const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
    expect(normalize(parts.join(" "))).toBe(normalize(long));
  });

  it("maps tone keys to labels and guidance and normalizes keywords", () => {
    expect(toneLabel("warm_conversational")).toBe("Warm & conversational");
    expect(toneLabel("unknown")).toBe("unknown");
    expect(toneGuidance("clear_concise")).toMatch(/concise/i);
    expect(normalizeKeywords([" Human ", "human", "REFUND", "", "refund"])).toEqual(["Human", "REFUND"]);
  });
});
