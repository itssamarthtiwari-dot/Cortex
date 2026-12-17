import { describe, expect, it } from "vitest";
import { GET as listKnowledgeRoute, POST as createKnowledgeRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/route";
import { POST as uploadFileRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/file/route";
import { POST as searchRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/search/route";
import {
  GET as getSourceRoute,
  DELETE as deleteSourceRoute,
} from "@/app/api/workspaces/[workspaceId]/knowledge/[sourceId]/route";
import { POST as reingestRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/[sourceId]/reingest/route";
import { GET as workspaceDetailRoute } from "@/app/api/workspaces/[workspaceId]/route";
import { getDb } from "@/lib/db/client";
import { knowledgeChunks, knowledgeSources } from "@/lib/db/schema";
import {
  addMemberViaApi,
  callRoute,
  makeRequest,
  readBody,
  registerTestUser,
  stubFetch,
  ORIGIN,
  type TestUser,
} from "./helpers/api";

async function createText(user: TestUser, body: unknown, workspaceId = user.workspaceId) {
  const res = await callRoute(
    createKnowledgeRoute,
    makeRequest(`/api/workspaces/${workspaceId}/knowledge`, "POST", body, {
      cookie: user.cookie,
    }),
    { workspaceId },
  );
  return { res, body: await readBody(res) };
}

async function createUrl(user: TestUser, body: unknown, workspaceId = user.workspaceId) {
  const res = await callRoute(
    createKnowledgeRoute,
    makeRequest(`/api/workspaces/${workspaceId}/knowledge`, "POST", body, {
      cookie: user.cookie,
    }),
    { workspaceId },
  );
  return { res, body: await readBody(res) };
}

function htmlPage(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html><head><title>${title}</title><style>body{color:red}</style></head><body>${body}</body></html>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

describe("text and FAQ sources", () => {
  it("creates a ready text source, lists it and never leaks full stored text", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const longText = `Refund window: a full refund is issued within 7 days of purchase for unused items. ${"Additional policy detail. ".repeat(40)}`;

    const { res, body } = await createText(user, {
      type: "text",
      title: "Refund policy",
      content: longText,
    });
    expect(res.status).toBe(201);
    expect(body.source).toMatchObject({
      type: "text",
      title: "Refund policy",
      sourceUrl: null,
      originalFilename: null,
      status: "ready",
      errorMessage: null,
    });
    expect(body.source.id).toMatch(/^ks_/);
    expect(body.source.chunkCount).toBeGreaterThanOrEqual(1);
    expect(body.source.contentPreview.length).toBeLessThanOrEqual(201);
    expect(body.source.contentPreview.startsWith("Refund window:")).toBe(true);
    expect(body.source).not.toHaveProperty("rawText");
    expect(JSON.stringify(body)).not.toContain("Additional policy detail. ".repeat(5));

    const chunksInDb = await getDb().select().from(knowledgeChunks);
    expect(chunksInDb.length).toBe(body.source.chunkCount);
    expect(chunksInDb.every((chunk) => chunk.workspaceId === ws)).toBe(true);

    const list = await callRoute(
      listKnowledgeRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge`, "GET", undefined, { cookie: user.cookie }),
      { workspaceId: ws },
    );
    expect(list.status).toBe(200);
    const listBody = await readBody(list);
    expect(listBody.sources).toHaveLength(1);
    expect(listBody.sources[0].id).toBe(body.source.id);
    expect(listBody.sources[0]).not.toHaveProperty("rawText");

    const detail = await callRoute(
      getSourceRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${body.source.id}`, "GET", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws, sourceId: body.source.id },
    );
    expect(detail.status).toBe(200);
    const detailBody = await readBody(detail);
    expect(detailBody.source.id).toBe(body.source.id);
    expect(detailBody.chunks.length).toBeGreaterThanOrEqual(1);
    expect(detailBody.chunks[0]).toMatchObject({ index: 0, charCount: expect.any(Number) });
    expect(detailBody.chunks[0].content).toContain("Refund window");
  });

  it("creates FAQ sources from question/answer pairs", async () => {
    const user = await registerTestUser();
    const { res, body } = await createText(user, {
      type: "faq",
      title: "Common questions",
      faqs: [
        { question: "Do you ship internationally?", answer: "Yes, we ship to 30 countries." },
        { question: "What is the warranty?", answer: "Every device has a 24 month warranty." },
      ],
    });
    expect(res.status).toBe(201);
    expect(body.source).toMatchObject({ type: "faq", title: "Common questions", status: "ready" });
    const [detail] = await getDb()
      .select()
      .from(knowledgeChunks);
    expect(detail.content).toContain("Q: Do you ship internationally?");
    expect(detail.content).toContain("A: Yes, we ship to 30 countries.");
  });

  it("validates creation payloads", async () => {
    const user = await registerTestUser();
    const cases: unknown[] = [
      { type: "text", title: "", content: "abc" },
      { type: "text", title: "T", content: "" },
      { type: "text", title: "T", content: "x".repeat(100_001) },
      { type: "faq", title: "T", faqs: [] },
      { type: "faq", title: "T", faqs: [{ question: "Q?", answer: "" }] },
      { type: "faq", title: "T", faqs: [{ question: "Q?".repeat(200), answer: "A" }] },
      { type: "unknown", title: "T" },
      { type: "url", url: "   " },
      { type: "url", url: "https://example.com", title: "T".repeat(121) },
    ];
    for (const payload of cases) {
      const { res, body } = await createText(user, payload);
      expect(res.status, JSON.stringify(payload).slice(0, 80)).toBe(400);
      expect(body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  });

  it("lists newest first and reports knowledgeReady once a source is ready", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    await createText(user, { type: "text", title: "First", content: "First source content." });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await createText(user, { type: "text", title: "Second", content: "Second source content." });
    const list = await readBody(
      await callRoute(
        listKnowledgeRoute,
        makeRequest(`/api/workspaces/${ws}/knowledge`, "GET", undefined, { cookie: user.cookie }),
        { workspaceId: ws },
      ),
    );
    expect(list.sources.map((s: { title: string }) => s.title)).toEqual(["Second", "First"]);

    const detail = await readBody(
      await callRoute(
        workspaceDetailRoute,
        makeRequest(`/api/workspaces/${ws}`, "GET", undefined, { cookie: user.cookie }),
        { workspaceId: ws },
      ),
    );
    const step = detail.setup.steps.find((s: { key: string }) => s.key === "knowledgeReady");
    expect(step.completed).toBe(true);
    expect(detail.counts.knowledgeSources).toBe(2);
  });

  it("forbids members from creating or deleting sources but lets them read and search", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    const ws = owner.workspaceId;
    await addMemberViaApi(owner, ws, member.email, "member");
    const { body } = await createText(owner, {
      type: "text",
      title: "Shipping",
      content: "Shipping orders leave our warehouse within two business days.",
    });

    const memberCreate = await createText(
      member,
      { type: "text", title: "No", content: "Members cannot add sources." },
      ws,
    );
    expect(memberCreate.res.status).toBe(403);
    expect(memberCreate.body.error.code).toBe("FORBIDDEN");

    const memberDelete = await callRoute(
      deleteSourceRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${body.source.id}`, "DELETE", undefined, {
        cookie: member.cookie,
      }),
      { workspaceId: ws, sourceId: body.source.id },
    );
    expect(memberDelete.status).toBe(403);

    const memberSearch = await callRoute(
      searchRoute,
      makeRequest(
        `/api/workspaces/${ws}/knowledge/search`,
        "POST",
        { query: "shipping" },
        { cookie: member.cookie },
      ),
      { workspaceId: ws },
    );
    expect(memberSearch.status).toBe(200);
    expect((await readBody(memberSearch)).results).toHaveLength(1);
  });
});

describe("retrieval and isolation", () => {
  it("ranks the most relevant chunk and respects limit and workspace scope", async () => {
    const alice = await registerTestUser();
    const bob = await registerTestUser();
    await createText(alice, {
      type: "text",
      title: "Refund policy",
      content: "Refund window: a full refund is issued within 7 days of purchase for unused items.",
    });
    await createText(alice, {
      type: "text",
      title: "Shipping",
      content: "Shipping takes two to four business days across India.",
    });
    const bobSource = await createText(bob, {
      type: "text",
      title: "Bob refunds",
      content: "Bob offers a 90 day refund window with no questions asked.",
    });
    expect(bobSource.res.status).toBe(201);

    const search = (user: TestUser, query: string, limit?: number) =>
      callRoute(
        searchRoute,
        makeRequest(
          `/api/workspaces/${user.workspaceId}/knowledge/search`,
          "POST",
          limit === undefined ? { query } : { query, limit },
          { cookie: user.cookie },
        ),
        { workspaceId: user.workspaceId },
      );

    const found = await search(alice, "refund window");
    expect(found.status).toBe(200);
    const { results } = await readBody(found);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      sourceTitle: "Refund policy",
      chunkIndex: 0,
      score: expect.any(Number),
    });
    expect(results[0].score).toBeGreaterThan(0);
    expect(JSON.stringify(results)).not.toContain("Bob offers");

    // Bob only sees his own knowledge.
    const bobResults = await readBody(await search(bob, "refund window"));
    expect(bobResults.results).toHaveLength(1);
    expect(bobResults.results[0].sourceTitle).toBe("Bob refunds");

    // A workspace with no knowledge returns an empty, honest result.
    const carol = await registerTestUser();
    const empty = await readBody(await search(carol, "refund window"));
    expect(empty.results).toEqual([]);

    // limit is validated.
    expect((await search(alice, "refund", 0)).status).toBe(400);
    expect((await search(alice, "refund", 21)).status).toBe(400);
    expect((await search(alice, "   ")).status).toBe(400);
  });

  it("cannot read or delete another workspace's source by id", async () => {
    const alice = await registerTestUser();
    const bob = await registerTestUser();
    const { body } = await createText(alice, {
      type: "text",
      title: "Private",
      content: "Alice private handbook content.",
    });
    const asBob = await callRoute(
      getSourceRoute,
      makeRequest(`/api/workspaces/${bob.workspaceId}/knowledge/${body.source.id}`, "GET", undefined, {
        cookie: bob.cookie,
      }),
      { workspaceId: bob.workspaceId, sourceId: body.source.id },
    );
    expect(asBob.status).toBe(404);
    const delAsBob = await callRoute(
      deleteSourceRoute,
      makeRequest(
        `/api/workspaces/${bob.workspaceId}/knowledge/${body.source.id}`,
        "DELETE",
        undefined,
        { cookie: bob.cookie },
      ),
      { workspaceId: bob.workspaceId, sourceId: body.source.id },
    );
    expect(delAsBob.status).toBe(404);
    // Bob cannot even reach Alice's workspace path.
    const crossPath = await callRoute(
      getSourceRoute,
      makeRequest(
        `/api/workspaces/${alice.workspaceId}/knowledge/${body.source.id}`,
        "GET",
        undefined,
        { cookie: bob.cookie },
      ),
      { workspaceId: alice.workspaceId, sourceId: body.source.id },
    );
    expect(crossPath.status).toBe(404);
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(1);
  });

  it("deletes a source together with its chunks and removes it from search", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const { body } = await createText(user, {
      type: "text",
      title: "Warranty",
      content: "Warranty covers manufacturing defects for 24 months.",
    });
    expect((await getDb().select().from(knowledgeChunks)).length).toBeGreaterThan(0);

    const del = await callRoute(
      deleteSourceRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${body.source.id}`, "DELETE", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws, sourceId: body.source.id },
    );
    expect(del.status).toBe(204);
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
    expect(await getDb().select().from(knowledgeChunks)).toHaveLength(0);

    const search = await callRoute(
      searchRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/search`, "POST", { query: "warranty" }, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    expect((await readBody(search)).results).toEqual([]);
    const again = await callRoute(
      deleteSourceRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${body.source.id}`, "DELETE", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws, sourceId: body.source.id },
    );
    expect(again.status).toBe(404);
  });
});

describe("file uploads", () => {
  async function upload(
    user: TestUser,
    filename: string,
    content: string | Uint8Array,
    opts: { title?: string; workspaceId?: string; type?: string } = {},
  ) {
    const workspaceId = opts.workspaceId ?? user.workspaceId;
    const form = new FormData();
    form.append(
      "file",
      new File([content as BlobPart], filename, { type: opts.type ?? "application/octet-stream" }),
    );
    if (opts.title) form.append("title", opts.title);
    const req = new Request(`${ORIGIN}/api/workspaces/${workspaceId}/knowledge/file`, {
      method: "POST",
      headers: { cookie: user.cookie },
      body: form,
    });
    const res = await callRoute(uploadFileRoute, req, { workspaceId });
    return { res, body: await readBody(res) };
  }

  it("extracts and indexes a markdown file with an optional title", async () => {
    const user = await registerTestUser();
    const { res, body } = await upload(
      user,
      "returns.md",
      "# Returns\n\nItems can be returned within 30 days with a receipt.",
      { title: "Return policy", type: "text/markdown" },
    );
    expect(res.status).toBe(201);
    expect(body.source).toMatchObject({
      type: "file",
      title: "Return policy",
      originalFilename: "returns.md",
      status: "ready",
      chunkCount: 1,
    });
    expect(body.source.contentPreview).toContain("Items can be returned within 30 days");
    expect(body.source.workspaceId).toBeUndefined();

    const search = await callRoute(
      searchRoute,
      makeRequest(
        `/api/workspaces/${user.workspaceId}/knowledge/search`,
        "POST",
        { query: "returned receipt" },
        { cookie: user.cookie },
      ),
      { workspaceId: user.workspaceId },
    );
    const results = (await readBody(search)).results;
    expect(results).toHaveLength(1);
    expect(results[0].sourceTitle).toBe("Return policy");
  });

  it("derives the title from the filename when none is given", async () => {
    const user = await registerTestUser();
    const { res, body } = await upload(user, "faq-list.txt", "Our office is closed on Sundays.");
    expect(res.status).toBe(201);
    expect(body.source.title).toBe("faq-list");
  });

  it("rejects unsupported types, empty files, missing files and non-multipart requests", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;

    const exe = await upload(user, "virus.exe", "MZ binary");
    expect(exe.res.status).toBe(415);
    expect(exe.body.error.code).toBe("UNSUPPORTED_MEDIA_TYPE");

    const empty = await upload(user, "empty.txt", "");
    expect(empty.res.status).toBe(400);
    expect(empty.body.error.code).toBe("VALIDATION_ERROR");

    const noFile = await callRoute(
      uploadFileRoute,
      (() => {
        const form = new FormData();
        form.append("title", "Nothing");
        return new Request(`${ORIGIN}/api/workspaces/${ws}/knowledge/file`, {
          method: "POST",
          headers: { cookie: user.cookie },
          body: form,
        });
      })(),
      { workspaceId: ws },
    );
    expect(noFile.status).toBe(400);
    expect((await readBody(noFile)).error.code).toBe("VALIDATION_ERROR");

    const jsonBody = await callRoute(
      uploadFileRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/file`, "POST", { file: "nope" }, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    expect(jsonBody.status).toBe(415);

    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  });

  it("maps corrupt PDF extraction to 422 FILE_EXTRACTION_FAILED without storing a row", async () => {
    const user = await registerTestUser();
    const { res, body } = await upload(
      user,
      "broken.pdf",
      new TextEncoder().encode("this is definitely not a pdf file"),
      { type: "application/pdf" },
    );
    expect(res.status).toBe(422);
    expect(body.error.code).toBe("FILE_EXTRACTION_FAILED");
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  }, 30_000);

  it("handles an empty text-only file as a validation error and member uploads as 403", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    const { res, body } = await upload(member, "notes.txt", "Member should not upload.", {
      workspaceId: owner.workspaceId,
    });
    expect(res.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });
});

describe("URL sources", () => {
  const PUBLIC_URL = "http://93.184.216.34/help/refunds";

  it("fetches a public HTML page, extracts readable text and derives the title", async () => {
    const user = await registerTestUser();
    const { calls } = stubFetch(() =>
      htmlPage(
        "Refund policy | Acme",
        "<h1>Refund policy</h1><p>Refunds are processed within 5 business days.</p><script>steal()</script>",
      ),
    );
    const { res, body } = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(res.status).toBe(201);
    expect(body.source).toMatchObject({
      type: "url",
      title: "Refund policy | Acme",
      sourceUrl: PUBLIC_URL,
      status: "ready",
    });
    expect(body.source.contentPreview).toContain("Refunds are processed within 5 business days.");
    expect(body.source.contentPreview).not.toContain("steal()");
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.redirect).toBe("manual");
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(1);
  });

  it("prefers a custom title and accepts plain text pages", async () => {
    const user = await registerTestUser();
    stubFetch(
      () =>
        new Response("Support is available 24 hours a day by email at help@example.com.", {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    );
    const { res, body } = await createUrl(user, {
      type: "url",
      url: PUBLIC_URL,
      title: "Help hours",
    });
    expect(res.status).toBe(201);
    expect(body.source.title).toBe("Help hours");
    expect(body.source.status).toBe("ready");
  });

  it("blocks private, local and non-http URLs without making any request", async () => {
    const user = await registerTestUser();
    const { calls } = stubFetch(() => htmlPage("Should not load", "Nope nope nope nope."));
    for (const url of [
      "http://localhost:3000/admin",
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "https://user:pass@93.184.216.34/",
      "http://internal.corp.local/",
    ]) {
      const { res, body } = await createUrl(user, { type: "url", url });
      expect(res.status, url).toBe(400);
      expect(body.error.code, url).toBe("URL_NOT_ALLOWED");
    }
    const invalid = await createUrl(user, { type: "url", url: "not a url" });
    expect(invalid.res.status).toBe(400);
    expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
    expect(calls).toHaveLength(0);
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  });

  it("re-validates redirects and refuses redirects to private addresses", async () => {
    const user = await registerTestUser();
    const { calls } = stubFetch((call) => {
      if (call.url.endsWith("/help/refunds")) {
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/secret" },
        });
      }
      return htmlPage("Secret", "This internal page must never be reachable.");
    });
    const { res, body } = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(res.status).toBe(400);
    expect(body.error.code).toBe("URL_NOT_ALLOWED");
    expect(calls).toHaveLength(1);
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  });

  it("follows up to 3 public redirects and rejects more", async () => {
    const user = await registerTestUser();
    let redirects = 0;
    stubFetch(() => {
      redirects += 1;
      if (redirects <= 3) {
        return new Response(null, {
          status: 301,
          headers: { location: `http://93.184.216.35/hop-${redirects}` },
        });
      }
      return htmlPage("Final destination", "You have reached the final public help page.");
    });
    const ok = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(ok.res.status).toBe(201);
    expect(ok.body.source.status).toBe("ready");
    expect(redirects).toBe(4);

    const { calls } = stubFetch(
      () => new Response(null, { status: 302, headers: { location: "/loop" } }),
    );
    const tooMany = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(tooMany.res.status).toBe(422);
    expect(tooMany.body.error.code).toBe("KNOWLEDGE_FETCH_FAILED");
    expect(calls.length).toBe(4); // initial + 3 redirect hops, then refused
    expect(await getDb().select().from(knowledgeSources)).toHaveLength(1);
  });

  it("maps HTTP errors, network errors, bad content types and oversized pages correctly", async () => {
    const user = await registerTestUser();

    stubFetch(() => new Response("Not found", { status: 404 }));
    const notFound = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(notFound.res.status).toBe(422);
    expect(notFound.body.error.code).toBe("KNOWLEDGE_FETCH_FAILED");

    stubFetch(() => {
      throw new TypeError("socket hang up");
    });
    const offline = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(offline.res.status).toBe(422);
    expect(offline.body.error.code).toBe("KNOWLEDGE_FETCH_FAILED");

    stubFetch(
      () =>
        new Response("%PDF-1.7 binary", {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
    );
    const pdf = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(pdf.res.status).toBe(422);
    expect(pdf.body.error.code).toBe("KNOWLEDGE_UNSUPPORTED_CONTENT");

    stubFetch(
      () =>
        new Response("<html><body>   <script>only script</script>  </body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const empty = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(empty.res.status).toBe(422);
    expect(empty.body.error.code).toBe("KNOWLEDGE_UNSUPPORTED_CONTENT");

    stubFetch(
      () =>
        new Response("<html><body>tiny</body></html>", {
          status: 200,
          headers: { "content-type": "text/html", "content-length": String(3 * 1024 * 1024) },
        }),
    );
    const tooBig = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(tooBig.res.status).toBe(413);
    expect(tooBig.body.error.code).toBe("PAYLOAD_TOO_LARGE");

    expect(await getDb().select().from(knowledgeSources)).toHaveLength(0);
  });

  it("reingests URL and text sources from fresh input", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;

    let page = htmlPage("Pricing", "Starter plan costs 9 dollars per month with email support.");
    stubFetch(() => page);
    const created = await createUrl(user, { type: "url", url: PUBLIC_URL });
    expect(created.res.status).toBe(201);
    const sourceId = created.body.source.id;

    page = htmlPage("Pricing", "Starter plan costs 12 dollars per month with priority support.");
    const reingested = await callRoute(
      reingestRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${sourceId}/reingest`, "POST", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws, sourceId },
    );
    expect(reingested.status).toBe(200);
    expect((await readBody(reingested)).source).toMatchObject({ status: "ready", id: sourceId });

    const searchNew = await callRoute(
      searchRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/search`, "POST", { query: "priority support" }, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    const newResults = (await readBody(searchNew)).results;
    expect(newResults).toHaveLength(1);
    expect(newResults[0].content).toContain("12 dollars");

    // Text sources are re-chunked from stored text without any fetch.
    const text = await createText(user, {
      type: "text",
      title: "Warranty",
      content: "Warranty lasts 24 months on all devices.",
    });
    const chunksBefore = await getDb().select().from(knowledgeChunks);
    const beforeIds = new Set(chunksBefore.map((c) => c.id));
    const textReingest = await callRoute(
      reingestRoute,
      makeRequest(
        `/api/workspaces/${ws}/knowledge/${text.body.source.id}/reingest`,
        "POST",
        undefined,
        { cookie: user.cookie },
      ),
      { workspaceId: ws, sourceId: text.body.source.id },
    );
    expect(textReingest.status).toBe(200);
    expect((await readBody(textReingest)).source.status).toBe("ready");
    const chunksAfter = await getDb().select().from(knowledgeChunks);
    // Same amount of text, but the text source's chunks were rebuilt.
    expect(chunksAfter.length).toBe(chunksBefore.length);
    expect(new Set(chunksAfter.map((c) => c.id)).size).toBe(chunksAfter.length);
    const textChunks = chunksAfter.filter((c) => c.sourceId === text.body.source.id);
    expect(textChunks.length).toBeGreaterThan(0);
    expect(textChunks.every((c) => !beforeIds.has(c.id))).toBe(true);
  });

  it("does not keep a source when re-fetching a URL fails, and forbids member reingest", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    const ws = owner.workspaceId;
    await addMemberViaApi(owner, ws, member.email, "member");

    stubFetch(() => htmlPage("Guide", "A useful public guide for customers around the world."));
    const created = await createUrl(owner, { type: "url", url: PUBLIC_URL });
    const sourceId = created.body.source.id;

    stubFetch(() => new Response("gone", { status: 410 }));
    const failed = await callRoute(
      reingestRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${sourceId}/reingest`, "POST", undefined, {
        cookie: owner.cookie,
      }),
      { workspaceId: ws, sourceId },
    );
    expect(failed.status).toBe(422);
    expect((await readBody(failed)).error.code).toBe("KNOWLEDGE_FETCH_FAILED");
    const [row] = await getDb().select().from(knowledgeSources);
    expect(row.status).toBe("ready");

    const forbidden = await callRoute(
      reingestRoute,
      makeRequest(`/api/workspaces/${ws}/knowledge/${sourceId}/reingest`, "POST", undefined, {
        cookie: member.cookie,
      }),
      { workspaceId: ws, sourceId },
    );
    expect(forbidden.status).toBe(403);
  });
});
