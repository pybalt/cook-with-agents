export type TasteVerdict = "PASS" | "FAIL";

export function parseTasteVerdict(text: string): TasteVerdict | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) {
    return null;
  }
  const last = lines[lines.length - 1]!;
  const match = last.match(/^TASTE:\s*(PASS|FAIL)\s*$/i);
  if (!match) {
    return null;
  }
  return match[1]!.toUpperCase() as TasteVerdict;
}
