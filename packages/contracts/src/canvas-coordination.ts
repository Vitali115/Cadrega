import { z } from "zod";
import {
  canvasAssignmentSchema,
  canvasFeedbackSchema,
  canvasIdSchema,
  canvasTargetSchema,
  canvasTokenValuesSchema,
  canvasCoordinationSchema,
} from "./canvas";
const version = z.string().regex(/^\d+:\d+$/);
export const canvasContextSchema = z.object({
  artifactId: z.string().uuid(),
  target: canvasTargetSchema.optional(),
  baseVersion: version.optional(),
  requestId: canvasIdSchema.optional(),
  patch: z
    .object({
      assignments: z
        .array(
          z.object({
            target: canvasTargetSchema,
            value: canvasAssignmentSchema
              .omit({ target: true, tokenHash: true })
              .nullable(),
            merge: z
              .boolean()
              .optional()
              .describe(
                "Merge supplied fields, preserving the brief and pinned token hash",
              ),
            rebaseToken: z
              .boolean()
              .optional()
              .describe(
                "Pin the current token hash; use merge:true to preserve other fields",
              ),
            clearFields: z
              .array(z.enum(["owner", "brief", "tokenSet"]))
              .max(3)
              .optional(),
          }),
        )
        .max(100)
        .optional(),
      tokenSets: z
        .array(
          z.object({
            id: canvasIdSchema,
            values: canvasTokenValuesSchema.nullable(),
          }),
        )
        .max(30)
        .optional(),
      feedback: z
        .array(
          z.object({
            id: canvasIdSchema,
            value: canvasFeedbackSchema.omit({ targetHash: true }).nullable(),
          }),
        )
        .max(100)
        .optional(),
      feedbackStatuses: z
        .array(
          z.object({
            id: canvasIdSchema,
            status: z.enum(["open", "resolved"]),
          }),
        )
        .max(100)
        .optional(),
    })
    .optional(),
});
type Coordination = z.infer<typeof canvasCoordinationSchema>;
export type CanvasContextInput = z.input<typeof canvasContextSchema>;
export interface CanvasContextResult {
  artifactId: string;
  version: string;
  currentPage: string;
  assignments: Record<
    string,
    Coordination["assignments"][string] & {
      missing: boolean;
      tokenStale: boolean;
    }
  >;
  tokenSets: Coordination["tokenSets"];
  feedback: Record<
    string,
    Coordination["feedback"][string] & { missing: boolean; stale: boolean }
  >;
}
