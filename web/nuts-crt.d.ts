export const NUTS_TILDE_TO_ANSI: Readonly<Record<string, string>>;

export interface AnsiSegment {
  text: string;
  classes: string[];
}

export class AnsiStreamParser {
  pending: string;
  constructor();
  reset(): void;
  push(chunk: string): { clear: boolean; segments: AnsiSegment[] };
}

export function nutsTildeToAnsi(text: string): string;
export function parseAnsiSegments(input: string): AnsiSegment[];

export class WebSocketTransport {
  readonly endpointPath: string;
  state: string;
  constructor(endpointPath?: string);
  onBytes(cb: (bytes: Uint8Array) => void): () => void;
  onControl(cb: (msg: unknown) => void): () => void;
  onStateChange(cb: (state: string, detail: string) => void): () => void;
  connect(): void;
  disconnect(): void;
  sendBytes(bytes: Uint8Array): boolean;
  sendControl(payload: unknown): boolean;
}
