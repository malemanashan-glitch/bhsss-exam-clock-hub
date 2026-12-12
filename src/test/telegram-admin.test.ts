import { describe, expect, it, vi } from "vitest";
import {
  isAdminInput, hideAdminInput, isBotOwner,
  issueBotToken, verifyBotToken, TELEGRAM_ADMIN_ID, handleAdminMessage, type AdminServices,
} from "@/lib/telegram-admin.server";

import type { Tables } from "@/integrations/supabase/types";
import { ADMIN_MENU } from "@/lib/telegram-bot";
import { PERSON_FIELDS, editValue, parsePersonEdit, type BotPerson } from "@/lib/telegram-person";

const OWNER = TELEGRAM_ADMIN_ID;
const SECRET = "test-admin-secret-key";
const NOW = Date.parse("2026-12-10T08:00:00Z");

describe("Telegram admin bot security", () => {
  it("verifies bot ownership by chat_id, not username", () => {
    expect(isBotOwner(OWNER, OWNER)).toBe(true);
    expect(isBotOwner(OWNER, 999)).toBe(false);
    expect(isBotOwner(123, OWNER)).toBe(false);
    expect(isBotOwner(123, 123)).toBe(false);
  });

  it("issues and verifies time-limited session tokens", async () => {
    const token = await issueBotToken(SECRET, "session", String(OWNER), 15 * 60_000, NOW);
    expect(await verifyBotToken(SECRET, token, "session", String(OWNER), 15 * 60_000, NOW)).toBe(true);
    // Wrong action
    expect(await verifyBotToken(SECRET, token, "reset", String(OWNER), 15 * 60_000, NOW)).toBe(false);
    // Wrong target
    expect(await verifyBotToken(SECRET, token, "session", "12345", 15 * 60_000, NOW)).toBe(false);
    // After expiry
    expect(await verifyBotToken(SECRET, token, "session", String(OWNER), 15 * 60_000, NOW + 16 * 60_000)).toBe(false);
  });

  it("issues and verifies action-scoped confirmation tokens", async () => {
    const token = await issueBotToken(SECRET, "reset", "BH-12A-01", 2 * 60_000, NOW);
    expect(await verifyBotToken(SECRET, token, "reset", "BH-12A-01", 2 * 60_000, NOW)).toBe(true);
    expect(await verifyBotToken(SECRET, token, "unbind", "BH-12A-01", 2 * 60_000, NOW)).toBe(false);
    expect(await verifyBotToken(SECRET, token, "reset", "BH-12B-99", 2 * 60_000, NOW)).toBe(false);
    expect(await verifyBotToken(SECRET, token, "reset", "BH-12A-01", 2 * 60_000, NOW + 3 * 60_000)).toBe(false);
  });

  it("recognises admin inputs to route them before student handling", () => {
    expect(isAdminInput("admin_menu", "hi")).toBe(true);
    expect(isAdminInput("admin_reset", "BH-12A-01")).toBe(true);
    expect(isAdminInput("await_admin_pin", "1234")).toBe(true);
    expect(isAdminInput("menu", "/admin")).toBe(true);
    expect(isAdminInput("menu", "/reset BH-12A-01")).toBe(true);
    expect(isAdminInput("menu", "🔑 Reset Passcode")).toBe(true);
    expect(isAdminInput("menu", "Hello")).toBe(false);
  });

  it("hides admin passcodes from logs", () => {
    expect(hideAdminInput("await_admin_pin", "mypassword123")).toBe(true);
    expect(hideAdminInput("await_admin_pin", "/start")).toBe(true);
    expect(hideAdminInput("admin_menu", "/admin secretpass")).toBe(true);
    expect(hideAdminInput("admin_menu", "/admin")).toBe(false);
    expect(hideAdminInput("menu", "hello")).toBe(false);
  });
});

