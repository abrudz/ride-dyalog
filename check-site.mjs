// Checks dist/ before it is published; exits non-zero on any problem. See src/site-check.mjs.
import { fileURLToPath } from "node:url";
import { checkSite } from "./src/site-check.mjs";

const problems = await checkSite(fileURLToPath(new URL("dist/", import.meta.url)));
for (const problem of problems) console.error(`check-site: ${problem}`);
if (problems.length) process.exitCode = 1;
else console.log("check-site: dist/ is complete and within GitHub Pages limits");
