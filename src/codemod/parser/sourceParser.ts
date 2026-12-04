import path from "node:path";
import ts from "typescript";

export interface ParsedSource {
  readonly sourceFile: ts.SourceFile;
  /** Resolves names inside this file. It has no type libraries and no other files. */
  readonly checker: ts.TypeChecker;
  readonly syntaxError?: { readonly line: number };
}

const OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.ESNext,
  moduleDetection: ts.ModuleDetectionKind.Auto,
  noLib: true,
  noResolve: true,
  target: ts.ScriptTarget.Latest,
  types: [],
};

/** Parses one file in memory. The compiler host has no access to the disk. */
export function parseSource(file: string, text: string): ParsedSource {
  // Only the extension matters. TypeScript normalizes paths, so a real name might not be found again.
  const name = `/source${path.extname(file).toLowerCase()}`;
  const sourceFile = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    fileExists: (candidate) => candidate === name,
    getCanonicalFileName: (candidate) => candidate,
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    getNewLine: () => "\n",
    getSourceFile: (candidate) => (candidate === name ? sourceFile : undefined),
    readFile: () => undefined,
    useCaseSensitiveFileNames: () => true,
    writeFile: () => undefined,
  };
  const program = ts.createProgram([name], OPTIONS, host);
  const [error] = program.getSyntacticDiagnostics(sourceFile);
  return {
    sourceFile,
    checker: program.getTypeChecker(),
    ...(error ? { syntaxError: { line: lineOf(sourceFile, error.start) } } : {}),
  };
}

export function lineOf(sourceFile: ts.SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}
