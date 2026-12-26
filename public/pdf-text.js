// Browser-side PDF text extraction for hospital bills and policy schedules.
// The PDF file itself never leaves the visitor's browser. Mozilla PDF.js is
// loaded lazily from a pinned CDN build only when a PDF is chosen, so the
// page and the agent runtime do not depend on it for ordinary visits.

const PDFJS_VERSION = "6.5.438";
const PDFJS_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;

// Group PDF.js text items into reading-order lines. Items on the same
// baseline (within a few points) form one line, sorted left to right, which
// keeps itemised bill table rows together: description, qty, rate, amount.
export function groupPdfTextItems(items) {
  const rows = [];
  for (const item of items || []) {
    const text = String(item?.str || "").trim();
    if (!text) continue;
    const x = Number(item.transform?.[4] || 0);
    const y = Number(item.transform?.[5] || 0);
    let row = rows.find((r) => Math.abs(r.y - y) <= 3);
    if (!row) {
      row = { y, cells: [] };
      rows.push(row);
    }
    row.cells.push({ x, text });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((row) => row.cells.sort((a, b) => a.x - b.x).map((c) => c.text).join("  "))
    .join("\n");
}

export async function extractPdfText(file) {
  const pdfjs = await import(PDFJS_URL);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  const data = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pages = [];
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    pages.push(groupPdfTextItems(content.items));
  }
  const text = pages.join("\n\n").trim();
  if (text.length < 40) {
    throw new Error("No readable text was found in this PDF. It may be a scanned image; paste the bill text or use a text PDF for now.");
  }
  return text;
}
