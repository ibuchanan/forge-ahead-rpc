/** Forge dynamic webtrigger request shape (no Forge runtime dependency). */
export type WebtriggerRequest = {
  method: string;
  headers?: Record<string, string[]>;
  body?: string;
  queryParameters?: Record<string, string[]>;
};
export type WebtriggerResponse = {
  statusCode: number;
  headers: { "Content-Type": string[]; "Cache-Control"?: string[] };
  body: string;
};
