import { randomUUID } from "node:crypto";

type AuditReasonsByPhase = {
  authentication:
    | "authenticated"
    | "invalid-credentials"
    | "not-admin"
    | "unavailable";
  authorization: "allowed" | "denied" | "unavailable" | "unknown";
  attempt: "started";
  outcome: "succeeded" | "failed";
};
export type AuditPhase = keyof AuditReasonsByPhase;
export type AuditReason = AuditReasonsByPhase[AuditPhase];
type AuditEmitter = {
  bivarianceHack<Phase extends AuditPhase>(
    phase: Phase,
    reason: AuditReasonsByPhase[NoInfer<Phase>],
    method?: string,
  ): Promise<boolean>;
}["bivarianceHack"];
type AuditEventFor<Phase extends AuditPhase> = {
  specversion: "1.0";
  id: string;
  source: string;
  type: `com.forge-ahead.rpc.${Phase}`;
  time: string;
  data: {
    correlationId: string;
    installationId: string;
    environment: string;
    reason: AuditReasonsByPhase[Phase];
    accountId?: string;
    method?: string;
  };
};

function createAuditEvent<Phase extends AuditPhase>(
  phase: Phase,
  reason: AuditReasonsByPhase[Phase],
  source: string,
  identity: { installationId: string; environment: string },
  correlationId: string,
  accountId?: string,
  method?: string,
): AuditEventFor<Phase> {
  return {
    specversion: "1.0",
    id: randomUUID(),
    source,
    type: `com.forge-ahead.rpc.${phase}`,
    time: new Date().toISOString(),
    data: {
      ...identity,
      correlationId,
      reason,
      ...(accountId ? { accountId } : {}),
      ...(method ? { method } : {}),
    },
  };
}
export type AuditEvent = {
  [Phase in AuditPhase]: AuditEventFor<Phase>;
}[AuditPhase];
export type AuditPort<Installation, Principal> = {
  source: string;
  identity: (installation: Installation) => {
    installationId: string;
    environment: string;
  };
  accountId?: (principal: Principal) => string;
  publish: (event: AuditEvent) => Promise<void>;
  onFailure: (phase: AuditPhase) => void;
  /** Upper bound for an acknowledgement; uncertain delivery still blocks a critical write. */
  timeoutMs: number;
};

/** The per-call audit session that dispatch emits through; `true` only on acknowledged publication. */
export type DispatchAudit = {
  emit: AuditEmitter;
};

/**
 * Normalize one call's audit once: an absent session, a throw, a rejection, or any
 * non-`true` value becomes `false`, so each emission point applies its own rule to a boolean.
 */
export function auditEmitter(audit?: DispatchAudit): DispatchAudit["emit"] {
  return async (phase, reason, method) => {
    if (!audit) return false;
    try {
      return (await audit.emit(phase, reason, method)) === true;
    } catch {
      return false;
    }
  };
}

/** Reject an operator-supplied port that could not publish or report failures. */
export function assertAuditPort<Installation, Principal>(
  port: AuditPort<Installation, Principal>,
): void {
  if (
    !port.source ||
    typeof port.identity !== "function" ||
    typeof port.publish !== "function" ||
    typeof port.onFailure !== "function" ||
    !Number.isFinite(port.timeoutMs) ||
    port.timeoutMs <= 0
  )
    throw new Error("invalid audit configuration");
}

/**
 * Create one correlated audit session for a dispatch or invoke outside the webtrigger.
 * The port is validated and copied, so later mutation cannot change its timeout.
 */
export function createAuditSession<Installation, Principal>(
  port: AuditPort<Installation, Principal>,
  installation: Installation,
  principal?: Principal,
): DispatchAudit {
  assertAuditPort(port);
  return auditSession({ ...port }, installation, principal);
}

export function auditSession<Installation, Principal>(
  port: AuditPort<Installation, Principal>,
  installation: Installation,
  principal?: Principal,
): DispatchAudit {
  const identity = port.identity(installation);
  const correlationId = randomUUID();
  return {
    async emit<Phase extends AuditPhase>(
      phase: Phase,
      reason: AuditReasonsByPhase[NoInfer<Phase>],
      method?: string,
    ): Promise<boolean> {
      try {
        const accountId =
          principal === undefined ? undefined : port.accountId?.(principal);
        const event = createAuditEvent(
          phase,
          reason,
          port.source,
          identity,
          correlationId,
          accountId,
          method,
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(() => port.publish(event as AuditEvent)),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("audit timeout")),
                port.timeoutMs,
              );
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        return true;
      } catch {
        try {
          port.onFailure(phase);
        } catch {
          /* Operator callback cannot mask the decision. */
        }
        return false;
      }
    },
  };
}
