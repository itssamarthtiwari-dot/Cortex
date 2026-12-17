import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as conversationsRoute } from "@/app/api/workspaces/[workspaceId]/conversations/route";
import {
  GET as conversationRoute,
  PATCH as patchConversationRoute,
} from "@/app/api/workspaces/[workspaceId]/conversations/[conversationId]/route";
import { POST as messageSendRoute } from "@/app/api/workspaces/[workspaceId]/conversations/[conversationId]/messages/route";
import { GET as messagesListRoute } from "@/app/api/workspaces/[workspaceId]/conversations/[conversationId]/messages/route";
import { POST as readRoute } from "@/app/api/workspaces/[workspaceId]/conversations/[conversationId]/read/route";
import { PATCH as patchAgentRoute } from "@/app/api/workspaces/[workspaceId]/agent/route";
import { getDb } from "@/lib/db/client";
import { auditLogs, contacts, conversations, messages } from "@/lib/db/schema";
import { recordInboundMessage, updateConversation } from "@/lib/conversations/service";
import {
  FLOW_PHONE_ID,
  aiReplyBody,
  postSignedWebhook,
  setupWebhookEnv,
  setupWorkspaceFlow,
  stubPipeline,
  textWebhookPayload,
} from "./helpers/flow";
import {
  addMemberViaApi,
  callRoute,
  connectWorkspaceDirect,
  jsonResponse,
  makeRequest,
  readBody,
  registerTestUser,
  stubFetch,
  type TestUser,
} from "./helpers/api";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function seedInbound(
  workspaceId: string,
  input: { waId: string; name?: string | null; id: string; body?: string },
) {
  return recordInboundMessage({
    workspaceId,
    waId: input.waId,
    profileName: input.name ?? null,
    providerMessageId: input.id,
    body: input.body ?? "Hello there",
  });
}

function listConversations(user: TestUser, query = "", workspaceId = user.workspaceId) {
  return callRoute(
    conversationsRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/conversations${query ? `?${query}` : ""}`,
      "GET",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId },
  );
}

function getConversation(user: TestUser, conversationId: string, workspaceId = user.workspaceId) {
  return callRoute(
    conversationRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}`,
      "GET",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId, conversationId },
  );
}

function patchConversation(user: TestUser, conversationId: string, body: unknown) {
  return callRoute(
    patchConversationRoute,
    makeRequest(
      `/api/workspaces/${user.workspaceId}/conversations/${conversationId}`,
      "PATCH",
      body,
      { cookie: user.cookie },
    ),
    { workspaceId: user.workspaceId, conversationId },
  );
}

function sendMessage(user: TestUser, conversationId: string, body: unknown, workspaceId = user.workspaceId) {
  return callRoute(
    messageSendRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}/messages`,
      "POST",
      body,
      { cookie: user.cookie },
    ),
    { workspaceId, conversationId },
  );
}

function listMessages(
  user: TestUser,
  conversationId: string,
  query = "",
  workspaceId = user.workspaceId,
) {
  return callRoute(
    messagesListRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}/messages${query ? `?${query}` : ""}`,
      "GET",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId, conversationId },
  );
}

function markRead(user: TestUser, conversationId: string) {
  return callRoute(
    readRoute,
    makeRequest(
      `/api/workspaces/${user.workspaceId}/conversations/${conversationId}/read`,
      "POST",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId: user.workspaceId, conversationId },
  );
}

function stubGraphSend(id = "wamid.human.1") {
  return stubFetch((call) => {
    if (call.url.startsWith("https://graph.facebook.com/")) {
      return jsonResponse({ messaging_product: "whatsapp", messages: [{ id }] });
    }
    throw new Error(`Unexpected fetch: ${call.url}`);
  });
}

async function enableAgent(user: TestUser) {
  const res = await callRoute(
    patchAgentRoute,
    makeRequest(
      `/api/workspaces/${user.workspaceId}/agent`,
      "PATCH",
      { enabled: true },
      { cookie: user.cookie },
    ),
    { workspaceId: user.workspaceId },
  );
  expect(res.status).toBe(200);
}

