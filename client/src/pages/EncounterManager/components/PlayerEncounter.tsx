import { handOnFocus } from "src/services/keyboard/handOnFocus.js";
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FiX } from "react-icons/fi";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import type { CampaignDTO, PastEncounterDTO } from "shared/DTO/campaigns/types.js";
import { SheetActionContext } from "src/app/contexts/SheetActionContext.js";
import { useSocketLost } from "src/hooks/useSocketLost.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { encounterPaths, parseEncounterPath } from "src/app/campaignSelection.js";
import { CampaignChooser, CampaignUnavailable } from "src/components/CampaignChooser/CampaignChooser.js";
import { isFreshRead, useCurrentEncounter, useEncounterHistory } from "src/api/query/useCampaignQueries.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { PlayerCurrentBoard } from "../api/dnd5e/encounters/query/useReactions.js";
import { LiveEncounter } from "./dnd5e/LiveEncounter/LiveEncounterView.js";
import { QUICK_SHEET_PARAM } from "./dnd5e/LiveEncounter/QuickSheet/useQuickSheetRoute.js";
import { CampaignStatsView } from "./Stats/CampaignStatsView.js";
import { formatEndDate } from "./shared/endDate.js";
import styles from "./PlayerEncounter.module.css";

/**
 * A player's Encounter destination for the selected campaign: the board of the campaign's current
 * encounter, or a waiting message when the GM has not started one. Which board is shown follows the
 * stored selection only; combat updates arrive on that board's own socket session.
 *
 * `/encounter-manager/:campaignId/:encounterId` opens one of the campaign's past fights instead,
 * read-only. It is only reached explicitly, from the past-fights menu; the Encounter tab and
 * "Open encounter" lead back to the current board.
 */
export const PlayerEncounter: React.FC = () => {
  const { pathname } = useLocation();
  const route = parseEncounterPath(pathname);
  const { selected, urlUnavailable } = useCampaignSelection();

  const redirect = route?.campaignId === null && selected;
  if (route && urlUnavailable && !redirect) return <div className="page-container"><CampaignUnavailable /></div>;
  if (!selected) return <div className="page-container"><CampaignChooser isGm={false} active={route !== null} /></div>;

  return <>
    {/* The Encounter tab names no campaign. The board stays mounted beside the redirect, with what was marked on it. */}
    {redirect && <Navigate replace to={encounterPaths.campaign(selected.id)} />}
    {/* Keyed by campaign: nothing of another campaign's answer or board survives a switch. */}
    {/* An address in another campaign waits while unsaved work is asked about: its past fight is not this campaign's. */}
    <CampaignBoard key={selected.id} campaign={selected} pastEncounterId={route?.campaignId === selected.id ? route.encounterId : null} active={route !== null} />
  </>;
};

const pastPath = (campaignId: number, fight: Pick<PastEncounterDTO, "id" | "runId">) =>
  encounterPaths.encounter(campaignId, fight.id) + "?run=" + encodeURIComponent(fight.runId ?? "");

const CampaignBoard: React.FC<{ campaign: CampaignDTO; pastEncounterId: number | null; active: boolean }> = ({
  campaign, pastEncounterId, active,
}) => {
  const [statsOpen, setStatsOpen] = useState(false);
  const location = useLocation();
  if ((!active || !new URLSearchParams(location.search).has("past")) && statsOpen) setStatsOpen(false);

  return (
    <div className={styles.campaignBoard}>
      <PastFightsMenu campaign={campaign} viewingId={pastEncounterId} onOpenStats={() => setStatsOpen(true)} />
      {pastEncounterId === null
        ? <CurrentBoard campaign={campaign} />
        : <PastBoard key={pastEncounterId + ":" + new URLSearchParams(location.search).get("run")} campaign={campaign} encounterId={pastEncounterId} />}
      {active && statsOpen && (
        <Dialog isOpen title={`Campaign Statistics · ${campaign.name}`} onClose={() => setStatsOpen(false)} className={styles.statsDialog}>
          <CampaignStatsView campaignId={campaign.id} isGm={false} />
        </Dialog>
      )}
    </div>
  );
};

