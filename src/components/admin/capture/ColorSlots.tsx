"use client";

import { useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Plus } from "lucide-react";
import { colorSlots, withPickedColor, type DraftColors } from "@/lib/capture/colorPick";
import type { DraftWithImages } from "@/types/staging";
import { ColorPickerSheet } from "./ColorPickerSheet";

gsap.registerPlugin(useGSAP);

const SLOT_LABEL = ["Color principal", "Color secundario 1", "Color secundario 2", "Color secundario 3"];

/**
 * The four color circles of a variant. Hovering one grows it (GSAP, transform only);
 * clicking opens the picker over the garment photos. The change goes through
 * `onChange`, which saves it as the owner's (field_source "user").
 */
export function ColorSlots({
  draft,
  locked,
  onChange,
}: {
  draft: DraftWithImages;
  locked: boolean;
  onChange: (colors: DraftColors) => void;
}) {
  const scope = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const slots = colorSlots(draft);

  const { contextSafe } = useGSAP({ scope });
  const grow = contextSafe((el: HTMLElement, big: boolean) => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    gsap.to(el, { scale: big ? 1.45 : 1, duration: reduced ? 0 : 0.2, ease: "back.out(2)", overwrite: "auto" });
  });

  return (
    <div className="flex items-center gap-3">
      <span className="text-sm font-medium text-gray-800">Color</span>
      <div ref={scope} className="flex items-center gap-3 px-1">
        {slots.map((hex, i) => (
          <button
            key={i}
            type="button"
            disabled={locked}
            aria-label={`${SLOT_LABEL[i]}${hex ? ` ${hex}` : " (vacío)"}: cambiar`}
            title={hex ?? "Elegir color de la foto"}
            onPointerEnter={(e) => e.pointerType === "mouse" && grow(e.currentTarget, true)}
            onPointerLeave={(e) => grow(e.currentTarget, false)}
            onFocus={(e) => grow(e.currentTarget, true)}
            onBlur={(e) => grow(e.currentTarget, false)}
            onClick={() => setEditing(i)}
            style={hex ? { background: hex } : undefined}
            className={`flex shrink-0 items-center justify-center rounded-full border will-change-transform disabled:cursor-default ${
              i === 0 ? "h-8 w-8" : "h-6 w-6"
            } ${hex ? "border-gray-300" : "border-dashed border-gray-300 text-gray-400"}`}
          >
            {!hex && <Plus className="h-3 w-3" aria-hidden />}
          </button>
        ))}
      </div>
      {!draft.main_color_hex && <span className="text-sm text-gray-500">Se toma de la foto frontal.</span>}
      <ColorPickerSheet
        open={editing !== null}
        draft={draft}
        slotLabel={editing === null ? "" : SLOT_LABEL[editing]}
        current={editing === null ? null : slots[editing]}
        onClose={() => setEditing(null)}
        onPick={(hex) => {
          if (editing !== null) onChange(withPickedColor(draft, editing, hex));
          setEditing(null);
        }}
      />
    </div>
  );
}
