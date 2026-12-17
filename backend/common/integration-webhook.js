// Opcjonalna integracja webhookowa: po wygenerowaniu planu można wysłać
// powiadomienie do zewnętrznego systemu (np. USOS, scentralizowany kalendarz).
// Integracja jest aktywna tylko, gdy ustawiono PLAN_WEBHOOK_URL.

const buildPlanWebhookPayload = (metadata = {}, variants = {}) => {
  const variantList = Object.values(variants || {});
  const scheduledCount = variantList.reduce((sum, item) => sum + (item?.plan?.length || 0), 0);
  const unscheduledCount = variantList.reduce((sum, item) => sum + (item?.unscheduled?.length || 0), 0);
  return {
    event: 'plan.generated',
    occurredAt: new Date().toISOString(),
    planId: metadata.planId ?? null,
    scenarioName: metadata.scenarioName || null,
    optimizationProfile: metadata.optimizationProfile || null,
    studyMode: metadata.studyMode || null,
    scheduledCount,
    unscheduledCount,
    variantCount: variantList.length,
  };
};

const notifyPlanGenerated = async ({ metadata, variants, url = process.env.PLAN_WEBHOOK_URL, apiKey = process.env.PLAN_WEBHOOK_KEY, timeoutMs = 5000 }) => {
  if (!url || typeof fetch !== 'function') {
    return { sent: false, reason: 'not_configured' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-Plan-Api-Key': apiKey } : {}),
      },
      body: JSON.stringify(buildPlanWebhookPayload(metadata, variants)),
      signal: controller.signal,
    });
    return { sent: response.ok, status: response.status };
  } catch (error) {
    return { sent: false, reason: error?.name === 'AbortError' ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
};

module.exports = {
  buildPlanWebhookPayload,
  notifyPlanGenerated,
};
