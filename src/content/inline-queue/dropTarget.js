export function computeDropTarget(pointerY, items, draggingEl) {
  if (!Array.isArray(items) || !items.length) {
    return { index: 0, element: null, before: null };
  }
  const pointer = Number(pointerY);
  const resolvedPointer = Number.isFinite(pointer) ? pointer : 0;
  let fallback = null;
  for (let i = 0; i < items.length; i += 1) {
    const element = items[i];
    if (element === draggingEl) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    const before = resolvedPointer < rect.top + rect.height / 2;
    if (before) {
      return { index: i, element, before: true };
    }
    fallback = { index: i + 1, element, before: false };
  }
  if (fallback) {
    return fallback;
  }
  return { index: 0, element: null, before: null };
}
