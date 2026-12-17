const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlanWebhookPayload, notifyPlanGenerated } = require('../common/integration-webhook');

test('buildPlanWebhookPayload tworzy podsumowanie zdarzenia plan.generated', () => {
  const payload = buildPlanWebhookPayload(
    { planId: 7, scenarioName: 'Wariant A', optimizationProfile: 'compact', studyMode: 'STAC' },
    {
      '1|Ogólne|STAC': { plan: [{ id: 1 }, { id: 2 }], unscheduled: [{ id: 3 }] },
      '2|Ogólne|STAC': { plan: [{ id: 4 }], unscheduled: [] },
    }
  );
  assert.equal(payload.event, 'plan.generated');
  assert.equal(payload.planId, 7);
  assert.equal(payload.scenarioName, 'Wariant A');
  assert.equal(payload.scheduledCount, 3);
  assert.equal(payload.unscheduledCount, 1);
  assert.equal(payload.variantCount, 2);
  assert.ok(payload.occurredAt);
});

test('notifyPlanGenerated nie wysyła żądania gdy webhook nie jest skonfigurowany', async () => {
  const result = await notifyPlanGenerated({ metadata: {}, variants: {}, url: '' });
  assert.deepEqual(result, { sent: false, reason: 'not_configured' });
});
