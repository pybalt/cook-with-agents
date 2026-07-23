import type { GrillConfig, PlatingCourseSpec } from "../types/types.js";

export function formatTasterLabel(brief: string): string {
  const trimmed = brief.trim();
  if (trimmed.length <= 48) {
    return `taster: ${trimmed}`;
  }
  return `taster: ${trimmed.slice(0, 45)}…`;
}

export function labelForPlatingSpec(spec: PlatingCourseSpec): string {
  if (spec.kind === "command") {
    return spec.command;
  }
  if (spec.label?.trim()) {
    return spec.label.trim();
  }
  return formatTasterLabel(spec.brief);
}

export function platingCourseLabels(config: GrillConfig): string[] {
  return config.platingCourses.map(labelForPlatingSpec);
}
