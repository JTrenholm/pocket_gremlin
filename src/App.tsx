import { useCallback, useEffect, useRef, useState } from 'react';
import { Briefcase, Dices } from 'lucide-react';
import { CALDERA_BAY_CARTRIDGE } from './cartridges/calderaBay';
import {
  getAllCartridges,
  getCartridgeById,
  getSavedActiveCartridgeId,
  mountCustomCartridgeJson,
  removeCustomCartridge,
  setSavedActiveCartridgeId,
} from './cartridges/registry';
import { CaseDrawer } from './components/CaseDrawer';
import type { CaseDrawerTab } from './components/CaseDrawer';
import { Dice3DOverlay } from './components/Dice3DOverlay';
import { GremlinLogo } from './components/GremlinLogo';
import { OracleModal } from './components/OracleModal';
import type { OracleJournalSubmitPayload } from './components/OracleModal';
import { PaperbackReader } from './components/PaperbackReader';
import type {
  LocalClipboardRoll,
  PendingTurn,
  TurnStatus,
} from './components/PaperbackReader';
import { runAdjudicator, runNarrator } from './engine/aiClient';
import type { AiCallMeta } from './engine/aiClient';
import {
  createLegacyRunner,
  exportNovelMarkdown,
  getNewlyTriggeredClocks,
} from './engine/campaignExtras';
import {
  applyTurnTransaction,
  createNewCampaign,
  formatGameTime,
  lintProse,
  normalizeCampaignState,
  parseNarrator,
  rollDeterministicD100,
  undoLastTurn,
} from './engine/gatekeeper';
import { commitManualJournalBeat } from './engine/oracle';
import {
  deleteCampaign,
  loadCampaign,
  loadProviderSettings,
  saveCampaign,
  saveProviderSettings,
} from './engine/storage';
import type { ProviderMode, ProviderSettings, ReaderFontSize } from './engine/storage';
import type {
  AdjudicationOutput,
  CampaignSnapshot,
  CampaignState,
  RollResolution,
  WorldCartridge,
  WorldClock,
  WoundLevel,
} from './engine/types';

const MAX_UNDO_SNAPSHOTS = 20;

const FONT_SIZE_ORDER: ReaderFontSize[] = ['sm', 'md', 'lg'];

function formatShortClock(totalMinutes: number): string {
  const full = formatGameTime(totalMinutes);
  const parts = full.split('·');
  return parts.length > 1 ? parts[1].trim() : full;
}

function makeSnapshot(state: CampaignState): CampaignSnapshot {
  return {
    turn: state.turn,
    rngState: state.rngState,
    alive: state.alive,
    deathCause: state.deathCause,
    location: state.location,
    gameClockMinutes: state.gameClockMinutes,
    sceneTension: state.sceneTension,
    dirtyCurrency: state.dirtyCurrency,
    cleanCurrency: state.cleanCurrency,
    heat: state.heat,
    woundLevel: state.woundLevel,
    bleeding: state.bleeding,
    bleedCounter: state.bleedCounter,
    stats: { ...state.stats },
    inventory: state.inventory.map((i) => ({ ...i })),
    npcs: state.npcs.map((n) => ({ ...n })),
    clocks: state.clocks.map((c) => ({ ...c })),
    sceneActors: state.sceneActors.map((a) => ({ ...a })),
    sceneLandmarks: state.sceneLandmarks.map((l) => ({ ...l })),
    arcSummary: state.arcSummary,
    canonFacts: [...state.canonFacts],
    beats: state.beats.map((b) => ({
      ...b,
      roll: b.roll ? { ...b.roll } : undefined,
      deltaSummary: [...b.deltaSummary],
    })),
    updatedAt: state.updatedAt,
  };
}

function findPendingClockEvents(
  clocks: WorldClock[],
  clockTickIds: string[]
): WorldClock[] {
  if (clockTickIds.length === 0) return [];
  const tickCounts = new Map<string, number>();
  for (const id of clockTickIds) {
    const cleaned = id.trim();
    if (!cleaned) continue;
    tickCounts.set(cleaned, (tickCounts.get(cleaned) ?? 0) + 1);
  }
  const triggered: WorldClock[] = [];
  for (const clock of clocks) {
    if (clock.triggered) continue;
    const ticks = tickCounts.get(clock.id) ?? 0;
    if (ticks > 0 && clock.filled + ticks >= clock.max) {
      triggered.push({ ...clock, filled: clock.max, triggered: true });
    }
  }
  return triggered;
}

