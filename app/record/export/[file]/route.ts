// CSV downloads for /record and /cfo.
//   form-8283-support-<year>.csv   one line per donee for the tax year (Form 8283 Section A)
//   sb1383-<year>.csv              monthly pounds / frequency / food types per location and organization
//   donation-lines-<year>.csv      every item of every donation (CPA / audit detail)
//   donation-<id>.csv              one donation's lines
//   cfo-projection.csv             per-location annual projection
import { cfoForecast, cfoProjection, donationLinesCsv, form8283Annual, form8283Csv, sb1383Csv, sb1383Monthly, toCsv } from "@/lib/records";
import { donor, history, locations, records } from "@/lib/records-data";

export function generateStaticParams() {
  const years = [...new Set(records.map((r) => r.date.slice(0, 4)))];
  return [
    ...years.flatMap((y) => [`form-8283-support-${y}.csv`, `sb1383-${y}.csv`, `donation-lines-${y}.csv`]),
    ...records.map((r) => `donation-${r.id}.csv`),
    "cfo-projection.csv",
  ].map((file) => ({ file }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const csv = build(file);
  if (csv == null) return new Response("Not found", { status: 404 });
  const body = history.demo ? `# DEMO DATA - synthetic records - do not file\n${csv}` : csv;
  return new Response(body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file}"` },
  });
}

function build(file: string): string | null {
  let m: RegExpMatchArray | null;
  const inYear = (y: string) => records.filter((r) => r.date.startsWith(y));
  if ((m = file.match(/^form-8283-support-(\d{4})\.csv$/))) return form8283Csv(form8283Annual(records, Number(m[1])));
  if ((m = file.match(/^sb1383-(\d{4})\.csv$/))) return sb1383Csv(sb1383Monthly(inYear(m[1])));
  if ((m = file.match(/^donation-lines-(\d{4})\.csv$/))) return donationLinesCsv(inYear(m[1]));
  if ((m = file.match(/^donation-(.+)\.csv$/))) {
    const r = records.find((x) => x.id === m![1]);
    return r ? donationLinesCsv([r]) : null;
  }
  if (file === "cfo-projection.csv") {
    const p = cfoProjection(records, history, donor, locations);
    const f = cfoForecast(records, history, donor, locations);
    const fc = new Map(f.locations.map((l) => [l.locationId, l.range]));
    return toCsv(
      ["location", "donations", "pounds_period", "deduction_period", "run_rate_annual_deduction", "projected_annual_pounds", "forecast_12mo_p10", "forecast_12mo_p50", "forecast_12mo_p90"],
      [...p.locations.map((l) => [l.name, l.donations, l.pounds, l.periodDeduction, l.annualDeduction, l.annualPounds, fc.get(l.locationId)?.p10, fc.get(l.locationId)?.p50, fc.get(l.locationId)?.p90]),
        ["TOTAL", "", "", "", p.annualDeduction, p.annualPounds, f.total.p10, f.total.p50, f.total.p90]],
    );
  }
  return null;
}
