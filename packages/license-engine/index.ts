import { AtlasError } from "../core/errors.ts";
export const operations = ["commercial", "redistribution", "cache", "transformation", "derived_redistribution", "attribution", "inheritance", "third_party"] as const;
export type Operation = typeof operations[number];
export type Permission = "allowed" | "conditional" | "prohibited" | "unknown";
export interface License {
  id: string;
  terms_url: string;
  checked_at: string;
  evidence: string;
  attribution: string;
  conditions_satisfied: boolean;
  permissions: Record<Operation, Permission>;
}
export function canUse(license: License | undefined, required: readonly Operation[]) {
  if (!license) return false;
  return required.every(operation => {
    const permission = license.permissions[operation];
    return permission === "allowed" || (permission === "conditional" && license.conditions_satisfied && !!license.attribution);
  });
}
export const canDistribute = (license: License | undefined) => canUse(license, operations);
export function requireDistribution(base: License, series: License) {
  if (!canDistribute(base) || !canDistribute(series)) {
    throw new AtlasError("LICENSE_RESTRICTED", "Redistribution rights for this dataset are not verified");
  }
}
