import { beforeEach, describe, expect, it, vi } from "vitest";
import { issueWebPermission, manageRoomCodes } from "@/lib/access-codes.server";
import { hashWebPermission } from "@/lib/room-rules";

const f = vi.hoisted(() => ({ priorHash: "", codes: { "12A": "1111", "12B": "2222", "12C": "3333" }, writes: [] as { table: string; patch: Record<string, unknown> }[], stale: false }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: (table: string) => {
    let patch: Record<string, unknown> | undefined;
    const q = {
      select: () => q, eq: () => q, is: () => q,
      update: (value: Record<string, unknown>) => { patch = value; f.writes.push({ table, patch: value }); return q; },
      insert: async () => ({ error: null }),
      single: async () => ({ data: { room_codes: f.codes }, error: null }),
      maybeSingle: async () => ({ data: patch ? f.stale ? null : { id: "test", student_code: "BH-12A-01", full_name: "Test Student" } : { web_permission_hash: f.priorHash }, error: null }),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [{ grade: "12", section: "A" }], error: null }).then(resolve),
    };
    return q;
  },
} }));
beforeEach(() => { f.writes = []; f.stale = false; f.priorHash = ""; });

describe("shared access-code writes", () => {
  it("stores a student-bound hash, not the plain one-use code, with 30-minute expiry", async () => {
    const start = Date.now();
    const result = await issueWebPermission("bh-12a-01");
    expect(result.code).toMatch(/^\d{6}$/);
    const patch = f.writes[0]?.patch;
    expect(patch?.["web_permission_hash"]).toBe(await hashWebPermission("BH-12A-01", result.code!));
    expect(JSON.stringify(patch)).not.toContain(result.code);
    expect(Date.parse(result.expires!) - start).toBeGreaterThanOrEqual(30 * 60_000);
    expect(Date.parse(result.expires!) - start).toBeLessThan(30 * 60_000 + 1000);
    expect(patch).not.toHaveProperty("results_pin_hash");
  });
  it("replaces the previous unused code hash", async () => {
    f.priorHash = await hashWebPermission("BH-12A-01", "123456");
    await issueWebPermission("BH-12A-01");
    expect(f.writes[0]?.patch["web_permission_hash"]).not.toBe(f.priorHash);
  });
  it("revocation clears both unused code and active browser permission without editing marks", async () => {
    const result = await issueWebPermission("BH-12A-01", true);
    expect(result.code).toBeNull();
    expect(f.writes[0]?.patch).toEqual({ web_permission_hash: null, web_permission_expires_at: null, web_bypass_until: null });
  });
  it("rotates only the requested section to a different distinct code", async () => {
    const result = await manageRoomCodes("12A");
    expect(result.codes.find(r => r.section === "12A")?.code).not.toBe("1111");
    expect(result.codes.find(r => r.section === "12B")?.code).toBe("2222");
    expect(result.codes.find(r => r.section === "12C")?.code).toBe("3333");
    expect(new Set(result.codes.map(r => r.code)).size).toBe(3);
  });
  it("rotates all sections to new codes and refuses stale or unknown-section changes", async () => {
    const result = await manageRoomCodes("all");
    for (const r of result.codes) expect(r.code).not.toBe(f.codes[r.section as keyof typeof f.codes]);
    f.stale = true; await expect(manageRoomCodes("12A")).rejects.toThrow("changed elsewhere");
    f.writes = []; await expect(manageRoomCodes("99Z")).rejects.toThrow("Unknown section"); expect(f.writes).toEqual([]);
  });
  it("reads existing room codes without changing them", async () => {
    await manageRoomCodes(); expect(f.writes).toEqual([]);
  });
});
