// Processes queued deliveries: classify, compare with the snapshot, attribute, store.
// Failures are retried with backoff; after MAX_ATTEMPTS a delivery is marked "dead".
import { UNKNOWN } from './actor.js';
import { diff, parseShopifyEvent } from './normalize.js';

const MAX_ATTEMPTS = 5;
const label = (value) => value.charAt(0).toUpperCase() + value.slice(1);

async function buildShopifyActivity(query, delivery, payload) {
  const event = parseShopifyEvent(delivery.topic, payload);
  const rows = event.resourceId
    ? await query('SELECT data, source_updated_at FROM snapshots WHERE store_id = $1 AND resource_type = $2 AND resource_id = $3',
      [delivery.store_id, event.resourceType, event.resourceId])
    : [];
  const previous = rows[0];

  // Delivery order is not guaranteed: an older update must not replace newer state.
  const outOfOrder = Boolean(previous?.source_updated_at && event.updatedAt
    && new Date(event.updatedAt) < new Date(previous.source_updated_at));

  const activity = {
    ...event,
    resourceName: event.resourceName ?? previous?.data.title ?? previous?.data.name ?? null,
    outOfOrder,
    eventAt: (event.action === 'deleted' ? null : event.updatedAt) ?? delivery.triggered_at ?? delivery.received_at,
    changedFields: null,
    previousValues: null,
    updatedValues: null,
    diffNote: null,
  };

  if (outOfOrder) {
    activity.diffNote = 'Arrived after a newer change, so no comparison was made';
  } else if (event.action === 'deleted') {
    activity.previousValues = previous?.data ?? null;
    activity.diffNote = previous ? 'Last known values before deletion' : 'No earlier snapshot of the deleted resource';
  } else if (event.action === 'created') {
    activity.updatedValues = event.snapshot;
    activity.diffNote = 'New resource, so there are no previous values';
  } else if (event.snapshot && previous) {
    Object.assign(activity, diff(previous.data, event.snapshot));
    if (!activity.changedFields.length) activity.diffNote = 'No tracked field changed';
  } else if (event.snapshot) {
    activity.diffNote = 'First time this resource was seen, so previous values are unavailable';
  }
  return activity;
}

function describe(a) {
  const name = a.resourceName ? `"${a.resourceName}"` : a.resourceId ?? '';
  const fields = a.changedFields?.length ? ` (${a.changedFields.slice(0, 3).join(', ')}${a.changedFields.length > 3 ? ', …' : ''})` : '';
  return `${label(a.resourceType)} ${name} ${a.action}${fields}`.replace(/\s+/g, ' ');
}

async function processDelivery(db, delivery, resolveActor) {
  const payload = JSON.parse(delivery.payload);
  let activity;
  let actor;
  let source;

  if (delivery.source === 'deployment') {
    source = 'Deployment pipeline';
    actor = { actorType: 'deployment', actorName: payload.author, note: 'Reported by the deployment webhook' };
    activity = {
      category: 'themes', resourceType: 'Theme', resourceId: payload.themeId,
      resourceName: payload.themeName ?? null, action: 'deployed', snapshot: null,
      eventAt: payload.deployedAt ?? delivery.received_at, outOfOrder: false,
      changedFields: payload.files ?? null, previousValues: null,
      updatedValues: { commit: payload.commit, branch: payload.branch, status: payload.status, message: payload.message ?? null },
      diffNote: 'Source diff is in Git: compare the commit',
    };
  } else {
    source = 'Shopify webhook';
    activity = await buildShopifyActivity(db.query, delivery, payload);
    // Attribution is optional; a lookup failure must not lose the event.
    actor = await resolveActor(delivery.store_id, activity).catch(() => UNKNOWN);
  }

  await db.transaction(async (query) => {
    await query(
      `INSERT INTO activities (store_id, source_event_id, category, resource_type, resource_id, resource_name, action,
         description, actor_name, actor_type, actor_note, source, changed_fields, previous_values, updated_values,
         diff_note, out_of_order, event_timestamp_utc, received_at_utc)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (store_id, source_event_id) DO NOTHING`,
      [delivery.store_id, `${delivery.source}:${delivery.delivery_id}`, activity.category, activity.resourceType,
        activity.resourceId, activity.resourceName, activity.action, describe(activity), actor.actorName, actor.actorType,
        actor.note, source, json(activity.changedFields), json(activity.previousValues), json(activity.updatedValues),
        activity.diffNote, activity.outOfOrder, activity.eventAt, delivery.received_at],
    );
    if (activity.snapshot && !activity.outOfOrder) {
      await query(
        `INSERT INTO snapshots (store_id, resource_type, resource_id, data, source_updated_at) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (store_id, resource_type, resource_id) DO UPDATE SET data = $4, source_updated_at = $5`,
        [delivery.store_id, activity.resourceType, activity.resourceId, json(activity.snapshot), activity.updatedAt],
      );
    }
    if (delivery.topic === 'app/uninstalled') {
      await query(`UPDATE stores SET installation_status = 'uninstalled', token_reference = NULL WHERE id = $1`, [delivery.store_id]);
    }
    await query(`UPDATE webhook_deliveries SET processing_status = 'processed', payload = NULL, error_summary = NULL WHERE id = $1`, [delivery.id]);
  });
}

const json = (value) => (value === null || value === undefined ? null : JSON.stringify(value));

export function createWorker({ db, resolveActor = async () => UNKNOWN, log = console }) {
  let running = null;
  let again = false;

  async function pass() {
    const due = await db.query(
      `SELECT * FROM webhook_deliveries WHERE processing_status = 'pending' AND next_attempt_at <= now() ORDER BY id LIMIT 20`,
    );
    for (const delivery of due) {
      try {
        await processDelivery(db, delivery, resolveActor);
      } catch (err) {
        const attempts = delivery.retry_count + 1;
        const status = attempts >= MAX_ATTEMPTS ? 'dead' : 'pending';
        log.error(`delivery ${delivery.id} failed (attempt ${attempts}, ${status}): ${err.message}`);
        await db.query(
          `UPDATE webhook_deliveries SET retry_count = $2, processing_status = $3, error_summary = $4,
             next_attempt_at = now() + make_interval(secs => $5) WHERE id = $1`,
          [delivery.id, attempts, status, err.message.slice(0, 300), 2 ** attempts],
        );
      }
    }
    return due.length;
  }

  // Only one run at a time, so events for a resource are not processed concurrently.
  function drain() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        while ((await pass()) === 20);
      } while (again);
    })().finally(() => (running = null));
    return running;
  }

  return { drain };
}
