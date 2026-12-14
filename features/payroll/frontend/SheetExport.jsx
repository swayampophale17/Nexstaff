import React from 'react';
import { Printer } from 'lucide-react';
import { Modal, Button } from '../../../src/components/Common';
import { formatIndianCurrency } from '../../../src/utils/formatters';
import { buildXlsx, sheetTable } from './xlsx';
import { useLicense } from '../../../src/hooks/useLicense';

const PRINT_CSS = `
@media print {
  @page { size: A4 landscape; margin: 10mm; }
  body * { visibility: hidden !important; }
  #sheet-print, #sheet-print * { visibility: visible !important; }
  #sheet-print { position: absolute; left: 0; top: 0; width: 100%; color: #000 !important; background: #fff !important; }
  #sheet-print table { font-size: 10px; }
}`;

export function downloadXlsx(filename, rows, monthLabel) {
  const { head, body, foot } = sheetTable(rows);
  const bytes = buildXlsx(monthLabel.slice(0, 31), [head, ...body, foot]);
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Print-friendly month sheet; "Print / Save as PDF" uses the system print dialog (Save as PDF in Electron/Chrome). */
export function SheetModal({ isOpen, onClose, rows, monthLabel, companyName }) {
  const { head, body, foot } = sheetTable(rows, formatIndianCurrency);
  const { license, blocked, hasFeature } = useLicense();
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="xl"
      title={`Payroll sheet - ${monthLabel}`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {hasFeature('export_pdf') && <Button icon={Printer} disabled={blocked} title={blocked ? license.message : undefined} onClick={() => window.print()}>Print / Save as PDF</Button>}
        </>
      )}
    >
      {isOpen && (
        <div id="sheet-print" className="text-[var(--text)]">
          <style>{PRINT_CSS}</style>
          <div className="mb-3 text-center">
            <div className="text-lg font-semibold">{companyName}</div>
            <div className="text-[13px] text-[var(--text-2)]">Payroll sheet for {monthLabel}</div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px] tabular-nums">
              <thead>
                <tr>{head.map((h, i) => <th key={i} className="border border-[var(--border)] px-1.5 py-1 text-left font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {body.map((r, i) => (
                  <tr key={i}>{r.map((c, j) => <td key={j} className="border border-[var(--border)] px-1.5 py-1">{c}</td>)}</tr>
                ))}
                <tr className="font-semibold">{foot.map((c, j) => <td key={j} className="border border-[var(--border)] px-1.5 py-1">{c}</td>)}</tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