const CurrentBoard: React.FC<{ campaign: CampaignDTO }> = ({ campaign }) => {
  const current = useCurrentEncounter(campaign.id);
  const transfer = useContext(SheetActionContext);
  const location = useLocation();
  const navigate = useNavigate();
  const waitingHeadingRef = useRef<HTMLHeadingElement>(null);
  // The board says this of itself. The waiting page has no other way to show that a Start would be missed.
  const offline = useSocketLost("/encounter", current.data === null);

  // Drop any leftover `?sheet` param (e.g. after a GM reset unmounts the board) so it does not
  // reopen the panel at the next Start, and rescue focus onto the waiting heading.
  useEffect(() => {
    if (current.data !== null) return;
    const route = parseEncounterPath(location.pathname);
    if (route?.campaignId !== campaign.id || route.encounterId !== null) return;
    transfer?.take(); // Nothing may carry over to a later Start.
    const params = new URLSearchParams(location.search);
    if (!params.has(QUICK_SHEET_PARAM)) return;
    params.delete(QUICK_SHEET_PARAM);
    const search = params.toString();
    let nextState = location.state;
    if (typeof location.state === "object" && location.state !== null && "quickSheet" in location.state) {
      const rest: Record<string, unknown> = { ...(location.state as Record<string, unknown>) };
      delete rest.quickSheet;
      nextState = Object.keys(rest).length > 0 ? rest : null;
    }
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace: true, state: nextState });
    const active = document.activeElement;
    if (!active || active === document.body) waitingHeadingRef.current?.focus();
  }, [campaign.id, transfer, current.data, location.hash, location.pathname, location.search, location.state, navigate]);

  if (current.isError && (current.data === undefined || !current.isFetchedAfterMount)) {
    return (
      <section className="page-container" role="alert">
        <p>Could not load {campaign.name}&apos;s encounter: {current.error.message}</p>
        <button type="button" className="btn btn-primary" onClick={() => void current.refetch()} disabled={current.isFetching}>Try again</button>
      </section>
    );
  }
  if (!current.isFetchedAfterMount || current.data === undefined) return <div className="page-container">Loading {campaign.name}…</div>;
  // The last answer stays on screen when a later read fails, with what was typed on it.
  const stale = current.isError && (
    <div className="alert alert-warning" role="alert">
      Could not check {campaign.name}&apos;s current encounter: {current.error.message}{" "}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void current.refetch()} disabled={current.isFetching}>Try again</button>
    </div>
  );
  if (current.data === null) {
    return (
      <section className="page-container" aria-labelledby="player-encounter-heading">
        <h2 id="player-encounter-heading" ref={waitingHeadingRef} tabIndex={-1}>{campaign.name}</h2>
        <p role="status">Waiting for the GM to start an encounter.</p>
        {offline && <p role="status">Reconnecting… A new encounter will appear when the connection is back.</p>}
        {stale}
      </section>
    );
  }

  const encounter = current.data;
  // A refused recap identifies only the board to withhold. Selection still comes from the campaign.
  if (new URLSearchParams(location.search).get("removed") === String(encounter.id)) return stale;

  // Keyed by encounter: a new start replaces the session, so packets of the old board are dropped.
  return (
    <>
      {stale}
      <PlayerCurrentBoard key={encounter.id} campaignId={campaign.id} encounterId={encounter.id}>
        <LiveEncounter
          system={encounter.system}
          campaignId={campaign.id}
          encounterId={encounter.id}
          isGm={false}
          selection={{ status: "selected", encounter, phase: null }}
          playerBoard={{ details: encounter }}
        />
      </PlayerCurrentBoard>
    </>
  );
};

/**
 * One past fight, read-only. Anything that is not (or no longer) in the campaign's history is refused, and so is an
 * address without `run`: it cannot say which run it meant. An empty `run` is a fight from before runs were recorded.
 */
const PastBoard: React.FC<{ campaign: CampaignDTO; encounterId: number }> = ({ campaign, encounterId }) => {
  const history = useEncounterHistory(campaign.id);
  const location = useLocation();
  const requested = new URLSearchParams(location.search).get("run");
  const encounter = history.data?.find((candidate) => candidate.id === encounterId);

  if (history.isError) {
    return (
      <section className="page-container" role="alert">
        <p>Could not load {campaign.name}&apos;s past fights: {history.error.message}</p>
        <button type="button" className="btn btn-primary" onClick={() => void history.refetch()} disabled={history.isFetching}>Try again</button>
      </section>
    );
  }
  if (!history.isFetchedAfterMount || !history.data) return <p role="status">Checking past fight…</p>;
  if (!encounter || encounter.campaignId !== campaign.id || encounter.runId === undefined || requested !== (encounter.runId ?? "")) {
    return <Navigate replace to={encounterPaths.campaign(campaign.id) + `?past=1&removed=${encounterId}`} />;
  }
  return (
    <LiveEncounter
      system={encounter.system}
      campaignId={campaign.id}
      encounterId={encounter.id}
      isGm={false}
      playerBoard={{ details: encounter, history: true, runId: encounter.runId, endedAt: encounter.endedAt }}
    />
  );
};

/**
 * The way into the campaign's history, and back to the current board while a past fight is open.
 * The list is read again each time it is opened, since a fight that was not on this player's board
 * may have ended meanwhile.
 */
