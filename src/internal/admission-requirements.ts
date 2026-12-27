// A present flag carries the diagnostic to use when the requirement is unmet.
type AdmissionRequirements = {
  environmentGate?: string;
  commandAuthority?: string;
};

export const admissionRequirements = new WeakMap<
  object,
  AdmissionRequirements
>();
