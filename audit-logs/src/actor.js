// Webhooks do not say who made a change. This looks for a matching entry in the
// resource's Shopify event timeline and uses it only when it is close in time.
// If nothing matches, the actor stays "unknown": it is never guessed.

export const ACTOR_QUERY = `
  query ResourceEvents($id: ID!) {
    node(id: $id) {
      ... on HasEvents {
        events(first: 5, reverse: true, sortKey: CREATED_AT) {
          nodes {
            ... on BasicEvent { action createdAt message author appTitle attributeToApp attributeToUser }
          }
        }
      }
    }
  }
`;

const WINDOW_MS = 15_000;
const VERBS = { created: /create/, deleted: /delete|destroy/, published: /publish/, updated: /^(?!create|delete|destroy)/ };

export const UNKNOWN = { actorType: 'unknown', actorName: null, note: 'Not supplied by the event source' };

export function pickActor(events, { action, at }) {
  const time = new Date(at).getTime();
  const match = events.find((e) => e?.createdAt
    && Math.abs(new Date(e.createdAt).getTime() - time) <= WINDOW_MS
    && VERBS[action]?.test(e.action));
  if (!match) return UNKNOWN;
  const note = `Matched by time to Shopify event "${match.action}"`;
  if (match.attributeToApp) return { actorType: 'app', actorName: match.appTitle ?? null, note };
  if (match.attributeToUser) return { actorType: 'staff', actorName: match.author ?? null, note };
  return UNKNOWN;
}
