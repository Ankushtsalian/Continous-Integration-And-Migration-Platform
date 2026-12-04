import { asRecord } from "../../utils/guards";
import type { ParsedConfig } from "../parsedConfig";
import { parseYaml, scalar } from "../yaml";
import { expandVariables, imageDeclaration } from "./nodeImage";

export function parseCompose(text: string): ParsedConfig {
  const declarations = parseYaml(text).flatMap((document) =>
    Object.entries(asRecord(asRecord(document).services)).flatMap(([name, service]) => {
      const image = scalar(asRecord(service).image);
      if (image === undefined) {
        return [];
      }
      // Compose would consult .env here; CIMP never reads it, so only inline defaults apply.
      const reference = expandVariables(image, () => undefined);
      return imageDeclaration("docker-compose", `services.${name}.image`, [reference]) ?? [];
    }),
  );
  return { declarations, notes: [] };
}
