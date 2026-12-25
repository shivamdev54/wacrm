import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH;

async function loadHelper(basePath?: string) {
  vi.resetModules();
  if (basePath === undefined) {
    delete process.env.NEXT_PUBLIC_BASE_PATH;
  } else {
    process.env.NEXT_PUBLIC_BASE_PATH = basePath;
  }
  return import("./base-path");
}

afterEach(() => {
  if (ORIGINAL_BASE_PATH === undefined) {
    delete process.env.NEXT_PUBLIC_BASE_PATH;
  } else {
    process.env.NEXT_PUBLIC_BASE_PATH = ORIGINAL_BASE_PATH;
  }
  vi.resetModules();
});

describe("base-path", () => {
  it("returns paths unchanged when NEXT_PUBLIC_BASE_PATH is unset or empty", async () => {
    const unsetMod = await loadHelper(undefined);
    expect(unsetMod.BASE_PATH).toBe("");
    expect(unsetMod.withBasePath("/api/flows")).toBe("/api/flows");
    expect(unsetMod.withBasePath("/dashboard")).toBe("/dashboard");

    const emptyMod = await loadHelper("");
    expect(emptyMod.BASE_PATH).toBe("");
    expect(emptyMod.withBasePath("/api/flows")).toBe("/api/flows");
  });

  it("prefixes root-relative and non-slashed paths when NEXT_PUBLIC_BASE_PATH is set", async () => {
    const mod = await loadHelper("/whatsapp-automation/");
    expect(mod.BASE_PATH).toBe("/whatsapp-automation");
    expect(mod.withBasePath("/api/flows")).toBe("/whatsapp-automation/api/flows");
    expect(mod.withBasePath("api/flows")).toBe("/whatsapp-automation/api/flows");
    expect(mod.withBasePath("/dashboard")).toBe("/whatsapp-automation/dashboard");
  });

  it("is idempotent and never double-prefixes", async () => {
    const mod = await loadHelper("/whatsapp-automation");
    expect(mod.withBasePath("/whatsapp-automation")).toBe("/whatsapp-automation");
    expect(mod.withBasePath("/whatsapp-automation/api/flows")).toBe(
      "/whatsapp-automation/api/flows",
    );
    expect(mod.withBasePath(mod.withBasePath("/api/flows"))).toBe(
      "/whatsapp-automation/api/flows",
    );
  });
});
