import { useRef, useState, type RefObject } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Download } from "lucide-react";
import { Btn } from "@/components/Shell";
import { MathText, GivenSheet } from "@/components/MathText";
import { downloadPaperPdf } from "@/lib/paper-pdf";
import { staffPaperPdf } from "@/lib/paper-export.functions";

type PaperData = Awaited<ReturnType<typeof staffPaperPdf>>;

/** Downloads a clean printable PDF of one question bank (questions and choices, no answers). */
export function PaperPdfButton({ bankId, role, passcode, teacherId, compact = false }: { bankId: string; role: "director" | "teacher"; passcode: string; teacherId?: string; compact?: boolean }) {
  const load = useServerFn(staffPaperPdf);
  const ref = useRef<HTMLDivElement>(null);
  const [paper, setPaper] = useState<PaperData | null>(null);
  const [state, setState] = useState<"idle" | "making" | "error">("idle");
  const [progress, setProgress] = useState({ status: "", percent: 0 });
  const make = async () => {
    if (state === "making") return;
    setState("making");
    setProgress({ status: "Loading exam paper (0%)…", percent: 0 });
    try {
      const p = await load({ data: { role, passcode, bankId, ...(teacherId ? { teacherId } : {}) } });
      setPaper(p);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!ref.current) throw new Error("Printable paper is unavailable.");
      await downloadPaperPdf(ref.current, `${p.title.replace(/[^\w\- ]+/g, "").trim() || "exam"} - ${p.subject}.pdf`, (status, percent) => setProgress({ status, percent }));
      setState("idle");
    } catch { setState("error"); }
    finally { setPaper(null); }
  };
  return <>
    <Btn variant="ghost" className={compact ? "relative h-9 w-9 shrink-0 p-0! transition-colors hover:border-primary/50 hover:text-primary" : "px-3"} disabled={state === "making"} onClick={() => void make()} title={state === "making" ? progress.status : state === "error" ? "Could not make the PDF — try again" : "Download Exam PDF"} aria-label="Download Exam PDF" aria-busy={state === "making"}>
      {state === "making" ? <span className="relative flex h-7 w-7 items-center justify-center" role="progressbar" aria-label="PDF generation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
        <svg viewBox="0 0 32 32" className="absolute inset-0 h-7 w-7 -rotate-90" aria-hidden="true"><circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2" className="text-border" /><circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="81.68" strokeDashoffset={81.68 * (1 - progress.percent / 100)} className={progress.percent === 0 ? "origin-center animate-spin motion-reduce:animate-none" : "transition-all motion-reduce:transition-none"} style={progress.percent === 0 ? { strokeDasharray: "20 62" } : undefined} /></svg>
        <span className="text-[8px] font-bold tabular-nums">{progress.percent}%</span>
      </span> : <Download className={`h-4 w-4 shrink-0 ${state === "error" ? "text-destructive" : ""}`} />}{!compact && <span>{state === "making" ? `${progress.percent}%` : "Exam PDF"}</span>}
    </Btn>
    <span role="status" className="sr-only">{state === "making" ? progress.status : state === "error" ? "Could not make the PDF. Please try again." : ""}</span>
    {paper && <PrintableExam data={paper} refEl={ref} />}
  </>;
}

function PrintableExam({ data, refEl }: { data: PaperData; refEl: RefObject<HTMLDivElement | null> }) {
  const marks = data.questions.reduce((s, q) => s + q.marks, 0);
  let lastPassage: string | null = null;
  return (
    <div ref={refEl} aria-hidden style={{ position: "fixed", left: -10000, top: 0, width: 760, background: "#ffffff", color: "#111827", padding: 8, fontSize: 14, lineHeight: 1.45 }}>
      <div data-pdf-block style={{ padding: "8px 4px 12px", borderBottom: "2px solid #1e3a8a", display: "flex", gap: 14, alignItems: "center" }}>
        <img src="/school-logo.jpg" alt="" style={{ width: 64, height: 64, objectFit: "contain" }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: "#1e3a8a" }}>Burka Harbu Special Secondary School</div>
          <div style={{ fontWeight: 600 }}>{data.title} · {data.subject}</div>
          <div style={{ color: "#4b5563" }}>{data.stream ? `${data.stream} · ` : ""}{data.questions.length} questions · {marks} marks</div>
        </div>
      </div>
      <div data-pdf-block style={{ padding: "8px 4px", color: "#4b5563", fontSize: 13 }}>Name: ____________________________ &nbsp; ID: ______________ &nbsp; Section: ______</div>
      {data.given && <div data-pdf-block style={{ padding: 8, margin: "4px 0", border: "1px solid #cbd5e1", borderRadius: 6 }}><div style={{ fontWeight: 700, marginBottom: 4 }}>Given</div><GivenSheet text={data.given} /></div>}
      {data.questions.map((q, i) => {
        const showPassage = !!q.passage && q.passage !== lastPassage; lastPassage = q.passage;
        return (
          <div key={q.id} data-pdf-block style={{ padding: "10px 4px", borderBottom: "1px solid #e5e7eb" }}>
            {showPassage && <div style={{ marginBottom: 8, padding: 8, background: "#f3f4f6", borderRadius: 6 }}><MathText text={q.passage ?? ""} /></div>}
            {q.figureUrl && <img src={q.figureUrl} alt="" style={{ maxHeight: 260, maxWidth: "100%", marginBottom: 6 }} />}
            <div style={{ display: "flex", gap: 6 }}><b>{i + 1}.</b><div style={{ flex: 1 }}><MathText text={q.text} /></div><span style={{ fontSize: 12, color: "#4b5563" }}>({q.marks} mark{q.marks === 1 ? "" : "s"})</span></div>
            <div style={{ marginTop: 4, paddingLeft: 18 }}>{q.options.map((o, j) => <div key={j} style={{ padding: "2px 6px" }}><b>{"ABCD"[j]}.</b> <MathText text={o} /></div>)}</div>
          </div>
        );
      })}
    </div>
  );
}
