import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, FileDown, X } from 'lucide-react';
import { Button, toast } from './Common';
import { useLicense } from '../hooks/useLicense';

const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 12mm; }
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  body * { visibility: hidden !important; }
  #nx-print-area, #nx-print-area * { visibility: visible !important; }
  .nx-print-overlay { position: static !important; overflow: visible !important; background: none !important; display: block !important; padding: 0 !important; }
  .nx-print-sheet { position: absolute !important; left: 0; top: 0; width: 100% !important; max-width: none !important; margin: 0 !important; box-shadow: none !important; border: none !important; color: #000 !important; background: #fff !important; padding: 0 !important; }
  .nx-print-toolbar { display: none !important; }
}`;

// The sheet is always light (paper), whatever the app theme
const LIGHT = { '--text': '#111', '--text-2': '#444', '--text-3': '#666', '--border': '#d4d4d8', '--surface': '#fff', '--surface-2': '#f4f4f5', '--warning': '#b45309', '--danger': '#b91c1c', '--success': '#15803d', '--primary-text': '#4a3dba', '--primary-soft': '#eeecfd', colorScheme: 'light' };

const safeName = (s) => String(s || 'document').replace(/[\\/:*?"<>|]+/g, '').trim().replace(/\s+/g, '_');

/**
 * One preview for everything printable: the page is shown inside the app, with Print (OS print dialog),
 * Save as PDF (desktop app: save dialog; browser: print dialog) and Close (Esc too). The toolbar is not printed.
 * fileName: suggested PDF name without extension.
 */
export function PrintPreview({ isOpen, onClose, title, fileName, children }) {
  const [busy, setBusy] = useState(false);
  const { license, blocked, hasFeature } = useLicense();
  const canPdf = hasFeature('export_pdf');
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeRef.current?.(); } };
    document.addEventListener('keydown', onKey, true);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey, true); document.body.style.overflow = prev; };
  }, [isOpen]);

  if (!isOpen) return null;

  const savePdf = async () => {
    const desk = typeof window !== 'undefined' ? window.nexstaffDesktop : null;
    if (desk?.printToPdf) {
      setBusy(true);
      try {
        const r = await desk.printToPdf(`${safeName(fileName || title)}.pdf`);
        if (r?.ok) toast('PDF saved', 'success');
        else if (r?.error) toast(r.error, 'error');
      } catch (e) {
        toast(e?.message || 'Could not save the PDF.', 'error');
      } finally { setBusy(false); }
      return;
    }
    toast('In the print window choose "Save as PDF" as the printer.', 'info');
    window.print();
  };

  return createPortal(
    <div className="nx-print-overlay fixed inset-0 z-[80] flex flex-col overflow-y-auto bg-[var(--bg-page)]" role="dialog" aria-modal="true" aria-label={title}>
      <style>{PRINT_CSS}</style>
      <div className="nx-print-toolbar sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <h3 className="min-w-0 truncate text-base font-semibold text-[var(--text)]">{title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {canPdf && <Button icon={Printer} disabled={blocked} title={blocked ? license.message : undefined} onClick={() => window.print()}>Print</Button>}
          {canPdf && <Button variant="secondary" icon={FileDown} loading={busy} disabled={blocked} title={blocked ? license.message : undefined} onClick={savePdf}>Save as PDF</Button>}
          <Button variant="secondary" icon={X} onClick={onClose}>Close</Button>
        </div>
      </div>
      {blocked && <div role="alert" className="nx-print-toolbar border-b border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-2 text-sm font-semibold text-[var(--warning)]">{license.message} Machine code: <span className="font-mono">{license.machineCode}</span></div>}
      <div className="px-3 py-5 sm:px-6">
        <div id="nx-print-area" style={LIGHT} className="nx-print-sheet mx-auto w-full max-w-[820px] rounded-[var(--radius)] border border-[var(--border)] bg-white p-6 text-[#111] shadow-sm">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
