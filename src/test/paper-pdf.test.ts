import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { downloadPaperPdf } from "@/lib/paper-pdf";

const mocks = vi.hoisted(() => ({ capture: vi.fn(), image: vi.fn(), addPage: vi.fn(), save: vi.fn() }));
vi.mock("html2canvas-pro", () => ({ default: mocks.capture }));
vi.mock("jspdf", () => ({ jsPDF: class {
  addImage = mocks.image;
  addPage = mocks.addPage;
  save = mocks.save;
} }));

function paper(heights: number[]) {
  const root = document.createElement("div");
  heights.forEach((height, i) => {
    const block = document.createElement("div");
    block.setAttribute("data-pdf-block", "");
    block.setAttribute("data-height", String(height));
    block.textContent = `Question ${i + 1}`;
    root.append(block);
  });
  document.body.append(root);
  return root;
}

describe("page-batched PDF downloads", () => {
  const captured: { text: string; height: number; top: string }[] = [];
  beforeEach(() => {
    vi.clearAllMocks(); captured.length = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = Number(this.firstElementChild?.getAttribute("data-height") ?? 0);
      return { height, width: 760, x: 0, y: 0, top: 0, bottom: height, left: 0, right: 760, toJSON: () => ({}) };
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
    mocks.capture.mockImplementation(async (element: HTMLElement) => {
      captured.push({ text: element.textContent ?? "", height: Number.parseFloat(element.style.height), top: (element.firstElementChild as HTMLElement | null)?.style.top ?? "" });
      return { width: 1140, height: 1672, toDataURL: vi.fn(() => "data:image/jpeg;base64,test") };
    });
    mocks.save.mockResolvedValue(undefined);
  });
  afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("batches 80 short questions into 8 page captures, preserving every question in order", async () => {
    const root = paper(Array(80).fill(90));
    await downloadPaperPdf(root, "paper.pdf");
    expect(mocks.capture).toHaveBeenCalledTimes(8);
    expect(mocks.addPage).toHaveBeenCalledTimes(7);
    expect(captured.map((p) => p.text).join("")).toBe(root.textContent);
    expect(mocks.capture.mock.calls.every(([, options]) => options.scale === 1.5 && options.height <= 1115)).toBe(true);
    expect(mocks.save).toHaveBeenCalledWith("paper.pdf", { returnPromise: true });
    expect(document.querySelector("[data-pdf-stage]")).toBeNull();
    expect(root.children).toHaveLength(80);
  });

  it("moves whole questions to the next page rather than clipping at a page boundary", async () => {
    await downloadPaperPdf(paper([600, 600, 100]), "boundary.pdf");
    expect(captured.map((p) => p.text)).toEqual(["Question 1", "Question 2Question 3"]);
  });

  it("captures oversized passages in bounded viewports and resumes following questions", async () => {
    await downloadPaperPdf(paper([90, 2500, 90]), "passage.pdf");
    expect(captured.map((p) => p.text)).toEqual(["Question 1", "Question 2", "Question 2", "Question 2", "Question 3"]);
    expect(captured.map((p) => p.top)).toEqual(["", "0px", "-1115px", "-2230px", ""]);
    expect(captured.every((p) => p.height === 1115)).toBe(true);
  });

  it("reports monotonic progress through page generation, assembly and saving", async () => {
    const progress = vi.fn();
    await downloadPaperPdf(paper([600, 600]), "progress.pdf", progress);
    const values = progress.mock.calls.map(([, percent]) => percent as number);
    expect(values[0]).toBe(0);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values).toContain(90);
    expect(values.at(-1)).toBe(100);
    expect(mocks.save.mock.invocationCallOrder[0]).toBeGreaterThan(progress.mock.invocationCallOrder.at(-1) ?? 0);
  });

  it("releases the staging content after a failed capture and permits a retry", async () => {
    const root = paper([90]);
    mocks.capture.mockRejectedValueOnce(new Error("Canvas failed"));
    await expect(downloadPaperPdf(root, "retry.pdf")).rejects.toThrow("Canvas failed");
    expect(document.querySelector("[data-pdf-stage]")).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
    await downloadPaperPdf(root, "retry.pdf");
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("never downloads a blank PDF for an empty source", async () => {
    await expect(downloadPaperPdf(paper([]), "empty.pdf")).rejects.toThrow("no printable content");
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});