describe("conversation list", () => {
  it("lists conversations newest first with contact info and paginates with a real total", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const first = await seedInbound(ws, { waId: "919000000011", name: "Priya", id: "wamid.l1", body: "Hi from Priya" });
    await sleep(5);
    const second = await seedInbound(ws, { waId: "919000000012", name: "Rohan", id: "wamid.l2", body: "Hi from Rohan" });
    await sleep(5);
    const third = await seedInbound(ws, { waId: "919000000013", name: null, id: "wamid.l3", body: "Hi from unknown" });
    expect(first.conversationId).not.toBe(second.conversationId);
    expect(second.conversationId).not.toBe(third.conversationId);

    const res = await listConversations(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.conversations).toHaveLength(3);
    expect(body.pagination).toEqual({ limit: 20, offset: 0, total: 3 });
    expect(body.conversations.map((c: { id: string }) => c.id)).toEqual([
      third.conversationId,
      second.conversationId,
      first.conversationId,
    ]);
    expect(body.conversations[0]).toEqual({
      id: third.conversationId,
      contact: { id: expect.stringMatching(/^ctc_/), waId: "919000000013", name: null },
      status: "open",
      aiEnabled: true,
      handoffReason: null,
      lastMessagePreview: "Hi from unknown",
      lastMessageAt: expect.any(String),
      unreadCount: 1,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(JSON.stringify(body)).not.toContain("providerMessageId");

    // Page 2 with limit=2 returns the oldest remaining conversation.
    const page2 = await readBody(await listConversations(user, "limit=2&offset=2"));
    expect(page2.conversations).toHaveLength(1);
    expect(page2.conversations[0].id).toBe(first.conversationId);
    expect(page2.pagination).toEqual({ limit: 2, offset: 2, total: 3 });

    const beyond = await readBody(await listConversations(user, "limit=2&offset=10"));
    expect(beyond.conversations).toEqual([]);
    expect(beyond.pagination.total).toBe(3);
  });

  it("filters by status, searches contacts and previews, and validates the query", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const a = await seedInbound(ws, { waId: "919000000021", name: "Priya Sharma", id: "wamid.f1", body: "Question about refunds" });
    await sleep(5);
    const b = await seedInbound(ws, { waId: "919000000022", name: "Rohan Verma", id: "wamid.f2", body: "Where is my order?" });
    await sleep(5);
    const c = await seedInbound(ws, { waId: "919000000023", name: "Meera", id: "wamid.f3", body: "Shipping to Pune?" });

    await updateConversation({ workspaceId: ws, conversationId: a.conversationId, userId: user.userId, status: "needs_human" });
    await updateConversation({ workspaceId: ws, conversationId: b.conversationId, userId: user.userId, status: "resolved" });

    const needsHuman = await readBody(await listConversations(user, "status=needs_human"));
    expect(needsHuman.conversations.map((x: { id: string }) => x.id)).toEqual([a.conversationId]);
    expect(needsHuman.pagination.total).toBe(1);

    const resolved = await readBody(await listConversations(user, "status=resolved"));
    expect(resolved.conversations.map((x: { id: string }) => x.id)).toEqual([b.conversationId]);

    const byName = await readBody(await listConversations(user, "search=priya"));
    expect(byName.conversations.map((x: { id: string }) => x.id)).toEqual([a.conversationId]);

    const byPhone = await readBody(await listConversations(user, "search=0000022"));
    expect(byPhone.conversations.map((x: { id: string }) => x.id)).toEqual([b.conversationId]);

    const byPreview = await readBody(await listConversations(user, "search=shipping"));
    expect(byPreview.conversations.map((x: { id: string }) => x.id)).toEqual([c.conversationId]);

    const combined = await readBody(await listConversations(user, "status=open&search=shipping"));
    expect(combined.conversations.map((x: { id: string }) => x.id)).toEqual([c.conversationId]);

    const noMatch = await readBody(await listConversations(user, "search=zzz-nothing"));
    expect(noMatch.conversations).toEqual([]);
    expect(noMatch.pagination.total).toBe(0);

    for (const query of [
      "status=bogus",
      "limit=0",
      "limit=51",
      "offset=-1",
      "search=" + "x".repeat(101),
      "search=%20%20",
      "limit=abc",
    ]) {
      const bad = await listConversations(user, query);
      expect(bad.status, query).toBe(400);
      expect((await readBody(bad)).error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("keeps conversations inside the workspace and lets members read but not probe other workspaces", async () => {
    const alice = await registerTestUser({ name: "Alice" });
    const bob = await registerTestUser({ name: "Bob" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(alice, alice.workspaceId, member.email, "member");
    const seeded = await seedInbound(alice.workspaceId, { waId: "919000000031", name: "Alice Customer", id: "wamid.iso1" });
    await seedInbound(bob.workspaceId, { waId: "919000000032", name: "Bob Customer", id: "wamid.iso2" });

    const bobList = await readBody(await listConversations(bob));
    expect(bobList.conversations.map((c: { contact: { name: string } }) => c.contact.name)).toEqual([
      "Bob Customer",
    ]);
    expect(JSON.stringify(bobList)).not.toContain("Alice Customer");

    const bobProbe = await listConversations(bob, "", alice.workspaceId);
    expect(bobProbe.status).toBe(404);
    expect((await readBody(bobProbe)).error.code).toBe("NOT_FOUND");

    const bobDetail = await getConversation(bob, seeded.conversationId, bob.workspaceId);
    expect(bobDetail.status).toBe(404);
    // Even through Bob's own workspace path, Alice's conversation id is not visible.
    const bobCrossPath = await getConversation(bob, seeded.conversationId, bob.workspaceId);
    expect(bobCrossPath.status).toBe(404);

    const memberList = await listConversations(member, "", alice.workspaceId);
    expect(memberList.status).toBe(200);
    const memberDetail = await getConversation(member, seeded.conversationId, alice.workspaceId);
    expect(memberDetail.status).toBe(200);

    const unauth = await callRoute(
      conversationsRoute,
      makeRequest(`/api/workspaces/${alice.workspaceId}/conversations`, "GET"),
      { workspaceId: alice.workspaceId },
    );
    expect(unauth.status).toBe(401);
    expect((await readBody(unauth)).error.code).toBe("UNAUTHENTICATED");
  });
});

describe("conversation detail and messages", () => {
  it("returns the conversation, contact and chronological messages, and hides failed outbound attempts", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, {
      waId: "919000000041",
      name: "Kavya",
      id: "wamid.d1",
      body: "First inbound",
    });
    const db = getDb();
    await db.insert(messages).values({
      id: "msg_out_a",
      workspaceId: ws,
      conversationId,
      direction: "outbound",
      role: "assistant",
      body: "Stored reply",
      status: "delivered",
      providerMessageId: "wamid.prov.a",
      aiGenerated: true,
      createdAt: new Date(Date.now() + 1),
      updatedAt: new Date(),
    });

    const res = await getConversation(user, conversationId);
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.conversation.id).toBe(conversationId);
    expect(body.contact).toMatchObject({ waId: "919000000041", name: "Kavya" });
    expect(body.messages.map((m: { body: string }) => m.body)).toEqual([
      "First inbound",
      "Stored reply",
    ]);
    expect(body.messages[1]).toMatchObject({
      conversationId,
      direction: "outbound",
      role: "assistant",
      status: "delivered",
      providerMessageId: "wamid.prov.a",
      aiGenerated: true,
    });

    const [contactRow] = await db.select().from(contacts).where(eq(contacts.waId, "919000000041"));
    expect(body.contact.id).toBe(contactRow.id);

    const missing = await getConversation(user, "conv_does_not_exist");
    expect(missing.status).toBe(404);
    expect((await readBody(missing)).error.code).toBe("NOT_FOUND");
  });

  it("paginates messages with a `before` cursor from newest to oldest", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, {
      waId: "919000000042",
      id: "wamid.cur1",
      body: "Message 1",
    });
    const db = getDb();
    // Insert 4 more messages with strictly increasing timestamps.
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    let last = rows[0].createdAt.getTime();
    for (let i = 2; i <= 5; i += 1) {
      last += 10;
      await db.insert(messages).values({
        id: `msg_cur_${i}`,
        workspaceId: ws,
        conversationId,
        direction: "inbound",
        role: "customer",
        body: `Message ${i}`,
        status: "received",
        createdAt: new Date(last),
        updatedAt: new Date(last),
      });
    }

    const page1 = await readBody(await listMessages(user, conversationId, "limit=2"));
    expect(page1.messages.map((m: { body: string }) => m.body)).toEqual([
      "Message 4",
      "Message 5",
    ]);

    const page2 = await readBody(
      await listMessages(user, conversationId, `limit=2&before=${page1.messages[0].id}`),
    );
    expect(page2.messages.map((m: { body: string }) => m.body)).toEqual([
      "Message 2",
      "Message 3",
    ]);

    const page3 = await readBody(
      await listMessages(user, conversationId, `limit=2&before=${page2.messages[0].id}`),
    );
    expect(page3.messages.map((m: { body: string }) => m.body)).toEqual(["Message 1"]);

    const beyond = await readBody(
      await listMessages(user, conversationId, `limit=2&before=${page3.messages[0].id}`),
    );
    expect(beyond.messages).toEqual([]);

    // Unknown cursor or a message from another conversation is a 404.
    const badCursor = await listMessages(user, conversationId, "before=msg_nope");
    expect(badCursor.status).toBe(404);
    const badLimit = await listMessages(user, conversationId, "limit=101");
    expect(badLimit.status).toBe(400);
    const zeroLimit = await listMessages(user, conversationId, "limit=0");
    expect(zeroLimit.status).toBe(400);

    const otherUser = await registerTestUser();
    const other = await seedInbound(otherUser.workspaceId, { waId: "919000000043", id: "wamid.cur.other" });
    const crossCursor = await listMessages(
      otherUser,
      other.conversationId,
      `before=${page1.messages[0].id}`,
    );
    expect(crossCursor.status).toBe(404);
  });

  it("marks a conversation read and resets the unread counter", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, { waId: "919000000044", id: "wamid.r1" });
    await seedInbound(ws, { waId: "919000000044", id: "wamid.r2", body: "Second" });

    const before = await readBody(await getConversation(user, conversationId));
    expect(before.conversation.unreadCount).toBe(2);

    const res = await markRead(user, conversationId);
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.conversation.unreadCount).toBe(0);
    expect(body.conversation.id).toBe(conversationId);

    const after = await readBody(await getConversation(user, conversationId));
    expect(after.conversation.unreadCount).toBe(0);

    const missing = await markRead(user, "conv_missing");
    expect(missing.status).toBe(404);
  });
});

