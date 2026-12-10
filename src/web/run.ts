import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import {
  defaultConfigDir,
  readRuntimeInfo,
  removeRuntimeInfo,
  writeRuntimeInfo,
} from './config-store.ts';
import { startWebServer, type RunningWebServer } from './server.ts';

const execFileAsync = promisify(execFile);

export interface WebRunIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface RunWebOptions {
  configDir?: string;
  onStarted?: (server: RunningWebServer) => void;
  checkAlive?: (port: number) => Promise<boolean>;
}

const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

async function openInBrowser(url: string): Promise<void> {
  if (process.platform === 'darwin') {
    await execFileAsync('open', [url]);
  } else if (process.platform === 'win32') {
    await execFileAsync('cmd', ['/c', 'start', '', url]);
  } else {
    await execFileAsync('xdg-open', [url]);
  }
}

async function isServerAlive(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return data.ok === true;
  } catch {
    return false;
  }
}

export async function runWebCommand(
  args: string[],
  io: WebRunIo,
  options: RunWebOptions = {},
): Promise<number> {
  let portArg: string | undefined;
  let noOpen: boolean;
  try {
    const parsed = parseArgs({
      args,
      options: {
        port: { type: 'string' },
        'no-open': { type: 'boolean' },
      },
      allowPositionals: true,
    });
    portArg = parsed.values.port;
    noOpen = parsed.values['no-open'] ?? false;
  } catch (error) {
    io.err(`${(error as Error).message}\n`);
    return EXIT.usage;
  }

  let requestedPort = 0;
  if (portArg !== undefined) {
    const n = Number(portArg);
    if (!Number.isInteger(n) || n < 0 || n > 65535) {
      io.err(`--port 必须是 0–65535 的整数，实际为 "${portArg}"\n`);
      return EXIT.usage;
    }
    requestedPort = n;
  }

  const configDir = options.configDir ?? defaultConfigDir();
  const checkAlive = options.checkAlive ?? isServerAlive;
  if (portArg === undefined) {
    const existing = await readRuntimeInfo(configDir);
    if (existing && (await checkAlive(existing.port))) {
      const existingUrl = `http://127.0.0.1:${String(existing.port)}`;
      io.out(`LISTENING ${existingUrl}\n`);
      if (!noOpen) await openInBrowser(existingUrl).catch(() => undefined);
      return EXIT.ok;
    }
  }

  let closedBySignal = false;
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((r) => {
    resolveDone = r;
  });

  const running = await startWebServer({
    port: requestedPort,
    configDir,
    onShutdown: () => {
      resolveDone();
    },
  });

  await writeRuntimeInfo(
    {
      pid: process.pid,
      port: running.port,
      startedAt: new Date().toISOString(),
    },
    configDir,
  );
  options.onStarted?.(running);

  io.out(`LISTENING ${running.url}\n`);
  if (!noOpen) {
    await openInBrowser(running.url).catch((err: unknown) => {
      io.err(`未能自动打开浏览器（请手动访问 ${running.url}）：${(err as Error).message}\n`);
    });
  }

  const shutdown = () => {
    if (closedBySignal) return;
    closedBySignal = true;
    void running.close().finally(() => {
      void removeRuntimeInfo(configDir).finally(() => {
        resolveDone();
      });
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await donePromise;
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  return EXIT.ok;
}
