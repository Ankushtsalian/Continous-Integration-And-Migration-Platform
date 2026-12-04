import type { VersionDeclaration } from "../../models/versionEvidence";
import type { ParsedConfig } from "../parsedConfig";
import { childPath, parseYaml, scalar, visitRecords } from "../yaml";

/** `runtime: nodejs20.x` as used by Serverless Framework, AWS SAM and App Engine. */
export function parseDeploymentConfig(text: string): ParsedConfig {
  const declarations: VersionDeclaration[] = [];
  for (const document of parseYaml(text)) {
    visitRecords(document, (record, location) => {
      for (const key of ["runtime", "Runtime"]) {
        const major = /^nodejs(\d+)(?:\.x)?$/.exec(scalar(record[key]) ?? "")?.[1];
        if (major !== undefined) {
          declarations.push({
            source: "deployment",
            role: "declaration",
            location: childPath(location, key),
            values: [major],
          });
        }
      }
    });
  }
  return { declarations, notes: [] };
}
