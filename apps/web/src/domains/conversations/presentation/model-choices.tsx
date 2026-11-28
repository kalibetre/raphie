import type { ModelSelection, RuntimeSettings } from "@raphie/contracts";
import { Check, Star } from "lucide-react";
import type { CSSProperties } from "react";

import { Button } from "../../../shared/ui/button";
import {
  connectionHue,
  modelDetails,
  modelFacts,
  modelKey,
  shortModelName,
} from "../application/model-catalog";

type Model = RuntimeSettings["models"][number];

export function ModelChoices({
  models,
  allModels,
  showConnections,
  provider,
  selected,
  defaultModel,
  favorites,
  disabled,
  onChoose,
  onFavorite,
}: {
  models: Model[];
  /** Every model, so a shortened name never collides with another. */
  allModels: Model[];
  showConnections: boolean;
  provider: string;
  selected: ModelSelection | null;
  defaultModel: string;
  favorites: string[];
  disabled: boolean;
  onChoose: (model: ModelSelection) => void;
  onFavorite: (key: string) => void;
}) {
  return (
    <ul className="model-picker-list">
      {models.map((model) => {
        const current =
          selected?.provider === model.connectionId &&
          selected.modelId === model.id;
        const key = modelKey(model);
        const favorite = favorites.includes(key);
        const name = shortModelName(model.name, allModels);
        const isDefault =
          model.id === defaultModel && model.connectionId === provider;
        return (
          <li key={key} className={current ? "is-current" : undefined}>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className="model-picker-choice h-auto min-w-0 flex-1 justify-start px-2 py-1.5 font-normal hover:bg-transparent dark:hover:bg-transparent focus-visible:ring-1"
              data-model-choice
              aria-pressed={current}
              disabled={disabled}
              title={modelDetails(model)}
              onClick={() =>
                onChoose({ provider: model.connectionId, modelId: model.id })
              }
            >
              <span className="model-picker-row">
                <span className="model-picker-check">
                  {current && <Check size={14} />}
                </span>
                <span className="model-picker-name">
                  <span className="model-picker-title">{name}</span>
                  {showConnections && (
                    <span className="model-picker-connection">
                      <span
                        className="model-picker-dot"
                        aria-hidden
                        style={
                          {
                            "--connection-hue": connectionHue(
                              model.connectionId,
                            ),
                          } as CSSProperties
                        }
                      />
                      {model.connectionName}
                    </span>
                  )}
                </span>
                <small className="model-picker-facts">
                  {isDefault && "New-session default · "}
                  {modelFacts(model)}
                </small>
              </span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className="model-picker-star px-0 focus-visible:ring-1"
              aria-label={`${favorite ? "Unfavorite" : "Favorite"} ${name}`}
              aria-pressed={favorite}
              onClick={() => onFavorite(key)}
            >
              <Star size={13} fill={favorite ? "currentColor" : "none"} />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
