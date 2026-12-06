import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

export interface ProcessRequest {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  /** Receives output as it arrives. It can contain anything the tool prints. */
  readonly onOutput?: ((text: string) => void) | undefined;
}

export interface ProcessResult {
  /** Undefined when the process was stopped or could not start. */
  readonly exitCode?: number;
  readonly problem?: "timeout" | "not-started";
  readonly stdout: string;
}

export type ProcessRunner = (request: ProcessRequest) => Promise<ProcessResult>;

const MAX_CAPTURED = 50_000_000;

/** Runs a program directly, without a shell. Aborting or a timeout ends it and everything it started. */
export const runProcess: ProcessRunner = ({ executable, args, cwd, timeoutMs, signal, onOutput }) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, args, {
      cwd,
      env: createEnvironment(executable, process.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // Makes it a process group, which can be ended together.
      detached: process.platform !== "win32",
    });
    const captured: string[] = [];
    let size = 0;
    let problem: ProcessResult["problem"];
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      size += text.length;
      if (size <= MAX_CAPTURED) {
        captured.push(text);
      }
      onOutput?.(text);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => onOutput?.(text));

    const abort = (): void => endTree(child);
    const timer = setTimeout(() => {
      problem = "timeout";
      endTree(child);
    }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    child.on("error", () => {
      finish();
      resolve({ problem: "not-started", stdout: "" });
    });
    child.on("close", (code) => {
      finish();
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error("Stopped."));
        return;
      }
      resolve({
        ...(code === null || problem ? {} : { exitCode: code }),
        ...(problem ? { problem } : {}),
        stdout: size <= MAX_CAPTURED ? captured.join("") : "",
      });
    });
  });

/**
 * The user's environment, with the chosen Node.js first on PATH and package
 * managers set to offline, so they report a missing package instead of fetching it.
 */
export function createEnvironment(
  executable: string,
  base: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  let searchPath = "";
  for (const [name, value] of Object.entries(base)) {
    if (name.toUpperCase() === "PATH") {
      searchPath = value ?? "";
    } else if (!/^(?:NODE_OPTIONS|NODE_PATH|NODE_TEST_CONTEXT|ELECTRON_.*|VSCODE_.*)$/i.test(name)) {
      // The dropped ones could load extra code, come from VS Code itself, or make the test runner of
      // Node.js think it runs inside another one, so that it skips the tests.
      env[name] = value;
    }
  }
  return {
    ...env,
    PATH: [path.dirname(executable), searchPath].filter(Boolean).join(path.delimiter),
    CI: "true",
    COREPACK_ENABLE_NETWORK: "0",
    NO_UPDATE_NOTIFIER: "1",
    YARN_ENABLE_NETWORK: "0",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_logs_max: "0",
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    npm_config_yes: "false",
  };
}

function endTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32") {
    const tool = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    spawn(tool, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () =>
      child.kill(),
    );
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone, or the process could not become its leader.
    child.kill("SIGKILL");
  }
}