describe("human replies", () => {
  it("sends a human reply through the connected number, stores it as sent and pauses AI", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, {
      waId: "919000000051",
      name: "Neha",
      id: "wamid.h1",
      body: "I need help with my order",
    });
    await connectWorkspaceDirect(ws, user.userId, { enableAgent: true });

    const stub = stubGraphSend("wamid.human.ok.1");
    const res = await sendMessage(user, conversationId, { body: "  Hi Neha, I'll check your order.  " });
    expect(res.status).toBe(201);
    const body = await readBody(res);
    expect(body.message).toMatchObject({
      id: expect.stringMatching(/^msg_/),
      conversationId,
      direction: "outbound",
      role: "human",
      body: "Hi Neha, I'll check your order.",
      status: "sent",
      providerMessageId: "wamid.human.ok.1",
      errorCode: null,
      errorMessage: null,
      aiGenerated: false,
    });
    expect(body.message).not.toHaveProperty("senderUserId");

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toBe(`https://graph.facebook.com/v23.0/${FLOW_PHONE_ID}/messages`);
    expect((stub.calls[0].init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer EAAG-test-access-token",
    );
    expect(stub.calls[0].body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919000000051",
      type: "text",
      text: { preview_url: false, body: "Hi Neha, I'll check your order." },
    });

    const db = getDb();
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(conversation.aiEnabled).toBe(false);
    expect(conversation.lastMessagePreview).toBe("Hi Neha, I'll check your order.");
    const [stored] = await db.select().from(messages).where(eq(messages.providerMessageId, "wamid.human.ok.1"));
    expect(stored.role).toBe("human");
    expect(stored.senderUserId).toBe(user.userId);
    expect(stored.aiGenerated).toBe(false);
    expect(stored.status).toBe("sent");

    const audits = await db.select().from(auditLogs);
    expect(audits.some((a) => a.action === "message.sent_human" && a.targetId === stored.id)).toBe(true);
  });

  it("lets a member send human replies", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    await connectWorkspaceDirect(owner.workspaceId, owner.userId, { enableAgent: false });
    const { conversationId } = await seedInbound(owner.workspaceId, {
      waId: "919000000052",
      id: "wamid.h2",
    });
    stubGraphSend("wamid.human.member");
    const res = await sendMessage(member, conversationId, { body: "Member here" }, owner.workspaceId);
    expect(res.status).toBe(201);
    expect((await readBody(res)).message.role).toBe("human");
  });

  it("refuses with 409 WHATSAPP_NOT_CONNECTED and stores nothing when no channel is connected", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, { waId: "919000000053", id: "wamid.h3" });
    const before = await getDb().select().from(messages);

    const res = await sendMessage(user, conversationId, { body: "Hello?" });
    expect(res.status).toBe(409);
    expect((await readBody(res)).error.code).toBe("WHATSAPP_NOT_CONNECTED");
    expect(await getDb().select().from(messages)).toHaveLength(before.length);
    const [conversation] = await getDb()
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(conversation.aiEnabled).toBe(true);
  });

  it("records a failed Graph send as a stored failed message with 502 and a messageId, pausing AI", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, {
      waId: "919000000054",
      id: "wamid.h4",
      body: "Customer message",
    });
    await connectWorkspaceDirect(ws, user.userId, { enableAgent: true });
    stubFetch(
      () =>
        jsonResponse(
          {
            error: {
              message: "(#131047) Re-engagement message required outside the customer service window.",
              code: 131047,
            },
          },
          400,
        ),
    );

    const res = await sendMessage(user, conversationId, { body: "Trying to reply" });
    expect(res.status).toBe(502);
    const body = await readBody(res);
    expect(body.error.code).toBe("WHATSAPP_SEND_FAILED");
    expect(body.error.message).toContain("Re-engagement message required");
    expect(body.error.details.messageId).toMatch(/^msg_/);
    // The access token never appears in the error or stored row.
    expect(JSON.stringify(body)).not.toContain("EAAG-test-access-token");

    const db = getDb();
    const [failed] = await db.select().from(messages).where(eq(messages.id, body.error.details.messageId));
    expect(failed).toMatchObject({
      conversationId,
      direction: "outbound",
      role: "human",
      status: "failed",
      providerMessageId: null,
      errorCode: "WHATSAPP_SEND_FAILED",
    });
    expect(failed.errorMessage).toContain("Re-engagement message required");
    expect(failed.body).toBe("Trying to reply");

    const [conversation] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    // AI is paused even though the send failed, and the preview stays on the customer message.
    expect(conversation.aiEnabled).toBe(false);
    expect(conversation.lastMessagePreview).toBe("Customer message");
    const detail = await readBody(await getConversation(user, conversationId));
    expect(detail.messages.map((m: { body: string }) => m.body)).toEqual([
      "Customer message",
      "Trying to reply",
    ]);
    expect(detail.messages[1]).toMatchObject({ status: "failed", errorCode: "WHATSAPP_SEND_FAILED" });
  });

  it("handles network errors from the Graph API as a safe 502", async () => {
    const user = await registerTestUser();
    const { conversationId } = await seedInbound(user.workspaceId, {
      waId: "919000000055",
      id: "wamid.h5",
    });
    await connectWorkspaceDirect(user.workspaceId, user.userId, { enableAgent: true });
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    const res = await sendMessage(user, conversationId, { body: "Hello" });
    expect(res.status).toBe(502);
    const body = await readBody(res);
    expect(body.error.code).toBe("WHATSAPP_SEND_FAILED");
    expect(body.error.message).toBe("Meta could not be reached. Check the connection and try again.");
    expect(body.error.message).not.toContain("fetch failed");
  });

  it("validates the reply body and rejects missing conversations", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    await connectWorkspaceDirect(ws, user.userId, { enableAgent: true });
    const { conversationId } = await seedInbound(ws, { waId: "919000000056", id: "wamid.h6" });
    const stub = stubGraphSend();

    for (const payload of [{ body: "" }, { body: "   " }, { body: "x".repeat(4097) }, {}, { body: 123 }]) {
      const res = await sendMessage(user, conversationId, payload);
      expect(res.status, JSON.stringify(payload).slice(0, 40)).toBe(400);
      expect((await readBody(res)).error.code).toBe("VALIDATION_ERROR");
    }
    expect(stub.calls).toHaveLength(0);

    const missing = await sendMessage(user, "conv_missing", { body: "Hello" });
    expect(missing.status).toBe(404);
    expect(stub.calls).toHaveLength(0);

    const other = await registerTestUser();
    const cross = await sendMessage(other, conversationId, { body: "Cross workspace" });
    expect(cross.status).toBe(404);
    expect(stub.calls).toHaveLength(0);
  });
});

