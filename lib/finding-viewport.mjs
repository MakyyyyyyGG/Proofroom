const groups = [
  { key: 'mobile', label: 'Mobile', heading: 'Mobile findings' },
  { key: 'desktop', label: 'Desktop', heading: 'Desktop findings' },
  { key: 'both', label: 'Both devices', heading: 'Findings on both devices' },
  { key: 'unspecified', label: 'Device unspecified', heading: 'Device unspecified' },
];

export function findingViewport(item) {
  return groups.find(group => group.key === item?.viewport) || groups[3];
}

export function findingsByViewport(items) {
  const buckets = new Map(groups.map(group => [group.key, { ...group, items: [] }]));
  for (const item of items) buckets.get(findingViewport(item).key).items.push(item);
  return [...buckets.values()].filter(group => group.items.length);
}
