import { z } from "zod";

/** Lowercased, trimmed email address with a practical length limit. */
export const emailSchema = z
  .string()
  .trim()
  .min(3, "Email is required.")
  .max(254, "Email is too long.")
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Invalid email address.")
  .transform((value) => value.toLowerCase());

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, "Workspace name is required.")
  .max(80, "Workspace name must be 80 characters or fewer.");

export const memberRoleSchema = z.enum(["owner", "admin", "member"]);
