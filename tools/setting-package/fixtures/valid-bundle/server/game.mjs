// Inspection fixture: loading this file is always a test failure.
import "node:buffer";

throw new Error("This inspection fixture must never be imported.");

export const game = { name: "town", open: () => ({}) };
