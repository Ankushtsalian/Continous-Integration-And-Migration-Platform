import type * as vscode from "vscode";
import type { Logger, LogLevel } from "../core/contracts";

export class OutputChannelLogger implements Logger {
  public constructor(private readonly channel: vscode.LogOutputChannel) {}

  public log(level: LogLevel, message: string, fields: Readonly<Record<string, string | number | boolean>> = {}): void {
    const details = Object.entries(fields).map(([key, value]) => `${key}=${value}`);
    this.channel[level]([message, ...details].join(" "));
  }
}