describe("conversation updates", () => {
  it("updates status and supports status + aiEnabled together", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, { waId: "919000000061", id: "wamid.p1" });
    const db = getDb();

    const resolved = await patchConversation(user, conversationId, { status: "resolved" });
    expect(resolved.status).toBe(200);
    expect((await readBody(resolved)).conversation.status).toBe("resolved");

    const needsHuman = await patchConversation(user, conversationId, { status: "needs_human" });
    expect((await readBody(needsHuman)).conversation.status).toBe("needs_human");

    await db
      .update(conversations)
      .set({ handoffReason: "ai_error", aiEnabled: false })
      .where(eq(conversations.id, conversationId));

    // Negative check: enabling AI without a connected channel is refused.
    const noChannel = await patchConversation(user, conversationId, { aiEnabled: true });
    expect(noChannel.status).toBe(409);
    expect((await readBody(noChannel)).error.code).toBe("WHATSAPP_NOT_CONNECTED");
    const [stillPaused] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    expect(stillPaused.aiEnabled).toBe(false);
    expect(stillPaused.handoffReason).toBe("ai_error");

    // Channel connected, agent still disabled.
    await connectWorkspaceDirect(ws, user.userId, { enableAgent: false });
    const noAgent = await patchConversation(user, conversationId, { aiEnabled: true });
    expect(noAgent.status).toBe(409);
    expect((await readBody(noAgent)).error.code).toBe("AGENT_NOT_CONFIGURED");

    // Activate the agent, then enabling AI succeeds and clears the handoff reason.
    await enableAgent(user);
    const enabled = await patchConversation(user, conversationId, {
      status: "open",
      aiEnabled: true,
    });
    expect(enabled.status).toBe(200);
    const enabledBody = await readBody(enabled);
    expect(enabledBody.conversation).toMatchObject({
      status: "open",
      aiEnabled: true,
      handoffReason: null,
    });

    // Authoring disabled state works without gateway checks.
    const paused = await patchConversation(user, conversationId, { aiEnabled: false });
    expect(paused.status).toBe(200);
    expect((await readBody(paused)).conversation).toMatchObject({ aiEnabled: false, handoffReason: null });
    // Status and aiEnabled can be changed together.
    const mixed = await patchConversation(user, conversationId, { status: "resolved", aiEnabled: false });
    expect(mixed.status).toBe(200);
    expect((await readBody(mixed)).conversation).toMatchObject({ status: "resolved", aiEnabled: false });

    const audits = await db.select().from(auditLogs);
    expect(audits.filter((a) => a.action === "conversation.updated").length).toBeGreaterThanOrEqual(4);
  });

  it("validates PATCH payloads and keeps updates inside the workspace", async () => {
    const user = await registerTestUser();
    const other = await registerTestUser();
    const ws = user.workspaceId;
    const { conversationId } = await seedInbound(ws, { waId: "919000000062", id: "wamid.p2" });

    for (const payload of [
      {},
      { status: "closed" },
      { aiEnabled: "yes" },
      { status: "open", extra: true, aiEnabled: "no" },
      { unexpected: true },
    ]) {
      const res = await patchConversation(user, conversationId, payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect((await readBody(res)).error.code).toBe("VALIDATION_ERROR");
    }

    const cross = await callRoute(
      patchConversationRoute,
      makeRequest(
        `/api/workspaces/${other.workspaceId}/conversations/${conversationId}`,
        "PATCH",
        { status: "resolved" },
        { cookie: other.cookie },
      ),
      { workspaceId: other.workspaceId, conversationId },
    );
    expect(cross.status).toBe(404);
    const cross2 = await patchConversation(other, conversationId, { status: "resolved" });
    expect(cross2.status).toBe(404);
    const [row] = await getDb().select().from(conversations).where(eq(conversations.id, conversationId));
    expect(row.status).toBe("open");
  });

  it("lets members update conversation status and AI state", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    const { conversationId } = await seedInbound(owner.workspaceId, { waId: "919000000063", id: "wamid.p3" });
    await connectWorkspaceDirect(owner.workspaceId, owner.userId, { enableAgent: true });

    const byMember = await callRoute(
      patchConversationRoute,
      makeRequest(
        `/api/workspaces/${owner.workspaceId}/conversations/${conversationId}`,
        "PATCH",
        { status: "needs_human", aiEnabled: false },
        { cookie: member.cookie },
      ),
      { workspaceId: owner.workspaceId, conversationId },
    );
    expect(byMember.status).toBe(200);
    expect((await readBody(byMember)).conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
    });
  });
});

