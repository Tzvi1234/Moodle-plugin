// Merges function dumps (scripts/dump-functions.php) into src/moodle/catalog.json. Later dumps win.
// Usage: node scripts/build-catalog.mjs moodle-4.5.json moodle-5.2.json
import { readFileSync, writeFileSync } from "node:fs";
const out = {};
for (const f of process.argv.slice(2)) Object.assign(out, JSON.parse(readFileSync(f, "utf8")));
for (const v of Object.values(out)) if (Array.isArray(v.params)) v.params = {};
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(new URL("../src/moodle/catalog.json", import.meta.url), JSON.stringify(sorted) + "\n");
console.log(Object.keys(sorted).length, "functions");
