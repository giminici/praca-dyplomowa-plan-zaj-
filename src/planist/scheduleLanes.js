export const layoutScheduleLanes = (items) => {
  const laneEnds = [];
  const lanes = Array(items.length);
  const assignments = [];
  const chronologicalItems = items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => (
      left.item.startMinutes - right.item.startMinutes
      || left.index - right.index
    ));

  const overlapsLane = (startMinutes, endMinutes, lane) => assignments.some((assignment) => (
    assignment.lane === lane
      && startMinutes < assignment.endMinutes
      && endMinutes > assignment.startMinutes
  ));

  chronologicalItems
    .filter(({ item }) => Number.isSafeInteger(Number(item.manualLane)) && Number(item.manualLane) >= 0)
    .forEach(({ item, index }) => {
      const startMinutes = Number(item.startMinutes);
      const endMinutes = startMinutes + Number(item.duration);
      const preferredLane = Number(item.manualLane);
      let lane = preferredLane;
      if (overlapsLane(startMinutes, endMinutes, lane)) {
        lane = 0;
        while (lane <= laneEnds.length && overlapsLane(startMinutes, endMinutes, lane)) lane += 1;
      }
      lanes[index] = lane;
      laneEnds[lane] = Math.max(laneEnds[lane] || 0, endMinutes);
      assignments.push({ lane, startMinutes, endMinutes });
    });

  chronologicalItems
    .filter(({ item }) => !(Number.isSafeInteger(Number(item.manualLane)) && Number(item.manualLane) >= 0))
    .forEach(({ item, index }) => {
      const startMinutes = Number(item.startMinutes);
      const endMinutes = startMinutes + Number(item.duration);
      let lane = -1;
      for (let candidate = 0; candidate <= laneEnds.length; candidate += 1) {
        if (!assignments.some((assignment) => (
          assignment.lane === candidate
          && startMinutes < assignment.endMinutes
          && endMinutes > assignment.startMinutes
        ))) {
          lane = candidate;
          break;
        }
      }
      lanes[index] = lane;
      laneEnds[lane] = endMinutes;
      assignments.push({ lane, startMinutes, endMinutes });
    });

  const usedLanes = [...new Set(lanes)].sort((left, right) => left - right);
  const compactLane = new Map(usedLanes.map((lane, index) => [lane, index]));

  return {
    laneCount: usedLanes.length,
    items: items.map((item, index) => ({ ...item, lane: compactLane.get(lanes[index]) })),
  };
};

export const getScheduleLaneGridTemplate = (laneCount, itemCount) => {
  const lanes = Math.max(1, Number(laneCount) || 1);
  if (lanes === 1 && itemCount === 1) return 'minmax(0, 1fr)';
  return Array.from({ length: lanes }, () => 'minmax(0, 1fr)').join(' ');
};

export const getScheduleBlockGridColumn = ({ lane, laneCount }) => {
  const lanes = Math.max(1, Number(laneCount) || 1);
  const startLane = Math.min(lanes, Math.max(0, Number(lane) || 0) + 1);
  return `${startLane} / span 1`;
};
