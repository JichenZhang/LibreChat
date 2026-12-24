import { useQueries } from '@tanstack/react-query';
import { isAgentsEndpoint, QueryKeys } from 'librechat-data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import type { PickerRow } from '../ranking';
import type { Endpoint } from '~/common';
import { EndpointModelItem, VIRTUALIZE_THRESHOLD } from './EndpointModelItem';
import { rankModels, matchesFavorite, searchModels } from '../ranking';
import { CustomMenuItem, CustomMenuSeparator } from '../CustomMenu';
import { useModelSelectorContext } from '../ModelSelectorContext';
import { useLocale } from '~/Providers/LocaleContext';
import { WindowedRows } from './VirtualizedModelList';
import { renderSearchResults } from './SearchResults';
import { useFavorites, useLocalize } from '~/hooks';
import { renderEndpoints } from './EndpointItem';

export default function GardenModels() {
  const {
    mappedEndpoints,
    modelSpecs,
    selectedValues,
    searchValue,
    searchResults,
    handleSelectSpec,
  } = useModelSelectorContext();
  const { favorites, toggleFavoriteModel, toggleFavoriteSpec, reorderFavorites } = useFavorites();
  const lang = useLocale();
  const localize = useLocalize();
  const endpoints = mappedEndpoints.filter((ep) => !isAgentsEndpoint(ep.value));
  // Observe metadata from the existing endpoint requests without starting any fetches.
  const observations = useQueries<UseQueryOptions<Record<string, number>>[]>({
    queries: endpoints.map(({ value }) => ({
      queryKey: [QueryKeys.modelFirstSeen, value],
      enabled: false,
      staleTime: Infinity,
    })),
  });
  const dates = Object.fromEntries(
    endpoints.map(({ value }, i) => [value, observations[i].data ?? {}]),
  );
  const ranked = rankModels(endpoints, modelSpecs, dates, favorites, lang);
  const front = searchModels(ranked.front, searchValue);
  const other = searchModels(ranked.other, searchValue);
  const agents = (searchResults ?? mappedEndpoints).filter(
    (item): item is Endpoint => 'value' in item && isAgentsEndpoint(item.value),
  );
  const windowed = other.length > VIRTUALIZE_THRESHOLD;
  function toggle(row: PickerRow) {
    if (row.favorite) {
      void reorderFavorites(
        favorites.filter((favorite) => !matchesFavorite(row, favorite)),
        true,
      );
    } else if (row.spec) {
      toggleFavoriteSpec(row.spec.name);
    } else {
      toggleFavoriteModel({ endpoint: row.endpoint.value, model: row.id });
    }
  }

  function renderRow(row: PickerRow, index: number) {
    const { spec, endpoint, id } = row;
    const selected = selectedValues.modelSpec
      ? selectedValues.modelSpec === spec?.name
      : selectedValues.endpoint === endpoint.value && selectedValues.model === id;
    return (
      <EndpointModelItem
        key={row.key}
        endpoint={endpoint}
        modelId={id}
        displayName={row.label}
        isFavorite={row.favorite}
        onToggleFavorite={() => toggle(row)}
        selected={selected}
        onPick={spec ? () => handleSelectSpec(spec) : undefined}
        posInSet={windowed ? index + 1 : undefined}
        setSize={windowed ? front.length + other.length : undefined}
      />
    );
  }
  const loading = endpoints.some((ep) => ep.isLoading);
  const failed = endpoints.filter((ep) => ep.isUnavailable);
  return (
    <>
      {front.map(renderRow)}
      {other.length > 0 && front.length > 0 && (
        <>
          <CustomMenuSeparator />
          <div className="text-text-secondary px-3 py-1 text-xs">
            {localize('com_ui_model_other')}
          </div>
        </>
      )}
      {windowed ? (
        <WindowedRows
          key={searchValue}
          name="other"
          rowCount={other.length}
          precedingOptionCount={front.length}
          renderRow={(index) => renderRow(other[index], front.length + index)}
        />
      ) : (
        other.map(renderRow)
      )}
      {loading && (
        <div role="status" className="text-text-secondary px-3 py-1">
          {localize('com_ui_loading')}
        </div>
      )}
      {failed.map((ep) => (
        <CustomMenuItem key={ep.value} onClick={ep.onRetry}>
          {ep.label} · {localize('com_ui_retry')}
        </CustomMenuItem>
      ))}
      {!loading && !failed.length && !front.length && !other.length && !agents.length && (
        <div role="status" className="text-text-secondary px-3 py-2">
          {localize('com_ui_no_results_found')}
        </div>
      )}
      {agents.length > 0 &&
        (searchResults
          ? renderSearchResults(agents, localize, searchValue)
          : renderEndpoints(agents))}
    </>
  );
}
