import { FileImage, FileSpreadsheet, FileText } from "lucide-react";

/** PNG / PDF / CSV download icons for a company's settling report, each in its own colour. */
const formats = [
  { format: "png", Icon: FileImage, color: "#0891b2" },
  { format: "pdf", Icon: FileText, color: "#dc2626" },
  { format: "csv", Icon: FileSpreadsheet, color: "#16a34a" },
] as const;

export function CompanyReportLinks({ company }: { company: { id: string; name: string } }) {
  return <>{formats.map(({ format, Icon, color }) => {
    const label = `${company.name} Settling Report ${format.toUpperCase()}`;
    return <a key={format} href={`/api/companies/${company.id}/report?format=${format}`} download aria-label={label} title={label} style={{ backgroundColor: color }} className="inline-flex size-7 shrink-0 items-center justify-center rounded-[28%] text-white hover:brightness-110"><Icon className="size-3.5" strokeWidth={1.9} /></a>;
  })}</>;
}
