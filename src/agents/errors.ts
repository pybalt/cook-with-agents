export class RecoverableSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoverableSessionError";
  }
}

export class ProviderFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderFatalError";
  }
}
