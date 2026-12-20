"use client";

import { IRON_MODELS, type IronModelId, type IronModelStatus } from "@/lib/retouch/models";

/**
 * Who makes the ironing guide. Strength (H / H+) is chosen on the buttons; this picks the model. A model this
 * machine cannot run stays visible but disabled, with the reason, so a missing GPU is explained and never hidden.
 */
export function IronModelSelect({
  model,
  models,
  onChange,
  disabled,
}: {
  model: IronModelId;
  models: IronModelStatus[];
  onChange: (model: IronModelId) => void;
  disabled?: boolean;
}) {
  // Until the server answers, only the default is offered.
  if (models.length === 0) return null;
  const current = models.find((m) => m.id === model) ?? models[0];
  const blocked = models.filter((m) => !m.available && m.reason);
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between gap-2 text-xs font-medium text-gray-800">
        Modelo
        <select
          value={model}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as IronModelId)}
          className="min-h-10 rounded-xl border border-gray-200 bg-white px-2 text-xs"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id} disabled={!m.available}>
              {IRON_MODELS[m.id].label}
              {m.available ? "" : " (no disponible)"}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-gray-600">{current.detail}</p>
      {blocked.map((m) => (
        <p key={m.id} className="text-xs text-amber-800" role="note">
          {IRON_MODELS[m.id].label}: {m.reason}
        </p>
      ))}
    </div>
  );
}