const PastFightsMenu: React.FC<{ campaign: CampaignDTO; viewingId: number | null; onOpenStats: () => void }> = ({
  campaign, viewingId, onOpenStats,
}) => {
  const history = useEncounterHistory(campaign.id);
  const current = useCurrentEncounter(campaign.id);
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const open = params.has("past");
  const replacement = current.data && params.get("removed") === String(current.data.id);
  const [search, setSearch] = useState("");
  const place = useRef({ id: 0, top: 0 });
  const list = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const listId = `past-fights-${campaign.id}`;
  const rows = history.data?.filter(row => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  const ready = isFreshRead(history) && history.isFetchedAfterMount;
  const latest = ready && isFreshRead(current) && history.data?.[0]?.endedAt ? history.data[0] : undefined;
  const toggle = () => {
    if (open) {
      params.delete("past");
      // Closing the picker is not consent to enter a replacement.
      if (isFreshRead(current) && !replacement) params.delete("removed");
    } else {
      params.set("past", "1");
      void history.refetch();
    }
    navigate({ ...location, search: params.toString() }, { state: location.state, replace: open });
  };
  // Two rows that read alike, by name and date, get their numbers.
  const readsAs = (row: PastEncounterDTO) => `${row.name.trim()}\n${formatEndDate(row.endedAt) ?? ""}`;
  const reads = new Map<string, number>();
  for (const row of history.data ?? []) reads.set(readsAs(row), (reads.get(readsAs(row)) ?? 0) + 1);
  useLayoutEffect(() => {
    if (!open || !ready || !list.current || list.current.contains(document.activeElement)) return;
    const target = list.current.querySelector<HTMLElement>(`[data-fight="${place.current.id}"]`);
    // On a touch screen focus in the search would raise the keyboard over the fights.
    const start = window.matchMedia("(pointer: coarse)").matches ? list.current : list.current.querySelector("input");
    (target ?? start)?.focus({ preventScroll: true });
    list.current.scrollTop = target ? place.current.top : 0;
  }, [open, ready]);

  // The link pressed goes with the list, or with the past board. The keyboard goes on to the board it opens.
  const toBoard = (event: React.MouseEvent) => handOnFocus(event.currentTarget, () => document.querySelector<HTMLElement>(
    "#encounter-manager-page h1[tabindex], #player-encounter-heading"));

  return (
    <nav className={styles.pastFights} aria-label={`${campaign.name} encounters`}>
      {viewingId !== null || replacement ? (
        <Link to={encounterPaths.campaign(campaign.id)} className={styles.backLink} onClick={toBoard}>
          ← {current.data ? "Current encounter" : "Back to Encounter"}
        </Link>
      ) : current.data === null && latest && !open && (
        <Link className={styles.backLink} to={pastPath(campaign.id, latest)}>Latest · {latest.name}</Link>
      )}
      <button ref={launcher} type="button" className={`btn btn-secondary btn-sm ${styles.toggle}`} aria-expanded={open}
        aria-controls={listId} onClick={toggle}>Past fights</button>
      {open && (
        <div id={listId} role="group" aria-label="Past fights" tabIndex={-1} className={styles.list} ref={list}>
          <div className={styles.head}>
            <h2>Past fights</h2>
            <button type="button" className={styles.close} aria-label="Close past fights"
              onClick={() => { launcher.current?.focus(); toggle(); }}><FiX aria-hidden="true" /></button>
          </div>
          {params.has("removed") && <p role="status" className={styles.removed}>That fight is no longer in Past fights.</p>}
          <button type="button" className="btn btn-secondary" onClick={onOpenStats}>Campaign Stats</button>
          <input type="search" aria-label="Search past fights" placeholder="Search by name" value={search}
            onChange={event => setSearch(event.target.value)} />
          {history.isError ? <div role="alert">Could not load past fights.
            <button type="button" onClick={() => void history.refetch()}>Retry</button>
          </div> : !ready ? <p role="status">Loading…</p> : !history.data?.length ? (
            <p>No fight in {campaign.name} has ended yet.</p>
          ) : !rows?.length ? <p>No matching fights.</p> : (
            <ul>
              {rows.map(encounter => {
                const date = formatEndDate(encounter.endedAt);
                const number = reads.get(readsAs(encounter))! > 1 ? `#${encounter.id}` : undefined;
                return (
                  <li key={encounter.id}>
                    <Link data-fight={encounter.id} to={pastPath(campaign.id, encounter)}
                      aria-current={encounter.id === viewingId ? "page" : undefined}
                      onClick={event => {
                        place.current = { id: encounter.id, top: list.current?.scrollTop ?? 0 };
                        toBoard(event);
                      }}>
                      <span className={styles.fight}>
                        {encounter.name}
                        {(date || number) && <small>
                          {date && <>Ended <time dateTime={encounter.endedAt!}>{date}</time></>}
                          {date && number && " · "}{number}
                        </small>}
                      </span>
                      {isFreshRead(current) && current.data?.id === encounter.id ? <span className={styles.badge}>Current</span>
                        : encounter.id === viewingId && <span className={styles.badge}>Viewing</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </nav>
  );
};
