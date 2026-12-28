/** An NPC says one ordinary line, never one of the chat's commands. */
export function assertPanelSpeechLine(message: string): void {
  if (typeof message !== "string" || message.trim().length === 0) {
    throw new Error("Roleplay panel speech must be a non-empty line.");
  }
  if (message.length > 400) {
    throw new Error("Roleplay panel speech cannot exceed 400 characters.");
  }
  if (message.includes("\n") || message.includes("\r")) {
    throw new Error("Roleplay panel speech must contain exactly one line.");
  }
  const parsedPrefix = message.trimStart();
  if (
    parsedPrefix.startsWith(";") ||
    parsedPrefix.startsWith(":") ||
    parsedPrefix.startsWith("/") ||
    parsedPrefix.startsWith("@") ||
    parsedPrefix.startsWith("((")
  ) {
    throw new Error("Roleplay panel speech cannot begin with a reserved command prefix.");
  }
}
