export function createMicrosoftCalendar(env = process.env, request = fetch) {
  const { GRAPH_TENANT_ID: tenant, GRAPH_CLIENT_ID: client, GRAPH_CLIENT_SECRET: secret, GRAPH_ORGANIZER: organizer } = env;
  if (![tenant, client, secret, organizer].every(value => typeof value === 'string' && value.trim())) return null;
  let token;
  let refreshAt = 0;

  async function accessToken() {
    if (token && Date.now() < refreshAt) return token;
    const response = await request('https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id: client, client_secret: secret, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error('Microsoft sign-in returned HTTP ' + response.status + '. Check the app credentials.');
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token) throw new Error('Microsoft sign-in did not return an access token.');
    token = data.access_token;
    refreshAt = Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000;
    return token;
  }

  const eventUrl = 'https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(organizer) + '/events';
  const utc = date => ({ dateTime: date.toISOString().slice(0, -1), timeZone: 'UTC' });
  return {
    async invite({ savedEvent, transactionId, candidateEmail, interviewerEmail, role, round, time, duration, location }) {
      const start = new Date(time);
      const addresses = [...new Set([candidateEmail, interviewerEmail].filter(Boolean))];
      const event = {
        subject: 'Interview: ' + role + ' · ' + round,
        start: utc(start),
        end: utc(new Date(start.getTime() + duration * 60_000)),
        location: { displayName: location },
        attendees: addresses.map(address => ({ type: 'required', emailAddress: { address } }))
      };
      if (!savedEvent) event.transactionId = transactionId;
      const response = await request(savedEvent ? eventUrl + '/' + encodeURIComponent(savedEvent) : eventUrl, {
        method: savedEvent ? 'PATCH' : 'POST',
        headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json', Prefer: 'IdType="ImmutableId"' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) {
        if (response.status === 401) refreshAt = 0;
        throw new Error('Microsoft Calendar returned HTTP ' + response.status + '. Check the organizer mailbox and calendar access.');
      }
      const result = await response.json();
      if (typeof result.id !== 'string' || !result.id) throw new Error('Microsoft Calendar did not confirm an event ID. Retry from the interview.');
      return result.id;
    }
  };
}
