export function hasVisualPreview(item) {
  return !!item?.design && ['desktop','mobile'].every(device=>{
    const url=item.visual?.[device];
    return typeof url==='string' && url.startsWith('/api/artifacts/') && url.endsWith('.png');
  });
}
