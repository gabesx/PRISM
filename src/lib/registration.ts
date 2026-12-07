// Self-registration with administrator approval was removed together with User Management: nobody is left to approve a request. A verified Google
// identity with no matching account is refused; accounts are created with `npm run user:create`. These exports keep the sign-in flow's shape.

export const REGISTRATION_IP_LIMIT = 20;

export type RegistrationOutcome =
  | { kind: "pending"; created: boolean }
  | { kind: "rejected" }
  | { kind: "denied"; reason: "registration_closed" | "domain_not_allowed" | "identity_conflict" };

export async function requestRegistration(_identity: unknown): Promise<RegistrationOutcome> {
  return { kind: "denied", reason: "registration_closed" };
}

export const pendingRegistrationCount = async () => 0;
