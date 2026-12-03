/**
 * The host's control API: HTTP and JSON on a Unix socket in the app's home (host.sock), which
 * only this user can open (the folder and the socket are theirs alone). The app (window, tray,
 * Settings) is its only client.
 *
 *   GET   /status        the release, the address, each service's state, the last backup
 *   GET   /settings      what Settings shows (not the keys), with `updated_at`
 *   PATCH /settings      { updated_at, changes }: 409 if stale; restarts the services it touches
 *   GET   /backups       the backups in the backup folder, newest first
 *   POST  /backups       make one now
 *   POST  /restore       { file }: replace everything with a backup's
 *   POST  /reset-link    { email }: a password-reset link (a desktop has no email to send it)
 *   POST  /stop          stop the services and the host
 */
import { chmodSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";

export type Handler = (body: Record<string, unknown>) => Promise<unknown>;
export type Routes = Record<string, Handler>;

/** A refusal with its status: 404, 409, 422. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024) throw new Refusal(413, "a request is at most 64 KB");
  }
  return text ? JSON.parse(text) : {};
}

export function serveControl(socket: string, routes: Routes): Promise<() => void> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const handler = routes[`${req.method} ${req.url}`];
    if (!handler) return send(404, { detail: `no ${req.method} ${req.url}` });
    try {
      send(200, (await handler(await bodyOf(req))) ?? {});
    } catch (error) {
      const status = error instanceof Refusal ? error.status : 500;
      if (status === 500) console.error(error);
      send(status, { detail: error instanceof Error ? error.message : String(error) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      chmodSync(socket, 0o600);
      resolve(() => {
        server.close();
        rmSync(socket, { force: true });
      });
    });
  });
}

/** A call to the host: its answer, or an Error with the host's `detail` and `status`. */
export function call<T>(
  socket: string,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 10_000
): Promise<T> {
  const sent = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        method,
        path,
        // A DELETE's body goes unframed unless its length is said.
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(sent) },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          let value: { detail?: string } = {};
          try {
            value = text ? JSON.parse(text) : {};
          } catch {}
          if ((res.statusCode ?? 500) >= 400)
            reject(
              Object.assign(new Error(value.detail ?? `the host answered ${res.statusCode}`), {
                status: res.statusCode,
              })
            );
          else resolve(value as T);
        });
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("the host didn't answer")));
    req.on("error", reject);
    req.end(sent);
  });
}
