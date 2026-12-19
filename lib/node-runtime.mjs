// First Node.js 26 release with the fix for CVE-2026-143945.
export const minimumNodeVersion = "26.15.1";

/** @param {string} version */
export function isSupportedNodeVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  const [requiredMajor, requiredMinor, requiredPatch] = minimumNodeVersion.split(".").map(Number);
  return major === requiredMajor && (minor > requiredMinor || (minor === requiredMinor && patch >= requiredPatch));
}
