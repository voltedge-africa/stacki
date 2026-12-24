// Finding a family in a provider's list: a search over the list the host downloaded once (filtered here, so what is
// typed is never sent), or every family when the list is short (an Adobe Fonts web project, Google's icons). Until
// the person agrees to contact the provider, or when it cannot be reached, the name is typed by hand instead.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { searchCatalog, type CatalogFamily } from '../../../../shared/properties/fonts/fontCatalog';
import { useFormat, useTranslate } from '../../../lib/i18n/useTranslate';
import { Input } from '../../../ui/Input';
import InfoHint from '../../../ui/InfoHint';
import { SearchField } from '../../../ui/SearchField';
import { Skeleton, SkeletonRows } from '../../../ui/Skeleton';
import TipAnchor from '../../../ui/TipAnchor';
import { rowIndexOf, useElement, useWindowedList } from '../../../ui/useWindowedList';
import type { CatalogAccess } from '../useCatalog';

/** Typing settles this long before the list filters: fast typists see one result list, not one per letter. */
const SEARCH_SETTLE_MS = 150;

/** One result row's height with its gap, in pixels (fontsCards.css `.fonts-result`): rows are drawn only in view. */
const ROW_PX = 28;
/** Rows drawn beyond the visible ones on each side, so a fast scroll never shows a blank edge. */
const OVERSCAN_ROWS = 6;
/** The list's height when it is full (fontsCards.css `.fonts-results`). */
const VIEW_PX = 200;

/** A result's quiet second word: free for commercial use where the provider says so, else its kind; nothing for none. */
function metaOf(family: CatalogFamily, free: string): string {
  if (family.license === 'itf-ffl' || family.license === 'ofl') {
    return free;
  }
  return family.category === 'other' ? '' : family.category;
}

function Results({
  found,
  picked,
  onPick,
}: {
  readonly found: readonly CatalogFamily[];
  readonly picked: CatalogFamily | undefined;
  readonly onPick: (family: CatalogFamily) => void;
}) {
  const translate = useTranslate();
  const [box, boxRef] = useElement<HTMLDivElement>();
  const [track, trackRef] = useElement<HTMLDivElement>();
  // The row the focus is in stays drawn when it is scrolled away from, so the focus is not lost with it.
  const [focused, setFocused] = useState<number | undefined>(undefined);
  const rowKey = useCallback((index: number) => found[index]?.id ?? index, [found]);
  const windowed = useWindowedList({
    count: found.length,
    rowSizePx: ROW_PX,
    rowKey,
    scroller: box,
    list: track,
    overscan: OVERSCAN_ROWS,
    wholeUpTo: 0,
    fallbackViewPx: VIEW_PX,
    pinned: [focused],
  });
  if (found.length === 0) {
    return <div className="seo-empty-line">{translate('fonts.online.noResults')}</div>;
  }
  return (
    <div
      ref={boxRef}
      className="fonts-results"
      role="listbox"
      aria-label={translate('fonts.online.results')}
      onFocus={(event) => setFocused(rowIndexOf(event.target))}
    >
      <div ref={trackRef} className="fonts-results-track" style={{ height: windowed.totalPx }}>
        {windowed.rows.map((row) => {
          const family = found[row.index];
          if (family === undefined) {
            return undefined;
          }
          return (
            <button
              key={family.id}
              type="button"
              role="option"
              data-index={row.index}
              aria-selected={picked?.id === family.id}
              aria-setsize={found.length}
              aria-posinset={row.index + 1}
              className={picked?.id === family.id ? 'fonts-result on' : 'fonts-result'}
              style={{ top: row.startPx }}
              data-result={family.id}
              onClick={() => onPick(family)}
            >
              <span className="fonts-result-name">{family.family}</span>
              <span className="seo-muted fonts-result-meta">{metaOf(family, translate('fontOrigins.freeCommercial'))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CatalogPicker({
  catalog,
  only,
  browse,
  provider,
  family,
  picked,
  onType,
  onPick,
}: {
  readonly catalog: CatalogAccess;
  /** `google`: only the families Google Fonts serves (Fontsource marks them). */
  readonly only: 'all' | 'google';
  /** `whole`: every family shows before anything is typed (an Adobe web project); `search`: a search first. */
  readonly browse: 'search' | 'whole';
  /** The provider's name, for the button that agrees to contact it. */
  readonly provider: string;
  readonly family: string;
  readonly picked: CatalogFamily | undefined;
  readonly onType: (family: string) => void;
  readonly onPick: (family: CatalogFamily) => void;
}) {
  const translate = useTranslate();
  const { formatDate } = useFormat();
  const [query, setQuery] = useState(picked === undefined ? family : '');
  const [settled, setSettled] = useState(query);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const load = catalog.load;
  // A web project's own list is shown whole before anything is typed; a provider's whole catalog waits for a search.
  const found = useMemo(() => {
    if (load.kind !== 'ready') {
      return [];
    }
    if (browse === 'whole' && settled.trim().length === 0) {
      return load.catalog.families;
    }
    return searchCatalog(load.catalog.families, settled, only);
  }, [load, settled, only, browse]);
  if (load.kind === 'off' || load.kind === 'failed') {
    return (
      <div className="fonts-field">
        <label className="fonts-field">
          <span className="fonts-label">
            {translate('fonts.online.family')}
            <InfoHint text={translate('fonts.online.familyHelp')} />
          </span>
          <Input
            type="text"
            value={family}
            maxLength={100}
            placeholder={translate('fonts.online.familyPlaceholder')}
            onChange={(event) => onType(event.target.value)}
          />
        </label>
        <button type="button" className="seo-button fonts-search-on" onClick={() => void catalog.turnOn()}>
          {translate('fonts.online.searchOn', { provider })}
        </button>
      </div>
    );
  }
  return (
    <div className="fonts-field">
      <SearchField label={translate('fonts.online.search')} value={query} clearLabel={translate('fonts.online.clear')} onChange={setQuery} />
      {load.kind === 'loading' ? (
        <div className="fonts-results" aria-busy="true">
          <SkeletonRows count={5} row={(width) => <Skeleton width={`${width}%`} height="22px" />} />
        </div>
      ) : (
        (browse === 'whole' || settled.trim().length > 0) && (
          <>
            <Results found={found} picked={picked} onPick={onPick} />
            <TipAnchor
              text={translate('fonts.online.listDate', { date: formatDate(new Date(load.catalog.fetchedMs), { dateStyle: 'medium' }) })}
              className="seo-muted fonts-list-date"
            >
              {translate('fontOrigins.fromProvider', { provider })}
            </TipAnchor>
          </>
        )
      )}
    </div>
  );
}

/** A fixed list shown whole, with no download and nothing to agree to: Google's icon families. */
export function FixedPicker({
  families,
  picked,
  onPick,
}: {
  readonly families: readonly CatalogFamily[];
  readonly picked: CatalogFamily | undefined;
  readonly onPick: (family: CatalogFamily) => void;
}) {
  return (
    <div className="fonts-field">
      <Results found={families} picked={picked} onPick={onPick} />
    </div>
  );
}
