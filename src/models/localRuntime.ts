import type { NodeVersion } from "./nodeVersion";

export interface LocalRuntime {
  readonly version: NodeVersion;
  readonly origin: string;
  readonly executable: string;
}

export interface LocalRuntimeReport {
  readonly runtimes: readonly LocalRuntime[];
  readonly warnings: readonly string[];
}
