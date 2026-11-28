import type { ModelSelection, RuntimeSettings } from "@raphie/contracts";

import { Button } from "../../../shared/ui/button";
import { ScrollArea } from "../../../shared/ui/scroll-area";
import type { modelCatalog } from "../application/model-catalog";
import { ModelChoices } from "./model-choices";

type Props = {
  data?: RuntimeSettings;
  loading: boolean;
  error: Error | null;
  retry: () => void;
  model: ModelSelection | null;
  available: boolean;
  catalog: ReturnType<typeof modelCatalog>;
  search: string;
  favorites: string[];
  disabled: boolean;
  onChoose: (model: ModelSelection) => void;
  onFavorite: (key: string) => void;
};

export function ModelResults(props: Props) {
  return (
    <ScrollArea
      className="model-picker-results"
      viewportLabel="Available models"
    >
      <Results {...props} />
    </ScrollArea>
  );
}

function Results({
  data,
  loading,
  error,
  retry,
  model,
  available,
  catalog,
  search,
  favorites,
  disabled,
  onChoose,
  onFavorite,
}: Props) {
  if (loading)
    return (
      <p role="status" className="model-picker-message">
        Loading models…
      </p>
    );
  if (error)
    return (
      <div className="model-picker-message" role="alert">
        Could not load models.{" "}
        <Button variant="link" type="button" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  if (!data?.connections.length)
    return (
      <p className="model-picker-message">
        Connect a provider in Settings to choose a model.
      </p>
    );
  const choices = (models: RuntimeSettings["models"]) => (
    <ModelChoices
      models={models}
      allModels={data.models}
      showConnections={catalog.showConnections}
      provider={data.provider}
      selected={model}
      defaultModel={data.modelId}
      favorites={favorites}
      disabled={disabled}
      onChoose={onChoose}
      onFavorite={onFavorite}
    />
  );
  return (
    <>
      {model && !available && (
        <p className="model-picker-message" role="status">
          Current model is unavailable: {model.modelId}. Choose another model to
          continue.
        </p>
      )}
      {catalog.searching ? (
        catalog.results.length ? (
          choices(catalog.results)
        ) : (
          <p className="model-picker-message" role="status">
            No models match “{search.trim()}”.
          </p>
        )
      ) : (
        <>
          {catalog.yours.length > 0 && (
            <section aria-label="Your models">
              <h3 className="model-picker-heading">Your models</h3>
              {choices(catalog.yours)}
            </section>
          )}
          {catalog.groups.map((group) => (
            <section key={group.family} aria-label={group.label}>
              <h3 className="model-picker-heading">{group.label}</h3>
              {choices(group.models)}
            </section>
          ))}
        </>
      )}
    </>
  );
}
