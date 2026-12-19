import { isSupportedNodeVersion, minimumNodeVersion } from "../lib/node-runtime.mjs";

const version = process.versions.node;
if (!isSupportedNodeVersion(version)) {
  console.error(`Node.js 26.x ab ${minimumNodeVersion} erforderlich (gefunden: ${version}).`);
  process.exitCode = 1;
} else {
  console.log(`Build mit Node.js ${version}`);
}
