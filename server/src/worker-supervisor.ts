import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

export interface SupervisorOptions {
  command?: string;
  args?: string[];
  minBackoffMs?: number;
  maxBackoffMs?: number;
  stableResetMs?: number;
}

export function computeNextBackoffMs(
  attempt: number,
  minBackoffMs = 1_000,
  maxBackoffMs = 15_000,
): number {
  const exp = minBackoffMs * Math.pow(2, Math.max(0, attempt));
  return Math.min(exp, maxBackoffMs);
}

export function startWorkerSupervisor(options: SupervisorOptions = {}): {
  stop: () => void;
} {
  const ext = path.extname(__filename); // .ts under tsx, .js under node dist
  const defaultWorkerEntry = path.join(__dirname, `worker${ext}`);

  const command = options.command ?? process.execPath;
  const args =
    options.args ??
    (ext === '.ts'
      ? ['--import', 'tsx', defaultWorkerEntry]
      : [defaultWorkerEntry]);

  const minBackoffMs = options.minBackoffMs ?? 1_000;
  const maxBackoffMs = options.maxBackoffMs ?? 15_000;
  const stableResetMs = options.stableResetMs ?? 30_000;

  let child: ChildProcess | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let stopping = false;
  let consecutiveFailures = 0;

  const spawnWorker = () => {
    if (stopping) return;
    const startedAt = Date.now();
    console.log(`[supervisor] spawning worker: ${command} ${args.join(' ')}`);

    child = spawn(command, args, {
      stdio: 'inherit',
      env: process.env,
    });

    console.log(`[supervisor] worker started (pid ${child.pid ?? 'unknown'})`);

    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) {
        console.log('[supervisor] worker exited during supervisor shutdown.');
        return;
      }

      const ranMs = Date.now() - startedAt;
      if (ranMs >= stableResetMs) {
        consecutiveFailures = 0;
      }

      const delayMs = computeNextBackoffMs(
        consecutiveFailures,
        minBackoffMs,
        maxBackoffMs,
      );
      consecutiveFailures += 1;

      console.warn(
        `[supervisor] worker exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'}, uptime=${ranMs}ms). Restarting in ${delayMs}ms...`,
      );

      restartTimer = setTimeout(() => {
        restartTimer = null;
        spawnWorker();
      }, delayMs);
    });
  };

  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child && !child.killed) {
      console.log(`[supervisor] forwarding SIGTERM to worker (pid ${child.pid ?? 'unknown'})...`);
      child.kill('SIGTERM');
    }
  };

  spawnWorker();
  return { stop };
}

if (typeof require !== 'undefined' && require.main === module) {
  const supervisor = startWorkerSupervisor();
  const handleSignal = (sig: string) => {
    console.log(`[supervisor] ${sig} received - shutting down...`);
    supervisor.stop();
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}
