import { z } from "zod";
import { SUBJECTS, TEACHER_ID_PATTERN } from "@/lib/admin-rules";
import { escapeHtml } from "@/lib/telegram-bot";

export const PERSON_FIELDS = {
  full_name: "✏️ Edit Name", grade: "✏️ Edit Grade", section: "✏️ Edit Section",
  stream: "✏️ Edit Stream", gender: "✏️ Edit Gender", batch: "✏️ Edit Batch", subjects: "✏️ Edit Subjects",
} as const;
export type PersonField = keyof typeof PERSON_FIELDS;
export type BotPerson = {
  id: string; kind: "student" | "teacher"; full_name: string; grade: string; section: string;
  stream: string; gender: string; batch: string; subjects: string[];
  registration?: "Not registered" | "Registered — face verified" | "Registered — face not verified";
};
export const isPersonId = (id: string) => /^BH-12[ABC]-\d{2,3}$/i.test(id) || TEACHER_ID_PATTERN.test(id);
export const editSchema = z.object({
  id: z.string().refine(isPersonId), kind: z.enum(["student", "teacher"]),
  field: z.enum(["full_name", "grade", "section", "stream", "gender", "batch", "subjects"]),
  before: z.union([z.string(), z.array(z.string())]), value: z.union([z.string(), z.array(z.string())]),
}).strict();
export type PersonEdit = z.infer<typeof editSchema>;

export function editValue(kind: BotPerson["kind"], field: PersonField, text: string): string | string[] {
  const v = text.trim().replace(/\s+/g, " ");
  if (field === "subjects") {
    if (kind !== "teacher") throw new Error("Only teachers have assigned subjects.");
    const subjects = v.split(",").map(s => SUBJECTS.find(subject => subject.toLowerCase() === s.trim().toLowerCase()));
    if (!subjects.length || subjects.some(s => !s) || new Set(subjects).size !== subjects.length) throw new Error(`Send subjects separated by commas: ${SUBJECTS.join(", ")}.`);
    return z.array(z.enum(SUBJECTS)).min(1).max(9).parse(subjects);
  }
  if (field === "gender") {
    const gender = /^(m|male)$/i.test(v) ? "M" : /^(f|female)$/i.test(v) ? "F" : v;
    if (gender !== "M" && gender !== "F") throw new Error("Choose Male or Female.");
    return gender;
  }
  if (field === "stream") {
    const stream = /^natural(?: science)?$/i.test(v) ? "Natural Science" : /^social(?: science)?$/i.test(v) ? "Social Science" : /^both$/i.test(v) ? "Both" : v;
    if (!["Natural Science", "Social Science", ...(kind === "teacher" ? ["Both"] : [])].includes(stream)) throw new Error("Choose Natural Science or Social Science" + (kind === "teacher" ? ", or Both." : "."));
    return stream;
  }
  const max = field === "full_name" ? 100 : field === "batch" ? 40 : field === "section" && kind === "student" ? 5 : 10;
  if (v.length < (field === "full_name" ? 3 : 1) || v.length > max) throw new Error(`Send ${field === "full_name" ? 3 : 1}–${max} characters.`);
  return field === "section" ? v.toUpperCase() : v;
}
export function parsePersonEdit(raw: string): PersonEdit {
  const edit = editSchema.parse(JSON.parse(raw));
  const normalized = editValue(edit.kind, edit.field, Array.isArray(edit.value) ? edit.value.join(", ") : edit.value);
  if (JSON.stringify(normalized) !== JSON.stringify(edit.value)) throw new Error("Invalid edit value.");
  return edit;
}
export const displayValue = (value: string | string[]) => Array.isArray(value) ? value.join(", ") : value || "—";
export function personText(p: BotPerson) {
  const lines = [
    `👤 <b>${p.kind === "teacher" ? "Teacher" : "Student"} Details</b>`,
    `ID: ${p.id}`, `Name: ${p.full_name}`, `Grade: ${p.grade}`, `Section: ${p.section || "—"}`,
    `Stream: ${p.stream}`, `Gender: ${p.gender === "M" ? "Male" : p.gender === "F" ? "Female" : p.gender || "—"}`, `Batch: ${p.batch}`,
    ...(p.kind === "teacher" ? [`Subjects: ${p.subjects.join(", ") || "—"}`] : [`Status: ${p.registration ?? "Not registered"}`]),
  ];
  return [lines[0], ...lines.slice(1).map(escapeHtml), "", "Choose a detail to correct, or send another ID. IDs, passcodes, photos, marks and exam answers are not changed."].join("\n");
}