import type { ModelSelection } from "@raphie/contracts";
import { Check, ChevronDown, Search, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../../shared/ui/button";
import { Input } from "../../../shared/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../shared/ui/popover";
import { useRuntimeSettings } from "../../settings/infrastructure/use-runtime-settings";
import {
  modelCatalog,
  modelKey,
  shortModelName,
} from "../application/model-catalog";
import { useModelFavorites } from "../infrastructure/use-model-favorites";
import { useRecentModels } from "../infrastructure/use-recent-models";
import { ModelResults } from "./model-results";

type Props = {
  model: ModelSelection | null;
  disabled: boolean;
  onChoose: (model: ModelSelection) => Promise<void>;
  onSettings: () => void;
  /** Changes each time something else (the /model command) opens the picker. */
  openRequest?: number;
};

export function ModelPicker({
  model,
  disabled,
  onChoose,
  onSettings,
  openRequest,
}: Props) {
  const [open, setOpen] = useState(false);
  const [handled, setHandled] = useState(openRequest);
  // Opened from outside: adjust state during render rather than in an effect.
  if (openRequest !== handled) {
    setHandled(openRequest);
    if (openRequest && !disabled) setOpen(true);
  }
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const settings = useRuntimeSettings();
  const { favorites, toggle } = useModelFavorites();
  const { recent, remember } = useRecentModels();
  const data = settings.data;
  const current = data?.models.find(
    (m) => m.id === model?.modelId && m.connectionId === model?.provider,
  );
  const name =
    current?.name ?? model?.modelId.split("/").at(-1) ?? "Choose model";
  const shortName = current ? shortModelName(current.name, data?.models) : name;
  const catalog = modelCatalog(
    data,
    search,
    favorites,
    recent,
    model ? modelKey({ connectionId: model.provider, id: model.modelId }) : "",
  );
  const via = catalog.showConnections ? current?.connectionName : undefined;
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  async function choose(selection: ModelSelection) {
    if (!data || disabled || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await onChoose(selection);
      remember(
        modelKey({ connectionId: selection.provider, id: selection.modelId }),
      );
      setOpen(false);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not change the model.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSearch("");
          setError(undefined);
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            type="button"
            // The model name gives way first on a narrow composer.
            className="composer-model-trigger shrink focus-visible:ring-1"
            disabled={disabled || saving}
            aria-label={`Choose model: ${name}${via ? ` via ${via}` : ""}`}
          />
        }
      >
        <Sparkles size={13} />
        <span>
          {shortName}
          {via && <small className="composer-model-connection"> · {via}</small>}
        </span>
        <ChevronDown size={12} />
      </PopoverTrigger>
      <PopoverContent
        className="model-picker-content p-0"
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        aria-label="Model for this session"
        initialFocus={input}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const choices = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
              "[data-model-choice]:not(:disabled)",
            ),
          ];
          const index = choices.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          if (
            !choices.length ||
            (index < 0 && document.activeElement !== input.current)
          )
            return;
          event.preventDefault();
          const direction = event.key === "ArrowDown" ? 1 : -1;
          if (index < 0) {
            choices[direction === 1 ? 0 : choices.length - 1]?.focus();
            return;
          }
          const nextIndex =
            (index + direction + choices.length) % choices.length;
          choices[nextIndex]?.focus();
        }}
      >
        <div className="model-picker-main">
          <label className="model-picker-search">
            <Search size={15} />
            <Input
              className="h-auto rounded-none border-0 bg-transparent px-0 py-0 shadow-none focus-visible:ring-0"
              ref={input}
              type="search"
              aria-label="Search models"
              placeholder={
                catalog.showConnections
                  ? "Search models or connections"
                  : "Search models"
              }
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <ModelResults
            data={data}
            loading={settings.isPending}
            error={settings.error}
            retry={() => void settings.refetch()}
            model={model}
            available={!!current}
            catalog={catalog}
            search={search}
            favorites={favorites}
            disabled={saving || disabled}
            onChoose={(selection) => void choose(selection)}
            onFavorite={toggle}
          />
          {error && (
            <p className="model-picker-message" role="alert">
              {error}
            </p>
          )}
          <div className="model-picker-footer">
            <span>
              {saving ? (
                <>
                  <Check size={12} /> Saving…
                </>
              ) : (
                !catalog.showConnections &&
                current &&
                `Via ${current.connectionName}`
              )}
            </span>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => {
                setOpen(false);
                onSettings();
              }}
            >
              Manage connections
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
