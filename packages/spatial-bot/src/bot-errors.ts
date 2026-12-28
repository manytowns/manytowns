export class PermanentBotSessionError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PermanentBotSessionError";
  }
}

export class AuthenticationRejectedError extends PermanentBotSessionError {
  public constructor(
    message = "The NPC account credentials were rejected by the authentication service.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AuthenticationRejectedError";
  }
}

export class BotConfigurationError extends PermanentBotSessionError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BotConfigurationError";
  }
}

export class CharacterBindingError extends PermanentBotSessionError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CharacterBindingError";
  }
}

export class ScenarioCatalogError extends PermanentBotSessionError {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ScenarioCatalogError";
  }
}