function fixture(chatId = OWNER) {
  const user: Tables<"telegram_users"> = {
    chat_id: chatId, telegram_user_id: chatId, username: "Spaceanduniverse13", state: "menu", state_data: {},
    blocked: false, entered_name: null, first_name: null, last_name: null, language_code: null,
    last_seen_at: "", linked_at: null, started_at: "", student_code: null, id_confirmed: false,
    pin_failures: 0, pin_locked_until: null,
  };
  const svc: AdminServices = {
    save: vi.fn(async patch => { Object.assign(user, patch); }),
    claim: vi.fn(async (expected, next) => {
      if (user.state !== "admin_confirm" || JSON.stringify(user.state_data) !== JSON.stringify(expected)) return false;
      Object.assign(user, { state: "admin_menu", state_data: next }); return true;
    }),
    reply: vi.fn(async () => true), deleteMessage: vi.fn(async () => true), privateReply: vi.fn(async () => true),
    findStudent: vi.fn(async id => ({ student_code: id, full_name: "Test Student" })),
    findPerson: vi.fn(async id => ({ id, kind: id.startsWith("T-") ? "teacher" : "student", full_name: "Test Person", grade: "12", section: "A", stream: "Natural Science", gender: "M", batch: "2026/27", subjects: id.startsWith("T-") ? ["Mathematics"] : [], registration: "Not registered" } as BotPerson)),
    editPerson: vi.fn(async () => undefined),
    resetPin: vi.fn(async () => "654321"), unbind: vi.fn(async () => undefined),
    roomCodes: vi.fn(async () => ({ codes: [{ section: "12A", code: "1234" }, { section: "12B", code: "2345" }] })),
    rotateRoom: vi.fn(async () => ({ codes: [{ section: "12A", code: "4567" }] })),
    webPermission: vi.fn(async (id, revoke) => ({ studentId: id, name: "Test Student", code: revoke ? null : "123456", expires: revoke ? null : "2026-12-12T09:30:00Z" })),
    status: vi.fn(async () => "LIVE · Practice mode"), broadcast: vi.fn(async () => ({ sent: 10, failed: 1 })),
  };
  const step = (text: string, now = NOW) => handleAdminMessage({ ...user }, chatId, text, SECRET, svc, now);
  const login = async () => { await step("/admin"); await step(SECRET); };
  return { user, svc, step, login };
}

