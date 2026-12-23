import { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Dices,
  Download,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  exportCartridgeJson,
  isBuiltInCartridge,
} from '../cartridges/registry';
import { listAvailableGeminiModels } from '../engine/aiClient';
import { runChaosGauntlet } from '../engine/fuzzer';
import type { GauntletReport } from '../engine/fuzzer';
import { formatGameTime } from '../engine/gatekeeper';
import {
  exportCampaignJson,
  importCampaignJson,
  loadCampaign,
} from '../engine/storage';
import type { ProviderMode, ProviderSettings } from '../engine/storage';
import type {
  CampaignState,
  NpcDisposition,
  SceneTension,
  StatKey,
  WorldCartridge,
  WoundLevel,
} from '../engine/types';

export type CaseDrawerTab = 'ledger' | 'city' | 'rig';

export interface CaseDrawerProps {
  open: boolean;
  initialTab: CaseDrawerTab;
  campaign: CampaignState;
  cartridge: WorldCartridge;
  cartridges: WorldCartridge[];
  isOnline: boolean;
  settings: ProviderSettings;
  onClose: () => void;
  onOpenOracle: () => void;
  onSelectCartridge: (id: string) => void;
  onMountCartridgeJson: (
    rawJson: string
  ) => { ok: true; cartridge: WorldCartridge } | { ok: false; errors: string[] };
  onDeleteCustomCartridge: (id: string) => void;
  onWashCash: () => void;
  onHeal: () => void;
  onUpdateCanonFacts: (facts: string[]) => void;
  onRemoveSceneActor: (index: number) => void;
  onRemoveSceneLandmark: (index: number) => void;
  onUpdateSettings: (next: ProviderSettings) => void;
  onUndoTurn: () => void;
  onImportSave: (state: CampaignState) => void;
  onResetCampaign: () => void;
  onExportNovel: () => void;
  onCopyNovel: () => Promise<boolean> | boolean;
}

const WOUND_PENALTIES: Record<WoundLevel, number> = {
  0: 0,
  1: -5,
  2: -15,
  3: -30,
};

const PRESET_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.5-pro',
];

const TENSION_STYLES: Record<SceneTension, { label: string; badgeClass: string }> = {
  quiet: {
    label: 'QUIET',
    badgeClass: 'text-[#4ade80] border-[#4ade80]/30 bg-[#4ade80]/10',
  },
  tense: {
    label: 'TENSE',
    badgeClass: 'text-[#d97706] border-[#d97706]/35 bg-[#d97706]/10',
  },
  hot: {
    label: 'HOT',
    badgeClass: 'text-[#ef4444] border-[#ef4444]/35 bg-[#ef4444]/10',
  },
};

const DISPOSITION_COLORS: Record<NpcDisposition, string> = {
  hostile: 'text-[#ef4444]',
  wary: 'text-[#d97706]',
  neutral: 'text-[#b5afa2]',
  allied: 'text-[#4ade80]',
  dead: 'text-[#6e6a61] line-through',
};

