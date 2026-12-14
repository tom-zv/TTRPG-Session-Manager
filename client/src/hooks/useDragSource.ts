import type { DragType } from "src/utils/dragPayload.js";

interface UseDragSourceOptions<T> {
  type: DragType<T>;
  onDragStart?: (payload: T) => void;
  onDragEnd?: () => void;
}

export function useDragSource<T>({ type, onDragStart, onDragEnd }: UseDragSourceOptions<T>) {
  function handleDragStart(event: React.DragEvent, payload: T, labels: readonly string[] = []) {
    event.stopPropagation();
    event.dataTransfer.setData(type.mime, JSON.stringify(payload));
    if (labels.length > 1) {
      event.currentTarget.classList.add("dragging-multi");
      event.currentTarget.setAttribute("data-count", String(labels.length));

      const image = document.createElement("div");
      image.className = "drag-image-container";
      labels.slice(0, 10).forEach((label, index) => {
        const row = document.createElement("div");
        row.className = `drag-image-item drag-item-${index + 1}`;
        row.textContent = label;
        image.appendChild(row);
      });
      if (labels.length > 10) {
        const more = document.createElement("div");
        more.className = "drag-count-indicator";
        more.textContent = `+${labels.length - 10} more`;
        image.appendChild(more);
      }
      document.body.appendChild(image);
      event.dataTransfer.setDragImage(image, 30, 30);
      window.setTimeout(() => image.remove(), 100);
    } else {
      event.currentTarget.classList.add("dragging");
    }
    onDragStart?.(payload);
  }

  function handleDragEnd(event: React.DragEvent) {
    event.currentTarget.classList.remove("dragging", "dragging-multi");
    event.currentTarget.removeAttribute("data-count");
    onDragEnd?.();
  }

  return { handleDragStart, handleDragEnd };
}
