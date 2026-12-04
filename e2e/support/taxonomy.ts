import { readFileSync } from "node:fs";
import { join } from "node:path";

interface EnumDefinition {
  id: string;
  label: { en: string; ta: string };
}

interface Taxonomy {
  payment_failure_reasons: EnumDefinition[];
}

const taxonomy = JSON.parse(
  readFileSync(join(process.cwd(), "packages/domain/taxonomy.json"), "utf8"),
) as Taxonomy;

export function failureReasonLabel(id: string, locale: "en" | "ta"): string {
  const entry = taxonomy.payment_failure_reasons.find((item) => item.id === id);
  if (!entry) throw new Error(`Unknown payment failure reason: ${id}`);
  return entry.label[locale];
}