export function CaseDrawer({
  open,
  initialTab,
  campaign,
  cartridge,
  cartridges,
  isOnline,
  settings,
  onClose,
  onOpenOracle,
  onSelectCartridge,
  onMountCartridgeJson,
  onDeleteCustomCartridge,
  onWashCash,
  onHeal,
  onUpdateCanonFacts,
  onRemoveSceneActor,
  onRemoveSceneLandmark,
  onUpdateSettings,
  onUndoTurn,
  onImportSave,
  onResetCampaign,
  onExportNovel,
  onCopyNovel,
}: CaseDrawerProps) {
  const [activeTab, setActiveTab] = useState<CaseDrawerTab>(initialTab);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDeleteWorldId, setConfirmDeleteWorldId] = useState<string | null>(null);

  // Story Canon editing state
  const [newFact, setNewFact] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingText, setEditingText] = useState('');

  // Save import & Manuscript export state
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [copiedNovel, setCopiedNovel] = useState(false);

  // Custom World Cartridge mount state
  const [showMountWorld, setShowMountWorld] = useState(false);
  const [worldJsonText, setWorldJsonText] = useState('');
  const [worldMountFeedback, setWorldMountFeedback] = useState<{
    ok: boolean;
    messages: string[];
  } | null>(null);

  // On-demand Chaos Gauntlet modal/inline report
  const [gauntletReport, setGauntletReport] = useState<GauntletReport | null>(null);

  // Live Gemini model discovery & BYOK key visibility state
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [liveModels, setLiveModels] = useState<string[]>([]);
  const [testingModels, setTestingModels] = useState(false);
  const [modelTestStatus, setModelTestStatus] = useState<{
    ok: boolean;
    msg: string;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setConfirmUndo(false);
      setConfirmReset(false);
      setConfirmDeleteWorldId(null);
      setImportFeedback(null);
      setWorldMountFeedback(null);
      setCopiedNovel(false);
      setShowGeminiKey(false);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!confirmDeleteWorldId) return;
    const timer = window.setTimeout(() => {
      setConfirmDeleteWorldId(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteWorldId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const usedSlots = campaign.inventory.reduce((sum, item) => sum + item.slots, 0);
  const woundPenalty = WOUND_PENALTIES[campaign.woundLevel];
  const launderPercent = Math.round(cartridge.rules.launderRate * 100);
  const washedPreview = Math.round(campaign.dirtyCurrency * cartridge.rules.launderRate);

  const canWash =
    campaign.alive &&
    campaign.dirtyCurrency > 0 &&
    !campaign.bleeding &&
    campaign.woundLevel < 3;

  const washDisabledReason = !campaign.alive
    ? 'Operator deceased'
    : campaign.bleeding || campaign.woundLevel >= 3
      ? 'Stabilize wounds before washing cash'
      : campaign.dirtyCurrency <= 0
        ? 'No dirty cash on hand'
        : '';

  const needsStitch = campaign.woundLevel > 0 || campaign.bleeding;
  const canHeal =
    campaign.alive &&
    needsStitch &&
    campaign.cleanCurrency >= cartridge.rules.healCostClean;

  const healDisabledReason = !campaign.alive
    ? 'Operator deceased'
    : !needsStitch
      ? 'No injuries to stitch'
      : campaign.cleanCurrency < cartridge.rules.healCostClean
        ? `Requires $${cartridge.rules.healCostClean} clean`
        : '';

  const availableGeminiModels = Array.from(
    new Set([...liveModels, ...PRESET_GEMINI_MODELS])
  );
  const currentWriterModel = settings.writerModel || settings.primaryModel;
  const currentRefereeModel = settings.refereeModel || settings.primaryModel;
  const isKnownWriterModel = availableGeminiModels.includes(currentWriterModel);
  const isKnownRefereeModel = availableGeminiModels.includes(currentRefereeModel);
  const formattedClock = formatGameTime(campaign.gameClockMinutes);
  const tensionMeta = TENSION_STYLES[campaign.sceneTension] ?? TENSION_STYLES.tense;

  const handleTestAndFetchModels = async () => {
    setTestingModels(true);
    setModelTestStatus(null);
    const result = await listAvailableGeminiModels(settings.geminiApiKey);
    setTestingModels(false);

    if (!result.ok) {
      setModelTestStatus({ ok: false, msg: result.error });
      return;
    }

    setLiveModels(result.models);
    setModelTestStatus({
      ok: true,
      msg: `Connected · Loaded ${result.models.length} live models`,
    });

    const topNonLiteFlash =
      result.models.find((m) => {
        const l = m.toLowerCase();
        return l.includes('flash') && !l.includes('lite');
      }) ?? result.models[0];

    const topFlashLite =
      result.models.find((m) => m.toLowerCase().includes('flash-lite')) ??
      result.models.find((m) => m.toLowerCase().includes('flash')) ??
      result.models[0];

    const writerInLive = result.models.includes(currentWriterModel);
    const refereeInLive = result.models.includes(currentRefereeModel);

    if (!writerInLive || !refereeInLive) {
      const nextWriter = writerInLive ? currentWriterModel : topNonLiteFlash;
      const nextReferee = refereeInLive ? currentRefereeModel : topFlashLite;
      const nextFallbacks = Array.from(
        new Set([nextReferee, ...result.models.filter((m) => m !== nextWriter)])
      ).slice(0, 3);

      onUpdateSettings({
        ...settings,
        writerModel: nextWriter,
        primaryModel: nextWriter,
        refereeModel: nextReferee,
        fallbackModels:
          nextFallbacks.length > 0 ? nextFallbacks : settings.fallbackModels,
      });
    }
  };

  const handleAddCanon = () => {
    const trimmed = newFact.trim();
    if (!trimmed) return;
    onUpdateCanonFacts([...campaign.canonFacts, trimmed].slice(-12));
    setNewFact('');
  };

  const handleDeleteCanon = (index: number) => {
    onUpdateCanonFacts(campaign.canonFacts.filter((_, i) => i !== index));
    if (editingIndex === index) {
      setEditingIndex(null);
      setEditingText('');
    }
  };

  const handleSaveEditCanon = (index: number) => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    onUpdateCanonFacts(
      campaign.canonFacts.map((fact, i) => (i === index ? trimmed : fact))
    );
    setEditingIndex(null);
    setEditingText('');
  };

  const handleExportDownload = () => {
    const json = exportCampaignJson(campaign);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `pocket-gremlin-${cartridge.id}-turn-${campaign.turn}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyNovelClick = async () => {
    const ok = await onCopyNovel();
    if (ok) {
      setCopiedNovel(true);
      window.setTimeout(() => setCopiedNovel(false), 2000);
    }
  };

  const handleImportSubmit = (raw: string) => {
    const result = importCampaignJson(raw, cartridge.id);
    if (!result.ok) {
      setImportFeedback({ ok: false, msg: result.error });
      return;
    }
    onImportSave(result.state);
    setImportFeedback({
      ok: true,
      msg: `Loaded "${result.state.operatorName}" (Turn ${result.state.turn}).`,
    });
    setImportText('');
    setShowImport(false);
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      handleImportSubmit(text);
    } catch {
      setImportFeedback({ ok: false, msg: 'Could not read selected file.' });
    }
  };

  const handleExportWorldDownload = () => {
    const json = exportCartridgeJson(cartridge);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${cartridge.id}.world.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleMountWorldSubmit = (raw: string) => {
    const res = onMountCartridgeJson(raw);
    if (!res.ok) {
      setWorldMountFeedback({ ok: false, messages: res.errors });
      return;
    }
    setWorldMountFeedback({
      ok: true,
      messages: [`Mounted "${res.cartridge.title}" (${res.cartridge.id}).`],
    });
    setWorldJsonText('');
    setShowMountWorld(false);
  };

  const handleMountWorldFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      handleMountWorldSubmit(text);
    } catch {
      setWorldMountFeedback({
        ok: false,
        messages: ['Could not read selected world cartridge file.'],
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Case File Drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md h-full bg-[#151411] border-l border-[#2b2924] text-[#eae6dc] flex flex-col shadow-2xl">
        {/* Drawer Header */}
        <div className="px-4 py-3 border-b border-[#2b2924] shrink-0 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-serif text-lg font-medium text-[#eae6dc] leading-tight">
                  Case File
                </h2>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider border ${
                    isOnline
                      ? 'text-[#4ade80] border-[#4ade80]/30 bg-[#4ade80]/10'
                      : 'text-[#d97706] border-[#d97706]/35 bg-[#d97706]/10'
                  }`}
                >
                  {isOnline ? (
                    <Wifi className="w-2.5 h-2.5" aria-hidden="true" />
                  ) : (
                    <WifiOff className="w-2.5 h-2.5" aria-hidden="true" />
                  )}
                  <span>{isOnline ? 'ONLINE' : 'OFFLINE — ORACLE READY'}</span>
                </span>
              </div>
              <p className="text-[11px] font-mono text-[#9a9488] tabular-nums truncate">
                {cartridge.title} · Turn {campaign.turn} · {formattedClock}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Case File"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-lg text-[#9a9488] hover:text-[#eae6dc] hover:bg-[#22201c] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenOracle}
            className="w-full min-h-[40px] px-3 rounded-lg bg-[#1d1b17] hover:bg-[#27241f] border border-[#343129] text-xs font-medium text-[#eae6dc] flex items-center justify-between gap-2 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Dices className="w-4 h-4 text-[#d97706]" aria-hidden="true" />
              <span>Solo Fate Oracle</span>
            </span>
            <span className="font-mono text-[10px] text-[#9a9488]">
              Offline 3D d100 · Sparks
            </span>
          </button>
        </div>

        {/* 3-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Case File sections"
          className="grid grid-cols-3 gap-1 p-2 border-b border-[#2b2924] bg-[#121210] shrink-0"
        >
          {(
            [
              { id: 'ledger', label: 'Ledger' },
              { id: 'city', label: 'City' },
              { id: 'rig', label: 'Rig & AI' },
            ] as const
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(tab.id);
                  setConfirmDeleteWorldId(null);
                }}
                className={`min-h-[40px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  selected
                    ? 'bg-[#25231e] text-[#eae6dc]'
                    : 'text-[#9a9488] hover:text-[#eae6dc]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Tab Content */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {/* TAB 1: LEDGER */}
          {activeTab === 'ledger' && (
            <>
              <section className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#26241f]">
                  <span className="font-mono text-[11px] text-[#9a9488] tabular-nums">
                    {formattedClock}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] tracking-wider ${tensionMeta.badgeClass}`}
                  >
                    {tensionMeta.label}
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <p className="font-serif text-base font-medium text-[#eae6dc]">
                      {campaign.operatorName}
                    </p>
                    <p className="text-xs text-[#9a9488]">{campaign.location}</p>
                  </div>
                  <div className="text-right font-mono text-xs shrink-0">
                    <span
                      className={
                        !campaign.alive || campaign.woundLevel >= 2
                          ? 'text-[#ef4444]'
                          : campaign.woundLevel === 1
                            ? 'text-[#d97706]'
                            : 'text-[#4ade80]'
                      }
                    >
                      {!campaign.alive
                        ? 'FLATLINED'
                        : cartridge.lexicon.woundLabels[campaign.woundLevel]}
                    </span>
                    {campaign.bleeding && campaign.alive && (
                      <p className="text-[11px] text-[#ef4444]">
                        BLEEDING ({campaign.bleedCounter}/{cartridge.rules.bleedEveryNTurns})
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#26241f] font-mono tabular-nums">
                  <div className="rounded-lg bg-[#131210] border border-[#26241f] p-2.5">
                    <p className="text-[11px] text-[#9a9488]">
                      {cartridge.lexicon.dirtyCurrency} Cash
                    </p>
                    <p className="text-base font-medium text-[#d97706]">
                      {cartridge.lexicon.currencySymbol}
                      {campaign.dirtyCurrency.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#131210] border border-[#26241f] p-2.5">
                    <p className="text-[11px] text-[#9a9488]">
                      {cartridge.lexicon.cleanCurrency} Cash
                    </p>
                    <p className="text-base font-medium text-[#4ade80]">
                      {cartridge.lexicon.currencySymbol}
                      {campaign.cleanCurrency.toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between font-mono text-xs tabular-nums">
                    <span className="text-[#9a9488]">{cartridge.lexicon.heatLabel}</span>
                    <span
                      className={
                        campaign.heat >= 70
                          ? 'text-[#ef4444]'
                          : campaign.heat >= 35
                            ? 'text-[#d97706]'
                            : 'text-[#eae6dc]'
                      }
                    >
                      {campaign.heat} / {cartridge.rules.maxHeat}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#26241f] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        campaign.heat >= 70 ? 'bg-[#ef4444]' : 'bg-[#d97706]'
                      }`}
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((campaign.heat / cartridge.rules.maxHeat) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              </section>

              {/* Safehouse Actions */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-medium text-[#b5afa2]">Safehouse Actions</h3>
                <div className="space-y-2">
                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-[#eae6dc]">
                        Wash Dirty Cash
                      </span>
                      <span className="font-mono text-xs text-[#9a9488] tabular-nums">
                        {launderPercent}% yield
                      </span>
                    </div>
                    <p className="text-xs text-[#9a9488] font-mono tabular-nums">
                      {campaign.dirtyCurrency > 0
                        ? `Converts $${campaign.dirtyCurrency} Dirty → +$${washedPreview} Clean`
                        : 'Converts all dirty cash through Vesper Pawn.'}
                    </p>
                    <button
                      type="button"
                      disabled={!canWash}
                      onClick={onWashCash}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#25231e] hover:bg-[#302d26] disabled:opacity-45 text-xs font-medium text-[#eae6dc] transition-colors cursor-pointer disabled:cursor-not-allowed"
                    >
                      {canWash
                        ? `Wash $${campaign.dirtyCurrency} → +$${washedPreview} Clean`
                        : washDisabledReason}
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-[#eae6dc]">
                        Back-Alley Stitch
                      </span>
                      <span className="font-mono text-xs text-[#d97706] tabular-nums">
                        ${cartridge.rules.healCostClean} Clean
                      </span>
                    </div>
                    <p className="text-xs text-[#9a9488]">
                      Reduces wound severity by 1 tier and stops active bleeding.
                    </p>
                    <button
                      type="button"
                      disabled={!canHeal}
                      onClick={onHeal}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#25231e] hover:bg-[#302d26] disabled:opacity-45 text-xs font-medium text-[#eae6dc] transition-colors cursor-pointer disabled:cursor-not-allowed"
                    >
                      {canHeal
                        ? `Pay $${cartridge.rules.healCostClean} Clean & Stitch`
                        : healDisabledReason}
                    </button>
                  </div>
                </div>
              </section>

              {/* 4 Stats */}
              <section className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-medium text-[#b5afa2]">Operator Stats</h3>
                  {woundPenalty < 0 && (
                    <span className="font-mono text-[11px] text-[#ef4444] tabular-nums">
                      Wound penalty {woundPenalty}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                  {(['nerve', 'hands', 'eyes', 'talk'] as StatKey[]).map((key) => {
                    const base = campaign.stats[key];
                    const effective = base + woundPenalty;
                    return (
                      <div
                        key={key}
                        className="rounded-lg bg-[#1a1916] border border-[#2b2924] px-3 py-2 flex items-baseline justify-between"
                      >
                        <span className="text-xs text-[#9a9488]">
                          {cartridge.lexicon.statLabels[key]}
                        </span>
                        <span className="text-sm text-[#eae6dc]">
                          {effective >= 0 ? `+${effective}` : effective}
                          {woundPenalty < 0 && (
                            <span className="text-[10px] text-[#7c766b] ml-1">
                              ({base >= 0 ? `+${base}` : base})
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Carry-Slot Inventory */}
              <section className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-medium text-[#b5afa2]">Carry-Slot Gear</h3>
                  <span className="font-mono text-xs text-[#9a9488] tabular-nums">
                    {usedSlots} / {cartridge.rules.carrySlotCap} slots
                  </span>
                </div>
                {campaign.inventory.length === 0 ? (
                  <p className="text-xs text-[#807a6e] italic">Pockets empty.</p>
                ) : (
                  <ul className="divide-y divide-[#25231e] rounded-xl bg-[#1a1916] border border-[#2b2924] overflow-hidden">
                    {campaign.inventory.map((item) => (
                      <li key={item.id} className="p-3 space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm font-medium text-[#eae6dc]">
                            {item.name}
                          </span>
                          <span className="font-mono text-[11px] text-[#9a9488] tabular-nums shrink-0">
                            {item.slots}s · {item.concealable ? 'Concealable' : 'Bulky'}
                          </span>
                        </div>
                        <p className="text-xs text-[#9a9488]">{item.note}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {/* TAB 2: CITY */}
          {activeTab === 'city' && (
            <>
              {/* Current Scene Blocking Card */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-[#b5afa2]">
                    Current Scene Blocking
                  </h3>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-[#9a9488] tabular-nums">
                      {formattedClock}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border font-mono text-[10px] tracking-wider ${tensionMeta.badgeClass}`}
                    >
                      {tensionMeta.label}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3.5">
                  <p className="text-xs font-serif text-[#cfc9bc] pb-2 border-b border-[#25231e]">
                    {campaign.location}
                  </p>

                  {/* Active Scene Actors */}
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-[#8c8579]">
                        Present Actors ({campaign.sceneActors.length})
                      </span>
                    </div>
                    {campaign.sceneActors.length === 0 ? (
                      <p className="text-xs text-[#7d766b] italic">
                        No other actors locked in the immediate scene.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {campaign.sceneActors.map((actor, idx) => (
                          <li
                            key={`${actor.name}-${idx}`}
                            className="rounded-lg bg-[#131210] border border-[#26241f] p-2.5 flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0 space-y-0.5 text-xs">
                              <p className="font-medium text-[#eae6dc]">
                                {actor.name}
                                {actor.position && (
                                  <span className="font-normal text-[#9a9488]">
                                    {' '}
                                    · {actor.position}
                                  </span>
                                )}
                              </p>
                              {actor.doing && (
                                <p className="text-[#cfc9bc] leading-snug">{actor.doing}</p>
                              )}
                              {actor.motive && (
                                <p className="text-[11px] text-[#8c8579] leading-snug">
                                  Motive: {actor.motive}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => onRemoveSceneActor(idx)}
                              aria-label={`Remove actor ${actor.name}`}
                              title="Remove phantom actor from scene"
                              className="min-h-[32px] min-w-[32px] -mt-0.5 -mr-0.5 flex items-center justify-center rounded text-[#7d766b] hover:text-[#ef4444] hover:bg-[#241616] transition-colors shrink-0 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Active Scene Landmarks */}
                  <div className="space-y-2 pt-2 border-t border-[#25231e]">
                    <span className="block text-[11px] font-mono uppercase tracking-wider text-[#8c8579]">
                      Scene Landmarks ({campaign.sceneLandmarks.length})
                    </span>
                    {campaign.sceneLandmarks.length === 0 ? (
                      <p className="text-xs text-[#7d766b] italic">
                        No fixed landmarks recorded in this location.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {campaign.sceneLandmarks.map((lm, idx) => (
                          <li
                            key={`${lm.name}-${idx}`}
                            className="rounded-lg bg-[#131210] border border-[#26241f] p-2.5 flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0 space-y-0.5 text-xs">
                              <p className="font-medium text-[#eae6dc]">
                                {lm.name}
                                {lm.distance && (
                                  <span className="font-mono text-[11px] font-normal text-[#d97706]">
                                    {' '}
                                    · {lm.distance}
                                  </span>
                                )}
                              </p>
                              {lm.state && (
                                <p className="text-[11.5px] text-[#9a9488] leading-snug">
                                  {lm.state}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => onRemoveSceneLandmark(idx)}
                              aria-label={`Remove landmark ${lm.name}`}
                              title="Remove phantom landmark from scene"
                              className="min-h-[32px] min-w-[32px] -mt-0.5 -mr-0.5 flex items-center justify-center rounded text-[#7d766b] hover:text-[#ef4444] hover:bg-[#241616] transition-colors shrink-0 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </section>

              {/* Active World Clocks */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-medium text-[#b5afa2]">
                  Active World Clocks ({campaign.clocks.length})
                </h3>
                <ul className="space-y-3 rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5">
                  {campaign.clocks.map((clock) => (
                    <li key={clock.id} className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-medium text-[#eae6dc]">
                          {clock.label}
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums shrink-0 ${
                            clock.triggered ? 'text-[#ef4444]' : 'text-[#d97706]'
                          }`}
                        >
                          {clock.filled}/{clock.max}{' '}
                          {clock.triggered ? 'TRIGGERED' : 'TICKING'}
                        </span>
                      </div>
                      <div
                        className="grid gap-1"
                        style={{
                          gridTemplateColumns: `repeat(${clock.max}, minmax(0, 1fr))`,
                        }}
                      >
                        {Array.from({ length: clock.max }, (_, seg) => (
                          <div
                            key={seg}
                            className={`h-1.5 rounded-sm ${
                              seg < clock.filled
                                ? clock.triggered
                                  ? 'bg-[#ef4444]'
                                  : 'bg-[#d97706]'
                                : 'bg-[#2a2823]'
                            }`}
                          />
                        ))}
                      </div>
                      <p className="text-xs text-[#9a9488] leading-relaxed">
                        {clock.onFullPrompt}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>

              {/* Living Cast NPCs */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-medium text-[#b5afa2]">
                  Living Cast ({campaign.npcs.length})
                </h3>
                <ul className="divide-y divide-[#25231e] rounded-xl bg-[#1a1916] border border-[#2b2924] overflow-hidden">
                  {campaign.npcs.map((npc) => (
                    <li key={npc.id} className="p-3.5 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-medium text-[#eae6dc]">
                          {npc.name}
                        </span>
                        <span
                          className={`font-mono text-xs capitalize shrink-0 ${DISPOSITION_COLORS[npc.disposition]}`}
                        >
                          {npc.disposition}
                        </span>
                      </div>
                      <p className="text-xs text-[#9a9488]">{npc.role}</p>
                      <dl className="text-xs text-[#b5afa2] space-y-0.5 pt-1">
                        <div>
                          <dt className="inline text-[#7d776b]">Wants: </dt>
                          <dd className="inline">{npc.wants}</dd>
                        </div>
                        <div>
                          <dt className="inline text-[#7d776b]">Fears: </dt>
                          <dd className="inline">{npc.fears}</dd>
                        </div>
                        <div>
                          <dt className="inline text-[#7d776b]">Leverage: </dt>
                          <dd className="inline">{npc.leverage}</dd>
                        </div>
                      </dl>
                    </li>
                  ))}
                </ul>
              </section>

              {/* Story Canon (Anti-Gaslight Memory) */}
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-medium text-[#b5afa2]">
                    Story Canon ({campaign.canonFacts.length}/12)
                  </h3>
                  <span className="text-[11px] font-mono text-[#7d776b]">
                    Editable Memory
                  </span>
                </div>

                {campaign.arcSummary && (
                  <div className="rounded-lg bg-[#1a1916] border border-[#2b2924] p-3 space-y-1">
                    <p className="text-[11px] font-mono text-[#9a9488]">
                      Compressed Arc Summary
                    </p>
                    <p className="text-xs leading-relaxed text-[#cfc9bc]">
                      {campaign.arcSummary}
                    </p>
                  </div>
                )}

                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-3">
                  {campaign.canonFacts.length === 0 ? (
                    <p className="text-xs text-[#807a6e] italic">
                      No irreversible canon facts recorded yet.
                    </p>
                  ) : (
                    <ol className="space-y-2">
                      {campaign.canonFacts.map((fact, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-xs text-[#eae6dc] pb-2 border-b border-[#25231e] last:border-b-0 last:pb-0"
                        >
                          <span className="font-mono text-[#7c766b] tabular-nums pt-0.5 shrink-0">
                            {idx + 1}.
                          </span>
                          {editingIndex === idx ? (
                            <div className="flex-1 space-y-1.5">
                              <input
                                type="text"
                                value={editingText}
                                onChange={(e) => setEditingText(e.target.value)}
                                className="w-full min-h-[36px] rounded bg-[#121210] border border-[#d97706] px-2 text-xs text-[#eae6dc] focus:outline-none"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditCanon(idx)}
                                  className="min-h-[32px] px-2.5 rounded bg-[#d97706] text-[#121210] text-[11px] font-medium cursor-pointer"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingIndex(null);
                                    setEditingText('');
                                  }}
                                  className="min-h-[32px] px-2.5 rounded border border-[#34312b] text-[11px] text-[#9a9488] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <span className="flex-1 leading-relaxed break-words">
                                {fact}
                              </span>
                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  aria-label={`Edit canon fact ${idx + 1}`}
                                  onClick={() => {
                                    setEditingIndex(idx);
                                    setEditingText(fact);
                                  }}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded text-[#8f897c] hover:text-[#eae6dc] hover:bg-[#24221d] cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete canon fact ${idx + 1}`}
                                  onClick={() => handleDeleteCanon(idx)}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded text-[#8f897c] hover:text-[#ef4444] hover:bg-[#24221d] cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAddCanon();
                    }}
                    className="flex items-center gap-2 pt-1"
                  >
                    <label htmlFor="add-canon-input" className="sr-only">
                      Add custom canon note
                    </label>
                    <input
                      id="add-canon-input"
                      type="text"
                      value={newFact}
                      onChange={(e) => setNewFact(e.target.value)}
                      placeholder="Add custom canon note..."
                      className="flex-1 min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                    />
                    <button
                      type="submit"
                      disabled={newFact.trim().length === 0}
                      aria-label="Add canon note"
                      className="min-h-[40px] px-3 rounded-lg bg-[#25231e] hover:bg-[#312e27] disabled:opacity-40 text-xs font-medium text-[#eae6dc] flex items-center gap-1 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  </form>
                </div>
              </section>
            </>
          )}

          {/* TAB 3: RIG & AI */}
          {activeTab === 'rig' && (
            <>
              {/* Cartridge Bay / Swappable Worlds */}
              <section className="space-y-2.5 pb-4 border-b border-[#26241f]">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-xs font-medium text-[#b5afa2] flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                    <span>Cartridge Bay ({cartridges.length})</span>
                  </h3>
                  <span className="font-mono text-[10px] text-[#7d776b]">
                    Isolated Per-World Saves
                  </span>
                </div>

                <ul className="space-y-2">
                  {cartridges.map((world) => {
                    const isActive = world.id === cartridge.id;
                    const builtIn = isBuiltInCartridge(world.id);
                    const hasSave = isActive || loadCampaign(world.id) !== null;
                    const isConfirmingDelete = confirmDeleteWorldId === world.id;
                    return (
                      <li
                        key={world.id}
                        className={`rounded-xl border p-3 space-y-2 transition-colors ${
                          isActive
                            ? 'bg-[#1f1d18] border-[#d97706]/50'
                            : 'bg-[#1a1916] border-[#2b2924]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-sm font-medium text-[#eae6dc] truncate">
                                {world.title}
                              </span>
                              {isActive && (
                                <span className="px-1.5 py-0.5 rounded bg-[#d97706]/20 text-[#d97706] font-mono text-[10px] uppercase">
                                  Active
                                </span>
                              )}
                              {builtIn && (
                                <span className="px-1.5 py-0.5 rounded bg-[#25231e] border border-[#322f28] text-[#8c8579] font-mono text-[10px]">
                                  Built-in
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[#9a9488] truncate">
                              {world.genreTag} · v{world.version}
                            </p>
                          </div>
                          <span
                            className={`font-mono text-[10px] shrink-0 ${
                              hasSave ? 'text-[#4ade80]' : 'text-[#7c766b]'
                            }`}
                          >
                            {hasSave ? 'Save Ready' : 'Fresh'}
                          </span>
                        </div>

                        {(!isActive || !builtIn) && (
                          <div className="flex items-center gap-2">
                            {!isActive && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteWorldId(null);
                                  onSelectCartridge(world.id);
                                }}
                                className="flex-1 min-h-[36px] px-2.5 rounded-lg bg-[#25231e] hover:bg-[#302d26] text-xs font-medium text-[#eae6dc] transition-colors cursor-pointer"
                              >
                                Switch World
                              </button>
                            )}
                            {!builtIn && (
                              <button
                                type="button"
                                aria-label={
                                  isConfirmingDelete
                                    ? `Confirm delete ${world.title}`
                                    : `Delete ${world.title}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isConfirmingDelete) {
                                    setConfirmDeleteWorldId(null);
                                    onDeleteCustomCartridge(world.id);
                                  } else {
                                    setConfirmDeleteWorldId(world.id);
                                  }
                                }}
                                className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                                  isConfirmingDelete
                                    ? 'bg-[#dc2626] border-[#ef4444] text-white hover:bg-[#b91c1c]'
                                    : 'border-[#ef4444]/35 text-[#dc8c8c] hover:text-[#fca5a5] hover:bg-[#241616]'
                                }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{isConfirmingDelete ? 'Confirm?' : 'Delete'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteWorldId(null);
                      handleExportWorldDownload();
                    }}
                    className="min-h-[42px] px-2.5 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export Active World</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteWorldId(null);
                      setShowMountWorld((v) => !v);
                      setWorldMountFeedback(null);
                    }}
                    className="min-h-[42px] px-2.5 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Mount Custom World</span>
                  </button>
                </div>

                {showMountWorld && (
                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2">
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => handleMountWorldFile(e.target.files?.[0] ?? null)}
                      className="block w-full text-xs text-[#9a9488] file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#25231e] file:text-xs file:text-[#eae6dc] file:cursor-pointer"
                    />
                    <textarea
                      rows={4}
                      value={worldJsonText}
                      onChange={(e) => setWorldJsonText(e.target.value)}
                      placeholder='Paste a WorldCartridge JSON file (schemaVersion: 1)...'
                      className="w-full rounded-lg bg-[#121210] border border-[#2d2b25] p-2 font-mono text-[11px] text-[#eae6dc] focus:border-[#d97706] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={worldJsonText.trim().length === 0}
                      onClick={() => handleMountWorldSubmit(worldJsonText)}
                      className="w-full min-h-[40px] rounded-lg bg-[#d97706] hover:bg-[#b45309] disabled:opacity-40 text-xs font-medium text-[#121210] cursor-pointer disabled:cursor-not-allowed"
                    >
                      Validate &amp; Mount World JSON
                    </button>
                  </div>
                )}

                {worldMountFeedback && (
                  <div
                    role="status"
                    className={`rounded-lg border p-2.5 text-[11px] font-mono space-y-1 ${
                      worldMountFeedback.ok
                        ? 'border-[#4ade80]/30 bg-[#4ade80]/10 text-[#4ade80]'
                        : 'border-[#ef4444]/35 bg-[#ef4444]/10 text-[#ef4444]'
                    }`}
                  >
                    {worldMountFeedback.messages.map((msg, i) => (
                      <p key={i}>{msg}</p>
                    ))}
                  </div>
                )}
              </section>

              {/* Provider Mode Switcher */}
              <section className="space-y-3">
                <h3 className="text-xs font-medium text-[#b5afa2]">AI Provider Mode</h3>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#121210] border border-[#2b2924]">
                  {(
                    [
                      { id: 'gemini', label: 'Gemini API' },
                      { id: 'ollama', label: 'Local Ollama' },
                      { id: 'clipboard', label: 'Clipboard' },
                    ] as Array<{ id: ProviderMode; label: string }>
                  ).map((opt) => {
                    const active = settings.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ ...settings, mode: opt.id })}
                        className={`min-h-[40px] px-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[#d97706] text-[#121210]'
                            : 'text-[#9a9488] hover:text-[#eae6dc]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {/* Gemini Config (Direct Client-Side BYOK) */}
                {settings.mode === 'gemini' && (
                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3">
                    <div className="space-y-2">
                      <label
                        htmlFor="gemini-api-key-input"
                        className="block text-xs font-medium text-[#eae6dc]"
                      >
                        Gemini API Key
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="gemini-api-key-input"
                          type={showGeminiKey ? 'text' : 'password'}
                          autoComplete="off"
                          spellCheck={false}
                          value={settings.geminiApiKey}
                          onChange={(e) => {
                            onUpdateSettings({
                              ...settings,
                              geminiApiKey: e.target.value,
                            });
                            if (modelTestStatus) setModelTestStatus(null);
                          }}
                          placeholder="Paste Gemini API key (AIza...)"
                          className="flex-1 min-w-0 min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowGeminiKey((v) => !v)}
                          aria-label={showGeminiKey ? 'Hide Gemini API key' : 'Show Gemini API key'}
                          className="min-h-[40px] px-2.5 rounded-lg border border-[#34312b] hover:bg-[#25231e] text-[11px] font-medium text-[#cfc9bc] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                        >
                          {showGeminiKey ? 'Hide' : 'Show'}
                        </button>
                        {settings.geminiApiKey.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateSettings({
                                ...settings,
                                geminiApiKey: '',
                              });
                              setModelTestStatus(null);
                            }}
                            aria-label="Clear Gemini API key"
                            className="min-h-[40px] px-2.5 rounded-lg border border-[#34312b] hover:bg-[#241616] text-[11px] font-medium text-[#9a9488] hover:text-[#fca5a5] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-[#8c8579] leading-snug">
                        Stored only in this browser&apos;s localStorage — sent directly to Google&apos;s Gemini API.
                      </p>

                      <button
                        type="button"
                        disabled={testingModels}
                        onClick={() => void handleTestAndFetchModels()}
                        className="w-full min-h-[40px] px-3 rounded-lg bg-[#25231e] hover:bg-[#302d26] disabled:opacity-50 border border-[#34312b] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-wait"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${testingModels ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>
                          {testingModels
                            ? 'Testing Key & Fetching Models...'
                            : 'Test Key & Fetch Live Models'}
                        </span>
                      </button>
                      {modelTestStatus && (
                        <p
                          role="status"
                          className={`text-[11px] font-mono leading-snug ${
                            modelTestStatus.ok ? 'text-[#4ade80]' : 'text-[#ef4444]'
                          }`}
                        >
                          {modelTestStatus.msg}
                        </p>
                      )}
                    </div>

                    {/* Split Writer Model (Stage B Narrator) */}
                    <div className="space-y-2 pt-1 border-t border-[#26241f]">
                      <div className="space-y-1">
                        <label
                          htmlFor="gemini-writer-model-select"
                          className="block text-xs font-medium text-[#eae6dc]"
                        >
                          Writer Model (Story Prose)
                        </label>
                        <select
                          id="gemini-writer-model-select"
                          value={isKnownWriterModel ? currentWriterModel : '__custom__'}
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              onUpdateSettings({
                                ...settings,
                                writerModel: e.target.value,
                                primaryModel: e.target.value,
                              });
                            }
                          }}
                          className="w-full min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] px-3 font-mono text-xs text-[#eae6dc]"
                        >
                          {availableGeminiModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                          <option value="__custom__">Custom model ID...</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="gemini-writer-custom-model"
                          className="block text-[11px] text-[#8c8579]"
                        >
                          Writer Model ID (direct override)
                        </label>
                        <input
                          id="gemini-writer-custom-model"
                          type="text"
                          value={currentWriterModel}
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              writerModel: e.target.value,
                              primaryModel: e.target.value,
                            })
                          }
                          className="w-full min-h-[38px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                        />
                      </div>
                    </div>

                    {/* Split Referee Model (Stage A Adjudicator) */}
                    <div className="space-y-2 pt-2 border-t border-[#26241f]">
                      <div className="space-y-1">
                        <label
                          htmlFor="gemini-referee-model-select"
                          className="block text-xs font-medium text-[#eae6dc]"
                        >
                          Referee Model (Fast Rules/Stakes)
                        </label>
                        <select
                          id="gemini-referee-model-select"
                          value={isKnownRefereeModel ? currentRefereeModel : '__custom__'}
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              onUpdateSettings({
                                ...settings,
                                refereeModel: e.target.value,
                              });
                            }
                          }}
                          className="w-full min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] px-3 font-mono text-xs text-[#eae6dc]"
                        >
                          {availableGeminiModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                          <option value="__custom__">Custom model ID...</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="gemini-referee-custom-model"
                          className="block text-[11px] text-[#8c8579]"
                        >
                          Referee Model ID (direct override)
                        </label>
                        <input
                          id="gemini-referee-custom-model"
                          type="text"
                          value={currentRefereeModel}
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              refereeModel: e.target.value,
                            })
                          }
                          className="w-full min-h-[38px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                        />
                      </div>
                    </div>

                    <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settings.enableAutoFallback}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            enableAutoFallback: e.target.checked,
                          })
                        }
                        className="mt-0.5 w-4 h-4 accent-[#d97706] cursor-pointer"
                      />
                      <span className="text-xs text-[#cfc9bc] leading-relaxed">
                        Auto-Fallback Cascade on 429/503/404{' '}
                        <span className="block font-mono text-[11px] text-[#807a6e]">
                          {settings.fallbackModels.join(' → ')} (per turn only)
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                {/* Ollama Config */}
                {settings.mode === 'ollama' && (
                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="ollama-base-url"
                        className="block text-xs text-[#cfc9bc]"
                      >
                        Ollama Base URL
                      </label>
                      <input
                        id="ollama-base-url"
                        type="url"
                        value={settings.ollamaBaseUrl}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            ollamaBaseUrl: e.target.value,
                          })
                        }
                        placeholder="http://localhost:11434"
                        className="w-full min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="ollama-model-id"
                        className="block text-xs text-[#cfc9bc]"
                      >
                        Ollama Model ID
                      </label>
                      <input
                        id="ollama-model-id"
                        type="text"
                        value={settings.ollamaModel}
                        onChange={(e) =>
                          onUpdateSettings({
                            ...settings,
                            ollamaModel: e.target.value,
                          })
                        }
                        placeholder="qwen2.5-coder:latest"
                        className="w-full min-h-[40px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 font-mono text-xs text-[#eae6dc]"
                      />
                    </div>
                    <p className="text-[11px] text-[#807a6e]">
                      Ensure Ollama runs locally with OLLAMA_ORIGINS=* for browser fetch.
                    </p>
                  </div>
                )}

                {/* Clipboard Info */}
                {settings.mode === 'clipboard' && (
                  <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 text-xs text-[#b5afa2] leading-relaxed">
                    Zero-key offline mode. Submitting an action generates a compact
                    micro-context packet you can copy into any AI chat and paste the flat
                    JSON reply back into the reader.
                  </div>
                )}
              </section>

              {/* Campaign Safety Controls */}
              <section className="space-y-2.5 pt-2 border-t border-[#26241f]">
                <h3 className="text-xs font-medium text-[#b5afa2]">
                  Campaign Safety &amp; Backup
                </h3>

                {/* 2-Step Confirmed Undo */}
                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-[#eae6dc]">
                      Undo Last Turn
                    </span>
                    <span className="font-mono text-[11px] text-[#9a9488] tabular-nums">
                      {campaign.undoStack.length} / 20 snapshots
                    </span>
                  </div>
                  {!confirmUndo ? (
                    <button
                      type="button"
                      disabled={campaign.undoStack.length === 0}
                      onClick={() => setConfirmUndo(true)}
                      className="w-full min-h-[44px] px-3 rounded-lg bg-[#25231e] hover:bg-[#302d26] disabled:opacity-40 text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Undo Last Turn</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onUndoTurn();
                          setConfirmUndo(false);
                        }}
                        className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#d97706] hover:bg-[#b45309] text-xs font-medium text-[#121210] transition-colors cursor-pointer"
                      >
                        Tap again to confirm Undo
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmUndo(false)}
                        className="min-h-[44px] px-3 rounded-lg border border-[#34312b] text-xs text-[#9a9488] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>

                {/* Export Standalone Novella Manuscript */}
                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-[#eae6dc] flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                      <span>Manuscript</span>
                    </span>
                    <span className="font-mono text-[11px] text-[#9a9488] tabular-nums">
                      {campaign.beats.length} beat{campaign.beats.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={onExportNovel}
                      className="min-h-[44px] px-3 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                      <span>Download Novel (.md)</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyNovelClick}
                      className="min-h-[44px] px-3 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {copiedNovel ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#4ade80]" aria-hidden="true" />
                          <span className="text-[#4ade80]">Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Copy Novel</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Export & Import Save JSON */}
                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleExportDownload}
                      className="min-h-[44px] px-3 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Export Save</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowImport((v) => !v);
                        setImportFeedback(null);
                      }}
                      className="min-h-[44px] px-3 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Import Save</span>
                    </button>
                  </div>

                  {showImport && (
                    <div className="space-y-2 pt-1">
                      <input
                        type="file"
                        accept=".json,application/json"
                        onChange={(e) => handleImportFile(e.target.files?.[0] ?? null)}
                        className="block w-full text-xs text-[#9a9488] file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#25231e] file:text-xs file:text-[#eae6dc] file:cursor-pointer"
                      />
                      <textarea
                        rows={3}
                        value={importText}
                        onChange={(e) => setImportText(e.target.value)}
                        placeholder="Or paste exported campaign JSON..."
                        className="w-full rounded-lg bg-[#121210] border border-[#2d2b25] p-2 font-mono text-[11px] text-[#eae6dc] focus:border-[#d97706] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={importText.trim().length === 0}
                        onClick={() => handleImportSubmit(importText)}
                        className="w-full min-h-[40px] rounded-lg bg-[#d97706] hover:bg-[#b45309] disabled:opacity-40 text-xs font-medium text-[#121210] cursor-pointer disabled:cursor-not-allowed"
                      >
                        Load Pasted JSON
                      </button>
                    </div>
                  )}

                  {importFeedback && (
                    <p
                      className={`text-xs font-mono ${
                        importFeedback.ok ? 'text-[#4ade80]' : 'text-[#ef4444]'
                      }`}
                    >
                      {importFeedback.msg}
                    </p>
                  )}
                </div>

                {/* 2-Step Confirmed Reset */}
                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2">
                  {!confirmReset ? (
                    <button
                      type="button"
                      onClick={() => setConfirmReset(true)}
                      className="w-full min-h-[44px] px-3 rounded-lg border border-[#ef4444]/40 hover:bg-[#241616] text-xs font-medium text-[#ef4444] transition-colors cursor-pointer"
                    >
                      Reset Campaign
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onResetCampaign();
                          setConfirmReset(false);
                        }}
                        className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#ef4444] hover:bg-[#dc2626] text-xs font-medium text-white transition-colors cursor-pointer"
                      >
                        Tap again to confirm Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmReset(false)}
                        className="min-h-[44px] px-3 rounded-lg border border-[#34312b] text-xs text-[#9a9488] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>

                {/* On-Demand 240-Payload Chaos Gauntlet */}
                <div className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setGauntletReport(runChaosGauntlet())}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-[#302d27] hover:bg-[#24221d] text-xs font-medium text-[#eae6dc] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4 text-[#4ade80]" aria-hidden="true" />
                    <span>Run 240-Payload Chaos Gauntlet</span>
                  </button>

                  {gauntletReport && (
                    <div className="rounded-lg bg-[#121210] border border-[#26241f] p-3 space-y-2 font-mono text-[11px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`flex items-center gap-1.5 font-semibold ${
                            gauntletReport.failedPayloads === 0
                              ? 'text-[#4ade80]'
                              : 'text-[#ef4444]'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          {gauntletReport.passedPayloads}/{gauntletReport.totalPayloads} PASSED
                        </span>
                        <span className="text-[#8f897c]">
                          {gauntletReport.elapsedMs.toFixed(1)} ms
                        </span>
                      </div>
                      <ul className="space-y-1 text-[#b5afa2]">
                        {gauntletReport.suites.map((suite) => (
                          <li
                            key={suite.id}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="truncate">{suite.name}</span>
                            <span
                              className={
                                suite.failed === 0
                                  ? 'text-[#4ade80] shrink-0'
                                  : 'text-[#ef4444] shrink-0'
                              }
                            >
                              {suite.passed}/{suite.total}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
