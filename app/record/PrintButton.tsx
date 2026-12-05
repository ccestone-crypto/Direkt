"use client";
/** Opens the browser's print dialog; choose "Save as PDF" to download the page as a PDF. */
export default function PrintButton({ label = "Download PDF" }: { label?: string }) {
  return (
    <button type="button" className="btn btn-primary no-print" onClick={() => window.print()}>
      {label}
    </button>
  );
}
