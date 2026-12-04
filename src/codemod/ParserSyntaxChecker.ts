import type { SyntaxChecker } from "../core/contracts";
import { parseSource } from "./parser/sourceParser";

export class ParserSyntaxChecker implements SyntaxChecker {
  public async findError(file: string, text: string): Promise<{ readonly line: number } | undefined> {
    return /\.[cm]?[jt]sx?$/i.test(file) ? parseSource(file, text).syntaxError : undefined;
  }
}
