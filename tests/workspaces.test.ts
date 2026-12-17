import { describe, expect, it } from "vitest";
import { GET as listRoute, POST as createRoute } from "@/app/api/workspaces/route";
import {
  GET as detailRoute,
  PATCH as patchWorkspaceRoute,
  DELETE as deleteWorkspaceRoute,
} from "@/app/api/workspaces/[workspaceId]/route";
import {
  GET as listMembersRoute,
  POST as addMemberRoute,
} from "@/app/api/workspaces/[workspaceId]/members/route";
import {
  PATCH as patchMemberRoute,
  DELETE as removeMemberRoute,
} from "@/app/api/workspaces/[workspaceId]/members/[memberId]/route";
import { PATCH as patchAgentRoute } from "@/app/api/workspaces/[workspaceId]/agent/route";
import { getDb } from "@/lib/db/client";
import {
  agentConfigs,
  conversations,
  messages,
  users,
  workspaceMembers,
  workspaces,
} from "@/lib/db/schema";
import { recordInboundMessage } from "@/lib/conversations/service";
import {
  callRoute,
  makeRequest,
  readBody,
  registerTestUser,
  type TestUser,
} from "./helpers/api";

export async function addMember(
  actor: TestUser,
  workspaceId: string,
  email: string,
  role: "owner" | "admin" | "member" = "member",
): Promise<{ status: number; body: any }> {
  const res = await callRoute(
    addMemberRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/members`,
      "POST",
      { email, role },
      { cookie: actor.cookie },
    ),
    { workspaceId },
  );
  return { status: res.status, body: await readBody(res) };
}

async function getMembership(workspaceId: string, userId: string) {
  const db = getDb();
  const [row] = await db.select().from(workspaceMembers);
  const all = await db.select().from(workspaceMembers);
  const match = all.find((m) => m.workspaceId === workspaceId && m.userId === userId);
  return match ?? row;
}

describe("workspaces CRUD", () => {
  it("creates and lists only the caller's workspaces", async () => {
    const alice = await registerTestUser({ name: "Alice" });
    const bob = await registerTestUser({ name: "Bob" });

    const created = await callRoute(
      createRoute,
      makeRequest("/api/workspaces", "POST", { name: "Acme Support" }, { cookie: alice.cookie }),
    );
    expect(created.status).toBe(201);
    const createdBody = await readBody(created);
    expect(createdBody.workspace).toMatchObject({ name: "Acme Support", role: "owner", plan: "free" });

    const aliceList = await readBody(
      await callRoute(
        listRoute,
        makeRequest("/api/workspaces", "GET", undefined, { cookie: alice.cookie }),
      ),
    );
    expect(aliceList.workspaces.map((w: { name: string }) => w.name)).toEqual([
      "Alice's workspace",
      "Acme Support",
    ]);

    const bobList = await readBody(
      await callRoute(
        listRoute,
        makeRequest("/api/workspaces", "GET", undefined, { cookie: bob.cookie }),
      ),
    );
    expect(bobList.workspaces.map((w: { name: string }) => w.name)).toEqual(["Bob's workspace"]);

    const unauth = await callRoute(listRoute, makeRequest("/api/workspaces", "GET"));
    expect(unauth.status).toBe(401);
  });

  it("validates workspace names", async () => {
    const user = await registerTestUser();
    for (const name of ["", "   ", "x".repeat(81)]) {
      const res = await callRoute(
        createRoute,
        makeRequest("/api/workspaces", "POST", { name }, { cookie: user.cookie }),
      );
      expect(res.status).toBe(400);
      expect((await readBody(res)).error.code).toBe("VALIDATION_ERROR");
    }
    const missing = await callRoute(
      createRoute,
      makeRequest("/api/workspaces", "POST", {}, { cookie: user.cookie }),
    );
    expect(missing.status).toBe(400);
  });

  it("enforces the 20-workspace membership limit", async () => {
    const user = await registerTestUser();
    for (let i = 0; i < 19; i += 1) {
      const res = await callRoute(
        createRoute,
        makeRequest("/api/workspaces", "POST", { name: `Extra ${i}` }, { cookie: user.cookie }),
      );
      expect(res.status).toBe(201);
    }
    const over = await callRoute(
      createRoute,
      makeRequest("/api/workspaces", "POST", { name: "Too many" }, { cookie: user.cookie }),
    );
    expect(over.status).toBe(409);
    expect((await readBody(over)).error.code).toBe("WORKSPACE_LIMIT_REACHED");
    const memberships = await getDb().select().from(workspaceMembers);
    expect(memberships.filter((m) => m.userId === user.userId)).toHaveLength(20);
  });

  it("returns workspace detail with the 4 setup steps", async () => {
    const user = await registerTestUser();
    const res = await callRoute(
      detailRoute,
      makeRequest(`/api/workspaces/${user.workspaceId}`, "GET", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: user.workspaceId },
    );
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.workspace).toMatchObject({ id: user.workspaceId, role: "owner" });
    expect(body.setup).toEqual({
      steps: [
        { key: "agentConfigured", completed: false },
        { key: "knowledgeReady", completed: false },
        { key: "whatsappConnected", completed: false },
        { key: "agentEnabled", completed: false },
      ],
      completedSteps: 0,
      totalSteps: 4,
    });
    expect(body.counts).toEqual({ knowledgeSources: 0, conversations: 0 });
  });

  it("lets admins rename and only owners delete, cascading all workspace data", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const admin = await registerTestUser({ name: "Admin" });
    const ws = owner.workspaceId;
    await addMember(owner, ws, admin.email, "admin");

    const renamed = await callRoute(
      patchWorkspaceRoute,
      makeRequest(`/api/workspaces/${ws}`, "PATCH", { name: "Renamed" }, { cookie: admin.cookie }),
      { workspaceId: ws },
    );
    expect(renamed.status).toBe(200);
    expect((await readBody(renamed)).workspace).toMatchObject({ name: "Renamed", role: "admin" });

    const adminDelete = await callRoute(
      deleteWorkspaceRoute,
      makeRequest(`/api/workspaces/${ws}`, "DELETE", undefined, { cookie: admin.cookie }),
      { workspaceId: ws },
    );
    expect(adminDelete.status).toBe(403);
    expect((await readBody(adminDelete)).error.code).toBe("FORBIDDEN");

    // Seed some workspace data including a conversation and message.
    const inbound = await recordInboundMessage({
      workspaceId: ws,
      waId: "919000000001",
      profileName: "Customer",
      providerMessageId: "wamid.delete-test",
      body: "Hello",
    });
    expect(inbound.duplicate).toBe(false);
    expect(await getDb().select().from(conversations)).toHaveLength(1);
    expect(await getDb().select().from(messages)).toHaveLength(1);

    const deleted = await callRoute(
      deleteWorkspaceRoute,
      makeRequest(`/api/workspaces/${ws}`, "DELETE", undefined, { cookie: owner.cookie }),
      { workspaceId: ws },
    );
    expect(deleted.status).toBe(204);

    // All data for the deleted workspace is gone; the admin's own workspace remains.
    const db = getDb();
    expect((await db.select().from(workspaces)).map((w) => w.id)).toEqual([admin.workspaceId]);
    expect((await db.select().from(agentConfigs)).map((a) => a.workspaceId)).toEqual([
      admin.workspaceId,
    ]);
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(await db.select().from(messages)).toHaveLength(0);
    expect((await db.select().from(workspaceMembers)).map((m) => m.userId)).toEqual([
      admin.userId,
    ]);

    const gone = await callRoute(
      detailRoute,
      makeRequest(`/api/workspaces/${ws}`, "GET", undefined, { cookie: owner.cookie }),
      { workspaceId: ws },
    );
    expect(gone.status).toBe(404);
  });
});

describe("workspace isolation and RBAC", () => {
  it("returns 404 for non-members and unknown workspaces so ids cannot be probed", async () => {
    const alice = await registerTestUser();
    const bob = await registerTestUser();
    const ws = alice.workspaceId;

    const cases = [
      callRoute(
        detailRoute,
        makeRequest(`/api/workspaces/${ws}`, "GET", undefined, { cookie: bob.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        patchWorkspaceRoute,
        makeRequest(`/api/workspaces/${ws}`, "PATCH", { name: "Hijack" }, { cookie: bob.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        deleteWorkspaceRoute,
        makeRequest(`/api/workspaces/${ws}`, "DELETE", undefined, { cookie: bob.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        patchAgentRoute,
        makeRequest(`/api/workspaces/${ws}/agent`, "PATCH", { name: "Evil" }, { cookie: bob.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        listMembersRoute,
        makeRequest(`/api/workspaces/${ws}/members`, "GET", undefined, { cookie: bob.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        detailRoute,
        makeRequest(`/api/workspaces/ws_does_not_exist`, "GET", undefined, { cookie: bob.cookie }),
        { workspaceId: "ws_does_not_exist" },
      ),
    ];
    for (const res of await Promise.all(cases)) {
      expect(res.status).toBe(404);
      expect((await readBody(res)).error.code).toBe("NOT_FOUND");
    }
    const [aliceWorkspace] = await getDb().select().from(workspaces);
    expect(aliceWorkspace.name).toBe("Test User's workspace");
  });

  it("restricts member-role users to read/reply operations", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    const ws = owner.workspaceId;
    const added = await addMember(owner, ws, member.email, "member");
    expect(added.status).toBe(201);
    expect(added.body.member).toMatchObject({ email: member.email, role: "member", name: "Member" });

    const forbidden = await Promise.all([
      callRoute(
        patchWorkspaceRoute,
        makeRequest(`/api/workspaces/${ws}`, "PATCH", { name: "No" }, { cookie: member.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        patchAgentRoute,
        makeRequest(`/api/workspaces/${ws}/agent`, "PATCH", { name: "No" }, { cookie: member.cookie }),
        { workspaceId: ws },
      ),
      callRoute(
        addMemberRoute,
        makeRequest(
          `/api/workspaces/${ws}/members`,
          "POST",
          { email: owner.email, role: "member" },
          { cookie: member.cookie },
        ),
        { workspaceId: ws },
      ),
    ]);
    for (const res of forbidden) {
      expect(res.status).toBe(403);
      expect((await readBody(res)).error.code).toBe("FORBIDDEN");
    }

    const canRead = await callRoute(
      detailRoute,
      makeRequest(`/api/workspaces/${ws}`, "GET", undefined, { cookie: member.cookie }),
      { workspaceId: ws },
    );
    expect(canRead.status).toBe(200);
    expect((await readBody(canRead)).workspace.role).toBe("member");

    const membersRes = await callRoute(
      listMembersRoute,
      makeRequest(`/api/workspaces/${ws}/members`, "GET", undefined, { cookie: member.cookie }),
      { workspaceId: ws },
    );
    expect(membersRes.status).toBe(200);
    const members = (await readBody(membersRes)).members;
    expect(members).toHaveLength(2);
    expect(members.map((m: { email: string }) => m.email)).toEqual([owner.email, member.email]);

    // The member's own workspace list now includes the shared workspace with role "member".
    const bobWorkspaces = await readBody(
      await callRoute(
        listRoute,
        makeRequest("/api/workspaces", "GET", undefined, { cookie: member.cookie }),
      ),
    );
    const shared = bobWorkspaces.workspaces.find((w: { id: string }) => w.id === ws);
    expect(shared.role).toBe("member");
    expect(shared.name).toBe("Owner's workspace");
  });

  it("validates member additions", async () => {
    const owner = await registerTestUser();
    const ws = owner.workspaceId;

    const unknown = await addMember(owner, ws, "ghost@example.com", "member");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("USER_NOT_FOUND");

    const duplicate = await addMember(owner, ws, owner.email, "admin");
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("ALREADY_MEMBER");

    const badRole = await callRoute(
      addMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members`,
        "POST",
        { email: owner.email, role: "superadmin" },
        { cookie: owner.cookie },
      ),
      { workspaceId: ws },
    );
    expect(badRole.status).toBe(400);
    expect((await readBody(badRole)).error.code).toBe("VALIDATION_ERROR");
  });

  it("only lets owners grant or revoke owner and protects the last owner", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const admin = await registerTestUser({ name: "Admin" });
    const third = await registerTestUser({ name: "Third" });
    const ws = owner.workspaceId;

    const adminAdd = await addMember(owner, ws, admin.email, "admin");
    expect(adminAdd.status).toBe(201);
    const adminMemberId = adminAdd.body.member.id as string;
    const ownerMember = await getMembership(ws, owner.userId);
    const thirdAdd = await addMember(owner, ws, third.email, "member");
    const thirdMemberId = thirdAdd.body.member.id as string;

    // Admin cannot grant owner.
    const adminGrantsOwner = await callRoute(
      addMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members`,
        "POST",
        { email: third.email, role: "owner" },
        { cookie: admin.cookie },
      ),
      { workspaceId: ws },
    );
    expect(adminGrantsOwner.status).toBe(403);

    // Admin can promote a member to admin.
    const promote = await callRoute(
      patchMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${thirdMemberId}`,
        "PATCH",
        { role: "admin" },
        { cookie: admin.cookie },
      ),
      { workspaceId: ws, memberId: thirdMemberId },
    );
    expect(promote.status).toBe(200);
    expect((await readBody(promote)).member.role).toBe("admin");

    // Admin cannot change the owner's role or remove an owner.
    const demoteOwnerByAdmin = await callRoute(
      patchMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${ownerMember.id}`,
        "PATCH",
        { role: "admin" },
        { cookie: admin.cookie },
      ),
      { workspaceId: ws, memberId: ownerMember.id },
    );
    expect(demoteOwnerByAdmin.status).toBe(403);
    expect((await readBody(demoteOwnerByAdmin)).error.code).toBe("FORBIDDEN");

    const removeOwnerByAdmin = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${ownerMember.id}`,
        "DELETE",
        undefined,
        { cookie: admin.cookie },
      ),
      { workspaceId: ws, memberId: ownerMember.id },
    );
    expect(removeOwnerByAdmin.status).toBe(403);

    // The only owner cannot be demoted or removed, even by themselves.
    const demoteLastOwner = await callRoute(
      patchMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${ownerMember.id}`,
        "PATCH",
        { role: "admin" },
        { cookie: owner.cookie },
      ),
      { workspaceId: ws, memberId: ownerMember.id },
    );
    expect(demoteLastOwner.status).toBe(403);
    expect((await readBody(demoteLastOwner)).error.code).toBe("LAST_OWNER");

    const removeLastOwner = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${ownerMember.id}`,
        "DELETE",
        undefined,
        { cookie: owner.cookie },
      ),
      { workspaceId: ws, memberId: ownerMember.id },
    );
    expect(removeLastOwner.status).toBe(403);
    expect((await readBody(removeLastOwner)).error.code).toBe("LAST_OWNER");

    // Owner promotes the admin, then either owner can be demoted because two exist.
    const promoteAdmin = await callRoute(
      patchMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${adminMemberId}`,
        "PATCH",
        { role: "owner" },
        { cookie: owner.cookie },
      ),
      { workspaceId: ws, memberId: adminMemberId },
    );
    expect(promoteAdmin.status).toBe(200);

    const demoteFirstOwner = await callRoute(
      patchMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${ownerMember.id}`,
        "PATCH",
        { role: "admin" },
        { cookie: admin.cookie },
      ),
      { workspaceId: ws, memberId: ownerMember.id },
    );
    expect(demoteFirstOwner.status).toBe(200);
    expect((await readBody(demoteFirstOwner)).member.role).toBe("admin");

    // A member may remove themselves; afterwards they lose access.
    const selfRemove = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${thirdMemberId}`,
        "DELETE",
        undefined,
        { cookie: third.cookie },
      ),
      { workspaceId: ws, memberId: thirdMemberId },
    );
    expect(selfRemove.status).toBe(204);
    const afterSelfRemove = await callRoute(
      detailRoute,
      makeRequest(`/api/workspaces/${ws}`, "GET", undefined, { cookie: third.cookie }),
      { workspaceId: ws },
    );
    expect(afterSelfRemove.status).toBe(404);

    // Removing a member that doesn't exist in this workspace is 404.
    const missing = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${ws}/members/${thirdMemberId}`,
        "DELETE",
        undefined,
        { cookie: admin.cookie },
      ),
      { workspaceId: ws, memberId: thirdMemberId },
    );
    expect(missing.status).toBe(404);
  });

  it("does not allow members of one workspace to manage another workspace's members", async () => {
    const alice = await registerTestUser();
    const bob = await registerTestUser();
    const added = await addMember(bob, bob.workspaceId, alice.email, "admin");
    const memberId = added.body.member.id as string;

    const res = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${alice.workspaceId}/members/${memberId}`,
        "DELETE",
        undefined,
        { cookie: alice.cookie },
      ),
      { workspaceId: alice.workspaceId, memberId },
    );
    expect(res.status).toBe(404);

    // Alice's role in Bob's workspace is admin, so she can remove a member there.
    const [bobMember] = await getDb().select().from(workspaceMembers);
    expect(bobMember).toBeTruthy();
    const bobWorkspaceMembers = await getDb().select().from(workspaceMembers);
    const bobOwnerMember = bobWorkspaceMembers.find(
      (m) => m.workspaceId === bob.workspaceId && m.userId === bob.userId,
    )!;
    const removeOwner = await callRoute(
      removeMemberRoute,
      makeRequest(
        `/api/workspaces/${bob.workspaceId}/members/${bobOwnerMember.id}`,
        "DELETE",
        undefined,
        { cookie: alice.cookie },
      ),
      { workspaceId: bob.workspaceId, memberId: bobOwnerMember.id },
    );
    expect(removeOwner.status).toBe(403);
  });

  it("lists the users table only through authenticated member listing (no password leaks)", async () => {
    const owner = await registerTestUser();
    await registerTestUser();
    expect((await getDb().select().from(users)).length).toBe(2);
    const res = await callRoute(
      listMembersRoute,
      makeRequest(`/api/workspaces/${owner.workspaceId}/members`, "GET", undefined, {
        cookie: owner.cookie,
      }),
      { workspaceId: owner.workspaceId },
    );
    const text = await res.text();
    expect(text).not.toContain("scrypt$");
    expect(text).not.toContain("passwordHash");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
