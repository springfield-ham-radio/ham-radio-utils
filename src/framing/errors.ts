export class FrameDecodeError extends Error {
  readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    this.code = "FRAME_DECODE";
  }
}

export class PlaceholderRangeError extends Error {
  readonly code: string;

  constructor(token: string, message: string) {
    super(`Placeholder ${token}: ${message}`);
    this.name = this.constructor.name;
    this.code = "PLACEHOLDER_RANGE";
  }
}