describe("private Telegram admin conversation", () => {
  it("looks up student and teacher IDs directly only in owner admin mode", async () => {
    const f = fixture(); await f.login();
    await f.step("bh-12a-01");
    expect(f.svc.findPerson).toHaveBeenLastCalledWith("BH-12A-01");
    expect(f.user.state).toBe("admin_person");
    await f.step("T-NAT-01");
    expect(f.svc.findPerson).toHaveBeenLastCalledWith("T-NAT-01");
    expect(f.svc.editPerson).not.toHaveBeenCalled();
  });
  it("uses the lookup button and rejects incorrect or nonexistent IDs", async () => {
    const f = fixture(); await f.login(); await f.step(ADMIN_MENU.person);
    expect(f.user.state).toBe("admin_lookup");
    await f.step("wrong ID"); expect(f.svc.findPerson).not.toHaveBeenCalled();
    vi.mocked(f.svc.findPerson).mockResolvedValueOnce(null);
    await f.step("BH-12A-01");
    expect(f.user.state).toBe("admin_lookup"); expect(f.svc.editPerson).not.toHaveBeenCalled();
  });
  it("denies lookup and edits to other accounts or expired sessions", async () => {
    const outsider = fixture(999); await outsider.step("/person BH-12A-01");
    expect(outsider.svc.findPerson).not.toHaveBeenCalled();
    const f = fixture(); await f.step("/person T-NAT-01");
    expect(f.svc.findPerson).not.toHaveBeenCalled();
    await f.login(); await f.step("BH-12A-01", NOW + 15 * 60_000 + 1);
    expect(f.svc.findPerson).not.toHaveBeenCalled(); expect(f.svc.editPerson).not.toHaveBeenCalled();
  });
  it.each([
    ["BH-12A-01", "full_name", "Corrected Student", "Corrected Student"],
    ["BH-12A-01", "section", "b", "B"],
    ["BH-12A-01", "grade", "11", "11"],
    ["BH-12A-01", "stream", "Social Science", "Social Science"],
    ["BH-12A-01", "gender", "Female", "F"],
    ["BH-12A-01", "batch", "2027/28", "2027/28"],
    ["T-NAT-01", "subjects", "Mathematics, SAT", ["Mathematics", "SAT"]],
    ["T-NAT-01", "stream", "Both", "Both"],
  ] as const)("confirms %s %s edits without immediate changes", async (id, field, input, expected) => {
    const f = fixture(); await f.login(); await f.step(id); await f.step(PERSON_FIELDS[field]); await f.step(input);
    expect(f.user.state).toBe("admin_confirm"); expect(f.svc.editPerson).not.toHaveBeenCalled();
    await f.step("✅ Confirm");
    expect(f.svc.editPerson).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id, field, value: expected }));
    expect(f.svc.resetPin).not.toHaveBeenCalled(); expect(f.svc.unbind).not.toHaveBeenCalled();
    await f.step("✅ Confirm"); expect(f.svc.editPerson).toHaveBeenCalledTimes(1);
  });
  it("cancel, expired confirmation and changed signed payload never save edits", async () => {
    const f = fixture(); await f.login();
    const preview = async () => { await f.step("BH-12A-01"); await f.step(PERSON_FIELDS.section); await f.step("B"); };
    await preview(); await f.step("❌ Cancel"); await f.step("✅ Confirm");
    await preview(); await f.step("✅ Confirm", NOW + 2 * 60_000 + 1);
    await preview();
    const state = f.user.state_data as { pending: { target: string } };
    state.pending.target = state.pending.target.replace('"B"', '"C"');
    await f.step("✅ Confirm"); expect(f.svc.editPerson).not.toHaveBeenCalled();
  });
  it("consumes edit confirmation once even with a concurrent replay", async () => {
    const f = fixture(); await f.login(); await f.step("BH-12A-01"); await f.step(PERSON_FIELDS.section); await f.step("B");
    const stale = JSON.parse(JSON.stringify(f.user)) as Tables<"telegram_users">;
    await f.step("✅ Confirm"); await handleAdminMessage(stale, OWNER, "✅ Confirm", SECRET, f.svc, NOW);
    expect(f.svc.editPerson).toHaveBeenCalledTimes(1);
  });
  it("refuses invalid student streams and teacher subjects before confirmation", async () => {
    const f = fixture(); await f.login(); await f.step("BH-12A-01"); await f.step(PERSON_FIELDS.stream); await f.step("Both");
    expect(f.user.state).toBe("admin_edit"); expect(f.svc.editPerson).not.toHaveBeenCalled();
    await f.step("❌ Cancel"); await f.step("T-NAT-01"); await f.step(PERSON_FIELDS.subjects); await f.step("Unknown");
    expect(f.user.state).toBe("admin_edit"); expect(f.svc.editPerson).not.toHaveBeenCalled();
  });
  it("does not report success when saving a stale preview fails", async () => {
    const f = fixture(); await f.login(); await f.step("BH-12A-01"); await f.step(PERSON_FIELDS.section); await f.step("B");
    vi.mocked(f.svc.editPerson).mockRejectedValueOnce(new Error("Details changed"));
    await f.step("✅ Confirm");
    expect(f.svc.reply).toHaveBeenLastCalledWith(expect.stringContaining("could not"), expect.anything());
  });
  it("rejects a username impersonator before any student read or change", async () => {
    const f = fixture(999);
    await f.step("/admin"); await f.step("/reset BH-12A-01"); await f.step("/adminstatus");
    expect(f.svc.save).not.toHaveBeenCalled();
    expect(f.svc.findStudent).not.toHaveBeenCalled();
    expect(f.svc.resetPin).not.toHaveBeenCalled();
    expect(f.svc.status).not.toHaveBeenCalled();
  });
  it("requires the PIN, deletes it, and clears old lockouts after successful sign-in", async () => {
    const f = fixture();
    await f.step("/reset BH-12A-01");
    expect(f.svc.findStudent).not.toHaveBeenCalled();
    f.user.pin_locked_until = new Date(NOW - 1).toISOString();
    await f.login();
    expect(f.user.state).toBe("admin_menu");
    expect(f.user.pin_locked_until).toBeNull();
    expect(f.svc.deleteMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(f.svc.reply).mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(f.user.state_data)).not.toContain(SECRET);
  });
  it("locks after three wrong PINs and refuses even the correct PIN during lockout", async () => {
    const f = fixture();
    await f.step("/admin");
    await f.step("wrong1"); await f.step("wrong2"); await f.step("wrong3"); await f.step(SECRET);
    expect(f.user.state).toBe("await_admin_pin");
    expect(Date.parse(f.user.pin_locked_until!)).toBe(NOW + 30 * 60_000);
    await f.step("/lock"); await f.step("/admin");
    expect(f.user.state).toBe("menu"); // /admin cannot bypass a lockout
    await f.step("/admin", NOW + 30 * 60_000 + 1);
    await f.step(SECRET, NOW + 30 * 60_000 + 1);
    expect(f.user.state).toBe("admin_menu");
  });
  it("prompts from the reset menu, confirms the exact student and never logs the new passcode", async () => {
    const f = fixture(); await f.login();
    await f.step(ADMIN_MENU.resetPin);
    expect(f.user.state).toBe("admin_reset");
    await f.step("BH-12A-01");
    expect(f.svc.findStudent).toHaveBeenCalledWith("BH-12A-01");
    expect(f.svc.resetPin).not.toHaveBeenCalled();
    expect(f.svc.reply).toHaveBeenLastCalledWith(expect.stringContaining("Test Student"), expect.anything());
    await f.step("✅ Confirm");
    expect(f.svc.resetPin).toHaveBeenCalledExactlyOnceWith("BH-12A-01");
    expect(f.svc.privateReply).toHaveBeenCalledWith(expect.stringContaining("654321"));
    expect(JSON.stringify(vi.mocked(f.svc.reply).mock.calls)).not.toContain("654321");
    await f.step("✅ Confirm");
    expect(f.svc.resetPin).toHaveBeenCalledTimes(1);
  });
  it("cancels device clearing without mutating anything", async () => {
    const f = fixture(); await f.login(); await f.step(ADMIN_MENU.unbind);
    expect(f.user.state).toBe("admin_unbind");
    await f.step("BH-12B-01"); await f.step("❌ Cancel"); await f.step("/confirm");
    expect(f.svc.unbind).not.toHaveBeenCalled();
  });
  it("clears only the confirmed student's device binding", async () => {
    const f = fixture(); await f.login(); await f.step("/unbind BH-12B-01"); await f.step("/confirm");
    expect(f.svc.unbind).toHaveBeenCalledExactlyOnceWith("BH-12B-01");
    expect(f.svc.resetPin).not.toHaveBeenCalled();
  });
  it("expires a pending reset after two minutes without changing a student", async () => {
    const f = fixture(); await f.login(); await f.step("/reset BH-12A-01");
    await f.step("/confirm", NOW + 2 * 60_000 + 1);
    expect(f.svc.resetPin).not.toHaveBeenCalled();
  });
  it("does not reset or broadcast after the session expires or the owner locks it", async () => {
    const f = fixture(); await f.login();
    await f.step("/reset BH-12A-01", NOW + 15 * 60_000 + 1);
    expect(f.svc.findStudent).not.toHaveBeenCalled();
    await f.login(); await f.step("/lock"); await f.step("/broadcast hello");
    expect(f.svc.broadcast).not.toHaveBeenCalled();
  });
  it("previews and confirms broadcasts rather than sending immediately", async () => {
    const f = fixture(); await f.login(); await f.step(ADMIN_MENU.broadcast);
    expect(f.user.state).toBe("admin_broadcast");
    await f.step("Maths is live. Codes are for starting exams, not login.");
    expect(f.svc.broadcast).not.toHaveBeenCalled();
    await f.step("/confirm");
    expect(f.svc.broadcast).toHaveBeenCalledExactlyOnceWith("Maths is live. Codes are for starting exams, not login.");
  });
  it("reads status only with a valid owner session", async () => {
    const f = fixture(); await f.step("/adminstatus");
    expect(f.svc.status).not.toHaveBeenCalled();
    await f.login(); await f.step(ADMIN_MENU.examStatus);
    expect(f.svc.status).toHaveBeenCalledTimes(1);
  });
  it("rejects tampered approvals and concurrent replays before side effects", async () => {
    const f = fixture(); await f.login(); await f.step("/reset BH-12A-01");
    const stale = JSON.parse(JSON.stringify(f.user)) as Tables<"telegram_users">;
    await f.step("/confirm");
    await handleAdminMessage(stale, OWNER, "/confirm", SECRET, f.svc, NOW);
    expect(f.svc.resetPin).toHaveBeenCalledTimes(1);
    await f.step("/reset BH-12A-01");
    const raw = f.user.state_data as { session: string; pending: { action: string; target: string; approval: string } };
    raw.pending.target = "BH-12B-01";
    await f.step("/confirm");
    expect(f.svc.resetPin).toHaveBeenCalledTimes(1);
  });
  it("leaves normal student input and commands untouched", async () => {
    const f = fixture(123);
    for (const text of ["BH-12A-01", "123456", "/start", "/result", "/status", "/profile"]) {
      expect(await f.step(text)).toBe(false);
    }
    expect(f.svc.save).not.toHaveBeenCalled(); expect(f.svc.reply).not.toHaveBeenCalled();
  });
});

