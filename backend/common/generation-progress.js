const progressById = new Map();
const MAX_PROGRESS_AGE_MS = 15 * 60 * 1000;

const removeExpiredProgress = () => {
  const cutoff = Date.now() - MAX_PROGRESS_AGE_MS;
  for (const [id, progress] of progressById.entries()) {
    if (progress.updatedAt < cutoff) progressById.delete(id);
  }
};

const updateGenerationProgress = (id, progress) => {
  if (!id) return;
  removeExpiredProgress();
  progressById.set(id, { ...progress, updatedAt: Date.now() });
};

const getGenerationProgress = (id) => {
  removeExpiredProgress();
  return progressById.get(id) || null;
};

module.exports = {
  getGenerationProgress,
  updateGenerationProgress,
};
