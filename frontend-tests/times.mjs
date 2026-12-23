// Times on the swap pages and in both bells (they showed UTC, 15 Dec). The API sends
// naive UTC ("2026-12-15T07:50:12"); the pages show Pakistan time, UTC+5,
// whatever the browser's own time zone is. Needs no backend.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

let failed = 0;
const check = (ok, what) => { console.log((ok ? "  ok   " : "  FAIL ") + what); if (!ok) failed++; };

const src = (f) => readFileSync(new URL("../frontend/js/" + f, import.meta.url), "utf8");
const layout = src("timetable/tt-layout.js");
const dom = new JSDOM("<!DOCTYPE html><body></body>", { runScripts: "outside-only" });
dom.window.eval(src("timetable/tt-config.js"));
dom.window.eval(layout);
const when = dom.window.TT.when;

console.log("1. TT.when shows Pakistan time");
for (const [input, want] of [
  ["2026-12-15T07:50:12", "2026-12-15 12:50"],          // the screenshot: sent at 12:50 in Islamabad
  ["2026-12-15T21:30:00.123456", "2026-12-16 02:30"],   // after 19:00 UTC it is the next day
  ["2026-12-15T07:50:00Z", "2026-12-15 12:50"],         // a time with its zone is read as it says
  ["2026-12-15T12:50:00+05:00", "2026-12-15 12:50"],
  [null, ""],
  ["", ""],
]) check(when(input) === want, JSON.stringify(input) + " -> " + JSON.stringify(when(input)));

console.log("2. The student bell uses the same function");
const fn = (s) => (s.match(/const PK_OFFSET_MS[\s\S]*?\n  };/) || [""])[0];
check(fn(layout) !== "" && fn(layout) === fn(src("bell.js")), "bell.js and tt-layout.js have the same when()");

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("all passed");