describe("Telegram editable detail rules", () => {
  it("normalizes names, sections, genders and subject lists", () => {
    expect(editValue("student", "full_name", "  Corrected   Name  ")).toBe("Corrected Name");
    expect(editValue("student", "section", "b")).toBe("B");
    expect(editValue("student", "gender", "female")).toBe("F");
    expect(editValue("teacher", "subjects", "mathematics, sat")).toEqual(["Mathematics", "SAT"]);
  });
  it("rejects invalid, duplicate and student-only-incompatible edits", () => {
    expect(() => editValue("student", "stream", "Both")).toThrow();
    expect(() => editValue("student", "subjects", "SAT")).toThrow();
    expect(() => editValue("teacher", "subjects", "SAT, SAT")).toThrow();
    expect(() => editValue("student", "full_name", "A")).toThrow();
    expect(() => parsePersonEdit(JSON.stringify({ id: "BH-12A-01", kind: "student", field: "results_pin_hash", before: "", value: "test" }))).toThrow();
  });
});


describe("Telegram access codes", () => {
  it("requires owner authorization before reading or changing codes", async () => {
    for (const id of [999, OWNER]) {
      const f = fixture(id);
      await f.step("/webcode BH-12A-01"); await f.step("/roomcodes"); await f.step("/rotateroom 12A");
      expect(f.svc.roomCodes).not.toHaveBeenCalled(); expect(f.svc.webPermission).not.toHaveBeenCalled(); expect(f.svc.rotateRoom).not.toHaveBeenCalled();
    }
  });
  it("requires confirmation before generating and never logs the code in ordinary replies", async () => {
    const f = fixture(); await f.login(); await f.step(ADMIN_MENU.webCode); await f.step("BH-12A-01");
    expect(f.svc.webPermission).not.toHaveBeenCalled();
    await f.step("✅ Confirm");
    expect(f.svc.webPermission).toHaveBeenCalledWith("BH-12A-01", false);
    expect(f.svc.privateReply).toHaveBeenCalledWith(expect.stringContaining("123456"), expect.anything());
    expect(JSON.stringify(vi.mocked(f.svc.reply).mock.calls)).not.toContain("123456");
    await f.step("✅ Confirm"); expect(f.svc.webPermission).toHaveBeenCalledTimes(1);
  });
  it("cancel and expired approval never generate or rotate", async () => {
    const f = fixture(); await f.login(); await f.step("/webcode BH-12A-01"); await f.step("❌ Cancel"); await f.step("✅ Confirm");
    expect(f.svc.webPermission).not.toHaveBeenCalled();
    await f.step("/rotateroom 12A"); await f.step("✅ Confirm", NOW + 2 * 60_000);
    expect(f.svc.rotateRoom).not.toHaveBeenCalled();
  });
  it("shows room codes read-only privately and rotates only after confirmation", async () => {
    const f = fixture(); await f.login(); await f.step("/roomcodes");
    expect(f.svc.privateReply).toHaveBeenCalledWith(expect.stringContaining("1234"), expect.anything());
    expect(f.svc.rotateRoom).not.toHaveBeenCalled();
    await f.step("/rotateroom 12A"); expect(f.svc.rotateRoom).not.toHaveBeenCalled();
    await f.step("✅ Confirm"); expect(f.svc.rotateRoom).toHaveBeenCalledWith("12A");
  });
  it("revokes only after confirmation and works from student lookup", async () => {
    const f = fixture(); await f.login(); await f.step("BH-12A-01"); await f.step("🚫 Revoke Web Access");
    expect(f.svc.webPermission).not.toHaveBeenCalled(); await f.step("✅ Confirm");
    expect(f.svc.webPermission).toHaveBeenCalledWith("BH-12A-01", true);
  });
  it("rejects invalid students and unknown sections without changing codes", async () => {
    const f = fixture(); await f.login(); await f.step("/webcode T-NAT-01"); await f.step("/rotateroom 99Z");
    expect(f.svc.webPermission).not.toHaveBeenCalled(); expect(f.svc.rotateRoom).not.toHaveBeenCalled();
  });
});

it("regeneration shortcut keeps the selected student and still requires confirmation", async () => {
  const f = fixture(); await f.login(); await f.step("/webcode BH-12A-01"); await f.step("✅ Confirm");
  await f.step("🔄 Generate New Code"); expect(f.svc.webPermission).toHaveBeenCalledTimes(1);
  await f.step("✅ Confirm"); expect(f.svc.webPermission).toHaveBeenCalledTimes(2);
  expect(f.svc.webPermission).toHaveBeenLastCalledWith("BH-12A-01", false);
});
