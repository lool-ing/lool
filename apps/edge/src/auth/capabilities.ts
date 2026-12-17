// Authored for lool. Not ported from upstream.
//
// What an event code's role may do (ADR-0007), in one place. Either role
// may make every staff read (GET). A `registration` code may write exactly
// what is listed here: walk-up and entries, card binds, hired cards. Every
// other gated write (results, timing, statuses, starts, the draw, the race phase,
// voided controls and legs, Eventor and liveresultat, classes, courses,
// max time and other result-affecting settings, the evidence hold) needs a
// `secretariat` code or the operator machine. A new route is therefore
// secretariat-only until it is added here.

export const EVENT_CODE_ROLES = ['registration', 'secretariat'] as const;
export type EventCodeRole = (typeof EVENT_CODE_ROLES)[number];

/** `METHOD route` a registration code may use. */
export const REGISTRATION_MAY: ReadonlySet<string> = new Set([
  'POST /api/competitors',
  'PATCH /api/competitors/:id',
  'PATCH /api/competitors/:id/profile',
  'POST /api/competitions/:id/card-binds/undo',
  'PATCH /api/competitions/:id/hired-cards/:cardNumber',
  'PATCH /api/competitions/:id/hired-cards/:cardNumber/return',
  'POST /api/competitions/:id/print-receipt',
]);

/** Fields of an allowed body that still need the secretariat: the protected
 * identity flag, the class (it decides the course and the ranking), and
 * confirming that a card change takes a result away, on every route that
 * takes that confirmation. */
const SECRETARIAT_FIELDS: Record<string, readonly string[]> = {
  'POST /api/competitors': ['lose_result'],
  'PATCH /api/competitors/:id/profile': ['protected', 'class_id', 'lose_result'],
  'POST /api/competitions/:id/card-binds/undo': ['lose_result'],
};

/** May a code of this role make this request? */
export function roleMay(
  role: EventCodeRole,
  method: string,
  routeUrl: string,
  body: unknown
): boolean {
  if (role === 'secretariat' || ['GET', 'HEAD'].includes(method.toUpperCase())) return true;
  const key = `${method.toUpperCase()} ${routeUrl}`;
  if (!REGISTRATION_MAY.has(key)) return false;
  const fields = SECRETARIAT_FIELDS[key] ?? [];
  return !(body !== null && typeof body === 'object' && fields.some((f) => f in body));
}
