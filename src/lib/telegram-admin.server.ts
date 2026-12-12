import { ADMIN_MENU, ADMIN_PIN_MAX_FAILURES, ADMIN_PIN_LOCK_MIN, escapeHtml } from "@/lib/telegram-bot";
import type { Tables } from "@/integrations/supabase/types";
import { PERSON_FIELDS, isPersonId, editValue, parsePersonEdit, personText, displayValue, type BotPerson, type PersonField, type PersonEdit } from "@/lib/telegram-person";

// Verified against this account's existing bot record. Usernames never grant access.
export const TELEGRAM_ADMIN_ID = 7960720502;
export const ADMIN_SESSION_MS = 15 * 60_000;
const CONFIRM_MS = 2 * 60_000;
type User = Tables<"telegram_users">;
type State = { session: string; person?: { id: string; kind: BotPerson["kind"]; field?: PersonField }; pending?: { action: "reset" | "unbind" | "broadcast" | "edit" | "web" | "revoke" | "room"; target: string; approval: string } };
type Patch = Partial<Pick<User, "state" | "state_data" | "pin_failures" | "pin_locked_until">>;
export type AdminServices = {
  save: (patch: Patch) => Promise<void>;
  claim: (expected: User["state_data"], next: State) => Promise<boolean>;
  reply: (text: string, keyboard?: unknown) => Promise<unknown>;
  deleteMessage: () => Promise<unknown>;
  privateReply: (text: string, keyboard?: unknown) => Promise<unknown>;
  findStudent: (id: string) => Promise<{ full_name: string; student_code: string } | null>;
  findPerson: (id: string) => Promise<BotPerson | null>;
  editPerson: (edit: PersonEdit) => Promise<void>;
  resetPin: (id: string) => Promise<string>;
  unbind: (id: string) => Promise<void>;
  roomCodes: () => Promise<{ codes: { section: string; code: string }[] }>;
  rotateRoom: (section: string) => Promise<{ codes: { section: string; code: string }[] }>;
  webPermission: (id: string, revoke: boolean) => Promise<{ studentId: string; name: string; code: string | null; expires: string | null }>;
  status: () => Promise<string>;
  broadcast: (text: string) => Promise<{ sent: number; failed: number }>;
};
const keyboard = { keyboard: [[{ text: ADMIN_MENU.person }], [{ text: ADMIN_MENU.resetPin }, { text: ADMIN_MENU.unbind }], [{ text: ADMIN_MENU.webCode }, { text: ADMIN_MENU.roomCodes }], [{ text: ADMIN_MENU.examStatus }, { text: ADMIN_MENU.broadcast }], [{ text: ADMIN_MENU.exit }]], resize_keyboard: true };
const confirmKeyboard = { keyboard: [[{ text: "✅ Confirm" }, { text: "❌ Cancel" }], [{ text: ADMIN_MENU.exit }]], resize_keyboard: true };
const cancelKeyboard = { keyboard: [[{ text: "❌ Cancel" }], [{ text: ADMIN_MENU.exit }]], resize_keyboard: true };
const noKeyboard = { remove_keyboard: true };
const adminCommand = /^\/(?:admin|person|webcode|revokeweb|roomcodes|rotateroom|reset|unbind|broadcast|adminstatus|lock|confirm|cancel)(?:\s|$)/i;
export const isAdminInput = (state: string, text: string) => state.startsWith("admin_") || state === "await_admin_pin" || adminCommand.test(text) || Object.values(ADMIN_MENU).includes(text as never);
/** Everything typed at the PIN prompt is hidden, including slash-prefixed passwords. */
export const hideAdminInput = (state: string, text: string) => state === "await_admin_pin" || /^\/admin\s+/i.test(text);
export const isBotOwner = (chatId: number, senderId: number | undefined) => chatId === TELEGRAM_ADMIN_ID && senderId === TELEGRAM_ADMIN_ID;