describe("conversation lifecycle with the webhook pipeline", () => {
  it("resolves the lifecycle end to end: resolve, then a new inbound message starts a fresh conversation", async () => {
    setupWebhookEnv();
    const { user, ws } = await setupWorkspaceFlow();
    stubPipeline({ aiText: "First answer." });
    const first = await postSignedWebhook(
      textWebhookPayload({ body: "First question", messageId: "wamid.life.1" }),
    );
    expect(first.res.status).toBe(200);
    const db = getDb();
    const [firstConversation] = await db.select().from(conversations);
    expect(firstConversation.status).toBe("open");

    const resolvedRes = await callRoute(
      patchConversationRoute,
      makeRequest(
        `/api/workspaces/${ws}/conversations/${firstConversation.id}`,
        "PATCH",
        { status: "resolved" },
        { cookie: user.cookie },
      ),
      { workspaceId: ws, conversationId: firstConversation.id },
    );
    expect(resolvedRes.status).toBe(200);

    // A new inbound message from the same contact opens a brand-new conversation
    // and the agent answers there.
    const secondPipeline = stubPipeline({ ai: () => jsonResponse(aiReplyBody("Second answer.")) });
    const second = await postSignedWebhook(
      textWebhookPayload({ body: "Second question", messageId: "wamid.life.2" }),
    );
    expect(second.res.status).toBe(200);
    expect(secondPipeline.graphCalls).toHaveLength(1);

    const list = await db.select().from(conversations);
    expect(list).toHaveLength(2);
    const fresh = list.find((c) => c.id !== firstConversation.id)!;
    expect(fresh).toMatchObject({ status: "open", aiEnabled: true, unreadCount: 1, handoffReason: null });
    expect(fresh.contactId).toBe(firstConversation.contactId);
    // The resolved conversation keeps its history and is no longer reused.
    const [old] = await db.select().from(conversations).where(eq(conversations.id, firstConversation.id));
    expect(old.status).toBe("resolved");
    expect(old.lastMessagePreview).toBe("First answer.");

    const oldMessages = (await db.select().from(messages)).filter(
      (m) => m.conversationId === firstConversation.id,
    );
    const newMessages = (await db.select().from(messages)).filter(
      (m) => m.conversationId === fresh.id,
    );
    expect(oldMessages.map((m) => m.body)).toEqual(["First question", "First answer."]);
    expect(newMessages.map((m) => m.body)).toEqual(["Second question", "Second answer."]);
  });

  it("pauses AI for a chat after a human reply so the next inbound message is only stored", async () => {
    setupWebhookEnv();
    const { user, ws } = await setupWorkspaceFlow();
    const firstPipeline = stubPipeline({ aiText: "Automated answer." });
    await postSignedWebhook(textWebhookPayload({ body: "Hello", messageId: "wamid.take.1" }));
    expect(firstPipeline.graphCalls).toHaveLength(1);
    const [conversation] = await getDb().select().from(conversations);

    stubGraphSend("wamid.takeover.human");
    const reply = await callRoute(
      messageSendRoute,
      makeRequest(
        `/api/workspaces/${ws}/conversations/${conversation.id}/messages`,
        "POST",
        { body: "Human here, how can I help?" },
        { cookie: user.cookie },
      ),
      { workspaceId: ws, conversationId: conversation.id },
    );
    expect(reply.status).toBe(201);
    const [afterReply] = await getDb()
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversation.id));
    expect(afterReply.aiEnabled).toBe(false);
    expect(afterReply.status).toBe("open");

    const secondPipeline = stubPipeline();
    await postSignedWebhook(textWebhookPayload({ body: "Second message", messageId: "wamid.take.2" }));
    expect(secondPipeline.aiCalls).toHaveLength(0);
    expect(secondPipeline.graphCalls).toHaveLength(0);

    const [afterInbound] = await getDb()
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversation.id));
    expect(afterInbound.aiEnabled).toBe(false);
    expect(afterInbound.unreadCount).toBe(2);
    expect(afterInbound.lastMessagePreview).toBe("Second message");
  });
});
