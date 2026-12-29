import { Environment } from "@bindings";

export const ENVIRONMENT_LABEL: Record<Environment, string> = {
  [Environment.Development]: "Development",
  [Environment.Staging]: "Staging",
  [Environment.Production]: "Production",
};

export const ENVIRONMENT_TONE = {
  [Environment.Development]: "positive",
  [Environment.Staging]: "warning",
  [Environment.Production]: "danger",
} as const;