function deriveInitialSeed(callsign: string): number {
  let hash = 0x51a7c0de ^ Date.now();
  for (let i = 0; i < callsign.length; i += 1) {
    hash = Math.imul(hash ^ callsign.charCodeAt(i), 0x01000193);
  }
  return hash >>> 0;
}

export default function App() {
  const [settings, setSettings] = useState<ProviderSettings>(() =>
    loadProviderSettings()
  );
  const [cartridges, setCartridges] = useState<WorldCartridge[]>(() =>
    getAllCartridges()
  );
  const [activeCartridgeId, setActiveCartridgeId] = useState<string>(() =>
    getSavedActiveCartridgeId()
  );
  const activeCartridge = getCartridgeById(activeCartridgeId);

  const [campaign, setCampaign] = useState<CampaignState | null>(() => {
    const savedId = getSavedActiveCartridgeId();
    const loaded = loadCampaign(savedId);
    return loaded ? normalizeCampaignState(loaded, getCartridgeById(savedId)) : null;
  });
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // First-run setup form state
  const [callsign, setCallsign] = useState('Vex');
  const [showSetupGeminiKey, setShowSetupGeminiKey] = useState(false);

  // Solo Fate Oracle modal & fallback RNG state (used if no campaign exists yet)
  const [oracleOpen, setOracleOpen] = useState(false);
  const [standaloneRng, setStandaloneRng] = useState<number>(() =>
    deriveInitialSeed('oracle')
  );

  // Turn orchestrator state
  const [turnStatus, setTurnStatus] = useState<TurnStatus>('idle');
  const [isRewriting, setIsRewriting] = useState(false);
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null);
  const [activeDiceOverlay, setActiveDiceOverlay] = useState<{
    roll: RollResolution;
    statLabel: string;
    pendingCommit?: { nextState: CampaignState; meta: AiCallMeta };
    error?: string;
  } | null>(null);
  const activeRollSeqRef = useRef(0);
  const [clipboardAction, setClipboardAction] = useState<string | null>(null);
  const [lastCallMeta, setLastCallMeta] = useState<AiCallMeta | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  // Case File drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<CaseDrawerTab>('ledger');

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (campaign) {
      saveCampaign(campaign);
    }
  }, [campaign]);

  const handleUpdateSettings = useCallback((next: ProviderSettings) => {
    const synced: ProviderSettings = {
      ...next,
      primaryModel: next.writerModel || next.primaryModel,
    };
    setSettings(synced);
    saveProviderSettings(synced);
  }, []);

  const handleTogglePureBookMode = useCallback(() => {
    setSettings((prev) => {
      const next: ProviderSettings = {
        ...prev,
        pureBookMode: !prev.pureBookMode,
      };
      saveProviderSettings(next);
      return next;
    });
  }, []);

  const handleCycleFontSize = useCallback(() => {
    setSettings((prev) => {
      const idx = FONT_SIZE_ORDER.indexOf(prev.readerFontSize);
      const nextSize = FONT_SIZE_ORDER[(idx + 1) % FONT_SIZE_ORDER.length];
      const next: ProviderSettings = {
        ...prev,
        readerFontSize: nextSize,
      };
      saveProviderSettings(next);
      return next;
    });
  }, []);

  const openDrawer = useCallback((tab: CaseDrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  }, []);

  const handleSelectCartridge = useCallback((nextId: string) => {
    activeRollSeqRef.current += 1;
    setSavedActiveCartridgeId(nextId);
    setActiveCartridgeId(nextId);
    const loaded = loadCampaign(nextId);
    setCampaign(loaded ? normalizeCampaignState(loaded, getCartridgeById(nextId)) : null);
    setTurnStatus('idle');
    setIsRewriting(false);
    setPendingTurn(null);
    setActiveDiceOverlay(null);
    setClipboardAction(null);
    setTurnError(null);
    setLastCallMeta(null);
    setDrawerOpen(false);
  }, []);

  const handleMountCartridgeJson = useCallback(
    (
      rawJson: string
    ): { ok: true; cartridge: WorldCartridge } | { ok: false; errors: string[] } => {
      const mounted = mountCustomCartridgeJson(rawJson);
      if (!mounted.ok) return mounted;
      setCartridges(getAllCartridges());
      handleSelectCartridge(mounted.cartridge.id);
      return mounted;
    },
    [handleSelectCartridge]
  );

  const handleDeleteCustomCartridge = useCallback(
    (id: string) => {
      const removed = removeCustomCartridge(id);
      if (!removed) return;
      setCartridges(getAllCartridges());
      if (id === activeCartridgeId) {
        activeRollSeqRef.current += 1;
        setActiveCartridgeId(CALDERA_BAY_CARTRIDGE.id);
        setSavedActiveCartridgeId(CALDERA_BAY_CARTRIDGE.id);
        setTurnStatus('idle');
        setIsRewriting(false);
        setPendingTurn(null);
        setActiveDiceOverlay(null);
        setClipboardAction(null);
        setTurnError(null);
        setLastCallMeta(null);
        const loaded = loadCampaign(CALDERA_BAY_CARTRIDGE.id);
        setCampaign(
          loaded ? normalizeCampaignState(loaded, CALDERA_BAY_CARTRIDGE) : null
        );
        if (!loaded) {
          setDrawerOpen(false);
        }
      }
    },
    [activeCartridgeId]
  );

  const handleStartCampaign = () => {
    const cleanCallsign = callsign.trim() || 'Vex';
    const fresh = createNewCampaign(
      activeCartridge,
      cleanCallsign,
      deriveInitialSeed(cleanCallsign)
    );
    saveCampaign(fresh);
    setCampaign(fresh);
    setPendingTurn(null);
    setClipboardAction(null);
    setTurnError(null);
    setLastCallMeta(null);
  };

  const executeNarrationStage = useCallback(
    async (
      currentCampaign: CampaignState,
      playerAction: string,
      adjudication: AdjudicationOutput,
      roll: RollResolution | null,
      nextRngState?: number
    ) => {
      setTurnStatus('narrating');
      setTurnError(null);

      const pendingClocks = findPendingClockEvents(
        currentCampaign.clocks,
        adjudication.clockTickIds
      );

      const narResult = await runNarrator(
        currentCampaign,
        activeCartridge,
        playerAction,
        roll,
        pendingClocks,
        settings
      );

      if (!narResult.ok) {
        setTurnStatus('idle');
        setTurnError(narResult.error);
        return;
      }

      const tx = applyTurnTransaction(currentCampaign, activeCartridge, {
        playerAction,
        adjudication,
        roll: roll ?? undefined,
        nextRngState,
        narrator: narResult.narrator,
      });

      setCampaign(tx.nextState);
      setLastCallMeta(narResult.meta);
      setPendingTurn(null);
      setTurnStatus('idle');
    },
    [activeCartridge, settings]
  );

  const handleSubmitAction = useCallback(
    async (playerAction: string) => {
      if (!campaign || !campaign.alive || turnStatus !== 'idle') return;
      setTurnError(null);

      if (settings.mode === 'clipboard') {
        setClipboardAction(playerAction);
        return;
      }

      setTurnStatus('adjudicating');
      const adjResult = await runAdjudicator(
        campaign,
        activeCartridge,
        playerAction,
        settings
      );

      if (!adjResult.ok) {
        setTurnStatus('idle');
        setTurnError(adjResult.error);
        return;
      }

      setLastCallMeta(adjResult.meta);
      const { adjudication } = adjResult;

      if (adjudication.impossibleReason.trim().length > 0) {
        setPendingTurn({ playerAction, adjudication });
        setTurnStatus('idle');
        return;
      }

      if (adjudication.requiresRoll) {
        setPendingTurn({ playerAction, adjudication });
        setTurnStatus('idle');
        return;
      }

      await executeNarrationStage(campaign, playerAction, adjudication, null);
    },
    [activeCartridge, campaign, executeNarrationStage, settings, turnStatus]
  );

  // Launch 3D Percentile Dice Overlay concurrently with Stage B runNarrator pre-fetch
  const handleCommitRoll = useCallback(() => {
    if (!campaign || !pendingTurn || turnStatus !== 'idle') return;
    const { playerAction, adjudication } = pendingTurn;
    const { resolution, nextRngState } = rollDeterministicD100(
      campaign,
      activeCartridge,
      adjudication
    );

    const rollSeq = activeRollSeqRef.current + 1;
    activeRollSeqRef.current = rollSeq;

    const currentCampaign = campaign;
    const currentCartridge = activeCartridge;
    const statLabel = currentCartridge.lexicon.statLabels[adjudication.stat];

    setPendingTurn(null);
    setTurnError(null);
    setTurnStatus('narrating');
    setActiveDiceOverlay({
      roll: resolution,
      statLabel,
    });

    const pendingClocks = findPendingClockEvents(
      currentCampaign.clocks,
      adjudication.clockTickIds
    );

    void runNarrator(
      currentCampaign,
      currentCartridge,
      playerAction,
      resolution,
      pendingClocks,
      settings
    ).then((narResult) => {
      if (activeRollSeqRef.current !== rollSeq) return;

      if (!narResult.ok) {
        setActiveDiceOverlay(null);
        setTurnStatus('idle');
        setTurnError(narResult.error);
        return;
      }

      const tx = applyTurnTransaction(currentCampaign, currentCartridge, {
        playerAction,
        adjudication,
        roll: resolution,
        nextRngState,
        narrator: narResult.narrator,
      });

      setTurnStatus('idle');
      setActiveDiceOverlay((prev) =>
        prev
          ? {
              ...prev,
              pendingCommit: {
                nextState: tx.nextState,
                meta: narResult.meta,
              },
            }
          : null
      );
    });
  }, [activeCartridge, campaign, pendingTurn, settings, turnStatus]);

  const handleDiceOverlayDone = useCallback(() => {
    if (!activeDiceOverlay?.pendingCommit) return;
    const { nextState, meta } = activeDiceOverlay.pendingCommit;
    setCampaign(nextState);
    setLastCallMeta(meta);
    setActiveDiceOverlay(null);
  }, [activeDiceOverlay]);

  const handleBackOutRoll = useCallback(() => {
    setPendingTurn(null);
    setTurnError(null);
  }, []);

  const handleCommitClipboardJson = useCallback(
    (
      playerAction: string,
      rawJson: string,
      localRoll: LocalClipboardRoll | null
    ): string | null => {
      if (!campaign || !campaign.alive) return 'Operator is no longer active.';

      const parsed = parseNarrator(rawJson);
      if (!parsed.ok) {
        return parsed.error;
      }

      const previousBeatProse = campaign.beats[campaign.beats.length - 1]?.prose;
      const lint = lintProse(parsed.value.prose, campaign.operatorName, previousBeatProse);
      const cleanNarrator = {
        ...parsed.value,
        prose: lint.cleanedProse,
      };

      const tx = applyTurnTransaction(campaign, activeCartridge, {
        playerAction,
        roll: localRoll?.resolution,
        nextRngState: localRoll?.nextRngState,
        narrator: cleanNarrator,
      });

      setCampaign(tx.nextState);
      setClipboardAction(null);
      setTurnError(null);
      setLastCallMeta({
        modelUsed: 'clipboard-bridge',
        estimatedTokens: 0,
        lintWarnings: lint.violations,
      });
      return null;
    },
    [activeCartridge, campaign]
  );

  // Solo Fate Oracle handlers
  const handleUpdateOracleRng = useCallback((nextRngState: number) => {
    setStandaloneRng(nextRngState);
    setCampaign((prev) =>
      prev ? { ...prev, rngState: nextRngState, updatedAt: Date.now() } : prev
    );
  }, []);

  const handleLogJournalBeat = useCallback(
    (payload: OracleJournalSubmitPayload) => {
      if (!campaign) return;
      const next = commitManualJournalBeat(campaign, {
        playerAction: payload.playerAction,
        prose: payload.prose,
        sceneHook: payload.sceneHook,
        location: payload.location,
        newCanonFact: payload.newCanonFact,
        roll: payload.roll,
        noteTag: payload.noteTag,
      });
      setCampaign(next);
      setLastCallMeta({
        modelUsed: 'solo-oracle',
        estimatedTokens: 0,
        lintWarnings: [],
      });
    },
    [campaign]
  );

  // Case Drawer State Actions (immutable + lossless Undo)
  const handleUndoTurn = useCallback(() => {
    if (!campaign) return;
    const restored = undoLastTurn(campaign);
    if (!restored) return;
    setCampaign(restored);
    setPendingTurn(null);
    setClipboardAction(null);
    setTurnError(null);
  }, [campaign]);

  const handleWashCash = useCallback(() => {
    if (
      !campaign ||
      !campaign.alive ||
      campaign.dirtyCurrency <= 0 ||
      campaign.bleeding ||
      campaign.woundLevel >= 3
    ) {
      return;
    }

    const gainedClean = Math.round(
      campaign.dirtyCurrency * activeCartridge.rules.launderRate
    );
    const snapshot = makeSnapshot(campaign);
    const nextUndo = [...campaign.undoStack, snapshot].slice(-MAX_UNDO_SNAPSHOTS);

    setCampaign({
      ...campaign,
      dirtyCurrency: 0,
      cleanCurrency: campaign.cleanCurrency + gainedClean,
      undoStack: nextUndo,
      updatedAt: Date.now(),
    });
  }, [activeCartridge, campaign]);

  const handleHeal = useCallback(() => {
    if (!campaign || !campaign.alive) return;
    if (campaign.woundLevel === 0 && !campaign.bleeding) return;
    if (campaign.cleanCurrency < activeCartridge.rules.healCostClean) return;

    const snapshot = makeSnapshot(campaign);
    const nextUndo = [...campaign.undoStack, snapshot].slice(-MAX_UNDO_SNAPSHOTS);
    const nextWound = Math.max(0, campaign.woundLevel - 1) as WoundLevel;

    setCampaign({
      ...campaign,
      cleanCurrency: campaign.cleanCurrency - activeCartridge.rules.healCostClean,
      woundLevel: nextWound,
      bleeding: false,
      bleedCounter: 0,
      undoStack: nextUndo,
      updatedAt: Date.now(),
    });
  }, [activeCartridge, campaign]);

  const handleUpdateCanonFacts = useCallback(
    (nextFacts: string[]) => {
      if (!campaign) return;
      setCampaign({
        ...campaign,
        canonFacts: nextFacts.slice(-12),
        updatedAt: Date.now(),
      });
    },
    [campaign]
  );

  const handleRemoveSceneActor = useCallback((index: number) => {
    setCampaign((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        sceneActors: prev.sceneActors.filter((_, i) => i !== index),
        updatedAt: Date.now(),
      };
    });
  }, []);

  const handleRemoveSceneLandmark = useCallback((index: number) => {
    setCampaign((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        sceneLandmarks: prev.sceneLandmarks.filter((_, i) => i !== index),
        updatedAt: Date.now(),
      };
    });
  }, []);

  const handleImportSave = useCallback(
    (loaded: CampaignState) => {
      const hydrated = normalizeCampaignState(loaded, activeCartridge);
      saveCampaign(hydrated);
      setCampaign(hydrated);
      setPendingTurn(null);
      setClipboardAction(null);
      setTurnError(null);
    },
    [activeCartridge]
  );

  const handleResetCampaign = useCallback(() => {
    activeRollSeqRef.current += 1;
    deleteCampaign(activeCartridge.id);
    setCampaign(null);
    setPendingTurn(null);
    setActiveDiceOverlay(null);
    setClipboardAction(null);
    setTurnError(null);
    setLastCallMeta(null);
    setTurnStatus('idle');
    setIsRewriting(false);
    setDrawerOpen(false);
  }, [activeCartridge.id]);

  // Locked-Dice Rewrite of the latest AI beat (preserves roll, RNG state, and undo stack depth)
  const latestBeat =
    campaign && campaign.beats.length > 0
      ? campaign.beats[campaign.beats.length - 1]
      : null;

  const canRewriteLatest = Boolean(
    campaign &&
      campaign.alive &&
      campaign.beats.length > 1 &&
      campaign.undoStack.length > 0 &&
      settings.mode !== 'clipboard' &&
      turnStatus === 'idle' &&
      !isRewriting &&
      !pendingTurn &&
      !activeDiceOverlay &&
      latestBeat &&
      latestBeat.playerAction.trim().length > 0 &&
      !latestBeat.deltaSummary.some(
        (s) => s.startsWith('Oracle:') || s.startsWith('Journal')
      )
  );

  const handleRewriteLatestBeat = useCallback(async () => {
    if (!campaign || !canRewriteLatest || !latestBeat) return;
    const originalCampaign = campaign;
    const reverted = undoLastTurn(originalCampaign);
    if (!reverted) return;

    const pendingClocks = getNewlyTriggeredClocks(reverted, originalCampaign);
    const lockedRoll = latestBeat.roll ?? null;

    setIsRewriting(true);
    setTurnStatus('narrating');
    setTurnError(null);

    try {
      const res = await runNarrator(
        reverted,
        activeCartridge,
        latestBeat.playerAction,
        lockedRoll,
        pendingClocks,
        settings,
        { avoidProse: latestBeat.prose }
      );

      if (!res.ok) {
        setTurnError(res.error);
        return;
      }

      const tx = applyTurnTransaction(reverted, activeCartridge, {
        playerAction: latestBeat.playerAction,
        roll: lockedRoll ?? undefined,
        nextRngState: originalCampaign.rngState,
        narrator: res.narrator,
      });

      setCampaign(tx.nextState);
      setLastCallMeta(res.meta);
    } finally {
      setIsRewriting(false);
      setTurnStatus('idle');
    }
  }, [activeCartridge, campaign, canRewriteLatest, latestBeat, settings]);

  const handleStartLegacyRunner = useCallback(
    (newName: string) => {
      if (!campaign) return;
      activeRollSeqRef.current += 1;
      const legacy = createLegacyRunner(campaign, activeCartridge, newName);
      saveCampaign(legacy);
      setCampaign(legacy);
      setPendingTurn(null);
      setActiveDiceOverlay(null);
      setClipboardAction(null);
      setTurnError(null);
      setLastCallMeta(null);
      setTurnStatus('idle');
      setIsRewriting(false);
      setDrawerOpen(false);
    },
    [activeCartridge, campaign]
  );

  const handleExportNovel = useCallback(() => {
    if (!campaign) return;
    const markdown = exportNovelMarkdown(campaign, activeCartridge);
    const slug =
      campaign.operatorName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'operator';
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${activeCartridge.id}-${slug}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [activeCartridge, campaign]);

  const handleCopyNovel = useCallback(async (): Promise<boolean> => {
    if (!campaign) return false;
    const markdown = exportNovelMarkdown(campaign, activeCartridge);
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch {
      return false;
    }
  }, [activeCartridge, campaign]);

  // -------------------------------------------------------------------------
  // First-Run Setup View (no saved campaign yet for the active cartridge)
  // -------------------------------------------------------------------------
  if (!campaign) {
    return (
      <div className="min-h-screen bg-[#121210] text-[#eae6dc] antialiased flex flex-col justify-center px-4 py-8 selection:bg-[#d97706]/30">
        <div className="w-full max-w-md mx-auto space-y-6">
          <header className="flex flex-col items-center text-center space-y-3">
            <GremlinLogo size={52} />
            <div className="space-y-1">
              <h1 className="font-serif text-3xl font-semibold tracking-wide text-[#eae6dc]">
                POCKET GREMLIN
              </h1>
              <p className="text-xs font-mono text-[#9a9488]">
                {activeCartridge.title} · {activeCartridge.genreTag}
              </p>
            </div>
            <p className="font-serif text-[15px] leading-relaxed text-[#cfc9bc] max-w-sm">
              {activeCartridge.settingBrief}
            </p>
          </header>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleStartCampaign();
            }}
            className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-5 space-y-5"
          >
            {/* Swappable World Cartridge selector when multiple worlds are mounted */}
            {cartridges.length > 1 && (
              <div className="space-y-1.5">
                <label
                  htmlFor="setup-world-select"
                  className="block text-xs font-medium text-[#cfc9bc]"
                >
                  World Cartridge
                </label>
                <select
                  id="setup-world-select"
                  value={activeCartridge.id}
                  onChange={(e) => handleSelectCartridge(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 text-sm text-[#eae6dc]"
                >
                  {cartridges.map((world) => (
                    <option key={world.id} value={world.id}>
                      {world.title} ({world.genreTag})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Callsign */}
            <div className="space-y-1.5">
              <label
                htmlFor="setup-callsign"
                className="block text-xs font-medium text-[#cfc9bc]"
              >
                Operator Callsign
              </label>
              <input
                id="setup-callsign"
                type="text"
                value={callsign}
                maxLength={24}
                onChange={(e) => setCallsign(e.target.value)}
                placeholder="Vex"
                className="w-full min-h-[44px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3.5 text-sm text-[#eae6dc]"
              />
            </div>

            {/* Inline Provider Picker */}
            <div className="space-y-3">
              <span className="block text-xs font-medium text-[#cfc9bc]">
                AI Narrator Engine
              </span>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#121210] border border-[#2b2924]">
                {(
                  [
                    { id: 'gemini', label: 'Gemini API' },
                    { id: 'ollama', label: 'Ollama' },
                    { id: 'clipboard', label: 'Clipboard' },
                  ] as Array<{ id: ProviderMode; label: string }>
                ).map((option) => {
                  const active = settings.mode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() =>
                        handleUpdateSettings({ ...settings, mode: option.id })
                      }
                      className={`min-h-[40px] px-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#d97706] text-[#121210]'
                          : 'text-[#9a9488] hover:text-[#eae6dc]'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              {settings.mode === 'gemini' && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="setup-gemini-api-key"
                    className="block text-[11px] font-medium text-[#cfc9bc]"
                  >
                    Gemini API Key
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="setup-gemini-api-key"
                      type={showSetupGeminiKey ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={settings.geminiApiKey}
                      onChange={(e) =>
                        handleUpdateSettings({
                          ...settings,
                          geminiApiKey: e.target.value,
                        })
                      }
                      placeholder="Paste Gemini API key (AIza...)"
                      className="flex-1 min-w-0 min-h-[42px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSetupGeminiKey((v) => !v)}
                      aria-label={showSetupGeminiKey ? 'Hide Gemini API key' : 'Show Gemini API key'}
                      className="min-h-[42px] px-2.5 rounded-lg border border-[#2d2b25] hover:bg-[#24221d] text-[11px] font-medium text-[#cfc9bc] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                    >
                      {showSetupGeminiKey ? 'Hide' : 'Show'}
                    </button>
                    {settings.geminiApiKey.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateSettings({
                            ...settings,
                            geminiApiKey: '',
                          })
                        }
                        aria-label="Clear Gemini API key"
                        className="min-h-[42px] px-2.5 rounded-lg border border-[#2d2b25] hover:bg-[#241616] text-[11px] font-medium text-[#9a9488] hover:text-[#fca5a5] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-[#8c8579] leading-snug">
                    Stored only in this browser&apos;s localStorage — sent directly to Google&apos;s Gemini API.
                  </p>
                </div>
              )}

              {settings.mode === 'ollama' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="url"
                    aria-label="Ollama Base URL"
                    value={settings.ollamaBaseUrl}
                    onChange={(e) =>
                      handleUpdateSettings({
                        ...settings,
                        ollamaBaseUrl: e.target.value,
                      })
                    }
                    placeholder="http://localhost:11434"
                    className="min-h-[42px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                  />
                  <input
                    type="text"
                    aria-label="Ollama Model"
                    value={settings.ollamaModel}
                    onChange={(e) =>
                      handleUpdateSettings({
                        ...settings,
                        ollamaModel: e.target.value,
                      })
                    }
                    placeholder="qwen2.5-coder:latest"
                    className="min-h-[42px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                  />
                </div>
              )}

              {settings.mode === 'clipboard' && (
                <p className="text-xs text-[#9a9488] leading-relaxed">
                  Zero-key offline mode. Copy compact turn packets to any AI chat and
                  paste flat JSON beats back directly.
                </p>
              )}
            </div>

            <div className="space-y-2.5">
              <button
                type="submit"
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#d97706] hover:bg-[#b45309] active:scale-[0.99] text-[#121210] font-semibold text-sm transition-colors cursor-pointer"
              >
                Open Chapter One
              </button>
              <button
                type="button"
                onClick={() => setOracleOpen(true)}
                className="w-full min-h-[42px] px-4 rounded-xl border border-[#2f2c26] hover:bg-[#24221d] text-xs font-medium text-[#cfc9bc] flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Dices className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                <span>Offline Solo Fate Oracle</span>
              </button>
            </div>
          </form>
        </div>

        <OracleModal
          open={oracleOpen}
          rngState={standaloneRng}
          currentLocation={activeCartridge.startingLocation}
          canLogToCampaign={false}
          onClose={() => setOracleOpen(false)}
          onUpdateRngState={handleUpdateOracleRng}
          onLogJournalBeat={handleLogJournalBeat}
        />
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Main 90%-Page / 10%-Chrome Reading Shell
  // -------------------------------------------------------------------------
  const woundedOrBleeding = !campaign.alive || campaign.woundLevel > 0 || campaign.bleeding;
  const shortWoundLabel = !campaign.alive
    ? 'DEAD'
    : campaign.bleeding
      ? `W${campaign.woundLevel}·BLD`
      : `W${campaign.woundLevel}`;
  const fullClockLabel = formatGameTime(campaign.gameClockMinutes);
  const shortClockLabel = formatShortClock(campaign.gameClockMinutes);

  return (
    <div className="min-h-screen bg-[#131210] text-[#e8e2d5] antialiased selection:bg-[#d97706]/30">
      {/* Ultra-Slim Paperback Top Bar */}
      <header className="sticky top-0 z-30 h-12 bg-[#131210]/95 backdrop-blur-md border-b border-[#26231e]">
        <div className="h-full max-w-[62ch] mx-auto px-4 sm:px-7 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <GremlinLogo size={22} />
            <span
              className="text-[11px] sm:text-[12.5px] uppercase tracking-[0.14em] text-[#cfc8ba] whitespace-nowrap"
              style={{
                fontFamily:
                  "Georgia, 'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', serif",
              }}
            >
              POCKET GREMLIN
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {/* Live Game Clock + Compact Cash / Wound Indicator */}
            <div className="flex items-center gap-1.5 sm:gap-2 font-mono text-[11px] tabular-nums whitespace-nowrap">
              <span
                title={fullClockLabel}
                className={`text-[#8c8579] ${woundedOrBleeding ? 'hidden sm:inline' : ''}`}
              >
                <span className="sm:hidden">{shortClockLabel}</span>
                <span className="hidden sm:inline">{fullClockLabel}</span>
              </span>
              <span
                className={`text-[#3e3a33] ${woundedOrBleeding ? 'hidden sm:inline' : ''}`}
                aria-hidden="true"
              >
                ·
              </span>
              <span title="Clean / Dirty cash">
                <span className="text-[#4ade80]">
                  {activeCartridge.lexicon.currencySymbol}
                  {campaign.cleanCurrency}
                </span>
                <span className="text-[#5e594f]">/</span>
                <span className="text-[#d97706]">
                  {activeCartridge.lexicon.currencySymbol}
                  {campaign.dirtyCurrency}
                </span>
              </span>
              {woundedOrBleeding && (
                <span
                  title={activeCartridge.lexicon.woundLabels[campaign.woundLevel]}
                  className="px-1.5 py-0.5 rounded bg-[#dc2626]/15 border border-[#dc2626]/40 text-[10px] text-[#ef4444] font-semibold"
                >
                  {shortWoundLabel}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => openDrawer('ledger')}
              className="min-h-[34px] px-2.5 rounded-lg border border-[#2c2822] hover:bg-[#1e1c18] text-xs font-medium text-[#e8e2d5] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <Briefcase className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
              <span>Case</span>
            </button>
          </div>
        </div>
      </header>

      <PaperbackReader
        campaign={campaign}
        cartridge={activeCartridge}
        settings={settings}
        pureBookMode={settings.pureBookMode}
        readerFontSize={settings.readerFontSize}
        status={turnStatus}
        pendingTurn={pendingTurn}
        clipboardAction={clipboardAction}
        lastCallMeta={lastCallMeta}
        turnError={turnError}
        onDismissError={() => setTurnError(null)}
        onSubmitAction={handleSubmitAction}
        onCommitRoll={handleCommitRoll}
        onBackOutRoll={handleBackOutRoll}
        onDismissClipboard={() => setClipboardAction(null)}
        onCommitClipboardJson={handleCommitClipboardJson}
        onOpenSettings={() => openDrawer('rig')}
        onOpenCaseForUndo={() => openDrawer('rig')}
        onStartNewOperator={handleResetCampaign}
        onTogglePureBookMode={handleTogglePureBookMode}
        onCycleFontSize={handleCycleFontSize}
        canRewriteLatest={canRewriteLatest}
        isRewriting={isRewriting}
        onRewriteLatest={handleRewriteLatestBeat}
        onStartLegacyRunner={handleStartLegacyRunner}
      />

      <CaseDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        campaign={campaign}
        cartridge={activeCartridge}
        cartridges={cartridges}
        isOnline={isOnline}
        settings={settings}
        onClose={() => setDrawerOpen(false)}
        onOpenOracle={() => {
          setDrawerOpen(false);
          setOracleOpen(true);
        }}
        onSelectCartridge={handleSelectCartridge}
        onMountCartridgeJson={handleMountCartridgeJson}
        onDeleteCustomCartridge={handleDeleteCustomCartridge}
        onWashCash={handleWashCash}
        onHeal={handleHeal}
        onUpdateCanonFacts={handleUpdateCanonFacts}
        onRemoveSceneActor={handleRemoveSceneActor}
        onRemoveSceneLandmark={handleRemoveSceneLandmark}
        onUpdateSettings={handleUpdateSettings}
        onUndoTurn={handleUndoTurn}
        onImportSave={handleImportSave}
        onResetCampaign={handleResetCampaign}
        onExportNovel={handleExportNovel}
        onCopyNovel={handleCopyNovel}
      />

      <OracleModal
        open={oracleOpen}
        rngState={campaign.rngState}
        currentLocation={campaign.location}
        canLogToCampaign={campaign.alive}
        onClose={() => setOracleOpen(false)}
        onUpdateRngState={handleUpdateOracleRng}
        onLogJournalBeat={handleLogJournalBeat}
      />

      {activeDiceOverlay && (
        <Dice3DOverlay
          roll={activeDiceOverlay.roll}
          statLabel={activeDiceOverlay.statLabel}
          isNarrating={!activeDiceOverlay.pendingCommit}
          onDone={handleDiceOverlayDone}
        />
      )}
    </div>
  );
}
