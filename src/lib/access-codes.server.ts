import { generateRoomCodes, hashWebPermission, ROOM_SECTIONS } from "@/lib/room-rules";

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/** Caller must already be verified IT Admin (portal PIN or signed owner bot session). */
export async function readRoomCodes() {
  const sb = await admin();
  const { data: roster, error: rosterError } = await sb.from("school_roster").select("grade,section").eq("kind", "student");
  const { data: row, error } = await sb.from("exam_settings").select("room_codes").eq("id", 1).single();
  if (error || !row || rosterError) throw new Error("Could not load room codes.");
  const sections = [...new Set([...ROOM_SECTIONS, ...(roster ?? []).filter(r => r.section).map(r => `${r.grade}${r.section}`.toUpperCase())])].sort();
  return { codes: { ...((row.room_codes ?? {}) as Record<string, string>) }, sections, raw: row.room_codes };
}

export async function manageRoomCodes(regenerate?: string) {
  const { codes, sections, raw } = await readRoomCodes();
  if (regenerate && regenerate !== "all" && !sections.includes(regenerate)) throw new Error("Unknown section.");
  const targets = regenerate === "all" ? sections : regenerate ? [regenerate] : sections.filter(s => !codes[s]);
  if (targets.length) {
    let fresh: Record<string, string> | null = null;
    for (let i = 0; i < 100; i++) {
      const candidate = { ...codes, ...generateRoomCodes(targets) };
      if (targets.every(s => candidate[s] !== codes[s]) && new Set(Object.values(candidate)).size === Object.keys(candidate).length) { fresh = candidate; break; }
    }
    if (!fresh) throw new Error("Could not generate distinct new codes. Try again.");
    const sb = await admin();
    let query = sb.from("exam_settings").update({ room_codes: fresh, updated_at: new Date().toISOString() }).eq("id", 1);
    query = raw === null ? query.is("room_codes", null) : query.eq("room_codes", JSON.stringify(raw));
    const { data, error } = await query.select("id").maybeSingle();
    if (error || !data) throw new Error("Room codes changed elsewhere. Reload before trying again.");
    return { codes: sections.map(section => ({ section, code: fresh[section] ?? "" })) };
  }
  return { codes: sections.map(section => ({ section, code: codes[section] ?? "" })) };
}

export async function issueWebPermission(studentId: string, revoke = false) {
  const sb = await admin();
  const id = studentId.trim().toUpperCase();
  const { data: current, error: readError } = await sb.from("registered_students").select("web_permission_hash").eq("student_code", id).maybeSingle();
  if (readError || !current) throw new Error("Registered student not found.");
  let code = "", hash = "";
  if (!revoke) {
    do {
      code = String(100000 + ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 900000));
      hash = await hashWebPermission(id, code);
    } while (hash === current.web_permission_hash);
  }
  const expires = new Date(Date.now() + 30 * 60_000).toISOString();
  const patch = revoke ? { web_permission_hash: null, web_permission_expires_at: null, web_bypass_until: null }
    : { web_permission_hash: hash, web_permission_expires_at: expires };
  const { data: st, error } = await sb.from("registered_students").update(patch).eq("student_code", id).select("student_code,full_name").maybeSingle();
  if (error || !st) throw new Error("Permission could not be saved.");
  await sb.from("exam_events").insert({ kind: "web_permission", student_code: id, message: revoke ? "IT Admin revoked phone web access" : "IT Admin issued a one-use phone permission code", dismissed_at: new Date().toISOString() });
  return { studentId: id, name: st.full_name, code: revoke ? null : code, expires: revoke ? null : expires };
}
