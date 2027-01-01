import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const h = vi.hoisted(() => ({
  getCurrentAccount: vi.fn(),
  eqCalls: [] as Array<[string, unknown]>,
  orderCalls: [] as Array<[string, unknown]>,
  selectCols: null as string | null,
  result: { data: [] as unknown[] | null, error: null as { message: string } | null },
}));

vi.mock("@/lib/auth/account", () => ({
  getCurrentAccount: h.getCurrentAccount,
  toErrorResponse: (err: unknown) => {
    const status =
      typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status: unknown }).status)
        : 500;
    const message = err instanceof Error ? err.message : "Error";
    return NextResponse.json({ error: message }, { status });
  },
}));

const { GET } = await import("./route");

beforeEach(() => {
  h.eqCalls = [];
  h.orderCalls = [];
  h.selectCols = null;
  h.result = { data: [], error: null };
  h.getCurrentAccount.mockReset();
  h.getCurrentAccount.mockResolvedValue({
    accountId: "acct-1",
    supabase: {
      from: (table: string) => {
        expect(table).toBe("tags");
        return {
          select: (cols: string) => {
            h.selectCols = cols;
            return {
              eq: (col: string, val: unknown) => {
                h.eqCalls.push([col, val]);
                return {
                  order: async (col: string, opts: unknown) => {
                    h.orderCalls.push([col, opts]);
                    return h.result;
                  },
                };
              },
            };
          },
        };
      },
    },
  });
});

describe("GET /api/tags", () => {
  it("returns 200 with tags scoped by account_id and ordered by name", async () => {
    const tags = [
      { id: "t-1", name: "Lead", color: "#22c55e" },
      { id: "t-2", name: "VIP", color: "#eab308" },
    ];
    h.result = { data: tags, error: null };

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tags });
    expect(h.selectCols).toBe("id, name, color");
    expect(h.eqCalls).toEqual([["account_id", "acct-1"]]);
    expect(h.orderCalls).toEqual([["name", { ascending: true }]]);
  });

  it("returns 500 with error message when the database query fails", async () => {
    h.result = { data: null, error: { message: "db boom" } };

    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db boom" });
  });

  it("maps unauthenticated errors to 401 via toErrorResponse", async () => {
    const err = Object.assign(new Error("Unauthorized"), { status: 401 });
    h.getCurrentAccount.mockRejectedValueOnce(err);

    const res = await GET();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });
});
