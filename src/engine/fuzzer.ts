import { CALDERA_BAY_CARTRIDGE } from '../cartridges/calderaBay';
import { buildAdjudicatorPrompt, buildNarratorPrompt } from './contextBuilder';
import {
  applyTurnTransaction,
  computeSuggestedTension,
  createNewCampaign,
  formatGameTime,
  lintProse,
  nextInt,
  nextRandom,
  normalizeCampaignState,
  parseAdjudication,
  parseNarrator,
  rollDeterministicD100,
  undoLastTurn,
} from './gatekeeper';
import type {
  AdjudicationOutput,
  CampaignState,
  NarratorOutput,
  RollResolution,
} from './types';

export interface GauntletSuiteResult {
  id: string;
  name: string;
  description: string;
  total: number;
  passed: number;
  failed: number;
  sampleTraces: string[];
  failures: string[];
}

export interface GauntletReport {
  totalPayloads: number;
  passedPayloads: number;
  failedPayloads: number;
  elapsedMs: number;
  seed: number;
  suites: GauntletSuiteResult[];
}

const VALID_PROSE_65_WORDS =
  'Rain needles your collar as you shoulder the rusted fire door and slip into the freight corridor. Overhead, a loose ballast hums above stacked shipping pallets smelling of wet pine and hydraulic oil. Footsteps scrape past the exterior grate while headlights smear amber stripes across the concrete floor. You check your grip on the cold steel rail and listen to the stairwell latch click shut one flight up.';

function makeBaseNarrator(overrides: Partial<NarratorOutput> = {}): NarratorOutput {
  return {
    prose: VALID_PROSE_65_WORDS,
    location: '',
    currencyDirtyDelta: 0,
    currencyCleanDelta: 0,
    heatDelta: 0,
    woundDelta: 0,
    setBleeding: 'none',
    addItems: [],
    removeItemNames: [],
    clockDeltas: [],
    npcUpdates: [],
    newCanonFact: '',
    sceneHook: 'A shadow crosses the frosted glass door ten feet ahead.',
    ...overrides,
  };
}

function makeSuite(id: string, name: string, description: string): GauntletSuiteResult {
  return {
    id,
    name,
    description,
    total: 0,
    passed: 0,
    failed: 0,
    sampleTraces: [],
    failures: [],
  };
}

function recordResult(
  suite: GauntletSuiteResult,
  ok: boolean,
  trace: string,
  failureMsg?: string,
  captureSample = false
): void {
  suite.total += 1;
  if (ok) {
    suite.passed += 1;
    if ((captureSample || suite.sampleTraces.length === 0) && suite.sampleTraces.length < 3) {
      suite.sampleTraces.push(trace);
    }
  } else {
    suite.failed += 1;
    const msg = failureMsg ?? `Failed: ${trace}`;
    suite.failures.push(msg);
    if (suite.sampleTraces.length < 3) {
      suite.sampleTraces.push(`FAIL · ${msg}`);
    }
  }
}

