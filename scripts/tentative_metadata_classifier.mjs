// visibility: non-public:private
// Run the viewer's exact existing classifiers over private build inputs.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const htmlPath = process.argv[2] || "index.html";
const html = readFileSync(htmlPath, "utf8");
const start = html.indexOf("const CIVIL_LAW_MOTION_RULES = [");
const end = html.indexOf("// ─── State ─", start);
if (start === -1 || end === -1) throw new Error("Viewer classifier source could not be located");
const source = html.substring(start, end);
const context = vm.createContext({ tentativeSummaryMeta: () => null });
vm.runInContext(source + "\nthis.classify = (row) => { const sp = splitRuling(row.ruling || '', row.department); return { outcome: classifyOutcome(sp.ruling), motion: classifyMotion(row.calendar_matter || ''), words: sp.ruling.trim() ? sp.ruling.trim().split(/\\s+/).length : 0, remote: Boolean(sp.courtcall || row.ruling_courtcall) }; };", context);
const rows = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(rows.map((row) => context.classify(row))));
