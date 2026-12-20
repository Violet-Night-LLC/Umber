import React from "react";
import { useCallback } from "react";

export type SceneLayout = "single" | "pip" | "side_by_side" | "grid";

export interface LayoutSelectorProps {
  layout: SceneLayout;
  onSelect: (layout: SceneLayout) => void;
}

const LAYOUTS: { id: SceneLayout; label: string; diagram: React.ReactElement }[] = [
  {
    id: "single",
    label: "Single",
    diagram: (
      <div className="layout-diagram single">
        <div />
      </div>
    ),
  },
  {
    id: "pip",
    label: "PiP",
    diagram: (
      <div className="layout-diagram pip">
        <div />
        <div style={{ gridColumn: "1 / -1", gridRow: "2 / -1", transform: "scale(0.55)", alignSelf: "end", justifySelf: "end" }} />
      </div>
    ),
  },
  {
    id: "side_by_side",
    label: "Side by Side",
    diagram: (
      <div className="layout-diagram side_by_side">
        <div />
        <div />
      </div>
    ),
  },
  {
    id: "grid",
    label: "2×2 Grid",
    diagram: (
      <div className="layout-diagram grid">
        <div />
        <div />
        <div />
        <div />
      </div>
    ),
  },
];

export function LayoutSelector({ layout, onSelect }: LayoutSelectorProps) {
  const handleSelect = useCallback((id: SceneLayout) => {
    onSelect(id);
  }, [onSelect]);

  return (
    <section className="panel layout-panel">
      <div className="panel-header">
        <span className="panel-title">Layout</span>
        <span className="layout-chip">{layout}</span>
      </div>
      <div className="panel-body">
        <div className="layout-grid">
          {LAYOUTS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`layout-btn ${layout === item.id ? "active" : ""}`}
              onClick={() => handleSelect(item.id)}
              aria-pressed={layout === item.id}
              title={item.label}
            >
              {item.diagram}
              <div className="layout-label">{item.label}</div>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}