export type PdfProgress = (status: string, percent: number) => void;

/** Browser only: measure blocks, then capture whole A4 pages instead of individual questions. */
export async function downloadPaperPdf(root: HTMLElement, fileName: string, onProgress?: PdfProgress) {
  onProgress?.("Preparing document (0%)…", 0);
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("[data-pdf-block]"));
  if (!blocks.length) throw new Error("There is no printable content.");
  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import("jspdf"), import("html2canvas-pro")]);
  const margin = 12, usableW = 186, usableH = 273;
  const width = root.clientWidth || 760;
  const pageHeight = Math.floor(width * usableH / usableW);
  const gap = 3 * width / usableW;
  const stage = root.cloneNode(false) as HTMLElement;
  stage.removeAttribute("id");
  stage.setAttribute("aria-hidden", "true");
  stage.setAttribute("data-pdf-stage", "");
  Object.assign(stage.style, { position: "fixed", left: "-10000px", top: "0", width: `${width}px`, height: "auto", padding: "0", margin: "0", border: "0", boxSizing: "border-box", background: "#ffffff", overflow: "visible" });
  // Keep inherited typography even when the source has a styled parent.
  const styles = getComputedStyle(root);
  stage.style.fontFamily = styles.fontFamily;
  stage.style.fontSize = styles.fontSize;
  stage.style.lineHeight = styles.lineHeight;
  stage.style.color = styles.color;
  const wrappers = blocks.map((block) => {
    const wrapper = document.createElement("div");
    wrapper.style.display = "flow-root"; // Include each block's margins in its measured height.
    wrapper.append(block.cloneNode(true));
    stage.append(wrapper);
    return wrapper;
  });
  document.body.append(stage);
  const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  try {
    await Promise.all([
      document.fonts?.ready,
      ...Array.from(stage.querySelectorAll("img")).map(async (img) => {
        img.loading = "eager";
        await img.decode();
      }),
    ]);
    const heights = wrappers.map((wrapper) => Math.ceil(wrapper.getBoundingClientRect().height));
    const pages: HTMLElement[] = [];
    let page: HTMLElement | null = null, used = 0;
    const newPage = () => {
      const next = document.createElement("div");
      Object.assign(next.style, { width: `${width}px`, height: `${pageHeight}px`, overflow: "hidden", position: "relative", display: "flow-root", background: "#ffffff" });
      pages.push(next);
      return next;
    };
    wrappers.forEach((wrapper, index) => {
      const height = heights[index] ?? 0;
      if (height > pageHeight) {
        // Oversized passages get page-sized viewports: never allocate one huge canvas.
        page = null; used = 0;
        for (let offset = 0; offset < height; offset += pageHeight) {
          const slice = newPage();
          const content = wrapper.cloneNode(true) as HTMLElement;
          Object.assign(content.style, { position: "absolute", top: `${-offset}px`, width: "100%" });
          slice.append(content);
        }
        return;
      }
      if (!page || used + gap + height > pageHeight) { page = newPage(); used = 0; }
      if (used > 0) { wrapper.style.marginTop = `${gap}px`; used += gap; }
      page.append(wrapper);
      used += height;
    });
    stage.replaceChildren();
    const pdf = new jsPDF({ unit: "mm", format: "a4" });
    for (const [index, printable] of pages.entries()) {
      stage.replaceChildren(printable);
      onProgress?.(`Generating page ${index + 1} of ${pages.length} (${Math.round(index / pages.length * 85)}%)…`, Math.round(index / pages.length * 85));
      await paint();
      const canvas = await html2canvas(printable, { scale: 1.5, width, height: pageHeight, backgroundColor: "#ffffff", useCORS: true, logging: false });
      try {
        if (index > 0) pdf.addPage();
        pdf.addImage(canvas.toDataURL("image/jpeg", 0.88), "JPEG", margin, margin, usableW, pageHeight * usableW / width);
      } finally { canvas.width = 0; canvas.height = 0; }
      const percent = Math.round((index + 1) / pages.length * 85);
      onProgress?.(`Generated page ${index + 1} of ${pages.length} (${percent}%)…`, percent);
    }
    onProgress?.("Assembling document (90%)…", 90);
    await paint();
    onProgress?.("Saving PDF (100%)", 100);
    await paint();
    await pdf.save(fileName, { returnPromise: true });
  } finally { stage.remove(); }
}
