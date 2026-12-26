export interface StreamSnifferApi {
  readonly version: string;
  readonly platform: string;
  ping(): string;
}
