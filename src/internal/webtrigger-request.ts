import { err, ok, type Result } from "@forge-ahead/errors";
import { isPlainObject } from "./shapes";
import type { WebtriggerRequest } from "./webtrigger-types";

const containsCredentials = (value: unknown): boolean => {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, item]) =>
      /^(?:authorization|password|api[-_]?token|token|secret|credentials|api[-_]?key)$/i.test(
        key,
      ) || containsCredentials(item),
  );
};

function validHeaders(headers: WebtriggerRequest["headers"]): boolean {
  if (headers === undefined) return true;
  if (!isPlainObject(headers)) return false;
  return Object.values(headers).every(
    (values) =>
      Array.isArray(values) &&
      values.every((value) => typeof value === "string"),
  );
}

function headerValues(entries: [string, string[]][], name: string): string[] {
  return entries
    .filter(([key]) => key.toLowerCase() === name)
    .flatMap(([, values]) => values);
}

/** Validate untrusted HTTP input before authentication; JSON-RPC parsing stays in dispatch. */
export function validateWebtriggerRequest(
  request: WebtriggerRequest,
  onMethod?: (method: string) => void,
): Result<{ authorization: string | undefined; body: string }, number> {
  if (request.method !== "POST") return err(405);
  if (!validHeaders(request.headers)) return err(400);
  const headerEntries = Object.entries(request.headers ?? {});
  const contentTypes = headerValues(headerEntries, "content-type");
  const authorizations = headerValues(headerEntries, "authorization");
  if (contentTypes.length > 1 || authorizations.length > 1) return err(400);
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentTypes[0] ?? "")
  )
    return err(415);
  if (typeof request.body !== "string") return err(400);
  if (Buffer.byteLength(request.body, "utf8") > 65_536) return err(413);
  if (request.queryParameters && Object.keys(request.queryParameters).length)
    return err(400);
  if (!acceptsBody(request.body, onMethod)) return err(400);
  return ok({ authorization: authorizations[0], body: request.body });
}

function acceptsBody(
  body: string,
  onMethod?: (method: string) => void,
): boolean {
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      onMethod &&
      isPlainObject(parsed) &&
      typeof parsed["method"] === "string"
    )
      onMethod(parsed["method"]);
    return !(
      parsed !== null &&
      typeof parsed === "object" &&
      "params" in parsed &&
      containsCredentials(parsed.params)
    );
  } catch (error) {
    // Malformed JSON reaches dispatch after authentication; inspection failures do not.
    return error instanceof SyntaxError;
  }
}