async function signature(secret: string, payload: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`bh-telegram-admin:${payload}`))), b => b.toString(16).padStart(2, "0")).join("");
}
export async function issueBotToken(secret: string, kind: string, target: string, ttl: number, now: number) {
  const expiry = now + ttl;
  return `${expiry}.${await signature(secret, `${TELEGRAM_ADMIN_ID}|${kind}|${target}|${expiry}`)}`;
}
export async function verifyBotToken(secret: string, token: string, kind: string, target: string, ttl: number, now: number) {
  const [exp, sig, extra] = token.split(".");
  const expiry = Number(exp);
  if (extra || !sig || !Number.isFinite(expiry) || expiry <= now || expiry > now + ttl) return false;
  const expected = await signature(secret, `${TELEGRAM_ADMIN_ID}|${kind}|${target}|${expiry}`);
  if (sig.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
function readState(raw: User["state_data"]): State {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { session: "" };
  const session = typeof raw["session"] === "string" ? raw["session"] : "";
  const selected = raw["person"];
  const base: State = { session };
  if (selected && typeof selected === "object" && !Array.isArray(selected) && typeof selected["id"] === "string" && isPersonId(selected["id"]) && (selected["kind"] === "student" || selected["kind"] === "teacher")) {
    const field = selected["field"];
    base.person = { id: selected["id"], kind: selected["kind"], ...(typeof field === "string" && Object.hasOwn(PERSON_FIELDS, field) ? { field: field as PersonField } : {}) };
  }
  const p = raw["pending"];
  if (p && typeof p === "object" && !Array.isArray(p) && (p["action"] === "reset" || p["action"] === "unbind" || p["action"] === "broadcast" || p["action"] === "edit" || p["action"] === "web" || p["action"] === "revoke" || p["action"] === "room") && typeof p["target"] === "string" && typeof p["approval"] === "string") {
    return { ...base, pending: { action: p["action"], target: p["target"], approval: p["approval"] } };
  }
  return base;
}
const menuText = "🔐 <b>IT Admin</b>\n\nChoose an action below. Admin access expires after 15 minutes; /lock exits immediately.";

/** Called only after webhook verification and update-id deduplication, before student sign-in handling. */
export async function handleAdminMessage(user: User, senderId: number | undefined, text: string, secret: string | undefined, svc: AdminServices, now = Date.now()): Promise<boolean> {
  if (!isAdminInput(user.state, text)) return false;
  if (!isBotOwner(user.chat_id, senderId)) {
    // Never let another account reach any admin read, mutation or PIN check.
    if (hideAdminInput(user.state, text)) await svc.deleteMessage();
    await svc.reply("⛔ Admin access is not available for this Telegram account.", noKeyboard);
    return true;
  }
  const command = text.split(/\s/, 1)[0]?.toLowerCase() ?? "";
  const argument = text.startsWith("/") ? text.slice(command.length).trim() : "";
  const lock = async (message: string) => {
    await svc.save({ state: "menu", state_data: {} });
    await svc.reply(message, noKeyboard);
  };
  if (command === "/lock" || text === ADMIN_MENU.exit) { await lock("🔒 Admin mode locked. Send /admin to unlock, or /start for the student menu."); return true; }
  if (!secret) { await lock("IT Admin access is not configured. Please use the IT Admin portal."); return true; }

  if (user.state === "await_admin_pin" && command !== "/admin" && command !== "/cancel" && text !== "❌ Cancel") {
    await svc.deleteMessage();
    if (user.pin_locked_until && Date.parse(user.pin_locked_until) > now) {
      await svc.reply("⏳ Too many wrong IT Admin passcodes. Please wait 30 minutes.", noKeyboard);
      return true;
    }
    if (text !== secret) {
      const failures = (user.pin_failures ?? 0) + 1;
      const locked = failures >= ADMIN_PIN_MAX_FAILURES;
      await svc.save({ pin_failures: locked ? 0 : failures, pin_locked_until: locked ? new Date(now + ADMIN_PIN_LOCK_MIN * 60_000).toISOString() : null, state: "await_admin_pin", state_data: {} });
      await svc.reply(locked ? "⏳ Too many wrong IT Admin passcodes. Please wait 30 minutes." : "Incorrect IT Admin passcode. Try again, or /lock to exit.", noKeyboard);
      return true;
    }
    const session = await issueBotToken(secret, "session", String(user.chat_id), ADMIN_SESSION_MS, now);
    await svc.save({ state: "admin_menu", state_data: { session }, pin_failures: 0, pin_locked_until: null });
    await svc.reply(menuText, keyboard);
    return true;
  }
  const state = readState(user.state_data);
  const authorized = await verifyBotToken(secret, state.session, "session", String(user.chat_id), ADMIN_SESSION_MS, now);
  if (command === "/admin") {
    // An inline /admin password is never used or logged: always require a separate reply.
    if (argument) await svc.deleteMessage();
    if (authorized) { await svc.save({ state: "admin_menu", state_data: { session: state.session } }); await svc.reply(menuText, keyboard); return true; }
    if (user.pin_locked_until && Date.parse(user.pin_locked_until) > now) { await svc.reply("⏳ Too many wrong IT Admin passcodes. Please wait 30 minutes.", noKeyboard); return true; }
    await svc.save({ state: "await_admin_pin", state_data: {} });
    await svc.reply("🔐 Send your <b>IT Admin passcode</b> in your next message. I will try to delete that message for privacy. Never include it in a command.", noKeyboard);
    return true;
  }
  if (!authorized) { await lock("🔒 Admin access is locked or expired. Send /admin and enter your IT Admin passcode."); return true; }
  const base = { session: state.session };
  if (command === "/cancel" || text === "❌ Cancel") { await svc.save({ state: "admin_menu", state_data: base }); await svc.reply("Cancelled. " + menuText, keyboard); return true; }

  if (command === "/confirm" || text === "✅ Confirm") {
    const pending = state.pending;
    if (!pending || !await verifyBotToken(secret, pending.approval, pending.action, pending.target, CONFIRM_MS, now)) {
      await svc.save({ state: "admin_menu", state_data: base });
      await svc.reply("This confirmation has expired. Select the action again.", keyboard);
      return true;
    }
    // Compare-and-set consumes this exact pending action before any side effect.
    if (!await svc.claim(user.state_data, base)) { await svc.reply("This action was already handled. Select an action again.", keyboard); return true; }
    try {
      if (pending.action === "reset") {
        const pin = await svc.resetPin(pending.target);
        // Bypass send(), which intentionally logs ordinary outgoing messages.
        await svc.privateReply(`🔑 Passcode reset for <code>${escapeHtml(pending.target)}</code>.\nNew login/result passcode: <tg-spoiler>${pin}</tg-spoiler>\nShare privately with that student. This is NOT a room entry code.`);
        await svc.reply(`✅ Passcode reset for <code>${escapeHtml(pending.target)}</code>.`, keyboard);
      } else if (pending.action === "unbind") {
        await svc.unbind(pending.target);
        await svc.reply(`✅ Device binding cleared for <code>${escapeHtml(pending.target)}</code>. Their login passcode and exam answers are unchanged.`, keyboard);
      } else if (pending.action === "web" || pending.action === "revoke") {
        const rooms = await svc.roomCodes();
        const person = await svc.findPerson(pending.target);
        const result = await svc.webPermission(pending.target, pending.action === "revoke");
        await svc.save({ state: "admin_menu", state_data: { ...base, person: { id: pending.target, kind: "student" } } });
        const section = person ? `${person.grade}${person.section}`.toUpperCase() : "";
        const room = rooms.codes.find(r => r.section === section)?.code;
        await svc.privateReply(`🌐 <b>${escapeHtml(result.name)}</b> (<code>${escapeHtml(result.studentId)}</code>)\n${result.code ? `One-use web permission: <tg-spoiler>${result.code}</tg-spoiler>\nValid for 30 minutes; browser permission lasts 6 hours after use. Previous unused code is cancelled.` : "Web permission revoked, including existing browser permission."}\nSection ${escapeHtml(section)} room entry code: ${room ? `<tg-spoiler>${escapeHtml(room)}</tg-spoiler>` : "Not configured"}\nThese are NOT login passcodes. Room codes are shared by the section, not single-use.\nTo replace: /webcode ${escapeHtml(result.studentId)}\nTo revoke: /revokeweb ${escapeHtml(result.studentId)}`, { keyboard: [[{ text: "🔄 Generate New Code" }, { text: "🚫 Revoke Web Access" }], [{ text: "🔀 Rotate Room Code" }, { text: ADMIN_MENU.roomCodes }], ...keyboard.keyboard], resize_keyboard: true });
      } else if (pending.action === "room") {
        const rooms = await svc.rotateRoom(pending.target);
        await svc.privateReply(`🏫 New room entry codes:\n${rooms.codes.filter(r => pending.target === "all" || r.section === pending.target).map(r => `${escapeHtml(r.section)}: <tg-spoiler>${escapeHtml(r.code)}</tg-spoiler>`).join("\n")}\nOld codes no longer allow new exam starts. Existing attempts and login passcodes are unchanged.`, keyboard);
      } else if (pending.action === "edit") {
        const edit = parsePersonEdit(pending.target);
        await svc.editPerson(edit);
        await svc.reply(`✅ Saved ${escapeHtml(PERSON_FIELDS[edit.field].replace("✏️ Edit ", ""))} for <code>${escapeHtml(edit.id)}</code>. Send their ID to review the updated details.`, keyboard);
      } else {
        const result = await svc.broadcast(pending.target);
        await svc.reply(`📢 Announcement sent to ${result.sent} users; ${result.failed} failed.`, keyboard);
      }
    } catch { await svc.reply(pending.action === "edit" ? "The correction could not be completed. Look up the ID again to check its latest details before retrying." : "The action could not be completed or its reply was not delivered. A change may already have succeeded. Check the portal before retrying.", keyboard); }
    return true;
  }
  if (text === ADMIN_MENU.examStatus || command === "/adminstatus") {
    try { await svc.reply(await svc.status(), keyboard); }
    catch { await svc.reply("Could not load exam status. Please try again.", keyboard); }
    return true;
  }
  const web = text === "🔄 Generate New Code" || text === ADMIN_MENU.webCode || command === "/webcode";
  const revoke = command === "/revokeweb" || text === "🚫 Revoke Web Access";
  const rotate = command === "/rotateroom" || text === "🔀 Rotate Room Code";
  if (command === "/roomcodes" || text === ADMIN_MENU.roomCodes) {
    try {
      const rooms = await svc.roomCodes();
      await svc.privateReply(`🏫 <b>Room entry codes</b>\n${rooms.codes.map(r => `${escapeHtml(r.section)}: ${r.code ? `<tg-spoiler>${escapeHtml(r.code)}</tg-spoiler>` : "Not configured"}`).join("\n")}\nUsed only to START an exam, not to log in.\nChange one section: /rotateroom 12A\nChange all sections: /rotateroom all`, keyboard);
    } catch { await svc.reply("Could not load room codes. No codes were changed.", keyboard); }
    return true;
  }
  const selectedStudent = state.person?.kind === "student" ? state.person.id : "";
  if ((web || revoke || rotate) && !argument && !(selectedStudent && !rotate)) {
    await svc.save({ state: rotate ? "admin_room" : revoke ? "admin_revoke" : "admin_web", state_data: base });
    await svc.reply(rotate ? "Send the section (12A, 12B, 12C) or all. You must confirm before its room code changes." : "Send the Student ID. You must confirm before generating or revoking their web permission.", cancelKeyboard);
    return true;
  }
  const codeAction = web ? "web" : revoke ? "revoke" : rotate ? "room" : user.state === "admin_web" ? "web" : user.state === "admin_revoke" ? "revoke" : user.state === "admin_room" ? "room" : null;
  if (codeAction && (!text.startsWith("/") || web || revoke || rotate)) {
    const target = (web || revoke || rotate ? argument || selectedStudent : text).trim().toUpperCase();
    try {
      let preview: string;
      let approvedTarget = target;
      if (codeAction === "room") {
        approvedTarget = target === "ALL" ? "all" : target;
        const rooms = await svc.roomCodes();
        if (approvedTarget !== "all" && !rooms.codes.some(r => r.section === approvedTarget)) throw new Error("Unknown section. Send 12A, 12B, 12C or all.");
        preview = `Replace room entry code for ${escapeHtml(approvedTarget)}? The old code stops working for NEW exam starts for everyone in the section. Existing attempts are unchanged.`;
      } else {
        if (!/^BH-12[ABC]-\d{2,3}$/.test(target)) throw new Error("Send a valid Student ID, for example BH-12A-01.");
        const student = await svc.findStudent(target);
        if (!student) throw new Error("Registered student not found.");
        preview = `${codeAction === "web" ? "Generate a new one-use web permission (30 minutes), replacing any previous unused code" : "Revoke unused code AND current browser permission"} for ${escapeHtml(student.full_name)} (<code>${escapeHtml(target)}</code>)? Login passcode, marks and answers stay unchanged.`;
      }
      const approval = await issueBotToken(secret, codeAction, approvedTarget, CONFIRM_MS, now);
      await svc.save({ state: "admin_confirm", state_data: { ...base, pending: { action: codeAction, target: approvedTarget, approval } } });
      await svc.reply(preview + "\nConfirm within 2 minutes, or cancel.", confirmKeyboard);
    } catch (error) { await svc.reply(error instanceof Error ? escapeHtml(error.message) : "Could not prepare code action. No changes were made.", cancelKeyboard); }
    return true;
  }
  const lookup = text === ADMIN_MENU.person || command === "/person";
  if (lookup && !argument) {
    await svc.save({ state: "admin_lookup", state_data: base });
    await svc.reply("Send a Student ID (BH-12A-01) or Teacher ID (T-NAT-01).", cancelKeyboard);
    return true;
  }
  const directId = !text.startsWith("/") && isPersonId(text.trim()) && ["admin_menu", "admin_lookup", "admin_person"].includes(user.state);
  if (lookup || directId || user.state === "admin_lookup" && !text.startsWith("/")) {
    const id = (lookup ? argument : text).trim().toUpperCase();
    if (!isPersonId(id)) { await svc.reply("Check the ID: use BH-12A-01 for a student or T-NAT-01 for a teacher.", cancelKeyboard); return true; }
    try {
      const person = await svc.findPerson(id);
      if (!person) { await svc.save({ state: "admin_lookup", state_data: base }); await svc.reply("No student or teacher has that ID. Check it and try again.", cancelKeyboard); return true; }
      await svc.save({ state: "admin_person", state_data: { ...base, person: { id, kind: person.kind } } });
      const fields = Object.entries(PERSON_FIELDS).filter(([field]) => person.kind === "teacher" || field !== "subjects");
      await svc.reply(personText(person), { keyboard: [...fields.map(([, label]) => [{ text: label }]), ...(person.kind === "student" ? [[{ text: ADMIN_MENU.webCode }, { text: "🚫 Revoke Web Access" }]] : []), [{ text: "❌ Cancel" }, { text: ADMIN_MENU.exit }]], resize_keyboard: true });
    } catch { await svc.reply("Could not load details. Try again; no changes were made.", keyboard); }
    return true;
  }
  const chosenField = (Object.entries(PERSON_FIELDS).find(([, label]) => label === text)?.[0]) as PersonField | undefined;
  if (chosenField && state.person) {
    if (chosenField === "subjects" && state.person.kind !== "teacher") { await svc.reply("Only teachers have assigned subjects.", cancelKeyboard); return true; }
    await svc.save({ state: "admin_edit", state_data: { ...base, person: { ...state.person, field: chosenField } } });
    const options = chosenField === "gender" ? ["Male", "Female"] : chosenField === "stream" ? ["Natural Science", "Social Science", ...(state.person.kind === "teacher" ? ["Both"] : [])] : chosenField === "section" && state.person.kind === "student" ? ["A", "B", "C"] : [];
    await svc.reply(`Send the corrected ${chosenField === "full_name" ? "name" : chosenField}${chosenField === "subjects" ? " separated by commas (for example Mathematics, SAT)" : ""}. You will preview and confirm before saving.`, { keyboard: [...options.map(value => [{ text: value }]), ...cancelKeyboard.keyboard], resize_keyboard: true });
    return true;
  }
  if (user.state === "admin_edit" && state.person?.field && !text.startsWith("/")) {
    try {
      const { id, kind, field } = state.person;
      const value = editValue(kind, field, text);
      const current = await svc.findPerson(id);
      if (!current || current.kind !== kind) throw new Error("Person not found. Cancel and look up the ID again.");
      const edit: PersonEdit = { id, kind, field, before: current[field], value };
      if (JSON.stringify(edit.before) === JSON.stringify(value)) { await svc.reply("This detail is already set to that value. Send a different value or cancel.", cancelKeyboard); return true; }
      const target = JSON.stringify(edit);
      const approval = await issueBotToken(secret, "edit", target, CONFIRM_MS, now);
      await svc.save({ state: "admin_confirm", state_data: { ...base, pending: { action: "edit", target, approval } } });
      await svc.reply(`✏️ <b>Confirm correction</b>\n${escapeHtml(current.full_name)} (<code>${escapeHtml(id)}</code>)\n${escapeHtml(PERSON_FIELDS[field])}\nFrom: ${escapeHtml(displayValue(edit.before))}\nTo: ${escapeHtml(displayValue(value))}\n\nMarks, answers, IDs and passcodes are unchanged. Confirm within 2 minutes, or cancel.`, confirmKeyboard);
    } catch (error) { await svc.reply(error instanceof Error ? escapeHtml(error.message) : "Could not preview the correction. No changes were made.", cancelKeyboard); }
    return true;
  }
  const reset = command === "/reset" || text === ADMIN_MENU.resetPin;
  const unbind = command === "/unbind" || text === ADMIN_MENU.unbind;
  const broadcast = command === "/broadcast" || text === ADMIN_MENU.broadcast;
  if ((reset || unbind || broadcast) && !argument) {
    await svc.save({ state: broadcast ? "admin_broadcast" : reset ? "admin_reset" : "admin_unbind", state_data: base });
    await svc.reply(broadcast ? "Send the announcement text for <b>all Telegram users</b>. You will preview and confirm before sending." : "Send the student's exact ID (for example BH-12A-01). You will confirm their name before changing anything.", cancelKeyboard);
    return true;
  }
  const action = reset ? "reset" : unbind ? "unbind" : broadcast ? "broadcast" : user.state === "admin_reset" ? "reset" : user.state === "admin_unbind" ? "unbind" : user.state === "admin_broadcast" ? "broadcast" : null;
  if (!action || (text.startsWith("/") && !reset && !unbind && !broadcast)) { await svc.reply(menuText, keyboard); return true; }
  const input = reset || unbind || broadcast ? argument : text;
  let target = input;
  let preview: string;
  if (action === "broadcast") {
    if (!target || target.length > 3500) { await svc.reply("Announcements must contain 1–3500 characters.", cancelKeyboard); return true; }
    preview = `📢 Send to <b>all Telegram users</b>?\n\n${escapeHtml(target)}`;
  } else {
    target = target.trim().toUpperCase();
    if (!/^BH-12[ABC]-\d{2,3}$/.test(target)) { await svc.reply("Send an exact Student ID, for example BH-12A-01.", cancelKeyboard); return true; }
    const student = await svc.findStudent(target);
    if (!student) { await svc.reply("No registered student has that ID. Please check it.", cancelKeyboard); return true; }
    preview = `${action === "reset" ? "🔑 Reset login/result passcode" : "📱 Clear device binding"} for <b>${escapeHtml(student.full_name)}</b> (<code>${escapeHtml(target)}</code>)?\n\nThis does not change marks or exam answers.`;
  }
  const approval = await issueBotToken(secret, action, target, CONFIRM_MS, now);
  await svc.save({ state: "admin_confirm", state_data: { ...base, pending: { action, target, approval } } });
  await svc.reply(preview + "\n\nConfirm within 2 minutes, or cancel.", confirmKeyboard);
  return true;
}
