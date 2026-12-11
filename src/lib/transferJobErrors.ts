// Helpers for interpreting backend-managed job failures (copy, move, delete,
// convert). Intentional cancellation should not be surfaced as an error prompt.
import { commandErrorKind, commandErrorMessage } from "./commandErrors.ts";

export const isTransferCancelledError = (error: unknown) => commandErrorKind(error) === "cancelled";

export const getTransferErrorMessage = commandErrorMessage;