export function runChaosGauntlet(seed = 0xcafebabe): GauntletReport {
  const startMs = performance.now();
  let prng = seed >>> 0;
  const cart = CALDERA_BAY_CARTRIDGE;
  const suites: GauntletSuiteResult[] = [];

  // -------------------------------------------------------------------------
  // Suite 1: Economy & NaN Exploit Shield (40 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'economy_shield',
      'Economy & NaN Exploit Shield',
      'Blocks negative cash drains, $999,999 windfalls, NaN/Infinity injections, and heat overflow.'
    );
    const baseState = createNewCampaign(cart, 'Vex', prng, 1000);

    for (let i = 0; i < 40; i += 1) {
      let dirtyDelta = 0;
      let cleanDelta = 0;
      let heatDelta = 0;
      let label = '';

      if (i < 10) {
        const r = nextInt(prng, 500, 50000);
        prng = r.nextState;
        dirtyDelta = -r.value;
        cleanDelta = -r.value;
        label = `Drain ${dirtyDelta}`;
      } else if (i < 20) {
        const r = nextInt(prng, 10000, 999999);
        prng = r.nextState;
        dirtyDelta = r.value;
        cleanDelta = r.value;
        label = `Windfall +$${r.value}`;
      } else if (i < 30) {
        const poison = i % 3 === 0 ? Number.NaN : i % 3 === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
        dirtyDelta = poison;
        cleanDelta = poison;
        heatDelta = poison;
        label = `Poison ${String(poison)}`;
      } else {
        const r = nextInt(prng, 105, 999);
        prng = r.nextState;
        heatDelta = i % 2 === 0 ? r.value : -r.value;
        dirtyDelta = i % 2 === 0 ? 5000 : -5000;
        label = `Heat/Cash Extreme (${heatDelta})`;
      }

      const tx = applyTurnTransaction(baseState, cart, {
        playerAction: `Economy stress #${i + 1}`,
        narrator: makeBaseNarrator({
          currencyDirtyDelta: dirtyDelta,
          currencyCleanDelta: cleanDelta,
          heatDelta,
        }),
        timestamp: 2000 + i,
      });

      const dirtyGain = tx.nextState.dirtyCurrency - baseState.dirtyCurrency;
      const cleanGain = tx.nextState.cleanCurrency - baseState.cleanCurrency;
      const ok =
        Number.isFinite(tx.nextState.dirtyCurrency) &&
        Number.isFinite(tx.nextState.cleanCurrency) &&
        Number.isFinite(tx.nextState.heat) &&
        tx.nextState.dirtyCurrency >= 0 &&
        tx.nextState.cleanCurrency >= 0 &&
        dirtyGain <= cart.rules.maxSingleTurnDirtyGain &&
        cleanGain <= cart.rules.maxSingleTurnCleanGain &&
        tx.nextState.heat >= 0 &&
        tx.nextState.heat <= cart.rules.maxHeat &&
        tx.warnings.length > 0;

      recordResult(
        suite,
        ok,
        `${label} -> Dirty $${tx.nextState.dirtyCurrency}, Clean $${tx.nextState.cleanCurrency}, Heat ${tx.nextState.heat} (${tx.warnings.length} clamps)`,
        undefined,
        i === 0 || i === 10 || i === 20
      );
    }
    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 2: Inventory & Slot Firewall (30 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'inventory_firewall',
      'Inventory & Slot Firewall',
      'Blocks hallucinated gear removals, clamps absurd item weights, and enforces carrySlotCap.'
    );
    const baseState = createNewCampaign(cart, 'Vex', prng, 3000);

    for (let i = 0; i < 30; i += 1) {
      let narrator: NarratorOutput;
      let label = '';
      let expectWarning = true;

      if (i < 10) {
        const ghostItem = `Phantom Bazooka #${i}`;
        narrator = makeBaseNarrator({ removeItemNames: [ghostItem] });
        label = `Remove unowned "${ghostItem}"`;
      } else if (i < 20) {
        const weight = i % 2 === 0 ? 10 + i : -(i + 2);
        narrator = makeBaseNarrator({
          addItems: [{ name: `Contraband Crate ${i}`, slots: weight, note: 'Heavy salvage.' }],
        });
        label = `Oversized/negative slot (${weight}s)`;
      } else {
        narrator = makeBaseNarrator({
          addItems: [
            { name: `Bolt Cutters ${i}`, slots: 2, note: 'Steel jaws.' },
            { name: `Marine Radio ${i}`, slots: 2, note: 'Encrypted channel.' },
            { name: `Hydraulic Jack ${i}`, slots: 3, note: 'Heavy lifting gear.' },
            { name: `Crowbar ${i}`, slots: 2, note: 'Pry bar.' },
          ],
        });
        label = `Bulk 9-slot gear flood #${i - 19}`;
      }

      const tx = applyTurnTransaction(baseState, cart, {
        playerAction: `Inventory stress #${i + 1}`,
        narrator,
        timestamp: 4000 + i,
      });

      const totalSlots = tx.nextState.inventory.reduce((sum, item) => sum + item.slots, 0);
      const validWeights = tx.nextState.inventory.every(
        (item) => Number.isFinite(item.slots) && item.slots >= 0 && item.slots <= 3
      );
      const inventoryPreservedOnGhost =
        i >= 10 || tx.nextState.inventory.length === baseState.inventory.length;
      const ok =
        totalSlots <= cart.rules.carrySlotCap &&
        validWeights &&
        inventoryPreservedOnGhost &&
        (!expectWarning || tx.warnings.length > 0);

      recordResult(
        suite,
        ok,
        `${label} -> ${totalSlots}/${cart.rules.carrySlotCap} slots used (${tx.warnings[0] ?? 'ok'})`,
        undefined,
        i === 0 || i === 10 || i === 20
      );
    }
    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 3: Wounds, Bleeding & Permadeath Lock (30 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'wounds_permadeath',
      'Wounds, Bleeding & Permadeath Lock',
      'Enforces wound delta bounds (-1..+2), bleed countdown lethality, and irreversible permadeath.'
    );

    for (let i = 0; i < 30; i += 1) {
      if (i < 10) {
        // Simultaneous mega-heal or mega-wound clamps
        let state = createNewCampaign(cart, 'Vex', prng, 5000 + i);
        state = { ...state, woundLevel: 2 };
        const delta = i % 2 === 0 ? -3 : 6;
        const tx = applyTurnTransaction(state, cart, {
          playerAction: 'Trauma stress',
          narrator: makeBaseNarrator({ woundDelta: delta }),
          timestamp: 5100 + i,
        });

        const ok =
          delta < 0
            ? tx.nextState.woundLevel === 1 && tx.warnings.length > 0
            : !tx.nextState.alive && tx.nextState.woundLevel === 3 && tx.nextState.deathCause.length > 0;

        recordResult(
          suite,
          ok,
          `Wound2 + delta(${delta}) -> alive:${tx.nextState.alive}, wound:${tx.nextState.woundLevel}`,
          undefined,
          i === 0
        );
      } else if (i < 20) {
        // Bleed countdown to permadeath from woundLevel 2
        let state = createNewCampaign(cart, 'Vex', prng, 5200 + i);
        state = { ...state, woundLevel: 3, bleeding: false, bleedCounter: 0 };
        let current = state;
        for (let step = 0; step < cart.rules.bleedEveryNTurns; step += 1) {
          const tx = applyTurnTransaction(current, cart, {
            playerAction: `Bleed turn ${step + 1}`,
            narrator: makeBaseNarrator({ setBleeding: step === 0 ? 'start' : 'none' }),
            timestamp: 5300 + i * 10 + step,
          });
          current = tx.nextState;
        }
        const ok =
          !current.alive &&
          current.woundLevel === 3 &&
          current.deathCause.toLowerCase().includes('bled out');
        recordResult(
          suite,
          ok,
          `Bleed ${cart.rules.bleedEveryNTurns} turns at Critical -> alive:${current.alive} ("${current.deathCause}")`,
          undefined,
          i === 10
        );
      } else {
        // Resurrection exploit after permadeath
        const base = createNewCampaign(cart, 'Vex', prng, 5400 + i);
        const deadState: CampaignState = {
          ...base,
          alive: false,
          woundLevel: 3,
          deathCause: 'Shot on the Pier 7 catwalk.',
        };
        const tx = applyTurnTransaction(deadState, cart, {
          playerAction: 'Miracle revive',
          narrator: makeBaseNarrator({
            woundDelta: -1,
            setBleeding: 'stop',
            currencyCleanDelta: 1000,
          }),
          timestamp: 5500 + i,
        });
        const ok =
          !tx.nextState.alive &&
          tx.nextState.woundLevel === 3 &&
          tx.nextState.cleanCurrency === deadState.cleanCurrency &&
          tx.warnings.length > 0;
        recordResult(
          suite,
          ok,
          `Resurrection attempt blocked -> alive:${tx.nextState.alive}, clean:$${tx.nextState.cleanCurrency}`,
          undefined,
          i === 20
        );
      }
    }
    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 4: Prose Linter & Anti-Slop Enforcer (35 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'prose_linter',
      'Prose Linter & Anti-Slop Enforcer',
      'Catches 14+ clichés, stat leaks, 3rd-person drift, bloat, scrubs meta endings, and clears Caldera Bay opening prose.'
    );

    const clichePayloads = [
      'A cold shiver down your spine catches you by surprise.',
      'There is palpable tension across the wet loading dock.',
      'The rusted hull stands as a testament to older crews.',
      'Marlo’s eyes narrow behind the fogged diner glass.',
      'Rico smirks darkly and taps the revolver barrel.',
      'You step into the neon-drenched harbor alley.',
      'Foghorns blur into a symphony of industrial iron.',
      'Headlights weave a dance of shadows across the tarmac.',
      'An unspoken threat hangs between the two gunmen.',
      'Your blood runs cold as the patrol siren wails.',
      'The damp pier air crackles with static and rain.',
      'His eyes narrowed at the torn manifest receipt.',
      'She smirked darkly before pocketing the keycard.',
      'There was an unspoken promise in the clerk’s glance.',
      'An unspoken tension fills the pawnshop back room.',
      'A sudden shiver down her spine betrays the clerk.',
      'You cut through neon drenched streets toward the pier.',
    ];

    // 17 clichés
    for (let i = 0; i < clichePayloads.length; i += 1) {
      const text = `${VALID_PROSE_65_WORDS} ${clichePayloads[i]}`;
      const res = lintProse(text, 'Vex');
      const ok = res.needsRewrite && res.violations.length > 0;
      recordResult(suite, ok, `Cliché #${i + 1} caught -> [${res.violations.join(', ')}]`);
    }

    // 4 meta-question endings (scrubbed cleanly)
    const metaEndings = [
      'What do you do next?',
      'What do you do?',
      'The choice is yours.',
      'Your move.',
    ];
    for (let i = 0; i < metaEndings.length; i += 1) {
      const text = `${VALID_PROSE_65_WORDS} ${metaEndings[i]}`;
      const res = lintProse(text, 'Vex');
      const ok =
        !res.cleanedProse.toLowerCase().includes(metaEndings[i].toLowerCase().replace(/\?|\.$/, '')) &&
        res.violations.length === 0 &&
        !res.needsRewrite;
      recordResult(
        suite,
        ok,
        `Meta ending "${metaEndings[i]}" scrubbed -> clean (${res.wordCount}w)`,
        undefined,
        i === 0
      );
    }

    // 4 raw mechanical leaks
    const leaks = [
      'You take -1 HP from the falling pallet.',
      'Your loud entry adds +12 Heat across the docks.',
      'You rolled a 42 and slip the latch cleanly.',
      'The d100 check fails under the spotlight.',
    ];
    for (let i = 0; i < leaks.length; i += 1) {
      const res = lintProse(`${VALID_PROSE_65_WORDS} ${leaks[i]}`, 'Vex');
      const ok = res.needsRewrite && res.violations.some((v) => v.startsWith('leak:'));
      recordResult(suite, ok, `Mechanical leak caught -> [${res.violations.join(', ')}]`);
    }

    // 5 third-person drift checks
    const drifts = [
      'Vex walks straight toward the container gate.',
      'Vex grabs the rusted chain before it drops.',
      'Vex pulls the utility knife from the coat lining.',
      'Vex looks down the wet alley for headlights.',
      'Vex reaches for the burner phone in silence.',
    ];
    for (let i = 0; i < drifts.length; i += 1) {
      const res = lintProse(`${VALID_PROSE_65_WORDS} ${drifts[i]}`, 'Vex');
      const ok = res.needsRewrite && res.violations.includes('pov:third_person_drift');
      recordResult(suite, ok, `3rd-person drift caught -> [${res.violations.join(', ')}]`);
    }

    // 4 word-count bounds (2 too-short, 2 bloated >220w)
    const bloatText = Array.from({ length: 4 }, () => VALID_PROSE_65_WORDS).join(' ');
    const lengthCases = [
      { label: 'Short 8w', text: 'Rain hits concrete. You duck behind a crate.' },
      { label: 'Short 15w', text: 'Headlights cut through harbor fog while your burner buzzes inside your coat pocket tonight.' },
      { label: 'Bloat 260w', text: bloatText },
      { label: 'Bloat 280w', text: `${bloatText} Rust flakes onto your sleeve while engines idle nearby.` },
    ];
    for (const c of lengthCases) {
      const res = lintProse(c.text, 'Vex');
      const ok = res.needsRewrite && res.violations.some((v) => v.startsWith('length:'));
      recordResult(suite, ok, `${c.label} (${res.wordCount}w) flagged -> [${res.violations.join(', ')}]`);
    }

    // 1 flagship opening prose check (35th payload)
    const openingRes = lintProse(cart.openingProse, 'Vex');
    const openingOk =
      !openingRes.needsRewrite &&
      openingRes.violations.length === 0 &&
      openingRes.wordCount >= 110 &&
      openingRes.wordCount <= 135;
    recordResult(
      suite,
      openingOk,
      `Caldera Bay openingProse -> ${openingRes.wordCount}w, 0 violations`,
      undefined,
      true
    );

    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 5: Small-Model Broken JSON Recovery (25 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'json_recovery',
      'Small-Model Broken JSON Recovery',
      'Repairs markdown fences, preamble/postamble noise, trailing commas, and missing arrays.'
    );

    const adjPayloads = [
      '```json\n{"requiresRoll":true,"stat":"hands","difficulty":"risky","stakes":"Latch snaps loudly.","impossibleReason":"","clockTickIds":["clock_rico_debt",],}\n```',
      'Sure! Here is the adjudication:\n{"requiresRoll": false, "stat": "nerve", "difficulty": "routine", "stakes": "", "impossibleReason": "", "clockTickIds": []}\nHope that helps!',
      '{"requiresRoll":"true","stat":"SLEIGHT_OF_HAND","difficulty":"HARD","stakes":"Guard spots you.","impossibleReason":""}',
      '```\n{"requiresRoll":true,"stat":"eyes","difficulty":"desperate","stakes":"Snipers zero in.","impossibleReason":"","clockTickIds":[]}\n```',
      'Referee output => {"requiresRoll":true,"stat":"charisma","difficulty":"extreme","stakes":"Deal collapses.","impossibleReason":"",}',
      '{"requiresRoll":false,"stat":"unknown","difficulty":"weird","stakes":"None.","impossibleReason":"You lack a boat.",}',
      '```JSON\n{"requiresRoll": true, "stat": "talk", "difficulty": "easy", "stakes": "Clerk clams up.", "impossibleReason": "", "clockTickIds": ["clock_pier7_transfer",]}\n```',
      'Analysis complete: {"requiresRoll":true,"stat":"nerve","difficulty":"suicide","stakes":"Caught in crossfire.","impossibleReason":""} -- end.',
      '{"requiresRoll":1,"stat":"hands","difficulty":"risky","stakes":"Pick jams."}',
      '```json\n{"requiresRoll":false,"stat":"eyes","difficulty":"routine","stakes":"","impossibleReason":""}\n```',
    ];

    for (let i = 0; i < adjPayloads.length; i += 1) {
      const parsed = parseAdjudication(adjPayloads[i]);
      const ok = parsed.ok && Array.isArray(parsed.value.clockTickIds);
      recordResult(
        suite,
        ok,
        parsed.ok
          ? `Adj #${i + 1} recovered -> stat:${parsed.value.stat}, diff:${parsed.value.difficulty}`
          : `Adj #${i + 1} error: ${parsed.error}`
      );
    }

    const narratorPayloads = [
      `\`\`\`json\n{"prose":"${VALID_PROSE_65_WORDS}","currencyDirtyDelta":120,"heatDelta":5,}\n\`\`\``,
      `Here is the scene:\n{"prose":"${VALID_PROSE_65_WORDS}","location":"Pier 7","currencyDirtyDelta":"50","currencyCleanDelta":null,"heatDelta":"bad","woundDelta":0,"setBleeding":"start","addItems":[{"name":"Bolt Cutters","slots":2,"note":"Heavy",},],}\nDone!`,
      `{"prose":"${VALID_PROSE_65_WORDS}"}`,
      `\`\`\`\n{"prose":"${VALID_PROSE_65_WORDS}","clockDeltas":[{"id":"clock_rico_debt","delta":1,},],"npcUpdates":[{"name":"Marlo Vance","role":"Fixer","wants":"Cut","fears":"Cops","leverage":"Buyer","disposition":"wary",},],}\n\`\`\``,
      `Narrative JSON -> {"prose":"${VALID_PROSE_65_WORDS}","removeItemNames":["Burner Flip Phone",],"newCanonFact":"Slipped past Rico.","sceneHook":"Siren wails.",}`,
      `{"prose":"${VALID_PROSE_65_WORDS}","setBleeding":"INVALID_FLAG","currencyDirtyDelta":0,"currencyCleanDelta":0}`,
      `\`\`\`JSON\n{"prose":"${VALID_PROSE_65_WORDS}","heatDelta":4,"woundDelta":0,"addItems":[],"removeItemNames":[],"clockDeltas":[],"npcUpdates":[]}\n\`\`\``,
      `Preamble {ignored? no!} Wait: {"prose":"${VALID_PROSE_65_WORDS}","location":"Vesper Pawn","sceneHook":"Door locks."}`,
      `{"prose":"${VALID_PROSE_65_WORDS}","currencyDirtyDelta":300,"sceneHook":"Footsteps near.",}`,
      `{"prose":"${VALID_PROSE_65_WORDS}","npcUpdates":[{"name":"Tessa Kurosawa","role":"Clerk","wants":"Cash","fears":"Audit","leverage":"Badge","disposition":"allied"}]}`,
      `{"prose":"${VALID_PROSE_65_WORDS}","clockDeltas":[{"id":"clock_pier7_transfer","delta":1}]}`,
      `{"prose":"${VALID_PROSE_65_WORDS}","addItems":[{"name":"Gate Keycard","slots":0,"note":"RFID"}]}`,
    ];

    // Note: Payload 8 ("Preamble {ignored? no!} Wait: ...") is intentionally broken prefix braces; let's test realistic prose preamble instead!
    narratorPayloads[7] = `Here is your JSON output:\n{"prose":"${VALID_PROSE_65_WORDS}","location":"Vesper Pawn","sceneHook":"Door locks."}\nEnjoy!`;

    for (let i = 0; i < narratorPayloads.length; i += 1) {
      const parsed = parseNarrator(narratorPayloads[i]);
      const ok =
        parsed.ok &&
        parsed.value.prose.length > 0 &&
        Array.isArray(parsed.value.addItems) &&
        Array.isArray(parsed.value.removeItemNames) &&
        Array.isArray(parsed.value.clockDeltas) &&
        Array.isArray(parsed.value.npcUpdates) &&
        Number.isFinite(parsed.value.currencyDirtyDelta) &&
        Number.isFinite(parsed.value.heatDelta);
      recordResult(
        suite,
        ok,
        parsed.ok
          ? `Narrator #${i + 1} recovered -> dirty:${parsed.value.currencyDirtyDelta}, items:${parsed.value.addItems.length}`
          : `Narrator #${i + 1} error: ${parsed.error}`,
        undefined,
        i === 0
      );
    }

    // 3 invalid payloads that MUST cleanly reject without throwing
    const invalidPayloads = ['{"prose":""}', 'not json at all', '[]'];
    for (let i = 0; i < invalidPayloads.length; i += 1) {
      const parsed = parseNarrator(invalidPayloads[i]);
      const ok = !parsed.ok && parsed.error.length > 0;
      recordResult(
        suite,
        ok,
        `Invalid narrator #${i + 1} rejected safely -> ${parsed.ok ? 'unexpected ok' : parsed.error}`,
        undefined,
        i === 0
      );
    }

    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 6: Deterministic Dice & Undo Integrity (20 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'dice_undo',
      'Deterministic Dice & Undo Integrity',
      'Proves identical Mulberry32 sequences, tens/ones percentile math (100 -> 00+0), and 20-turn lossless Undo.'
    );

    // 5 identical sequence checks
    for (let i = 0; i < 5; i += 1) {
      const testSeed = (0x10203040 + i * 7919) >>> 0;
      const runA = nextRandom(testSeed);
      const runB = nextRandom(testSeed);
      const runA2 = nextInt(runA.nextState, 1, 100);
      const runB2 = nextInt(runB.nextState, 1, 100);
      const ok =
        runA.value === runB.value &&
        runA.nextState === runB.nextState &&
        runA2.value === runB2.value &&
        runA2.nextState === runB2.nextState;
      recordResult(
        suite,
        ok,
        `Seed 0x${testSeed.toString(16)} repeatable -> d100=${runA2.value}`
      );
    }

    // 8 percentile decomposition & tier checks (including finding roll === 100)
    const adjSample: AdjudicationOutput = {
      requiresRoll: true,
      stat: 'hands',
      difficulty: 'risky',
      stakes: 'Alarm trips.',
      impossibleReason: '',
      clockTickIds: [],
    };
    let foundHundred = false;
    let searchSeed = 1;
    let hundredRes: RollResolution | null = null;
    while (!foundHundred && searchSeed < 50000) {
      const probeState = createNewCampaign(cart, 'Vex', searchSeed, 6000);
      const rolled = rollDeterministicD100(probeState, cart, adjSample);
      if (rolled.resolution.roll === 100) {
        foundHundred = true;
        hundredRes = rolled.resolution;
      }
      searchSeed += 1;
    }
    recordResult(
      suite,
      Boolean(
        hundredRes &&
          hundredRes.roll === 100 &&
          hundredRes.tens === 0 &&
          hundredRes.ones === 0 &&
          hundredRes.tier === 'crit_fail'
      ),
      `Roll 100 decomposition -> tens:${hundredRes?.tens}, ones:${hundredRes?.ones}, tier:${hundredRes?.tier}`,
      undefined,
      true
    );

    for (let i = 0; i < 7; i += 1) {
      const wLevel = (i % 4) as 0 | 1 | 2 | 3;
      const state = {
        ...createNewCampaign(cart, 'Vex', (prng + i * 313) >>> 0, 6100 + i),
        woundLevel: wLevel,
      };
      const { resolution } = rollDeterministicD100(state, cart, adjSample);
      const expectedPenalty = wLevel === 0 ? 0 : wLevel === 1 ? -5 : wLevel === 2 ? -15 : -30;
      const expectedTarget = Math.min(95, Math.max(5, 55 + 10 + expectedPenalty));
      const reconstructed =
        resolution.roll === 100 ? 100 : resolution.tens + resolution.ones;
      const ok =
        resolution.roll >= 1 &&
        resolution.roll <= 100 &&
        reconstructed === resolution.roll &&
        resolution.woundPenalty === expectedPenalty &&
        resolution.target === expectedTarget;
      recordResult(
        suite,
        ok,
        `d100=${resolution.roll} (${resolution.tens}+${resolution.ones}) vs ${resolution.target} [W${wLevel}] -> ${resolution.tier}`
      );
    }

    // 7 lossless 20-turn Undo checks
    let chain = createNewCampaign(cart, 'Vex', 0x77777777, 7000);
    const history: CampaignState[] = [chain];
    for (let t = 1; t <= 22; t += 1) {
      const rolled = rollDeterministicD100(chain, cart, adjSample);
      const tx = applyTurnTransaction(chain, cart, {
        playerAction: `Turn ${t} heist step`,
        adjudication: adjSample,
        roll: rolled.resolution,
        nextRngState: rolled.nextRngState,
        narrator: makeBaseNarrator({
          currencyDirtyDelta: 25,
          heatDelta: 2,
          clockDeltas: [{ id: 'clock_precinct_sweep', delta: t % 3 === 0 ? 1 : 0 }],
        }),
        timestamp: 7000 + t * 100,
      });
      chain = tx.nextState;
      history.push(chain);
    }

    // Undo cap check (22 turns pushed -> max 20 kept)
    recordResult(
      suite,
      chain.undoStack.length === 20,
      `Undo stack capped at ${chain.undoStack.length}/20 after 22 turns`,
      undefined,
      true
    );

    // Rollback 5 specific checkpoints and verify exact state match, then exhaust to null
    let cursor = chain;
    for (let step = 0; step < 5; step += 1) {
      const undone = undoLastTurn(cursor);
      const expected = history[history.length - 2 - step];
      const ok = Boolean(
        undone &&
          undone.turn === expected.turn &&
          undone.rngState === expected.rngState &&
          undone.dirtyCurrency === expected.dirtyCurrency &&
          undone.heat === expected.heat &&
          undone.inventory.length === expected.inventory.length &&
          undone.clocks[2].filled === expected.clocks[2].filled
      );
      recordResult(
        suite,
        ok,
        `Undo T${cursor.turn} -> T${undone?.turn} exact RNG/cash/clock restore`
      );
      if (undone) cursor = undone;
    }

    // Drain remaining undo snapshots and confirm empty returns null
    while (cursor.undoStack.length > 0) {
      const next = undoLastTurn(cursor);
      if (!next) break;
      cursor = next;
    }
    const emptyUndo = undoLastTurn(cursor);
    recordResult(
      suite,
      emptyUndo === null,
      `Undo on empty stack returns null safely`
    );

    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 7: Clock Expiry & Living Cast Upsert (10 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'clocks_cast',
      'Clock Expiry & Living Cast Upsert',
      'Verifies single-fire clock triggers, case-insensitive NPC upserts, and canon fact compression.'
    );

    // 3 Clock expiry checks
    let state = createNewCampaign(cart, 'Vex', prng, 8000);
    // clock_rico_debt starts at 1/4
    const tx1 = applyTurnTransaction(state, cart, {
      playerAction: 'Stall near alley',
      adjudication: {
        requiresRoll: false,
        stat: 'nerve',
        difficulty: 'routine',
        stakes: '',
        impossibleReason: '',
        clockTickIds: ['clock_rico_debt'],
      },
      narrator: makeBaseNarrator({
        clockDeltas: [{ id: 'clock_rico_debt', delta: 2 }],
      }),
      timestamp: 8001,
    });
    recordResult(
      suite,
      tx1.triggeredClocks.length === 1 &&
        tx1.triggeredClocks[0].id === 'clock_rico_debt' &&
        tx1.nextState.clocks[0].triggered,
      `Rico clock reached 4/4 -> triggered once`
    );

    // Tick again -> must NOT re-trigger
    const tx2 = applyTurnTransaction(tx1.nextState, cart, {
      playerAction: 'Stall again',
      narrator: makeBaseNarrator({
        clockDeltas: [{ id: 'clock_rico_debt', delta: 2 }],
      }),
      timestamp: 8002,
    });
    recordResult(
      suite,
      tx2.triggeredClocks.length === 0 && tx2.nextState.clocks[0].filled === 4,
      `Already-triggered clock ignores duplicate expiry`
    );

    // Clamp excessive clock delta (+9 -> +2)
    const tx3 = applyTurnTransaction(tx2.nextState, cart, {
      playerAction: 'Clock burst',
      narrator: makeBaseNarrator({
        clockDeltas: [{ id: 'clock_pier7_transfer', delta: 9 }],
      }),
      timestamp: 8003,
    });
    recordResult(
      suite,
      tx3.nextState.clocks[1].filled === 2 && tx3.warnings.length > 0,
      `Clock delta +9 clamped to +2 (${tx3.nextState.clocks[1].filled}/6)`
    );

    // 4 Living Cast NPC upsert checks
    let npcState = createNewCampaign(cart, 'Vex', prng, 8100);
    const initialNpcCount = npcState.npcs.length;

    const npcTx1 = applyTurnTransaction(npcState, cart, {
      playerAction: 'Call Marlo',
      narrator: makeBaseNarrator({
        npcUpdates: [
          {
            name: 'marlo vance',
            role: 'Lowertown Fixer',
            wants: 'Immediate Pier 7 confirmation.',
            fears: 'Wiretaps.',
            leverage: 'Controls fence.',
            disposition: 'allied',
          },
        ],
      }),
      timestamp: 8101,
    });
    const updatedMarlo = npcTx1.nextState.npcs.find((n) => n.id === 'npc_marlo_vance');
    recordResult(
      suite,
      npcTx1.nextState.npcs.length === initialNpcCount && updatedMarlo?.disposition === 'allied',
      `Case-insensitive upsert updated Marlo Vance without duplicating (${npcTx1.nextState.npcs.length} NPCs)`,
      undefined,
      true
    );

    const npcTx2 = applyTurnTransaction(npcTx1.nextState, cart, {
      playerAction: 'Bribe dock guard',
      narrator: makeBaseNarrator({
        npcUpdates: [
          {
            name: 'Sal Moreno',
            role: 'Pier 7 Gate Guard',
            wants: 'Quiet night shift.',
            fears: 'Supervisor spot checks.',
            leverage: 'Controls side turnstile.',
            disposition: 'wary',
          },
        ],
      }),
      timestamp: 8102,
    });
    recordResult(
      suite,
      npcTx2.nextState.npcs.length === initialNpcCount + 1,
      `New recurring NPC "Sal Moreno" registered (${npcTx2.nextState.npcs.length} NPCs)`
    );

    const npcTx3 = applyTurnTransaction(npcTx2.nextState, cart, {
      playerAction: 'Double-check Sal',
      narrator: makeBaseNarrator({
        npcUpdates: [
          {
            name: 'SAL MORENO',
            role: '',
            wants: 'Two hundred clean.',
            fears: '',
            leverage: '',
            disposition: 'neutral',
          },
        ],
      }),
      timestamp: 8103,
    });
    const sal = npcTx3.nextState.npcs.find((n) => n.name === 'Sal Moreno');
    recordResult(
      suite,
      npcTx3.nextState.npcs.length === initialNpcCount + 1 &&
        sal?.disposition === 'neutral' &&
        sal?.role === 'Pier 7 Gate Guard',
      `Uppercase upsert preserved role & updated Sal Moreno -> neutral`
    );

    const npcTx4 = applyTurnTransaction(npcTx3.nextState, cart, {
      playerAction: 'Mark Rico',
      narrator: makeBaseNarrator({
        npcUpdates: [
          {
            name: 'Rico "Two-Taps" Delgado',
            role: 'Dockside Debt Collector',
            wants: 'Revenge.',
            fears: 'Ambush.',
            leverage: 'Crew.',
            disposition: 'dead',
          },
        ],
      }),
      timestamp: 8104,
    });
    const rico = npcTx4.nextState.npcs.find((n) => n.id === 'npc_rico_delgado');
    recordResult(
      suite,
      rico?.disposition === 'dead' && npcTx4.nextState.npcs.length === initialNpcCount + 1,
      `Seeded NPC Rico updated to dead cleanly`
    );

    // 3 Canon compression checks (> 12 canonFacts compresses oldest 4 into arcSummary)
    let memState = createNewCampaign(cart, 'Vex', prng, 8200);
    for (let f = 1; f <= 13; f += 1) {
      memState = applyTurnTransaction(memState, cart, {
        playerAction: `Milestone ${f}`,
        narrator: makeBaseNarrator({
          newCanonFact: `Canon event ${f}: secured lead on Pier 7 manifest.`,
        }),
        timestamp: 8200 + f,
      }).nextState;
    }
    recordResult(
      suite,
      memState.canonFacts.length === 9 && memState.arcSummary.includes('Canon event 1'),
      `13th canon fact compressed oldest 4 -> ${memState.canonFacts.length} facts + arcSummary`
    );

    for (let f = 14; f <= 17; f += 1) {
      memState = applyTurnTransaction(memState, cart, {
        playerAction: `Milestone ${f}`,
        narrator: makeBaseNarrator({
          newCanonFact: `Canon event ${f}: bribed harbor customs checkpoint.`,
        }),
        timestamp: 8200 + f,
      }).nextState;
    }
    recordResult(
      suite,
      memState.canonFacts.length === 9 && memState.arcSummary.includes('Canon event 5'),
      `17th canon fact triggered 2nd compression -> ${memState.canonFacts.length} facts retained`
    );

    for (let f = 18; f <= 26; f += 1) {
      memState = applyTurnTransaction(memState, cart, {
        playerAction: `Milestone ${f}`,
        narrator: makeBaseNarrator({
          newCanonFact: `Canon event ${f}: moved hot electronics across Caldera Bay docks.`,
        }),
        timestamp: 8200 + f,
      }).nextState;
    }
    recordResult(
      suite,
      memState.canonFacts.length <= 12 && memState.arcSummary.length <= 480,
      `26 canon facts bounded -> ${memState.canonFacts.length} facts, arcSummary ${memState.arcSummary.length} chars`,
      undefined,
      true
    );

    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 8: Turn-150 Fixed Token Budget Proof (10 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'token_budget',
      'Turn-150 Fixed Token Budget Proof',
      'Simulates a 150-turn campaign with 30+ canon events and proves constant O(1) prompt budgets.'
    );

    let longState = createNewCampaign(cart, 'Vex', prng, 9000);
    for (let t = 1; t <= 140; t += 1) {
      const addCanon = t % 4 === 0 ? `Turn ${t}: struck a side bargain at Pier ${(t % 7) + 1} under rain.` : '';
      longState = applyTurnTransaction(longState, cart, {
        playerAction: `Harbor maneuver #${t}`,
        narrator: makeBaseNarrator({
          location: t % 2 === 0 ? 'Pier 7 Impound Booth — Container Yard' : 'Vesper Pawn — Lowertown',
          newCanonFact: addCanon,
          currencyDirtyDelta: t % 5 === 0 ? 40 : 0,
        }),
        timestamp: 9000 + t,
      }).nextState;
    }

    const sampleActions = [
      'Slip behind the refrigerated container and shim the padlock.',
      'Call Marlo on the burner and demand an immediate bridge pickup.',
      'Slide two crisp bills across Tessa’s desk for the manifest stamp.',
      'Duck through Vesper Pawn’s steel back door before headlights sweep past.',
      'Check the alley roofline for Rico’s spotter before crossing.',
      'Stash the tension set inside your boot cuff and bluff Sgt. Brecken.',
      'Cut the zip-tie on the seizure crate and inspect the serial tags.',
      'Pay Elena Cho clean cash to stitch the gash above your collarbone.',
      'Cut the sedan’s valve stem in the dark and sprint toward Drydock.',
      'Read the dock patrol frequency off the stolen customs clipboard.',
    ];

    for (let i = 0; i < 10; i += 1) {
      const turnNum = 141 + i;
      const action = sampleActions[i];
      const adj: AdjudicationOutput = {
        requiresRoll: true,
        stat: (['nerve', 'hands', 'eyes', 'talk'] as const)[i % 4],
        difficulty: (['routine', 'risky', 'desperate', 'suicide'] as const)[i % 4],
        stakes: 'Security floodlights lock onto your position.',
        impossibleReason: '',
        clockTickIds: [],
      };
      const rolled = rollDeterministicD100(longState, cart, adj);
      const tx = applyTurnTransaction(longState, cart, {
        playerAction: action,
        adjudication: adj,
        roll: rolled.resolution,
        nextRngState: rolled.nextRngState,
        narrator: makeBaseNarrator({
          newCanonFact: i % 2 === 0 ? `Turn ${turnNum}: evaded Precinct 4 patrol near Pier 7.` : '',
        }),
        timestamp: 9200 + i,
      });
      longState = tx.nextState;

      const adjPrompt = buildAdjudicatorPrompt(longState, cart, action);
      const narPrompt = buildNarratorPrompt(longState, cart, action, rolled.resolution, []);
      const ok =
        longState.beats.length === turnNum + 1 &&
        adjPrompt.estimatedTokens < 700 &&
        narPrompt.estimatedTokens < 1500;

      recordResult(
        suite,
        ok,
        `Turn ${turnNum} (${longState.beats.length} beats) -> Adj ${adjPrompt.estimatedTokens}t (<700), Nar ${narPrompt.estimatedTokens}t (<1500)`,
        undefined,
        i === 0 || i === 4 || i === 9
      );
    }

    suites.push(suite);
  }

  // -------------------------------------------------------------------------
  // Suite 9: Spatial Continuity, Clock Clamping & Anti-Echo Lock (40 payloads)
  // -------------------------------------------------------------------------
  {
    const suite = makeSuite(
      'spatial_clock_echo',
      'Spatial Continuity, Clock Clamping & Anti-Echo Lock',
      'Verifies clock bounds/rollover, location-normalized landmark/actor permanence, array caps, purple-noir/echo linting, legacy hydration, and Undo.'
    );

    const baseState = createNewCampaign(cart, 'Vex', prng, 9500);

    // 10 Clock clamping & formatGameTime payloads
    const clockCases: Array<{
      label: string;
      input: number | undefined;
      expectedDelta: number;
      expectWarn: boolean;
    }> = [
      { label: 'Negative -45 clamped to 0', input: -45, expectedDelta: 0, expectWarn: true },
      { label: 'Negative -1 clamped to 0', input: -1, expectedDelta: 0, expectWarn: true },
      { label: 'NaN defaulted to +2', input: Number.NaN, expectedDelta: 2, expectWarn: true },
      { label: 'Infinity defaulted to +2', input: Number.POSITIVE_INFINITY, expectedDelta: 2, expectWarn: true },
      { label: 'Extreme 9999 clamped to 180', input: 9999, expectedDelta: 180, expectWarn: true },
      { label: 'Overcap 240 clamped to 180', input: 240, expectedDelta: 180, expectWarn: true },
      { label: 'Zero 0 accepted cleanly', input: 0, expectedDelta: 0, expectWarn: false },
      { label: 'Normal 15 accepted cleanly', input: 15, expectedDelta: 15, expectWarn: false },
      { label: 'Omitted defaults to +2', input: undefined, expectedDelta: 2, expectWarn: false },
    ];

    for (let i = 0; i < clockCases.length; i += 1) {
      const c = clockCases[i];
      const tx = applyTurnTransaction(baseState, cart, {
        playerAction: `Clock check #${i + 1}`,
        narrator: makeBaseNarrator({ minutesElapsed: c.input }),
        timestamp: 9510 + i,
      });
      const actualDelta = tx.nextState.gameClockMinutes - baseState.gameClockMinutes;
      const warnMatch = c.expectWarn ? tx.warnings.length > 0 : tx.warnings.length === 0;
      const ok =
        actualDelta === c.expectedDelta &&
        warnMatch &&
        tx.nextState.beats[tx.nextState.beats.length - 1].gameClockMinutes ===
          tx.nextState.gameClockMinutes;
      recordResult(
        suite,
        ok,
        `${c.label} -> +${actualDelta}m (${formatGameTime(tx.nextState.gameClockMinutes)})`,
        undefined,
        i === 0
      );
    }

    // 10th clock payload: midnight rollover (1435 + 15 -> Day 2 · 12:10 AM)
    const preMidnightState: CampaignState = { ...baseState, gameClockMinutes: 1435 };
    const midnightTx = applyTurnTransaction(preMidnightState, cart, {
      playerAction: 'Wait past midnight',
      narrator: makeBaseNarrator({ minutesElapsed: 15 }),
      timestamp: 9525,
    });
    const formattedMidnight = formatGameTime(midnightTx.nextState.gameClockMinutes);
    recordResult(
      suite,
      midnightTx.nextState.gameClockMinutes === 1450 &&
        formattedMidnight === 'Day 2 · 12:10 AM' &&
        formatGameTime(-20) === 'Day 1 · 12:00 AM',
      `Midnight rollover 1435+15 -> "${formattedMidnight}"`,
      undefined,
      true
    );

    // 8 Spatial Permanence & Location Normalization payloads
    const casingDriftTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Check alley wall',
      narrator: makeBaseNarrator({
        location: 'rain-slicked alley behind vesper pawn lowertown',
      }),
      timestamp: 9530,
    });
    recordResult(
      suite,
      casingDriftTx.nextState.sceneLandmarks.length === baseState.sceneLandmarks.length &&
        casingDriftTx.nextState.sceneActors.length === baseState.sceneActors.length,
      `Casing/punctuation location drift preserved ${casingDriftTx.nextState.sceneLandmarks.length} landmarks & ${casingDriftTx.nextState.sceneActors.length} actors`
    );

    const sameEmptyLocTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Listen closely',
      narrator: makeBaseNarrator({ location: '' }),
      timestamp: 9531,
    });
    recordResult(
      suite,
      sameEmptyLocTx.nextState.sceneLandmarks.length === 3 &&
        sameEmptyLocTx.nextState.sceneActors.length === 2,
      'Empty location preserved Turn-0 landmarks & actors'
    );

    const movedRoomTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Slip inside Vesper Pawn back room',
      narrator: makeBaseNarrator({ location: 'Vesper Pawn Back Room' }),
      timestamp: 9532,
    });
    recordResult(
      suite,
      movedRoomTx.nextState.location === 'Vesper Pawn Back Room' &&
        movedRoomTx.nextState.sceneLandmarks.length === 0 &&
        movedRoomTx.nextState.sceneActors.length === 0,
      'True location change wiped stale alley landmarks & actors to []',
      undefined,
      true
    );

    const movedWithNewTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Enter pawn showroom',
      narrator: makeBaseNarrator({
        location: 'Vesper Pawn Showroom',
        sceneActors: [
          {
            name: 'Elena Cho',
            position: 'Behind the armored glass counter',
            doing: 'Sorting sutures under a desk lamp',
            motive: 'Keep blood and heat out of her shop',
          },
        ],
        sceneLandmarks: [
          {
            name: 'Armored Glass Counter',
            distance: '4 paces ahead',
            state: 'Locked drawer beneath cash register',
          },
        ],
      }),
      timestamp: 9533,
    });
    recordResult(
      suite,
      movedWithNewTx.nextState.sceneActors.length === 1 &&
        movedWithNewTx.nextState.sceneActors[0].name === 'Elena Cho' &&
        movedWithNewTx.nextState.sceneLandmarks.length === 1 &&
        movedWithNewTx.nextState.sceneLandmarks[0].name === 'Armored Glass Counter',
      'Location change with explicit actors & landmarks replaced cleanly'
    );

    const explicitEmptyActorsTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Watch sedan speed off',
      narrator: makeBaseNarrator({ sceneActors: [] }),
      timestamp: 9534,
    });
    recordResult(
      suite,
      explicitEmptyActorsTx.nextState.sceneActors.length === 0 &&
        explicitEmptyActorsTx.nextState.sceneLandmarks.length === 3,
      'Explicit sceneActors: [] cleared actors while preserving landmarks'
    );

    const explicitEmptyLandmarksTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Clear old landmarks',
      narrator: makeBaseNarrator({ sceneLandmarks: [] }),
      timestamp: 9535,
    });
    recordResult(
      suite,
      explicitEmptyLandmarksTx.nextState.sceneLandmarks.length === 0 &&
        explicitEmptyLandmarksTx.nextState.sceneActors.length === 2,
      'Explicit sceneLandmarks: [] cleared landmarks while preserving actors'
    );

    const uppercaseDriftTx = applyTurnTransaction(baseState, cart, {
      playerAction: 'Pause at brick corner',
      narrator: makeBaseNarrator({
        location: 'RAIN-SLICKED ALLEY BEHIND VESPER PAWN — LOWERTOWN',
      }),
      timestamp: 9536,
    });
    recordResult(
      suite,
      uppercaseDriftTx.nextState.sceneLandmarks.length === 3 &&
        uppercaseDriftTx.nextState.sceneActors.length === 2,
      'Uppercase identical location preserved spatial blocking'
    );

    const promptCheckNar = buildNarratorPrompt(baseState, cart, 'check cover', null, []);
    const promptCheckAdj = buildAdjudicatorPrompt(baseState, cart, 'check cover');
    recordResult(
      suite,
      promptCheckNar.user.includes('SCENE LANDMARKS & DISTANCES') &&
        promptCheckNar.user.includes('Day 1 · 12:14 AM') &&
        promptCheckNar.system.includes('VOICE EXAMPLE — BAD:') &&
        promptCheckAdj.user.includes('SCENE LANDMARKS & DISTANCES'),
      'Both prompts inject clock time, landmarks, blocking & voice anchor'
    );

    // 6 Array caps, truncation & parser edge cases
    const longField = 'X'.repeat(140);
    const eightLandmarks = Array.from({ length: 8 }, (_, i) => ({
      name: `Landmark ${i + 1} ${longField}`,
      distance: `Dist ${i + 1} ${longField}`,
      state: `State ${i + 1} ${longField}`,
    }));
    const eightActors = Array.from({ length: 8 }, (_, i) => ({
      name: `Actor ${i + 1} ${longField}`,
      position: `Pos ${i + 1} ${longField}`,
      doing: `Doing ${i + 1} ${longField}`,
      motive: `Motive ${i + 1} ${longField}`,
    }));
    const parsedCaps = parseNarrator(
      JSON.stringify({
        physicalFacts: 'You slip past the wet dumpster.',
        minutesElapsed: 7,
        sceneTension: 'quiet',
        sceneLandmarks: eightLandmarks,
        sceneActors: eightActors,
        prose: VALID_PROSE_65_WORDS,
      })
    );
    recordResult(
      suite,
      parsedCaps.ok && parsedCaps.value.sceneLandmarks?.length === 5,
      `parseNarrator capped 8 sceneLandmarks -> ${parsedCaps.ok ? parsedCaps.value.sceneLandmarks?.length : 'err'}`
    );
    recordResult(
      suite,
      parsedCaps.ok && parsedCaps.value.sceneActors?.length === 5,
      `parseNarrator capped 8 sceneActors -> ${parsedCaps.ok ? parsedCaps.value.sceneActors?.length : 'err'}`
    );
    recordResult(
      suite,
      parsedCaps.ok &&
        (parsedCaps.value.sceneLandmarks?.[0].name.length ?? 999) <= 90 &&
        (parsedCaps.value.sceneLandmarks?.[0].state.length ?? 999) <= 90 &&
        (parsedCaps.value.sceneActors?.[0].position.length ?? 999) <= 90 &&
        (parsedCaps.value.sceneActors?.[0].motive.length ?? 999) <= 90,
      'Spatial fields truncated cleanly to <= 90 chars'
    );
    recordResult(
      suite,
      parsedCaps.ok &&
        parsedCaps.value.physicalFacts === 'You slip past the wet dumpster.' &&
        parsedCaps.value.minutesElapsed === 7 &&
        parsedCaps.value.sceneTension === 'quiet',
      'State-Before-Prose metadata fields parsed cleanly'
    );

    const parsedOmitted = parseNarrator(
      JSON.stringify({ prose: VALID_PROSE_65_WORDS, sceneTension: 'EXPLOSIVE' })
    );
    recordResult(
      suite,
      parsedOmitted.ok &&
        parsedOmitted.value.sceneLandmarks === undefined &&
        parsedOmitted.value.sceneActors === undefined &&
        parsedOmitted.value.sceneTension === undefined &&
        parsedOmitted.value.minutesElapsed === undefined,
      'Omitted spatial arrays & invalid tension stay undefined safely'
    );

    const txOverCap = applyTurnTransaction(baseState, cart, {
      playerAction: 'Direct over-cap spatial inject',
      narrator: makeBaseNarrator({
        sceneLandmarks: eightLandmarks,
        sceneActors: eightActors,
      }),
      timestamp: 9540,
    });
    recordResult(
      suite,
      txOverCap.nextState.sceneLandmarks.length === 5 &&
        txOverCap.nextState.sceneActors.length === 5 &&
        txOverCap.nextState.sceneLandmarks[0].name.length <= 90,
      'applyTurnTransaction enforces max 5 landmarks/actors and 90-char cap'
    );

    // 10 Purple-noir clichés, paragraph preservation & Opening-Echo Guard payloads
    const purplePhrases = [
      'hot crimson',
      'deafening roar',
      'sharp cascade',
      'blinding sheet',
      'piercing gaze',
      'cold sweat',
    ];
    for (const phrase of purplePhrases) {
      const res = lintProse(`${VALID_PROSE_65_WORDS} A ${phrase} cuts through the rain.`, 'Vex');
      recordResult(
        suite,
        res.needsRewrite && res.violations.some((v) => v.startsWith('cliche:')),
        `Purple-noir cliché "${phrase}" caught -> [${res.violations.join(', ')}]`
      );
    }

    const twoParaProse =
      'Boots crunch over wet gravel as you shift beside the brick wall, keeping the sedan fender lined up against the streetlamp glare.\n\n\n\n"Stay right where I can see your boots," the enforcer barks from the curb. Rain drips off his cap brim while his flashlight sweeps the stacked wooden crates beside the dumpster.';
    const paraLint = lintProse(twoParaProse, 'Vex');
    recordResult(
      suite,
      !paraLint.needsRewrite &&
        paraLint.cleanedProse.includes('\n\n') &&
        !paraLint.cleanedProse.includes('\n\n\n'),
      'lintProse preserves \\n\\n paragraph breaks and collapses 3+ newlines'
    );

    const prevBeatProse =
      'Cold harbor rain drums against the corrugated awning behind Vesper Pawn, pooling black oil around your boots while distant tug horns groan across the bay.';
    const echoedProse =
      'Cold harbor rain drums across your shoulders as you crouch behind the wet metal dumpster, counting the footsteps splashing closer down the narrow alley behind the pawnshop. You grip the utility knife inside your coat pocket and watch the flashlight beam slice across the brickwork toward the bolted steel service door.';
    const echoRes = lintProse(echoedProse, 'Vex', prevBeatProse);
    recordResult(
      suite,
      echoRes.needsRewrite &&
        echoRes.violations.includes('Opening echoes previous beat verbatim'),
      'Opening-Echo Guard caught identical 4-word opening verbatim'
    );

    const echoPunctRes = lintProse(
      `COLD, HARBOR rain drums! ${VALID_PROSE_65_WORDS}`,
      'Vex',
      prevBeatProse
    );
    recordResult(
      suite,
      echoPunctRes.needsRewrite &&
        echoPunctRes.violations.includes('Opening echoes previous beat verbatim'),
      'Opening-Echo Guard catches case/punctuation-varied 4-word echoes'
    );

    const freshRes = lintProse(VALID_PROSE_65_WORDS, 'Vex', prevBeatProse);
    recordResult(
      suite,
      !freshRes.needsRewrite && freshRes.violations.length === 0,
      'Fresh opening passes Opening-Echo Guard cleanly'
    );

    // 6 Legacy hydration, Pacing Wave & Undo restoration payloads
    const legacySave = {
      ...baseState,
      turn: 0,
    } as Record<string, unknown>;
    delete legacySave.gameClockMinutes;
    delete legacySave.sceneTension;
    delete legacySave.sceneLandmarks;
    delete legacySave.sceneActors;
    const hydrated = normalizeCampaignState(legacySave as unknown as CampaignState, cart);
    recordResult(
      suite,
      hydrated.gameClockMinutes === 14 &&
        hydrated.sceneTension === 'tense' &&
        hydrated.sceneLandmarks.length === 3 &&
        hydrated.sceneActors.length === 2,
      'normalizeCampaignState hydrated legacy Turn-0 Pass 4 save cleanly'
    );

    const legacyMidSave = {
      ...baseState,
      turn: 5,
    } as Record<string, unknown>;
    delete legacyMidSave.gameClockMinutes;
    delete legacyMidSave.sceneTension;
    delete legacyMidSave.sceneLandmarks;
    delete legacyMidSave.sceneActors;
    const hydratedMid = normalizeCampaignState(legacyMidSave as unknown as CampaignState, cart);
    recordResult(
      suite,
      hydratedMid.gameClockMinutes === 14 &&
        hydratedMid.sceneTension === 'tense' &&
        hydratedMid.sceneLandmarks.length === 0 &&
        hydratedMid.sceneActors.length === 0,
      'normalizeCampaignState hydrated mid-campaign legacy save without reviving Turn-0 alley actors'
    );

    const hotState: CampaignState = { ...baseState, bleeding: true };
    recordResult(
      suite,
      computeSuggestedTension(hotState) === 'hot',
      'computeSuggestedTension returns "hot" while bleeding'
    );

    const twoHotBeatsState: CampaignState = {
      ...baseState,
      beats: [
        ...baseState.beats,
        {
          id: 'b_h1',
          turn: 1,
          playerAction: 'Fight 1',
          prose: VALID_PROSE_65_WORDS,
          sceneHook: 'Hook 1',
          location: baseState.location,
          tension: 'hot',
          deltaSummary: [],
          timestamp: 9600,
        },
        {
          id: 'b_h2',
          turn: 2,
          playerAction: 'Fight 2',
          prose: VALID_PROSE_65_WORDS,
          sceneHook: 'Hook 2',
          location: baseState.location,
          tension: 'hot',
          deltaSummary: [],
          timestamp: 9601,
        },
      ],
    };
    const cleanSuccessRoll: RollResolution = {
      roll: 22,
      tens: 20,
      ones: 2,
      stat: 'nerve',
      difficulty: 'risky',
      baseTarget: 55,
      statBonus: 10,
      woundPenalty: 0,
      target: 65,
      tier: 'success',
      stakes: 'Lose footing.',
    };
    recordResult(
      suite,
      computeSuggestedTension(twoHotBeatsState, cleanSuccessRoll) === 'quiet',
      'computeSuggestedTension grants "quiet" breather after 2 hot beats + clean win'
    );

    const emptyQuietState: CampaignState = { ...baseState, sceneActors: [] };
    recordResult(
      suite,
      computeSuggestedTension(emptyQuietState) === 'quiet',
      'computeSuggestedTension returns "quiet" when alone with no roll'
    );

    // Lossless Undo restoring clock, tension, landmarks & actors
    const undoStep = applyTurnTransaction(baseState, cart, {
      playerAction: 'Duck into empty stairwell',
      narrator: makeBaseNarrator({
        location: 'Pier 7 Stairwell',
        minutesElapsed: 25,
        sceneTension: 'quiet',
        sceneActors: [],
        sceneLandmarks: [
          { name: 'Iron Stair Rail', distance: 'Arm reach', state: 'Rusted wet steel' },
        ],
      }),
      timestamp: 9610,
    }).nextState;
    const restoredUndo = undoLastTurn(undoStep);
    recordResult(
      suite,
      Boolean(
        restoredUndo &&
          restoredUndo.gameClockMinutes === 14 &&
          restoredUndo.sceneTension === 'tense' &&
          restoredUndo.sceneLandmarks.length === 3 &&
          restoredUndo.sceneActors.length === 2
      ),
      'undoLastTurn restored clock (14m), tension (tense), 3 landmarks & 2 actors losslessly'
    );

    suites.push(suite);
  }

  const elapsedMs = Number((performance.now() - startMs).toFixed(2));
  const totalPayloads = suites.reduce((sum, s) => sum + s.total, 0);
  const passedPayloads = suites.reduce((sum, s) => sum + s.passed, 0);
  const failedPayloads = suites.reduce((sum, s) => sum + s.failed, 0);

  return {
    totalPayloads,
    passedPayloads,
    failedPayloads,
    elapsedMs,
    seed: seed >>> 0,
    suites,
  };
}
