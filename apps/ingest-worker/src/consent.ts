/**
 * The worker holds no database connection — the api owns Postgres. So the id of
 * the consent notice, which only the worker learns (it posts the message), travels
 * back over HTTP. A failure here must be loud: an unrecorded consent notice is a
 * compliance gap, not a missing optimisation.
 */
export async function reportConsent(
  apiUrl: string,
  incidentId: string,
  messageId: string,
): Promise<void> {
  const res = await fetch(`${apiUrl}/api/incidents/${incidentId}/consent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId }),
  });

  if (!res.ok) {
    throw new Error(`consent report rejected: ${res.status}`);
  }
}
