/** Build an Error with a literal failure kind and its associated details. */
export function failureError<const Kind extends string, Details>(
  message: string,
  fields: { kind: Kind } & Details,
  options?: ErrorOptions,
): Error & { kind: Kind } & Details {
  return Object.assign(new Error(message, options), fields);
}
