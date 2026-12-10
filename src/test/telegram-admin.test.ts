import { describe, expect, it, vi } from "vitest";
import {
  isAdminInput, hideAdminInput, isBotOwner,
  issueBotToken, verifyBotToken, TELEGRAM_ADMIN_ID, handleAdminMessage, type AdminServices,
} from "@/lib/telegram-admin.server";

import type { Tables } from "@/integrations/supabase/types";
import { ADMIN_MENU } from "@/lib/telegram-bot";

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
    resetPin: vi.fn(async () => "654321"), unbind: vi.fn(async () => undefined),
    status: vi.fn(async () => "LIVE · Practice mode"), broadcast: vi.fn(async () => ({ sent: 10, failed: 1 })),
  };
  const step = (text: string, now = NOW) => handleAdminMessage({ ...user }, chatId, text, SECRET, svc, now);
  const login = async () => { await step("/admin"); await step(SECRET); };
  return { user, svc, step, login };
}

describe("private Telegram admin conversation", () => {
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
