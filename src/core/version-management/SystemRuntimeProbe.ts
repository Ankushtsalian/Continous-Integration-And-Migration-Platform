import { execFile } from "node:child_process";
import { readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { LocalRuntime, LocalRuntimeReport } from "../../models/localRuntime";
import { errorCode } from "../../utils/guards";
import type { LocalRuntimeProbe } from "../contracts";
import { isWithin } from "../workspace/WorkspaceReader";
import { compareVersions, parseNodeVersion } from "./nodeVersionParser";

const execFileAsync = promisify(execFile);

export interface ProbeEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** Runs `<executable> --version` and returns its output. */
  readonly runVersion: (executable: string, signal?: AbortSignal) => Promise<string>;
}

export function systemProbeEnvironment(): ProbeEnvironment {
  const home = os.homedir();
  return {
    env: process.env,
    home,
    platform: process.platform,
    runVersion: async (executable, signal) => {
      // NODE_OPTIONS could make Node.js load extra code.
      const { NODE_OPTIONS: _ignored, ...env } = process.env;
      const { stdout } = await execFileAsync(executable, ["--version"], {
        cwd: home,
        env,
        timeout: 5_000,
        maxBuffer: 4_096,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      });
      return stdout;
    },
  };
}

/**
 * Finds installed Node.js runtimes. Version-manager installs are identified from
 * directory names alone. Only the PATH executable is run, and only when it is not
 * in the workspace, on a network share, or a shim that could download a runtime.
 */
export class SystemRuntimeProbe implements LocalRuntimeProbe {
  public constructor(private readonly system: ProbeEnvironment = systemProbeEnvironment()) {}

  public async probe(workspaceRoot: string, signal?: AbortSignal): Promise<LocalRuntimeReport> {
    const warnings: string[] = [];
    const onPath = await this.findOnPath(workspaceRoot, warnings, signal);
    const managed = (await Promise.all(this.managedLocations().map((location) => listManagedRuntimes(location, warnings)))).flat();
    managed.sort((left, right) => compareVersions(right.version, left.version));

    const seen = new Set<string>();
    const runtimes = [...(onPath ? [onPath] : []), ...managed].filter((runtime) => {
      const isNew = !seen.has(runtime.executable);
      seen.add(runtime.executable);
      return isNew;
    });
    return { runtimes, warnings };
  }

  private async findOnPath(
    workspaceRoot: string,
    warnings: string[],
    signal?: AbortSignal,
  ): Promise<LocalRuntime | undefined> {
    const isWindows = this.system.platform === "win32";
    const directories = (this.system.env.PATH ?? "")
      .split(isWindows ? ";" : ":")
      .map((directory) => directory.replace(/^"|"$/g, ""))
      // Relative entries depend on the current folder; UNC entries would use the network.
      .filter((directory) => path.isAbsolute(directory) && !/^[\\/]{2}/.test(directory));

    for (const directory of directories) {
      signal?.throwIfAborted();
      const candidate = path.join(directory, isWindows ? "node.exe" : "node");
      const executable = await resolveFile(candidate);
      if (executable === undefined) {
        continue;
      }
      if ([candidate, executable].some((file) => isWithin(workspaceRoot, file))) {
        warnings.push("A Node.js executable inside the workspace is on PATH. It was not run.");
        continue;
      }
      if ([candidate, executable].some(isShim)) {
        warnings.push("PATH uses a version-manager shim for Node.js. It was not run because shims can download runtimes.");
        continue;
      }
      try {
        const version = parseNodeVersion(await this.system.runVersion(executable, signal));
        if (version?.precision === "patch") {
          return { version, origin: "PATH", executable };
        }
        warnings.push("The Node.js executable on PATH did not report a stable release version.");
      } catch (error) {
        signal?.throwIfAborted();
        warnings.push(`The Node.js executable on PATH could not be run (${errorCode(error)}).`);
      }
      return undefined; // Later entries are not what `node` means on this machine.
    }
    return undefined;
  }

  private managedLocations(): ManagedLocation[] {
    const { env, home, platform } = this.system;
    const binary = platform === "win32" ? ["node.exe"] : ["bin", "node"];
    const local = env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const roaming = env.APPDATA ?? path.join(home, "AppData", "Roaming");
    const data = env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
    const fnm = (root: string): ManagedLocation => ({
      origin: "fnm",
      directory: path.join(root, "node-versions"),
      binary: ["installation", ...binary],
    });

    const locations: ManagedLocation[] =
      platform === "win32"
        ? [
            { origin: "nvm-windows", directory: env.NVM_HOME ?? path.join(roaming, "nvm"), binary },
            {
              origin: "Volta",
              directory: path.join(env.VOLTA_HOME ?? path.join(local, "Volta"), "tools", "image", "node"),
              binary,
            },
            fnm(env.FNM_DIR ?? path.join(roaming, "fnm")),
          ]
        : [
            { origin: "nvm", directory: path.join(env.NVM_DIR ?? path.join(home, ".nvm"), "versions", "node"), binary },
            {
              origin: "Volta",
              directory: path.join(env.VOLTA_HOME ?? path.join(home, ".volta"), "tools", "image", "node"),
              binary,
            },
            fnm(env.FNM_DIR ?? path.join(data, "fnm")),
            fnm(path.join(home, "Library", "Application Support", "fnm")),
            {
              origin: "asdf",
              directory: path.join(env.ASDF_DATA_DIR ?? path.join(home, ".asdf"), "installs", "nodejs"),
              binary,
            },
            {
              origin: "mise",
              directory: path.join(env.MISE_DATA_DIR ?? path.join(data, "mise"), "installs", "node"),
              binary,
            },
          ];
    return locations.filter(
      ({ directory }) => path.isAbsolute(directory) && !(platform === "win32" && /^[\\/]{2}/.test(directory)),
    );
  }
}

interface ManagedLocation {
  readonly origin: string;
  readonly directory: string;
  readonly binary: readonly string[];
}

async function listManagedRuntimes(location: ManagedLocation, warnings: string[]): Promise<LocalRuntime[]> {
  let names: string[];
  try {
    names = await readdir(location.directory);
  } catch (error) {
    // ENOENT means this version manager is not installed, which is the normal case.
    if (errorCode(error) !== "ENOENT") {
      warnings.push(`Runtimes installed by ${location.origin} could not be listed (${errorCode(error)}).`);
    }
    return [];
  }
  const runtimes = await Promise.all(
    names.map(async (name): Promise<LocalRuntime[]> => {
      const version = parseNodeVersion(name);
      if (version?.precision !== "patch") {
        return [];
      }
      const executable = await resolveFile(path.join(location.directory, name, ...location.binary));
      return executable === undefined ? [] : [{ version, origin: location.origin, executable }];
    }),
  );
  return runtimes.flat();
}

/** Resolves links; undefined when there is no such file. */
async function resolveFile(candidate: string): Promise<string | undefined> {
  try {
    return (await stat(candidate)).isFile() ? await realpath(candidate) : undefined;
  } catch {
    return undefined;
  }
}

function isShim(file: string): boolean {
  const segments = file.toLowerCase().split(/[\\/]/);
  const name = segments.at(-1) ?? "";
  // Volta's own installed runtimes live under tools/image and are real executables.
  const isVoltaImage = segments.includes("tools") && segments.includes("image");
  return (
    segments.includes("shims") ||
    !/^node(?:js)?(?:-?\d+)?(?:\.exe)?$/.test(name) ||
    (!isVoltaImage && segments.some((segment) => segment === "volta" || segment === ".volta"))
  );
}
