import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ReceivedPush = { path: string; headers: IncomingHttpHeaders; body: Buffer };

function runOpenSsl(args: string[]) {
  try {
    execFileSync("openssl", args, { stdio: "ignore" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    // Git for Windows ships OpenSSL outside the usual PowerShell search path.
    const gitOpenSsl = process.platform === "win32" && process.env.ProgramFiles
      ? join(process.env.ProgramFiles, "Git", "usr", "bin", "openssl.exe")
      : null;
    if (!gitOpenSsl || !existsSync(gitOpenSsl)) {
      throw new Error("OpenSSL is required for the local push tests. See README.md.", { cause: error });
    }
    execFileSync(gitOpenSsl, args, { stdio: "ignore" });
  }
}

/** Self-signed certificate for 127.0.0.1 (web-push only speaks HTTPS). */
export function createCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "push-cert-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  try {
    runOpenSsl([
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
      "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1",
    ]);
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(key, { force: true });
    rmSync(cert, { force: true });
    rmdirSync(dir);
  }
}

/**
 * Stands in for a browser push service (FCM, Apple, …): records every
 * notification and answers with `status`.
 */
export async function startFakePushService(status = 201, body = "") {
  const received: ReceivedPush[] = [];
  const server = createServer(createCertificate(), (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks) });
      response.writeHead(status).end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `https://127.0.0.1:${port}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
