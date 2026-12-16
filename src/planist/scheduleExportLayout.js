export const getScheduleExportLayouts = (scheduleData, daysOrder) => daysOrder.map((day) => {
  const placements = [];
  let laneCount = 1;

  scheduleData.forEach((row, rowIndex) => {
    const cell = row[day];
    const items = cell?.items || [];
    if (items.length === 0) return;

    const itemLaneCount = Number(cell.laneCount) || items.length;
    laneCount = Math.max(laneCount, itemLaneCount);
    const laneWeights = Array.from({ length: itemLaneCount }, (_, lane) => (
      Math.max(0.4, ...items
        .filter((item, index) => Number(item.lane ?? index) === lane)
        .map((item) => Math.max(0.4, Number(item.widthWeight) || 1)))
    ));
    const totalWeight = itemLaneCount === 1
      ? 1
      : laneWeights.reduce((total, weight) => total + weight, 0);
    const laneStartFractions = laneWeights.map((_, lane) => (
      laneWeights.slice(0, lane).reduce((total, weight) => total + weight, 0) / totalWeight
    ));

    items.forEach((item, itemIndex) => {
      const lane = Number(item.lane ?? itemIndex);
      const widthFraction = itemLaneCount === 1
        ? Math.min(1, laneWeights[lane])
        : laneWeights[lane] / totalWeight;
      const offsetSlots = Math.max(0, Math.ceil(Number(item.offsetSlots) || 0));
      const actualRowIndex = rowIndex + offsetSlots;
      const availableRows = scheduleData.length - actualRowIndex;
      if (availableRows <= 0) return;

      const rowSpan = Math.min(
        Math.max(1, Math.ceil(Number(item.durationRowSpan || item.rowSpan || 1))),
        availableRows,
      );
      placements.push({
        item,
        rowIndex,
        actualRowIndex,
        rowSpan,
        offsetSlots,
        startFraction: laneStartFractions[lane],
        widthFraction,
      });
    });
  });

  return { day, laneCount, placements };
});