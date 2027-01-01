import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireRoleMock = vi.fn();

vi.mock("@/lib/auth/account", () => ({
  requireRole: requireRoleMock,
  toErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "error" }),
      { status: 500, headers: { "content-type": "application/json" } },
    ),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => new Response("rate limited", { status: 429 }),
  RATE_LIMITS: { adminAction: { max: 30, windowMs: 60_000 } },
}));

const { POST } = await import("./route");

const ORIGINAL_SITE_URL = process.env.NEXT_PUBLIC_SITE_URL;
const ORIGINAL_BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH;
const ORIGINAL_ALLOWED_HOSTS = process.env.ALLOWED_INVITE_HOSTS;

function mockAdminContext() {
  requireRoleMock.mockResolvedValue({
    accountId: "acct-1",
    userId: "user-1",
    supabase: {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: {
                id: "inv-1",
                role: "agent",
                label: null,
                expires_at: "2027-01-08T00:00:00.000Z",
                created_at: "2027-01-01T00:00:00.000Z",
              },
              error: null,
            }),
          }),
        }),
      }),
    },
  });
}

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_SITE_URL;
  delete process.env.NEXT_PUBLIC_BASE_PATH;
  delete process.env.ALLOWED_INVITE_HOSTS;
  mockAdminContext();
});

afterEach(() => {
  if (ORIGINAL_SITE_URL === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = ORIGINAL_SITE_URL;

  if (ORIGINAL_BASE_PATH === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
  else process.env.NEXT_PUBLIC_BASE_PATH = ORIGINAL_BASE_PATH;

  if (ORIGINAL_ALLOWED_HOSTS === undefined) delete process.env.ALLOWED_INVITE_HOSTS;
  else process.env.ALLOWED_INVITE_HOSTS = ORIGINAL_ALLOWED_HOSTS;

  vi.clearAllMocks();
});

function createInviteRequest(url: string, headers: Record<string, string>) {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify({ role: "agent" }),
  });
}

describe("POST /api/account/invitations — dynamic base URL", () => {
  it("uses Host header without basePath for local requests", async () => {
    const res = await POST(
      createInviteRequest("http://localhost:3000/api/account/invitations", {
        host: "localhost:3000",
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; url: string };
    expect(body.url).toBe(`http://localhost:3000/join/${body.token}`);
  });

  it("uses X-Forwarded-Host, X-Forwarded-Proto, and NEXT_PUBLIC_BASE_PATH for subpath deploys", async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = "/whatsapp-automation";

    const res = await POST(
      createInviteRequest("http://127.0.0.1:3000/api/account/invitations", {
        "x-forwarded-host": "biz-insights.com",
        "x-forwarded-proto": "https",
        host: "127.0.0.1:3000",
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; url: string };
    expect(body.url).toBe(
      `https://biz-insights.com/whatsapp-automation/join/${body.token}`,
    );
  });

  it("uses X-Forwarded-Host and X-Forwarded-Proto without basePath for root deploys", async () => {
    const res = await POST(
      createInviteRequest("http://127.0.0.1:3000/api/account/invitations", {
        "x-forwarded-host": "wacrm.biz-insights.com",
        "x-forwarded-proto": "https",
        host: "127.0.0.1:3000",
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; url: string };
    expect(body.url).toBe(
      `https://wacrm.biz-insights.com/join/${body.token}`,
    );
  });

  it("keeps explicit NEXT_PUBLIC_SITE_URL precedence over request headers and basePath", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://custom.example.com/";
    process.env.NEXT_PUBLIC_BASE_PATH = "/whatsapp-automation";

    const res = await POST(
      createInviteRequest("http://127.0.0.1:3000/api/account/invitations", {
        "x-forwarded-host": "biz-insights.com",
        "x-forwarded-proto": "https",
      }),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; url: string };
    expect(body.url).toBe(`https://custom.example.com/join/${body.token}`);
  });

  it("rejects spoofed hosts not in ALLOWED_INVITE_HOSTS with 400 instead of wacrm.tech", async () => {
    process.env.ALLOWED_INVITE_HOSTS = "biz-insights.com";

    const res = await POST(
      createInviteRequest("http://evil.example/api/account/invitations", {
        "x-forwarded-host": "evil.example",
        host: "evil.example",
      }),
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string; url?: string };
    expect(body.error).toBe("Invalid host");
    expect(JSON.stringify(body)).not.toContain("wacrm.tech");
  });

  it("falls back to request.url origin plus basePath when no host headers are present", async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = "/whatsapp-automation";

    const res = await POST(
      createInviteRequest("https://fallback.example:8443/api/account/invitations", {}),
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; url: string };
    expect(body.url).toBe(
      `https://fallback.example:8443/whatsapp-automation/join/${body.token}`,
    );
    expect(body.url).not.toContain("wacrm.tech");
  });
});
